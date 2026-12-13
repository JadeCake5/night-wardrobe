import fs from "node:fs";
import path from "node:path";
import {
  dialog,
  ipcMain,
  shell,
  type BrowserWindow,
  type OpenDialogOptions,
} from "electron";
import {
  resolveValidBackendRootCandidate,
  saveBackendRoot,
  type PythonSidecar,
} from "./pythonSidecar";
import type { TrayController } from "./tray";
import {
  IPC_CHANNELS,
  MAX_SAFETENSORS_HEADER_BYTES,
  type BillingStatus,
  type PickDirectoryOptions,
  type PickFileOptions,
  type SafetensorsHeaderResult,
  type SelectBackendRootResult,
} from "./types";

const SAFETENSORS_LEN_PREFIX_BYTES = 8;

async function readExactBytes(
  handle: fs.promises.FileHandle,
  target: Buffer,
  offsetInBuffer: number,
  length: number,
  filePosition: number,
): Promise<number> {
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await handle.read(
      target,
      offsetInBuffer + totalRead,
      length - totalRead,
      filePosition + totalRead,
    );
    if (bytesRead <= 0) {
      break;
    }
    totalRead += bytesRead;
  }
  return totalRead;
}

/**
 * 只读解析本机 .safetensors 文件头：
 * - 严格校验文件后缀为 .safetensors
 * - 仅打开读取前 8 字节小端 uint64 校验 header 长度（严格 <= 64MB）
 * - 仅读取 [8 字节长度前缀 + header JSON 片段]，绝不读取完整权重数据
 */
export async function readSafetensorsHeaderFromFile(
  rawFilePath: unknown,
): Promise<SafetensorsHeaderResult> {
  if (typeof rawFilePath !== "string" || !rawFilePath.trim()) {
    throw new Error("文件路径不能为空");
  }
  const resolved = path.resolve(rawFilePath.trim());
  if (!resolved.toLowerCase().endsWith(".safetensors")) {
    throw new Error("仅支持只读解析 .safetensors 文件头");
  }

  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(resolved, "r");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`无法打开文件 ${path.basename(resolved)}：${detail}`);
  }

  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new Error("目标路径不是普通文件");
    }
    if (stat.size < SAFETENSORS_LEN_PREFIX_BYTES) {
      throw new Error("文件过小，不是有效的 .safetensors 文件");
    }

    const lenBuf = Buffer.alloc(SAFETENSORS_LEN_PREFIX_BYTES);
    const lenBytesRead = await readExactBytes(
      handle,
      lenBuf,
      0,
      SAFETENSORS_LEN_PREFIX_BYTES,
      0,
    );
    if (lenBytesRead < SAFETENSORS_LEN_PREFIX_BYTES) {
      throw new Error("无法读取 .safetensors 文件头长度");
    }

    const headerLenBig = lenBuf.readBigUInt64LE(0);
    if (headerLenBig <= 0n) {
      throw new Error("无效的 .safetensors 文件头长度（长度必须大于 0）");
    }
    if (headerLenBig > BigInt(MAX_SAFETENSORS_HEADER_BYTES)) {
      throw new Error("文件头长度超过 64MB 安全上限，已拒绝读取");
    }
    if (BigInt(SAFETENSORS_LEN_PREFIX_BYTES) + headerLenBig > BigInt(stat.size)) {
      throw new Error("文件头数据不完整，超出实际文件大小");
    }

    const headerLen = Number(headerLenBig);
    const combined = Buffer.allocUnsafe(SAFETENSORS_LEN_PREFIX_BYTES + headerLen);
    lenBuf.copy(combined, 0);

    const headerBytesRead = await readExactBytes(
      handle,
      combined,
      SAFETENSORS_LEN_PREFIX_BYTES,
      headerLen,
      SAFETENSORS_LEN_PREFIX_BYTES,
    );
    if (headerBytesRead < headerLen) {
      throw new Error("读取 .safetensors 文件头不完整");
    }

    let parsed: unknown;
    try {
      const headerText = new TextDecoder("utf-8", { fatal: true }).decode(
        combined.subarray(SAFETENSORS_LEN_PREFIX_BYTES),
      );
      parsed = JSON.parse(headerText);
    } catch {
      throw new Error("文件头不是有效的 UTF-8 JSON 对象");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("文件头 JSON 根节点必须是对象");
    }

    return {
      filename: path.basename(resolved),
      header_b64: combined.toString("base64"),
    };
  } finally {
    await handle.close();
  }
}

/**
 * 严格白名单校验外部链接，仅允许 http: 与 https: 协议
 */
export function isAllowedExternalUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function sanitizeBillingStatus(input: unknown): BillingStatus {
  if (!input || typeof input !== "object") {
    return { activeContainers: 0, summary: "" };
  }
  const obj = input as Record<string, unknown>;
  const rawCount = Number(obj.activeContainers);
  const activeContainers =
    Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 0;
  const rawSummary = typeof obj.summary === "string" ? obj.summary.trim() : "";
  return {
    activeContainers,
    summary: rawSummary.slice(0, 200),
  };
}

export interface RegisterIpcContext {
  getWindow: () => BrowserWindow | null;
  sidecar: PythonSidecar;
  trayController: TrayController;
  getUserDataDir?: () => string;
}

export interface SelectBackendRootDeps {
  getWindow: () => BrowserWindow | null;
  sidecar: Pick<PythonSidecar, "getPackageDir" | "getStatus" | "setPackageDir" | "restart">;
  getUserDataDir: () => string;
  showOpenDialog?: (
    options: OpenDialogOptions,
  ) => Promise<{ canceled: boolean; filePaths: string[] }>;
  isFileSync?: (target: string) => boolean;
  saveRoot?: (userDataDir: string, backendRoot: string) => string;
}

/**
 * 弹出原生目录选择框让用户选定 tag_manager 源码目录，校验 app.py 与 run.py 后
 * 持久化到 userData/wardrobe-root.json 并立即重启 Python Sidecar。
 */
export async function selectAndSaveBackendRoot(
  deps: SelectBackendRootDeps,
): Promise<SelectBackendRootResult> {
  const win = deps.getWindow();
  const dialogOpts: OpenDialogOptions = {
    title: "选择夜之主衣柜后端项目目录（tag_manager）",
    defaultPath: deps.sidecar.getPackageDir() || undefined,
    properties: ["openDirectory"],
  };
  const openDialog =
    deps.showOpenDialog ??
    ((opts: OpenDialogOptions) =>
      win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts));

  const picked = await openDialog(dialogOpts);
  if (picked.canceled || picked.filePaths.length === 0 || !picked.filePaths[0]) {
    return {
      canceled: true,
      backendRoot: deps.sidecar.getPackageDir(),
      errorMessage: null,
      status: deps.sidecar.getStatus(),
    };
  }

  const resolvedRoot = resolveValidBackendRootCandidate(
    picked.filePaths[0],
    deps.isFileSync,
  );
  if (!resolvedRoot) {
    return {
      canceled: false,
      backendRoot: null,
      errorMessage:
        "所选目录不是有效的夜之主衣柜后端目录（需包含 app.py 与 run.py），请重新选择 tag_manager 目录。",
      status: deps.sidecar.getStatus(),
    };
  }

  const userDataDir = deps.getUserDataDir();
  const persist = deps.saveRoot ?? saveBackendRoot;
  const savedRoot = persist(userDataDir, resolvedRoot);
  deps.sidecar.setPackageDir(savedRoot);
  const status = await deps.sidecar.restart();
  return {
    canceled: false,
    backendRoot: savedRoot,
    errorMessage: null,
    status,
  };
}

/**
 * 注册 Electron 白名单 IPC 处理器
 */
export function registerIpcHandlers(ctx: RegisterIpcContext): void {
  ipcMain.handle(IPC_CHANNELS.GET_API_BASE_URL, () => {
    return ctx.sidecar.getApiBaseUrl();
  });

  ipcMain.handle(IPC_CHANNELS.GET_SIDECAR_STATUS, () => {
    return ctx.sidecar.getStatus();
  });

  ipcMain.handle(IPC_CHANNELS.RESTART_SIDECAR, async () => {
    return ctx.sidecar.restart();
  });

  ipcMain.handle(IPC_CHANNELS.SELECT_BACKEND_ROOT, async () => {
    return selectAndSaveBackendRoot({
      getWindow: ctx.getWindow,
      sidecar: ctx.sidecar,
      getUserDataDir: ctx.getUserDataDir ?? (() => process.cwd()),
    });
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_MINIMIZE, () => {
    const win = ctx.getWindow();
    if (win && !win.isDestroyed()) {
      win.minimize();
    }
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE, () => {
    const win = ctx.getWindow();
    if (!win || win.isDestroyed()) return false;
    if (win.isMaximized()) {
      win.unmaximize();
      return false;
    }
    win.maximize();
    return true;
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_CLOSE, () => {
    const win = ctx.getWindow();
    if (win && !win.isDestroyed()) {
      win.close();
    }
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_IS_MAXIMIZED, () => {
    const win = ctx.getWindow();
    if (!win || win.isDestroyed()) return false;
    return win.isMaximized();
  });

  ipcMain.handle(
    IPC_CHANNELS.DIALOG_PICK_FILE,
    async (_event, options?: PickFileOptions): Promise<string[]> => {
      const win = ctx.getWindow();
      const properties: OpenDialogOptions["properties"] = options?.multiSelections
        ? ["openFile", "multiSelections"]
        : ["openFile"];
      const dialogOpts: OpenDialogOptions = {
        title: options?.title || "选择文件",
        defaultPath: options?.defaultPath,
        filters: options?.filters,
        properties,
      };
      const result = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
      return result.canceled ? [] : result.filePaths;
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.DIALOG_PICK_DIRECTORY,
    async (_event, options?: PickDirectoryOptions): Promise<string | null> => {
      const win = ctx.getWindow();
      const dialogOpts: OpenDialogOptions = {
        title: options?.title || "选择文件夹",
        defaultPath: options?.defaultPath,
        properties: ["openDirectory", "createDirectory"],
      };
      const result = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      return result.filePaths[0] ?? null;
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.SAFETENSORS_PICK_AND_READ_HEADERS,
    async (_event, multiple = true): Promise<SafetensorsHeaderResult[]> => {
      const win = ctx.getWindow();
      const properties: OpenDialogOptions["properties"] =
        multiple === false ? ["openFile"] : ["openFile", "multiSelections"];
      const dialogOpts: OpenDialogOptions = {
        title: "选择 LoRA .safetensors 文件（仅只读解析文件头）",
        filters: [{ name: "Safetensors 权重文件", extensions: ["safetensors"] }],
        properties,
      };
      const result = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
      if (result.canceled || result.filePaths.length === 0) {
        return [];
      }
      const headers: SafetensorsHeaderResult[] = [];
      for (const filePath of result.filePaths) {
        headers.push(await readSafetensorsHeaderFromFile(filePath));
      }
      return headers;
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.SAFETENSORS_READ_HEADER,
    async (_event, filePath: unknown): Promise<SafetensorsHeaderResult> => {
      return readSafetensorsHeaderFromFile(filePath);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.SHELL_SHOW_ITEM_IN_FOLDER,
    (_event, targetPath: unknown): boolean => {
      if (typeof targetPath !== "string" || !targetPath.trim()) {
        return false;
      }
      const resolved = path.resolve(targetPath.trim());
      if (!fs.existsSync(resolved)) {
        return false;
      }
      shell.showItemInFolder(resolved);
      return true;
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.SHELL_OPEN_EXTERNAL,
    async (_event, rawUrl: unknown): Promise<boolean> => {
      if (typeof rawUrl !== "string" || !isAllowedExternalUrl(rawUrl)) {
        return false;
      }
      await shell.openExternal(rawUrl.trim());
      return true;
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.TRAY_UPDATE_BILLING,
    (_event, status: unknown): void => {
      ctx.trayController.updateBillingStatus(sanitizeBillingStatus(status));
    },
  );
}
