import {
  MAX_SAFETENSORS_HEADER_BYTES,
  type BillingStatus,
  type PickDirectoryOptions,
  type PickFileOptions,
  type SafetensorsHeaderResult,
  type SelectBackendRootResult,
  type SidecarStatus,
  type WardrobeDesktopApi,
} from "../../../electron/types";

export type { SafetensorsHeaderResult, SelectBackendRootResult };

export type RuntimeMode = "desktop" | "web";

export interface PlatformCapabilities {
  windowControls: boolean;
  nativeFileDialogs: boolean;
  revealInFolder: boolean;
  trayBillingSync: boolean;
  sidecarManaged: boolean;
}

export interface PlatformBridge {
  readonly mode: RuntimeMode;
  readonly isDesktop: boolean;
  readonly capabilities: PlatformCapabilities;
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
  copyText: (text: string) => Promise<boolean>;
}

const SAFETENSORS_LEN_PREFIX_BYTES = 8;

async function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error("无法将文件切片读取为二进制缓冲区"));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("文件读取失败"));
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * 分块将 Uint8Array 转为 Base64，避免大头信息触发调用栈溢出
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * 浏览器端 .safetensors 文件头只读切片解析：
 * - 先仅切片前 8 字节解析小端 uint64 头长并校验（严格 <= 64MB）
 * - 再仅切片 [0, 8 + headerLen) 转 Base64，绝不读取完整权重体
 */
export async function readSafetensorsHeaderFromBlob(
  file: Blob & { name?: string },
  filenameOverride?: string,
): Promise<SafetensorsHeaderResult> {
  const filename = (filenameOverride || file.name || "model.safetensors").trim();
  if (!filename.toLowerCase().endsWith(".safetensors")) {
    throw new Error("仅支持只读解析 .safetensors 文件头");
  }
  if (file.size < SAFETENSORS_LEN_PREFIX_BYTES) {
    throw new Error("文件过小，不是有效的 .safetensors 文件");
  }

  const lenBuf = await blobToArrayBuffer(
    file.slice(0, SAFETENSORS_LEN_PREFIX_BYTES),
  );
  if (lenBuf.byteLength < SAFETENSORS_LEN_PREFIX_BYTES) {
    throw new Error("无法读取 .safetensors 文件头长度");
  }

  const view = new DataView(lenBuf);
  const headerLenBig = view.getBigUint64(0, true);
  if (headerLenBig <= 0n) {
    throw new Error("无效的 .safetensors 文件头长度（长度必须大于 0）");
  }
  if (headerLenBig > BigInt(MAX_SAFETENSORS_HEADER_BYTES)) {
    throw new Error("文件头长度超过 64MB 安全上限，已拒绝读取");
  }
  if (BigInt(SAFETENSORS_LEN_PREFIX_BYTES) + headerLenBig > BigInt(file.size)) {
    throw new Error("文件头数据不完整，超出实际文件大小");
  }

  const headerLen = Number(headerLenBig);
  const combinedBuf = await blobToArrayBuffer(
    file.slice(0, SAFETENSORS_LEN_PREFIX_BYTES + headerLen),
  );
  const bytes = new Uint8Array(combinedBuf);
  if (bytes.byteLength < SAFETENSORS_LEN_PREFIX_BYTES + headerLen) {
    throw new Error("读取 .safetensors 文件头不完整");
  }

  const headerText = new TextDecoder("utf-8", { fatal: true }).decode(
    bytes.subarray(SAFETENSORS_LEN_PREFIX_BYTES),
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(headerText);
  } catch {
    throw new Error("文件头不是有效的 UTF-8 JSON 对象");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("文件头 JSON 根节点必须是对象");
  }

  return {
    filename,
    header_b64: bytesToBase64(bytes),
  };
}

function pickSafetensorsFilesInBrowser(multiple = true): Promise<File[]> {
  if (typeof document === "undefined") {
    return Promise.resolve([]);
  }
  return new Promise<File[]>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".safetensors";
    input.multiple = multiple !== false;
    input.style.position = "fixed";
    input.style.left = "-9999px";
    input.style.opacity = "0";

    let settled = false;
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("focus", handleWindowFocus);
      input.remove();
      resolve(files);
    };

    const handleWindowFocus = () => {
      // 浏览器取消文件框时若不触发 cancel 事件，延迟兜底回收
      setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) {
          finish([]);
        }
      }, 300);
    };

    input.addEventListener("change", () => {
      finish(Array.from(input.files ?? []));
    });
    input.addEventListener("cancel", () => {
      finish([]);
    });

    document.body.appendChild(input);
    window.addEventListener("focus", handleWindowFocus, { once: true });
    input.click();
  });
}

const WEB_READY_SIDECAR: SidecarStatus = {
  state: "ready",
  apiBaseUrl: "",
  port: null,
  pid: null,
  pythonExe: null,
  errorMessage: null,
  logs: [],
  startedAt: null,
};

function isHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

async function copyTextFallback(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 尝试回退 textarea 复制
  }
  if (typeof document === "undefined") {
    return false;
  }
  const ta = document.createElement("textarea");
  try {
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    return ok;
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

/**
 * 构建 Desktop / Web 双模统一平台适配层：
 * - Desktop 模式转发至 window.wardrobeDesktop 白名单 IPC
 * - Web 浏览器模式自动采用同源请求（apiBaseUrl = ""），原生能力优雅降级零报错
 */
export function createPlatformBridge(
  desktopApi?: WardrobeDesktopApi | null,
): PlatformBridge {
  const api =
    desktopApi !== undefined
      ? desktopApi
      : typeof window !== "undefined"
        ? window.wardrobeDesktop ?? null
        : null;

  const isDesktop = Boolean(api && api.isDesktop === true);

  if (isDesktop && api) {
    return {
      mode: "desktop",
      isDesktop: true,
      capabilities: {
        windowControls: true,
        nativeFileDialogs: true,
        revealInFolder: true,
        trayBillingSync: true,
        sidecarManaged: true,
      },
      getApiBaseUrl: async () => {
        try {
          const url = await api.getApiBaseUrl();
          return typeof url === "string" ? url.replace(/\/+$/, "") : "";
        } catch {
          return "";
        }
      },
      getSidecarStatus: () => api.getSidecarStatus(),
      restartSidecar: () => api.restartSidecar(),
      selectBackendRoot: () => api.selectBackendRoot(),
      minimize: () => api.minimize(),
      toggleMaximize: () => api.toggleMaximize(),
      close: () => api.close(),
      isMaximized: () => api.isMaximized(),
      onMaximizeChange: (cb) => api.onMaximizeChange(cb),
      pickFile: (options) => api.pickFile(options),
      pickDirectory: (options) => api.pickDirectory(options),
      pickAndReadSafetensorsHeaders: (multiple = true) =>
        api.pickAndReadSafetensorsHeaders(multiple),
      readSafetensorsHeader: (filePath) => api.readSafetensorsHeader(filePath),
      showItemInFolder: (targetPath) => api.showItemInFolder(targetPath),
      openExternal: async (url) => {
        if (!isHttpUrl(url)) return false;
        return api.openExternal(url.trim());
      },
      updateBillingStatus: (status) => api.updateBillingStatus(status),
      copyText: copyTextFallback,
    };
  }

  return {
    mode: "web",
    isDesktop: false,
    capabilities: {
      windowControls: false,
      nativeFileDialogs: false,
      revealInFolder: false,
      trayBillingSync: false,
      sidecarManaged: false,
    },
    getApiBaseUrl: async () => "",
    getSidecarStatus: async () => ({ ...WEB_READY_SIDECAR }),
    restartSidecar: async () => ({ ...WEB_READY_SIDECAR }),
    selectBackendRoot: async () => ({
      canceled: true,
      backendRoot: null,
      errorMessage: null,
      status: { ...WEB_READY_SIDECAR },
    }),
    minimize: async () => {},
    toggleMaximize: async () => false,
    close: async () => {},
    isMaximized: async () => false,
    onMaximizeChange: () => () => {},
    pickFile: async () => [],
    pickDirectory: async () => null,
    pickAndReadSafetensorsHeaders: async (multiple = true) => {
      const files = await pickSafetensorsFilesInBrowser(multiple);
      const results: SafetensorsHeaderResult[] = [];
      for (const file of files) {
        results.push(await readSafetensorsHeaderFromBlob(file));
      }
      return results;
    },
    readSafetensorsHeader: async () => {
      throw new Error(
        "Web 浏览器模式不支持按本机路径读取文件，请通过文件选择器导入 .safetensors",
      );
    },
    showItemInFolder: async () => false,
    openExternal: async (url) => {
      if (!isHttpUrl(url)) return false;
      if (typeof window !== "undefined" && typeof window.open === "function") {
        window.open(url.trim(), "_blank", "noopener,noreferrer");
        return true;
      }
      return false;
    },
    updateBillingStatus: async () => {},
    copyText: copyTextFallback,
  };
}

let cachedBridge: PlatformBridge | null = null;

export function getPlatformBridge(): PlatformBridge {
  if (!cachedBridge) {
    cachedBridge = createPlatformBridge();
  }
  return cachedBridge;
}

export function resetPlatformBridgeForTest(): void {
  cachedBridge = null;
}
