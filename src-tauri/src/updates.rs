use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

const REPO: &str = "tuowen0528/MVO";
const USER_AGENT: &str = "MVO-Updater/1.0";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub available: bool,
    pub release_url: Option<String>,
    pub notes: Option<String>,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: Option<u64>,
    pub digest: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadProgress {
    pub percent: f64,
    pub message: String,
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    html_url: String,
    body: Option<String>,
    assets: Vec<GhAsset>,
}

#[derive(Debug, Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
    size: Option<u64>,
    digest: Option<String>,
}

fn version_parts(version: &str) -> Vec<u64> {
    version
        .trim_start_matches('v')
        .split('-')
        .next()
        .unwrap_or("")
        .split('.')
        .map(|part| part.parse::<u64>().unwrap_or(0))
        .collect()
}

fn is_newer(latest: &str, current: &str) -> bool {
    let latest = version_parts(latest);
    let current = version_parts(current);
    let length = latest.len().max(current.len());
    for index in 0..length {
        let left = latest.get(index).copied().unwrap_or(0);
        let right = current.get(index).copied().unwrap_or(0);
        if left != right {
            return left > right;
        }
    }
    false
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(35))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|error| format!("无法创建更新请求：{error}"))
}

async fn check_from_api(client: &reqwest::Client) -> Result<UpdateCheck, String> {
    let response = client
        .get(format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| format!("无法连接 GitHub：{error}"))?;
    if !response.status().is_success() {
        return Err(format!("GitHub API 返回 HTTP {}。", response.status()));
    }
    let release: GhRelease = response
        .json()
        .await
        .map_err(|error| format!("无法解析 GitHub 更新信息：{error}"))?;
    let latest = release.tag_name.trim_start_matches('v').to_string();
    let current = env!("CARGO_PKG_VERSION").to_string();
    let asset = release
        .assets
        .iter()
        .find(|asset| asset.name.contains("_x64-setup.exe"))
        .or_else(|| release.assets.iter().find(|asset| asset.name.ends_with(".exe")));
    let asset = asset.ok_or_else(|| "最新版本没有可用的 Windows 安装包。".to_string())?;
    Ok(UpdateCheck {
        current_version: current.clone(),
        latest_version: Some(latest.clone()),
        available: is_newer(&latest, &current),
        release_url: Some(release.html_url),
        notes: release.body,
        asset_name: Some(asset.name.clone()),
        asset_url: Some(asset.browser_download_url.clone()),
        asset_size: asset.size,
        digest: asset.digest.clone(),
    })
}

async fn check_from_web(client: &reqwest::Client) -> Result<UpdateCheck, String> {
    let response = client
        .get(format!("https://github.com/{REPO}/releases/latest"))
        .send()
        .await
        .map_err(|error| format!("无法连接 GitHub：{error}"))?;
    let final_url = response.url().clone();
    if !response.status().is_success() {
        return Err(format!("GitHub 返回 HTTP {}。", response.status()));
    }
    let tag = final_url
        .path_segments()
        .and_then(|mut segments| segments.next_back())
        .filter(|tag| !tag.is_empty() && tag.starts_with('v'))
        .ok_or_else(|| "GitHub 没有返回最新版本标签。".to_string())?;
    let latest = tag.trim_start_matches('v').to_string();
    let current = env!("CARGO_PKG_VERSION").to_string();
    let name = format!("MVO_{latest}_x64-setup.exe");
    let base = format!("https://github.com/{REPO}/releases/download/{tag}");
    let mut digest = None;
    if let Ok(response) = client.get(format!("{base}/SHA256SUMS.txt")).send().await {
        if response.status().is_success() {
            if let Ok(text) = response.text().await {
                digest = text.lines().find_map(|line| {
                    let mut parts = line.split_whitespace();
                    let hash = parts.next()?;
                    let file = parts.next()?;
                    (file == name && hash.len() == 64).then(|| format!("sha256:{hash}"))
                });
            }
        }
    }
    Ok(UpdateCheck {
        current_version: current.clone(),
        latest_version: Some(latest.clone()),
        available: is_newer(&latest, &current),
        release_url: Some(format!("https://github.com/{REPO}/releases/tag/{tag}")),
        notes: None,
        asset_name: Some(name.clone()),
        asset_url: Some(format!("{base}/{name}")),
        asset_size: None,
        digest,
    })
}

#[tauri::command]
pub async fn check_for_updates() -> Result<UpdateCheck, String> {
    let client = client()?;
    match check_from_api(&client).await {
        Ok(result) => Ok(result),
        Err(api_error) => check_from_web(&client)
            .await
            .map_err(|web_error| format!("{api_error} 备用检查也失败：{web_error}")),
    }
}

fn safe_installer_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty()
        || !name.ends_with(".exe")
        || !name
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || "._-".contains(character))
    {
        return Err("更新安装包名称不安全。".to_string());
    }
    Ok(name.to_string())
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

#[tauri::command]
pub async fn download_update(
    app: AppHandle,
    asset_url: String,
    asset_name: String,
    digest: Option<String>,
) -> Result<String, String> {
    if !asset_url.starts_with(&format!("https://github.com/{REPO}/releases/download/")) {
        return Err("更新地址不是本项目的 GitHub Release。".to_string());
    }
    let name = safe_installer_name(&asset_name)?;
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("无法定位更新缓存目录：{error}"))?
        .join("updates");
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("无法创建更新缓存目录：{error}"))?;
    let _ = app.emit(
        "update-download-progress",
        UpdateDownloadProgress {
            percent: 5.0,
            message: "正在下载更新安装包…".to_string(),
        },
    );
    let response = client()?
        .get(asset_url)
        .send()
        .await
        .map_err(|error| format!("下载更新失败：{error}"))?;
    if !response.status().is_success() {
        return Err(format!("下载更新失败：HTTP {}。", response.status()));
    }
    let _ = app.emit(
        "update-download-progress",
        UpdateDownloadProgress {
            percent: 35.0,
            message: "正在下载更新安装包…".to_string(),
        },
    );
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("下载更新失败：{error}"))?;
    if let Some(expected) = digest.as_deref() {
        let expected = expected.trim().trim_start_matches("sha256:");
        if !expected.is_empty() && !expected.eq_ignore_ascii_case(&sha256_hex(&bytes)) {
            return Err("更新安装包校验失败，已取消安装。".to_string());
        }
    }
    let _ = app.emit(
        "update-download-progress",
        UpdateDownloadProgress {
            percent: 80.0,
            message: "正在校验更新安装包…".to_string(),
        },
    );
    let path = directory.join(&name);
    std::fs::write(&path, &bytes).map_err(|error| format!("无法保存更新安装包：{error}"))?;
    let _ = app.emit(
        "update-download-progress",
        UpdateDownloadProgress {
            percent: 100.0,
            message: "更新安装包已准备好。".to_string(),
        },
    );
    Ok(path.to_string_lossy().to_string())
}

fn powershell_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn encode_powershell(script: &str) -> String {
    use base64::Engine as _;
    let mut bytes = Vec::new();
    for unit in script.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

#[tauri::command]
pub async fn install_update_and_restart(app: AppHandle, installer_path: String) -> Result<(), String> {
    let installer = PathBuf::from(&installer_path);
    if !installer.is_file() {
        return Err("没有找到下载好的更新安装包。".to_string());
    }
    if installer.extension().and_then(|value| value.to_str()).map(|value| value.eq_ignore_ascii_case("exe")) != Some(true) {
        return Err("更新安装包格式不正确。".to_string());
    }
    let exe = std::env::current_exe().map_err(|error| format!("无法定位当前程序：{error}"))?;
    let pid = std::process::id();
    let script = format!(
        "$ErrorActionPreference='Stop'; \
         $p=Get-Process -Id {pid} -ErrorAction SilentlyContinue; \
         if ($p) {{ $p.WaitForExit(15000) | Out-Null }}; \
         Start-Sleep -Milliseconds 800; \
         Start-Process -FilePath {} -ArgumentList '/S' -Wait; \
         Start-Sleep -Milliseconds 800; \
         Start-Process -FilePath {}",
        powershell_single_quote(&installer.to_string_lossy()),
        powershell_single_quote(&exe.to_string_lossy())
    );
    let encoded = encode_powershell(&script);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-EncodedCommand", &encoded])
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|error| format!("无法启动更新安装程序：{error}"))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = encoded;
        return Err("自动更新目前仅支持 Windows 安装包。".to_string());
    }
    let app_clone = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(450));
        app_clone.exit(0);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_comparison_handles_tags_and_patch_versions() {
        assert!(is_newer("v1.1.3", "1.1.2"));
        assert!(!is_newer("v1.1.3", "1.1.3"));
        assert!(is_newer("v1.1.2", "1.1.1"));
        assert!(!is_newer("v1.1.2", "1.1.2"));
        assert!(is_newer("v1.1.1", "1.1.0"));
        assert!(!is_newer("v1.1.1", "1.1.1"));
        assert!(is_newer("0.4.0", "0.3.0"));
        assert!(is_newer("v1.0.0", "0.9.9"));
        assert!(!is_newer("0.3.0", "0.3.0"));
        assert!(!is_newer("0.3.0", "0.3.1"));
        assert!(is_newer("0.3.10", "0.3.9"));
    }
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let allowed = [
        "https://github.com/tuowen0528/",
        "https://www.youtube.com/@TuoWen-0528",
        "https://x.com/TuoWen0528",
        "https://space.bilibili.com/430024579",
        "mailto:tuowen0528@gmail.com",
    ];
    if !allowed.iter().any(|prefix| url.starts_with(prefix)) {
        return Err("不支持打开这个链接。".to_string());
    }
    open::that(url).map_err(|error| format!("无法打开链接：{error}"))
}
