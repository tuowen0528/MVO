import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { translateUiText } from "./i18n";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import type {
  AiAnalysisResult,
  AiApplyItem,
  AiConnectionTest,
  AiSettingsInput,
  AiSettingsView,
  BuiltinModelProgress,
  BuiltinModelStatus,
  RecentProject,
  RemoteMergeResult,
  RemotePeerSnapshotView,
  RemotePollResult,
  RemoteServerView,
  ScanProgress,
  TagGroupInput,
  TagInput,
  UpdateAssetTagsInput,
  UpdateCheck,
  UpdateDownloadProgress,
  UpdateTagGroupInput,
  UpdateTagInput,
  WorkspaceChangedEvent,
  WorkspaceSnapshot,
} from "../types";
import { mockApi } from "./mock";

export interface JingxuApi {
  listRecentProjects(): Promise<RecentProject[]>;
  forgetRecentProject(path: string): Promise<void>;
  createWorkspace(parent: string, name: string): Promise<WorkspaceSnapshot>;
  openWorkspace(path: string): Promise<WorkspaceSnapshot>;
  closeWorkspace(): Promise<RecentProject[]>;
  currentSnapshot(): Promise<WorkspaceSnapshot | null>;
  runScan(): Promise<WorkspaceSnapshot>;
  createTagGroup(input: TagGroupInput): Promise<WorkspaceSnapshot>;
  updateTagGroup(input: UpdateTagGroupInput): Promise<WorkspaceSnapshot>;
  deleteTagGroup(id: string): Promise<WorkspaceSnapshot>;
  createTag(input: TagInput): Promise<WorkspaceSnapshot>;
  updateTag(input: UpdateTagInput): Promise<WorkspaceSnapshot>;
  deleteTag(id: string): Promise<WorkspaceSnapshot>;
  updateAssetTags(input: UpdateAssetTagsInput): Promise<WorkspaceSnapshot>;
  setAssetFavorite(id: string, favorite: boolean): Promise<WorkspaceSnapshot>;
  renameAsset(id: string, newFileName: string): Promise<WorkspaceSnapshot>;
  copyAssetsToClipboard(ids: string[]): Promise<number>;
  resolveAssetPaths(ids: string[]): Promise<string[]>;
  openAsset(id: string): Promise<void>;
  revealAsset(id: string): Promise<void>;
  openWorkspaceFolder(): Promise<void>;
  readThumbnail(assetId: string, workspaceId: string): Promise<string | Blob | null>;
  rebuildThumbnail(id: string): Promise<WorkspaceSnapshot>;
  getAiSettings(): Promise<AiSettingsView>;
  saveAiSettings(input: AiSettingsInput): Promise<AiSettingsView>;
  clearAiApiKey(provider: string): Promise<void>;
  testAiConnection(): Promise<AiConnectionTest>;
  analyzeAiAsset(assetId: string): Promise<AiAnalysisResult>;
  setAssetDescription(assetId: string, description: string): Promise<WorkspaceSnapshot>;
  applyAiResults(items: AiApplyItem[]): Promise<WorkspaceSnapshot>;
  getBuiltinModelStatus(): Promise<BuiltinModelStatus>;
  downloadBuiltinModels(): Promise<BuiltinModelStatus>;
  loadBuiltinModels(): Promise<BuiltinModelStatus>;
  unloadBuiltinModels(): Promise<void>;
  subscribeBuiltinModelProgress(handler: (progress: BuiltinModelProgress) => void): Promise<UnlistenFn>;
  checkForUpdates(): Promise<UpdateCheck>;
  downloadUpdate(assetUrl: string, assetName: string, digest: string | null): Promise<string>;
  installUpdateAndRestart(installerPath: string): Promise<void>;
  subscribeUpdateProgress(handler: (progress: UpdateDownloadProgress) => void): Promise<UnlistenFn>;
  openExternalUrl(url: string): Promise<void>;
  startRemoteServer(port: number): Promise<RemoteServerView>;
  stopRemoteServer(): Promise<RemoteServerView>;
  getRemoteServerState(): Promise<RemoteServerView>;
  approveRemoteRequest(id: string, accept: boolean): Promise<RemoteServerView>;
  getRemotePeerSnapshots(): Promise<RemotePeerSnapshotView[]>;
  remoteConnect(host: string, port: number): Promise<string>;
  remotePollRequest(host: string, port: number, requestId: string): Promise<RemotePollResult>;
  remoteFetchSnapshot(host: string, port: number, token: string): Promise<WorkspaceSnapshot>;
  remoteRequestMerge(host: string, port: number, token: string): Promise<string>;
  remotePushSnapshot(host: string, port: number, token: string, requestId: string): Promise<RemoteMergeResult>;
  chooseDirectory(title?: string): Promise<string | null>;
  subscribeScanProgress(handler: (progress: ScanProgress) => void): Promise<UnlistenFn>;
  subscribeWorkspaceChanges(handler: (event: WorkspaceChangedEvent) => void): Promise<UnlistenFn>;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const tauriApi: JingxuApi = {
  listRecentProjects: () => invoke("list_recent_projects"),
  forgetRecentProject: (path) => invoke("forget_recent_project", { path }),
  createWorkspace: (parentDir, name) => invoke("create_workspace", { parentDir, name }),
  openWorkspace: (path) => invoke("open_workspace", { path }),
  closeWorkspace: () => invoke("close_workspace"),
  currentSnapshot: () => invoke("current_snapshot"),
  runScan: () => invoke("run_scan"),
  createTagGroup: (input) => invoke("create_tag_group", { input }),
  updateTagGroup: (input) => invoke("update_tag_group", { input }),
  deleteTagGroup: (id) => invoke("delete_tag_group", { id }),
  createTag: (input) => invoke("create_tag", { input }),
  updateTag: (input) => invoke("update_tag", { input }),
  deleteTag: (id) => invoke("delete_tag", { id }),
  updateAssetTags: (input) => invoke("update_asset_tags", { input }),
  setAssetFavorite: (id, favorite) => invoke("set_asset_favorite", { id, favorite }),
  renameAsset: (id, newFileName) => invoke("rename_asset", { id, newFileName }),
  copyAssetsToClipboard: (ids) => invoke("copy_assets_to_clipboard", { ids }),
  resolveAssetPaths: (ids) => invoke("resolve_asset_paths", { ids }),
  openAsset: (id) => invoke("open_asset", { id }),
  revealAsset: (id) => invoke("reveal_asset", { id }),
  openWorkspaceFolder: () => invoke("open_workspace_folder"),
  readThumbnail: async (assetId, workspaceId) => {
    const response = await invoke<ArrayBuffer | number[]>("read_thumbnail", { assetId, workspaceId });
    const bytes = Array.isArray(response) ? new Uint8Array(response) : response;
    return bytes.byteLength ? new Blob([bytes], { type: "image/jpeg" }) : null;
  },
  rebuildThumbnail: (id) => invoke("rebuild_thumbnail", { id }),
  getAiSettings: () => invoke("get_ai_settings"),
  saveAiSettings: (input) => invoke("save_ai_settings", { input }),
  clearAiApiKey: (provider) => invoke("clear_ai_api_key", { provider }),
  testAiConnection: () => invoke("test_ai_connection"),
  analyzeAiAsset: (assetId) => invoke("analyze_ai_asset", { assetId }),
  setAssetDescription: (assetId, description) =>
    invoke("set_asset_description", { assetId, description }),
  applyAiResults: (items) => invoke("apply_ai_results", { items }),
  getBuiltinModelStatus: () => invoke("get_builtin_model_status"),
  downloadBuiltinModels: () => invoke("download_builtin_models"),
  loadBuiltinModels: () => invoke("load_builtin_models"),
  unloadBuiltinModels: () => invoke("unload_builtin_models"),
  subscribeBuiltinModelProgress: (handler) =>
    listen<BuiltinModelProgress>("builtin-model-progress", (event) => handler(event.payload)),
  checkForUpdates: () => invoke("check_for_updates"),
  downloadUpdate: (assetUrl, assetName, digest) =>
    invoke("download_update", { assetUrl, assetName, digest }),
  installUpdateAndRestart: (installerPath) =>
    invoke("install_update_and_restart", { installerPath }),
  subscribeUpdateProgress: (handler) =>
    listen<UpdateDownloadProgress>("update-download-progress", (event) => handler(event.payload)),
  openExternalUrl: (url) => invoke("open_external_url", { url }),
  startRemoteServer: (port) => invoke("start_remote_server", { port }),
  stopRemoteServer: () => invoke("stop_remote_server"),
  getRemoteServerState: () => invoke("get_remote_server_state"),
  approveRemoteRequest: (id, accept) => invoke("approve_remote_request", { id, accept }),
  getRemotePeerSnapshots: () => invoke("get_remote_peer_snapshots"),
  remoteConnect: (host, port) => invoke("remote_connect", { host, port }),
  remotePollRequest: (host, port, requestId) =>
    invoke("remote_poll_request", { host, port, requestId }),
  remoteFetchSnapshot: (host, port, token) => invoke("remote_fetch_snapshot", { host, port, token }),
  remoteRequestMerge: (host, port, token) => invoke("remote_request_merge", { host, port, token }),
  remotePushSnapshot: (host, port, token, requestId) =>
    invoke("remote_push_snapshot", { host, port, token, requestId }),
  chooseDirectory: async (title = "选择文件夹") => {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: translateUiText(title, document.documentElement.lang === "en-US" ? "en-US" : "zh-CN"),
    });
    return typeof selected === "string" ? selected : null;
  },
  subscribeScanProgress: (handler) =>
    listen<ScanProgress>("scan-progress", (event) => handler(event.payload)),
  subscribeWorkspaceChanges: (handler) =>
    listen<WorkspaceChangedEvent>("workspace-fs-changed", (event) =>
      handler(event.payload),
    ),
};

const mockDirectory = async (title = "选择文件夹"): Promise<string | null> => {
  if (title.includes("已有工作区") || title.includes("重新定位")) {
    return "D:\\素材库\\冰岛环岛 2025";
  }
  return "D:\\素材库";
};

const browserApi: JingxuApi = {
  ...mockApi,
  chooseDirectory: mockDirectory,
  subscribeScanProgress: async () => () => {},
  subscribeWorkspaceChanges: async () => () => {},
  subscribeBuiltinModelProgress: async () => () => {},
  subscribeUpdateProgress: async () => () => {},
};

export const api: JingxuApi = isTauriRuntime() ? tauriApi : browserApi;
