import { contextBridge, ipcRenderer } from "electron";
import {
  IPC_CHANNELS,
  type BillingStatus,
  type PickDirectoryOptions,
  type PickFileOptions,
  type SafetensorsHeaderResult,
  type SelectBackendRootResult,
  type SidecarStatus,
  type WardrobeDesktopApi,
} from "./types";

const desktopApi: WardrobeDesktopApi = {
  isDesktop: true,
  getApiBaseUrl: () => ipcRenderer.invoke(IPC_CHANNELS.GET_API_BASE_URL) as Promise<string>,
  getSidecarStatus: () =>
    ipcRenderer.invoke(IPC_CHANNELS.GET_SIDECAR_STATUS) as Promise<SidecarStatus>,
  restartSidecar: () =>
    ipcRenderer.invoke(IPC_CHANNELS.RESTART_SIDECAR) as Promise<SidecarStatus>,
  selectBackendRoot: () =>
    ipcRenderer.invoke(IPC_CHANNELS.SELECT_BACKEND_ROOT) as Promise<SelectBackendRootResult>,
  minimize: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MINIMIZE) as Promise<void>,
  toggleMaximize: () =>
    ipcRenderer.invoke(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE) as Promise<boolean>,
  close: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CLOSE) as Promise<void>,
  isMaximized: () =>
    ipcRenderer.invoke(IPC_CHANNELS.WINDOW_IS_MAXIMIZED) as Promise<boolean>,
  onMaximizeChange: (callback: (maximized: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) => {
      callback(Boolean(maximized));
    };
    ipcRenderer.on(IPC_CHANNELS.WINDOW_MAXIMIZE_CHANGED, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.WINDOW_MAXIMIZE_CHANGED, listener);
    };
  },
  pickFile: (options?: PickFileOptions) =>
    ipcRenderer.invoke(IPC_CHANNELS.DIALOG_PICK_FILE, options) as Promise<string[]>,
  pickDirectory: (options?: PickDirectoryOptions) =>
    ipcRenderer.invoke(IPC_CHANNELS.DIALOG_PICK_DIRECTORY, options) as Promise<string | null>,
  pickAndReadSafetensorsHeaders: (multiple?: boolean) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.SAFETENSORS_PICK_AND_READ_HEADERS,
      multiple,
    ) as Promise<SafetensorsHeaderResult[]>,
  readSafetensorsHeader: (filePath: string) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.SAFETENSORS_READ_HEADER,
      filePath,
    ) as Promise<SafetensorsHeaderResult>,
  showItemInFolder: (targetPath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_SHOW_ITEM_IN_FOLDER, targetPath) as Promise<boolean>,
  openExternal: (url: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, url) as Promise<boolean>,
  updateBillingStatus: (status: BillingStatus) =>
    ipcRenderer.invoke(IPC_CHANNELS.TRAY_UPDATE_BILLING, status) as Promise<void>,
};

contextBridge.exposeInMainWorld("wardrobeDesktop", desktopApi);
