mod db;
mod error;
mod media;
mod models;
mod recents;
mod scanner;
mod snapshot;
mod timeline;
mod workspace;
mod ai;
mod local_models;
mod remote;
mod updates;

use std::path::{Path, PathBuf};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use clipboard_rs::{Clipboard, ClipboardContext};
use notify::{RecommendedWatcher, Watcher};
use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::error::AppError;
use crate::models::{
    CreateTagGroupInput, CreateTagInput, RecentProjectDto, UpdateAssetTagsInput, UpdateTagGroupInput,
    UpdateTagInput, WorkspaceChangedEvent, WorkspaceInfo, WorkspaceSnapshot,
};
use crate::snapshot::{build_snapshot, thumbnail_path};
use crate::workspace::OpenedWorkspace;

pub struct WorkspaceSession {
    pub path: PathBuf,
    #[allow(dead_code)]
    pub db_path: PathBuf,
    pub conn: Connection,
    pub info: WorkspaceInfo,
    #[allow(dead_code)]
    pub watcher: Option<RecommendedWatcher>,
}

pub struct AppState {
    pub inner: Mutex<Option<WorkspaceSession>>,
    pub generation: AtomicU64,
    pub scanning: Arc<AtomicBool>,
}

struct BusyGuard(Arc<AtomicBool>);

impl Drop for BusyGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

fn try_begin_workspace_change(flag: &Arc<AtomicBool>) -> Option<BusyGuard> {
    flag.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .ok()
        .map(|_| BusyGuard(flag.clone()))
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(None),
            generation: AtomicU64::new(0),
            scanning: Arc::new(AtomicBool::new(false)),
        }
    }
}

fn no_workspace() -> String {
    "还没有打开项目，请先新建或打开一个工作区。".to_string()
}

fn to_error(error: AppError) -> String {
    error.to_string()
}

fn snapshot_of(session: &WorkspaceSession) -> Result<WorkspaceSnapshot, String> {
    let info = session.info.clone();
    build_snapshot(&session.conn, &session.path, &info).map_err(to_error)
}

fn mutate_workspace_and_snapshot(
    state: &AppState,
    action: impl FnOnce(&mut WorkspaceSession) -> Result<(), String>,
) -> Result<WorkspaceSnapshot, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "内部状态锁定失败。".to_string())?;
    let session = inner.as_mut().ok_or_else(no_workspace)?;
    action(session)?;
    snapshot_of(session)
}

fn install_watcher(
    app: &AppHandle,
    root: &Path,
    workspace_id: &str,
) -> Option<RecommendedWatcher> {
    let data_root = workspace::data_dir(root);
    let event_app = app.clone();
    let event_workspace_id = workspace_id.to_string();
    let mut watcher = notify::recommended_watcher(
        move |result: notify::Result<notify::Event>| {
            let Ok(event) = result else {
                return;
            };
            let touches_media = event
                .paths
                .iter()
                .any(|path| !path.starts_with(&data_root));
            if touches_media {
                let _ = event_app.emit(
                    "workspace-fs-changed",
                    WorkspaceChangedEvent {
                        workspace_id: event_workspace_id.clone(),
                    },
                );
            }
        },
    )
    .ok()?;
    watcher.watch(root, notify::RecursiveMode::Recursive).ok()?;
    Some(watcher)
}

fn activate_workspace(
    app: &AppHandle,
    state: &AppState,
    opened: OpenedWorkspace,
) -> Result<WorkspaceSnapshot, String> {
    let watcher = install_watcher(app, &opened.path, &opened.info.id);
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "内部状态锁定失败。".to_string())?;
    let snapshot_value = build_snapshot(&opened.conn, &opened.path, &opened.info).map_err(to_error)?;
    inner.replace(WorkspaceSession {
        path: opened.path,
        db_path: opened.db_path,
        conn: opened.conn,
        info: opened.info,
        watcher,
    });
    state.generation.fetch_add(1, Ordering::SeqCst);
    drop(inner);
    let _ = recents::touch_recent(
        app,
        &snapshot_value.workspace,
        snapshot_value.assets.len() as i64,
    );
    Ok(snapshot_value)
}

#[tauri::command]
fn list_recent_projects(app: AppHandle) -> Result<Vec<RecentProjectDto>, String> {
    recents::list_recent_projects(&app)
}

#[tauri::command]
fn forget_recent_project(app: AppHandle, path: String) -> Result<(), String> {
    recents::forget_recent(&app, &path)
}

#[tauri::command]
async fn create_workspace(
    app: AppHandle,
    state: State<'_, AppState>,
    parent_dir: String,
    name: String,
) -> Result<WorkspaceSnapshot, String> {
    let opened = tauri::async_runtime::spawn_blocking(move || {
        workspace::create_workspace(&parent_dir, &name)
    })
    .await
    .map_err(|error| format!("创建任务未能完成：{error}"))?
    .map_err(to_error)?;
    activate_workspace(&app, &state, opened)
}

#[tauri::command]
async fn open_workspace(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<WorkspaceSnapshot, String> {
    let opened = tauri::async_runtime::spawn_blocking(move || workspace::open_workspace(&path))
        .await
        .map_err(|error| format!("打开任务未能完成：{error}"))?
        .map_err(to_error)?;
    activate_workspace(&app, &state, opened)
}

#[tauri::command]
fn close_workspace(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<RecentProjectDto>, String> {
    {
        let mut inner = state
            .inner
            .lock()
            .map_err(|_| "内部状态锁定失败。".to_string())?;
        inner.take();
        state.generation.fetch_add(1, Ordering::SeqCst);
    }
    recents::list_recent_projects(&app)
}

#[tauri::command]
fn current_snapshot(state: State<'_, AppState>) -> Result<Option<WorkspaceSnapshot>, String> {
    let inner = state
        .inner
        .lock()
        .map_err(|_| "内部状态锁定失败。".to_string())?;
    match inner.as_ref() {
        Some(session) => Ok(Some(snapshot_of(session)?)),
        None => Ok(None),
    }
}

#[tauri::command]
async fn run_scan(app: AppHandle) -> Result<WorkspaceSnapshot, String> {
    scanner::run_scan(app).await
}

#[tauri::command]
fn create_tag_group(
    state: State<'_, AppState>,
    input: CreateTagGroupInput,
) -> Result<WorkspaceSnapshot, String> {
    mutate_workspace_and_snapshot(&state, |session| {
        db::create_tag_group(&session.conn, &input).map_err(to_error)
    })
}

#[tauri::command]
fn update_tag_group(
    state: State<'_, AppState>,
    input: UpdateTagGroupInput,
) -> Result<WorkspaceSnapshot, String> {
    mutate_workspace_and_snapshot(&state, |session| {
        db::update_tag_group(&session.conn, &input).map_err(to_error)
    })
}

#[tauri::command]
fn delete_tag_group(state: State<'_, AppState>, id: String) -> Result<WorkspaceSnapshot, String> {
    mutate_workspace_and_snapshot(&state, |session| {
        db::delete_tag_group(&session.conn, &id).map_err(to_error)
    })
}

#[tauri::command]
fn create_tag(
    state: State<'_, AppState>,
    input: CreateTagInput,
) -> Result<WorkspaceSnapshot, String> {
    mutate_workspace_and_snapshot(&state, |session| {
        db::create_tag(&session.conn, &input).map_err(to_error)
    })
}

#[tauri::command]
fn update_tag(
    state: State<'_, AppState>,
    input: UpdateTagInput,
) -> Result<WorkspaceSnapshot, String> {
    mutate_workspace_and_snapshot(&state, |session| {
        db::update_tag(&session.conn, &input).map_err(to_error)
    })
}

#[tauri::command]
fn delete_tag(state: State<'_, AppState>, id: String) -> Result<WorkspaceSnapshot, String> {
    mutate_workspace_and_snapshot(&state, |session| {
        db::delete_tag(&session.conn, &id).map_err(to_error)
    })
}

#[tauri::command]
fn update_asset_tags(
    state: State<'_, AppState>,
    input: UpdateAssetTagsInput,
) -> Result<WorkspaceSnapshot, String> {
    mutate_workspace_and_snapshot(&state, |session| {
        db::update_asset_tags(&mut session.conn, &input).map_err(to_error)
    })
}

#[tauri::command]
fn set_asset_favorite(
    state: State<'_, AppState>,
    id: String,
    favorite: bool,
) -> Result<WorkspaceSnapshot, String> {
    mutate_workspace_and_snapshot(&state, |session| {
        db::set_asset_favorite(&session.conn, &id, favorite, db::now_ms()).map_err(to_error)
    })
}

fn validate_new_file_name(new_name: &str, old_name: &str) -> Result<String, String> {
    let trimmed = new_name.trim();
    if trimmed.is_empty() {
        return Err("文件名不能为空。".to_string());
    }
    if trimmed.chars().count() > 200 {
        return Err("文件名最多 200 个字符。".to_string());
    }
    if trimmed == "." || trimmed == ".." || trimmed.ends_with(['.', ' ']) {
        return Err("文件名不能以句点或空格结尾，也不能是 . 或 ..。".to_string());
    }
    if trimmed
        .chars()
        .any(|character| character.is_control() || matches!(character, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
    {
        return Err("文件名不能包含 / \\ : * ? \" < > | 等字符。".to_string());
    }
    let reserved_stem = trimmed
        .split('.')
        .next()
        .unwrap_or(trimmed)
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    let reserved = matches!(reserved_stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CLOCK$")
        || (reserved_stem.len() == 4
            && (reserved_stem.starts_with("COM") || reserved_stem.starts_with("LPT"))
            && reserved_stem.as_bytes()[3].is_ascii_digit());
    if reserved {
        return Err("这个名称是 Windows 保留名称，请换一个。".to_string());
    }
    let old_extension = Path::new(old_name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let new_extension = Path::new(trimmed)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    if !old_extension.eq_ignore_ascii_case(new_extension) {
        return Err("重命名时不能更改文件扩展名，否则会改变素材类型。".to_string());
    }
    Ok(trimmed.to_string())
}

fn rename_file_with_case_fallback(old_path: &Path, new_path: &Path, case_only: bool) -> std::io::Result<()> {
    if case_only && new_path.exists() {
        let parent = old_path.parent().unwrap_or_else(|| Path::new("."));
        let temporary = parent.join(format!(".mvo-rename-{}.tmp", uuid::Uuid::new_v4()));
        std::fs::rename(old_path, &temporary)?;
        if let Err(error) = std::fs::rename(&temporary, new_path) {
            let _ = std::fs::rename(&temporary, old_path);
            return Err(error);
        }
        Ok(())
    } else {
        std::fs::rename(old_path, new_path)
    }
}

#[tauri::command]
fn rename_asset(
    state: State<'_, AppState>,
    id: String,
    new_file_name: String,
) -> Result<WorkspaceSnapshot, String> {
    let _busy = try_begin_workspace_change(&state.scanning)
        .ok_or_else(|| "正在整理素材，请等整理完成后再重命名。".to_string())?;
    mutate_workspace_and_snapshot(&state, |session| {
        let asset = db::get_asset(&session.conn, &id)
            .map_err(to_error)?
            .ok_or_else(|| "要重命名的素材已不存在，请刷新项目。".to_string())?;
        let old_name = asset.rel_path.rsplit('/').next().unwrap_or(&asset.rel_path);
        let new_name = validate_new_file_name(&new_file_name, old_name)?;
        if new_name == old_name {
            return Ok(());
        }
        let old_path = session
            .path
            .join(asset.rel_path.split('/').collect::<PathBuf>());
        if !old_path.is_file() {
            return Err("这个素材当前不在工作区中，无法重命名。请检查磁盘连接或文件位置。".to_string());
        }
        let parent = old_path.parent().ok_or_else(|| "无法定位这个素材的文件夹。".to_string())?;
        let new_path = parent.join(&new_name);
        let case_only = old_name.to_lowercase() == new_name.to_lowercase();
        if new_path.exists() && new_path != old_path && !case_only {
            return Err("同一文件夹里已经有同名文件，请换一个名字。".to_string());
        }
        rename_file_with_case_fallback(&old_path, &new_path, case_only)
            .map_err(|error| format!("重命名失败：{error}"))?;
        let new_rel_path = match asset.rel_path.rsplit_once('/') {
            Some((folder, _)) => format!("{folder}/{new_name}"),
            None => new_name.clone(),
        };
        if let Err(error) = db::update_asset_rel_path(&session.conn, &id, &new_rel_path, db::now_ms()) {
            let _ = rename_file_with_case_fallback(&new_path, &old_path, case_only);
            return Err(to_error(error));
        }
        Ok(())
    })
}

#[tauri::command]
fn copy_assets_to_clipboard(
    state: State<'_, AppState>,
    ids: Vec<String>,
) -> Result<usize, String> {
    if ids.is_empty() {
        return Err("请先选择要复制的素材。".to_string());
    }
    let inner = state
        .inner
        .lock()
        .map_err(|_| "内部状态锁定失败。".to_string())?;
    let session = inner.as_ref().ok_or_else(no_workspace)?;
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    let mut missing = Vec::new();
    for id in ids {
        if !seen.insert(id.clone()) {
            continue;
        }
        let Some(asset) = db::get_asset(&session.conn, &id).map_err(to_error)? else {
            continue;
        };
        let path = session
            .path
            .join(asset.rel_path.split('/').collect::<PathBuf>());
        if path.is_file() {
            files.push(path.to_string_lossy().to_string());
        } else {
            missing.push(asset.rel_path.clone());
        }
    }
    drop(inner);
    if !missing.is_empty() {
        return Err(format!(
            "以下素材当前不可用，未执行复制：{}",
            missing.join("、")
        ));
    }
    if files.is_empty() {
        return Err("没有可以复制的素材。".to_string());
    }
    let count = files.len();
    let clipboard = ClipboardContext::new()
        .map_err(|error| format!("无法访问系统剪贴板：{error}"))?;
    clipboard
        .set_files(files)
        .map_err(|error| format!("无法把这 {count} 个素材写入系统剪贴板：{error}"))?;
    Ok(count)
}

#[tauri::command]
fn resolve_asset_paths(state: State<'_, AppState>, ids: Vec<String>) -> Result<Vec<String>, String> {
    if ids.is_empty() {
        return Err("请先选择要拖出的素材。".to_string());
    }
    let inner = state
        .inner
        .lock()
        .map_err(|_| "内部状态锁定失败。".to_string())?;
    let session = inner.as_ref().ok_or_else(no_workspace)?;
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    let mut missing = Vec::new();
    for id in ids {
        if !seen.insert(id.clone()) {
            continue;
        }
        let Some(asset) = db::get_asset(&session.conn, &id).map_err(to_error)? else {
            continue;
        };
        let path = session
            .path
            .join(asset.rel_path.split('/').collect::<PathBuf>());
        if path.is_file() {
            files.push(path.to_string_lossy().to_string());
        } else {
            missing.push(asset.rel_path);
        }
    }
    if !missing.is_empty() {
        return Err(format!(
            "以下素材当前不可用，无法拖出：{}",
            missing.join("、")
        ));
    }
    if files.is_empty() {
        return Err("没有可以拖出的素材。".to_string());
    }
    Ok(files)
}

fn asset_path(state: &AppState, asset_id: &str) -> Result<PathBuf, String> {
    let inner = state
        .inner
        .lock()
        .map_err(|_| "内部状态锁定失败。".to_string())?;
    let session = inner.as_ref().ok_or_else(no_workspace)?;
    let asset = db::get_asset(&session.conn, asset_id)
        .map_err(to_error)?
        .ok_or_else(|| "这个素材已不在项目中，请刷新项目。".to_string())?;
    if asset.status == "invalid" {
        return Err("这个文件无法被识别为可打开的素材。".to_string());
    }
    Ok(session
        .path
        .join(asset.rel_path.split('/').collect::<PathBuf>()))
}

#[tauri::command]
fn open_asset(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let path = asset_path(&state, &id)?;
    if !path.is_file() {
        return Err("这个素材当前不可用。请检查文件是否仍在工作区，或磁盘是否已连接。".to_string());
    }
    open::that(path).map_err(|error| format!("无法调用系统默认播放器：{error}"))
}

#[tauri::command]
fn reveal_asset(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let path = asset_path(&state, &id)?;
    reveal_in_file_manager(&path).map_err(|error| format!("无法在资源管理器中显示：{error}"))
}

fn reveal_in_file_manager(path: &Path) -> std::io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("explorer")
            .arg(format!("/select,{}", path.display()))
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        Command::new("open").arg("-R").arg(path).spawn()?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    {
        let parent = path.parent().unwrap_or(path);
        open::that(parent).map(|_| ())
    }
}

#[tauri::command]
fn open_workspace_folder(state: State<'_, AppState>) -> Result<(), String> {
    let path = {
        let inner = state
            .inner
            .lock()
            .map_err(|_| "内部状态锁定失败。".to_string())?;
        inner
            .as_ref()
            .ok_or_else(no_workspace)?
            .path
            .clone()
    };
    if !path.is_dir() {
        return Err("工作区当前不可用。请检查磁盘是否已连接。".to_string());
    }
    open::that(path).map_err(|error| format!("无法打开项目文件夹：{error}"))
}

// Hold the workspace lock only for identity and membership checks. A slow
// disk read should not block other thumbnails or metadata edits.
fn thumbnail_for_session(
    state: &AppState,
    workspace_id: &str,
    asset_id: &str,
) -> Result<PathBuf, String> {
    let inner = state.inner.lock().map_err(|_| "内部状态锁定失败。".to_string())?;
    let session = inner.as_ref().ok_or_else(no_workspace)?;
    if session.info.id != workspace_id || asset_id.contains(['/', '\\', ':']) {
        return Err("这个素材已不在项目中。".to_string());
    }
    let exists: bool = session.conn
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM assets WHERE id = ?1)")
        .and_then(|mut query| query.query_row([asset_id], |row| row.get(0)))
        .map_err(|error| error.to_string())?;
    if !exists {
        return Err("这个素材已不在项目中。".to_string());
    }
    Ok(thumbnail_path(&session.path, asset_id))
}

#[tauri::command]
async fn read_thumbnail(
    app: AppHandle,
    workspace_id: String,
    asset_id: String,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = thumbnail_for_session(&app.state::<AppState>(), &workspace_id, &asset_id)?;
        // A zero-length response is the missing-thumbnail sentinel. Sending
        // JPEG bytes directly avoids base64, JSON quoting and two large copies.
        Ok(tauri::ipc::Response::new(std::fs::read(path).unwrap_or_default()))
    })
    .await
    .map_err(|error| format!("读取缩略图失败：{error}"))?
}

#[tauri::command]
async fn rebuild_thumbnail(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<WorkspaceSnapshot, String> {
    let (workspace_path, input_path, duration_ms) = {
        let inner = state
            .inner
            .lock()
            .map_err(|_| "内部状态锁定失败。".to_string())?;
        let session = inner.as_ref().ok_or_else(no_workspace)?;
        let asset = db::get_asset(&session.conn, &id)
            .map_err(to_error)?
            .ok_or_else(|| "这个素材已不在项目中，请刷新项目。".to_string())?;
        if asset.status != "ready" {
            return Err("只有已成功识别的素材可以生成缩略图。".to_string());
        }
        if asset.media_type == "audio" {
            return Err("音频素材没有缩略图。".to_string());
        }
        let input = session
            .path
            .join(asset.rel_path.split('/').collect::<PathBuf>());
        (session.path.clone(), input, asset.duration_ms)
    };
    if !input_path.is_file() {
        return Err("这个素材当前不可用，无法生成缩略图。".to_string());
    }
    let output = thumbnail_path(&workspace_path, &id);
    media::generate_thumbnail(&app, &input_path, &output, duration_ms).await?;
    let now = db::now_ms();
    mutate_workspace_and_snapshot(&state, |session| {
        db::bump_asset_updated_at(&session.conn, &id, now).map_err(to_error)
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_drag::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            list_recent_projects,
            forget_recent_project,
            create_workspace,
            open_workspace,
            close_workspace,
            current_snapshot,
            run_scan,
            create_tag_group,
            update_tag_group,
            delete_tag_group,
            create_tag,
            update_tag,
            delete_tag,
            update_asset_tags,
            set_asset_favorite,
            rename_asset,
            copy_assets_to_clipboard,
            resolve_asset_paths,
            open_asset,
            reveal_asset,
            open_workspace_folder,
            read_thumbnail,
            rebuild_thumbnail,
            ai::get_ai_settings,
            ai::save_ai_settings,
            ai::clear_ai_api_key,
            ai::test_ai_connection,
            ai::analyze_ai_asset,
            ai::set_asset_description,
            ai::apply_ai_results,
            local_models::get_builtin_model_status,
            local_models::download_builtin_models,
            local_models::load_builtin_models,
            local_models::unload_builtin_models,
            ai::activate_builtin_preferences,
            remote::start_remote_server,
            remote::stop_remote_server,
            remote::get_remote_server_state,
            remote::approve_remote_request,
            remote::get_remote_peer_snapshots,
            remote::remote_connect,
            remote::remote_poll_request,
            remote::remote_fetch_snapshot,
            remote::remote_request_merge,
            remote::remote_push_snapshot,
            updates::check_for_updates,
            updates::download_update,
            updates::install_update_and_restart,
            updates::open_external_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Jingxu");
}

#[cfg(test)]
mod thumbnail_tests {
    use super::*;

    #[test]
    fn thumbnail_requests_are_scoped_to_the_workspace_and_release_the_lock() {
        let state = AppState::default();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE assets(id TEXT PRIMARY KEY); INSERT INTO assets VALUES ('asset');").unwrap();
        let path = std::env::temp_dir();
        *state.inner.lock().unwrap() = Some(WorkspaceSession {
            path: path.clone(),
            db_path: path.clone(),
            conn,
            info: WorkspaceInfo {
                id: "current".into(),
                path: String::new(),
                name: String::new(),
                created_at_ms: 0,
                last_scanned_at_ms: None,
            },
            watcher: None,
        });
        assert!(thumbnail_for_session(&state, "old", "asset").is_err());
        assert!(thumbnail_for_session(&state, "current", "missing").is_err());
        assert_eq!(thumbnail_for_session(&state, "current", "asset").unwrap(), thumbnail_path(&path, "asset"));
        assert!(state.inner.try_lock().is_ok());
    }
}
