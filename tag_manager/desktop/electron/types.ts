/**
 * Electron 主进程、Preload 与渲染进程共享的类型定义
 */

export type SidecarState = "starting" | "ready" | "error" | "stopped";

export interface SidecarLogEntry {
  timestamp: string;
  stream: "stdout" | "stderr" | "system";
  message: string;
}

export interface SidecarStatus {
  state: SidecarState;
  apiBaseUrl: string;
  port: number | null;
  pid: number | null;
  pythonExe: string | null;
  backendRoot?: string | null;
  errorMessage: string | null;
  logs: SidecarLogEntry[];
  startedAt: string | null;
}

export interface SelectBackendRootResult {
  canceled: boolean;
  backendRoot: string | null;
  errorMessage?: string | null;
  status: SidecarStatus;
}

export interface BillingStatus {
  activeContainers: number;
  summary: string;
}

export interface FileDialogFilter {
  name: string;
  extensions: string[];
}

export interface PickFileOptions {
  title?: string;
  defaultPath?: string;
  filters?: FileDialogFilter[];
  multiSelections?: boolean;
}

export interface PickDirectoryOptions {
  title?: string;
  defaultPath?: string;
}

/** Safetensors 文件头允许的最大字节数（64 MiB） */
export const MAX_SAFETENSORS_HEADER_BYTES = 64 * 1024 * 1024;

export interface SafetensorsHeaderResult {
  filename: string;
  header_b64: string;
}

export interface WardrobeDesktopApi {
  readonly isDesktop: true;
  getApiBaseUrl: () => Promise<string>;
  getSidecarStatus: () => Promise<SidecarStatus>;
  restartSidecar: () => Promise<SidecarStatus>;
  selectBackendRoot: () => Promise<SelectBackendRootResult>;
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<boolean>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onMaximizeChange: (callback: (maximized: boolean) => void) => () => void;
  pickFile: (options?: PickFileOptions) => Promise<string[]>;
  pickDirectory: (options?: PickDirectoryOptions) => Promise<string | null>;
  pickAndReadSafetensorsHeaders: (
    multiple?: boolean,
  ) => Promise<SafetensorsHeaderResult[]>;
  readSafetensorsHeader: (filePath: string) => Promise<SafetensorsHeaderResult>;
  showItemInFolder: (targetPath: string) => Promise<boolean>;
  openExternal: (url: string) => Promise<boolean>;
  updateBillingStatus: (status: BillingStatus) => Promise<void>;
}

export const IPC_CHANNELS = {
  GET_API_BASE_URL: "wardrobe:get-api-base-url",
  GET_SIDECAR_STATUS: "wardrobe:get-sidecar-status",
  RESTART_SIDECAR: "wardrobe:restart-sidecar",
  SELECT_BACKEND_ROOT: "wardrobe:select-backend-root",
  WINDOW_MINIMIZE: "wardrobe:window-minimize",
  WINDOW_TOGGLE_MAXIMIZE: "wardrobe:window-toggle-maximize",
  WINDOW_CLOSE: "wardrobe:window-close",
  WINDOW_IS_MAXIMIZED: "wardrobe:window-is-maximized",
  WINDOW_MAXIMIZE_CHANGED: "wardrobe:window-maximize-changed",
  DIALOG_PICK_FILE: "wardrobe:dialog-pick-file",
  DIALOG_PICK_DIRECTORY: "wardrobe:dialog-pick-directory",
  SAFETENSORS_PICK_AND_READ_HEADERS:
    "wardrobe:safetensors-pick-and-read-headers",
  SAFETENSORS_READ_HEADER: "wardrobe:safetensors-read-header",
  SHELL_SHOW_ITEM_IN_FOLDER: "wardrobe:shell-show-item-in-folder",
  SHELL_OPEN_EXTERNAL: "wardrobe:shell-open-external",
  TRAY_UPDATE_BILLING: "wardrobe:tray-update-billing",
} as const;
