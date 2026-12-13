import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, shell } from "electron";
import { isAllowedExternalUrl, registerIpcHandlers } from "./ipc";
import {
  PythonSidecar,
  resolveBackendRoot,
  resolveRendererEntryPath,
} from "./pythonSidecar";
import { installStdioGuards } from "./stdio";
import { resolveIconPath } from "./icons";
import { TrayController } from "./tray";
import { IPC_CHANNELS } from "./types";

const diagnostics = installStdioGuards();

const WINDOW_BG_COLOR = "#0C0B10";

// 单实例锁：避免重复拉起多个后端与窗口
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let isClosingConfirmed = false;
let quitPromise: Promise<void> | null = null;

function resolveCurrentBackendRoot() {
  return resolveBackendRoot({
    env: process.env,
    userDataDir: app.getPath("userData"),
    execPath: process.execPath,
    cwd: process.cwd(),
    appPath: app.getAppPath(),
    dirname: __dirname,
  });
}

function getRendererEntryPath(): string {
  return resolveRendererEntryPath({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    dirname: __dirname,
    backendRoot: sidecar.getPackageDir() ?? resolveCurrentBackendRoot().backendRoot,
  });
}

const sidecar = new PythonSidecar({
  resolvePackageDir: resolveCurrentBackendRoot,
});

const trayController = new TrayController({
  getWindow: () => mainWindow,
  onRequestQuit: () => {
    void requestAppQuit();
  },
});

function requestAppQuit(): Promise<void> {
  // 连续点击关闭或托盘退出只允许存在一个二次确认对话框。
  if (!quitPromise) {
    quitPromise = confirmAndQuit().finally(() => { quitPromise = null; });
  }
  return quitPromise;
}

async function confirmAndQuit(): Promise<void> {
  if (isQuitting) return;
  const confirmed = await trayController.confirmCloseWithBilling(mainWindow);
  if (!confirmed) {
    trayController.showWindow();
    return;
  }
  isQuitting = true;
  isClosingConfirmed = true;
  await sidecar.stop();
  trayController.destroy();
  app.quit();
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    frame: false,
    show: false,
    title: "夜之主衣柜",
    icon: resolveIconPath("icon.ico"),
    backgroundColor: WINDOW_BG_COLOR,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) {
      win.show();
    }
  });

  win.on("maximize", () => {
    win.webContents.send(IPC_CHANNELS.WINDOW_MAXIMIZE_CHANGED, true);
  });

  win.on("unmaximize", () => {
    win.webContents.send(IPC_CHANNELS.WINDOW_MAXIMIZE_CHANGED, false);
  });

  const devUrl = process.env.WARDROBE_DEV_URL?.trim();
  const useDevUrl = Boolean(devUrl && isAllowedExternalUrl(devUrl));
  const allowedDevOrigin = useDevUrl ? new URL(devUrl!).origin : null;
  const entryPath = useDevUrl ? null : path.resolve(getRendererEntryPath());

  // 禁止无边框主窗顶层导航跳离本地入口 HTML（外部合法链接转系统浏览器，非法或错误页直接拦截）
  win.webContents.on("will-navigate", (event, targetUrl) => {
    let allowed = false;
    try {
      const parsed = new URL(targetUrl);
      if (allowedDevOrigin) {
        allowed = parsed.origin === allowedDevOrigin;
      } else if (entryPath && parsed.protocol === "file:") {
        parsed.search = "";
        parsed.hash = "";
        const targetFile = path.resolve(fileURLToPath(parsed));
        allowed =
          process.platform === "win32"
            ? targetFile.toLowerCase() === entryPath.toLowerCase()
            : targetFile === entryPath;
      }
    } catch {
      allowed = false;
    }

    if (allowed) {
      return;
    }

    event.preventDefault();
    if (isAllowedExternalUrl(targetUrl)) {
      void shell.openExternal(targetUrl);
    }
  });

  // 禁止窗口内意外弹出不安全的外链新窗，仅放行 http/https 至系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  win.on("close", (event) => {
    if (isClosingConfirmed || isQuitting) {
      return;
    }
    if (trayController.getBillingStatus().activeContainers > 0) {
      event.preventDefault();
      void requestAppQuit();
    } else {
      isQuitting = true;
    }
  });

  win.on("closed", () => {
    mainWindow = null;
  });

  if (useDevUrl && devUrl) {
    void win.loadURL(devUrl);
  } else if (entryPath) {
    void win.loadFile(entryPath);
  }

  return win;
}

if (hasSingleInstanceLock) {
  app.on("second-instance", () => {
    trayController.showWindow();
  });

  void app.whenReady().then(() => {
    registerIpcHandlers({
      getWindow: () => mainWindow,
      sidecar,
      trayController,
      getUserDataDir: () => app.getPath("userData"),
    });
    trayController.init();
    mainWindow = createMainWindow();
    // 异步拉起 Python 后端，渲染进程实时轮询启动状态与诊断日志
    void sidecar.start();
  }).catch((error: unknown) => {
    diagnostics.error(`桌面应用初始化失败：${error instanceof Error ? error.message : String(error)}`);
    sidecar.stopSync();
    trayController.destroy();
    app.exit(1);
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    } else {
      trayController.showWindow();
    }
  });

  app.on("before-quit", (event) => {
    if (isClosingConfirmed) {
      return;
    }
    if (trayController.getBillingStatus().activeContainers > 0) {
      event.preventDefault();
      void requestAppQuit();
      return;
    }
    isQuitting = true;
    isClosingConfirmed = true;
  });

  app.on("will-quit", () => {
    sidecar.stopSync();
    trayController.destroy();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      sidecar.stopSync();
      trayController.destroy();
      app.quit();
    }
  });

  const handleProcessSignal = () => {
    sidecar.stopSync();
    trayController.destroy();
    app.exit(0);
  };

  process.on("SIGINT", handleProcessSignal);
  process.on("SIGTERM", handleProcessSignal);
  process.on("exit", () => {
    sidecar.stopSync();
  });
}
