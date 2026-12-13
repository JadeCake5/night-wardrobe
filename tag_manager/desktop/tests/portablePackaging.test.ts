// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: { handle: vi.fn() },
  shell: { showItemInFolder: vi.fn(), openExternal: vi.fn() },
}));

import { selectAndSaveBackendRoot } from "../electron/ipc";
import {
  PythonSidecar,
  WARDROBE_ROOT_CONFIG_FILE,
  readSavedBackendRoot,
  resolveBackendRoot,
  resolveRendererEntryPath,
  saveBackendRoot,
} from "../electron/pythonSidecar";
import type { SidecarStatus } from "../electron/types";

function makeFilesChecker(validRoots: string[]) {
  const validFiles = new Set<string>();
  for (const root of validRoots) {
    const resolved = path.resolve(root);
    validFiles.add(path.join(resolved, "app.py").toLowerCase());
    validFiles.add(path.join(resolved, "run.py").toLowerCase());
  }
  return (target: string) => validFiles.has(path.resolve(target).toLowerCase());
}

describe("Portable 便携版路径探测、渲染入口与 selectBackendRoot 引导逻辑", () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("严格按 WARDROBE_ROOT -> userData/wardrobe-root.json -> PORTABLE_EXECUTABLE_DIR -> execPath -> cwd/appPath 优先级探测后端目录", () => {
    const envRoot = path.resolve("C:/roots/env_root");
    const savedRoot = path.resolve("C:/roots/saved_root");
    const portableSubRoot = path.resolve("D:/portable_drop/tag_manager");
    const portableParentRoot = path.resolve("D:/workspace/tag_manager");
    const execRoot = path.resolve("E:/app_dir/tag_manager");
    const cwdRoot = path.resolve("F:/dev/tag_manager");
    const appPathRoot = path.resolve("G:/repo/tag_manager");

    const userDataDir = path.resolve("C:/Users/demo/AppData/Roaming/wardrobe");
    const savedConfigPath = path.join(userDataDir, WARDROBE_ROOT_CONFIG_FILE);

    const readFileSync = (target: string) => {
      if (path.resolve(target).toLowerCase() === savedConfigPath.toLowerCase()) {
        return JSON.stringify({ backendRoot: savedRoot });
      }
      throw new Error("ENOENT");
    };

    // 1. WARDROBE_ROOT 优先级最高
    const r1 = resolveBackendRoot({
      env: {
        WARDROBE_ROOT: envRoot,
        PORTABLE_EXECUTABLE_DIR: "D:/portable_drop",
      },
      userDataDir,
      execPath: "E:/app_dir/night.exe",
      cwd: "F:/dev/tag_manager/desktop",
      appPath: "C:/Temp/nsis-unpacked/resources/app.asar",
      isFileSync: makeFilesChecker([envRoot, savedRoot, portableSubRoot, execRoot, cwdRoot]),
      readFileSync,
    });
    expect(r1.backendRoot).toBe(envRoot);
    expect(r1.source).toBe("env");

    // 2. 未设置 WARDROBE_ROOT 时命中 userData/wardrobe-root.json
    const r2 = resolveBackendRoot({
      env: { PORTABLE_EXECUTABLE_DIR: "D:/portable_drop" },
      userDataDir,
      execPath: "E:/app_dir/night.exe",
      cwd: "C:/Temp/empty",
      appPath: "C:/Temp/nsis-unpacked/resources/app.asar",
      isFileSync: makeFilesChecker([savedRoot, portableSubRoot, execRoot]),
      readFileSync,
    });
    expect(r2.backendRoot).toBe(savedRoot);
    expect(r2.source).toBe("saved");

    // 3a. userData 未保存时命中 PORTABLE_EXECUTABLE_DIR/tag_manager
    const r3a = resolveBackendRoot({
      env: { PORTABLE_EXECUTABLE_DIR: "D:/portable_drop" },
      userDataDir: "",
      execPath: "C:/Temp/portable-tmp/night.exe",
      cwd: "C:/Temp/portable-tmp",
      appPath: "C:/Temp/portable-tmp/resources/app.asar",
      isFileSync: makeFilesChecker([portableSubRoot]),
    });
    expect(r3a.backendRoot).toBe(portableSubRoot);
    expect(r3a.source).toBe("portable_dir");

    // 3b. PORTABLE_EXECUTABLE_DIR 的父目录/tag_manager 也能命中
    const r3b = resolveBackendRoot({
      env: { PORTABLE_EXECUTABLE_DIR: "D:/workspace/bin" },
      userDataDir: "",
      execPath: "C:/Temp/portable-tmp/night.exe",
      cwd: "C:/Temp/portable-tmp",
      appPath: "C:/Temp/portable-tmp/resources/app.asar",
      isFileSync: makeFilesChecker([portableParentRoot]),
    });
    expect(r3b.backendRoot).toBe(portableParentRoot);
    expect(r3b.source).toBe("portable_dir");

    // 4. 无 PORTABLE_EXECUTABLE_DIR 时命中 execPath 所在目录
    const r4 = resolveBackendRoot({
      env: {},
      userDataDir: "",
      execPath: "E:/app_dir/night.exe",
      cwd: "C:/Temp/empty",
      appPath: "C:/Temp/empty/app.asar",
      isFileSync: makeFilesChecker([execRoot]),
    });
    expect(r4.backendRoot).toBe(execRoot);
    expect(r4.source).toBe("exec_dir");

    // 5a. cwd 向上查找命中开发目录
    const r5a = resolveBackendRoot({
      env: {},
      userDataDir: "",
      execPath: "C:/Temp/isolated/electron.exe",
      cwd: "F:/dev/tag_manager/desktop",
      appPath: "C:/Temp/isolated/app.asar",
      isFileSync: makeFilesChecker([cwdRoot]),
    });
    expect(r5a.backendRoot).toBe(cwdRoot);
    expect(r5a.source).toBe("cwd");

    // 5b. appPath 向上查找兜底
    const r5b = resolveBackendRoot({
      env: {},
      userDataDir: "",
      execPath: "C:/Temp/isolated/electron.exe",
      cwd: "C:/Temp/isolated",
      appPath: "G:/repo/tag_manager/desktop",
      isFileSync: makeFilesChecker([appPathRoot]),
    });
    expect(r5b.backendRoot).toBe(appPathRoot);
    expect(r5b.source).toBe("app_path");

    // 6. 拷到全新空白目录（如桌面或临时目录）时返回 null，不依赖 appPath 向上 2 层瞎猜
    const rNone = resolveBackendRoot({
      env: { PORTABLE_EXECUTABLE_DIR: "C:/Users/demo/Desktop" },
      userDataDir: "",
      execPath: "C:/Temp/7zS1234/night.exe",
      cwd: "C:/Users/demo/Desktop",
      appPath: "C:/Temp/7zS1234/resources/app.asar",
      isFileSync: () => false,
    });
    expect(rNone.backendRoot).toBeNull();
    expect(rNone.source).toBe("none");
  });

  it("打包态优先加载外部 backendRoot/static/app/index.html，缺失时回退 app.asar 内置 renderer-dist/index.html", () => {
    const asarEntry = path.resolve("C:/Temp/app/resources/app.asar/dist-electron/renderer-dist/index.html");
    const externalEntry = path.resolve("D:/portable/tag_manager/static/app/index.html");
    const devEntry = path.resolve("D:/repo/tag_manager/static/app/index.html");

    // 打包态且外部 static/app/index.html 与 app.asar 同时存在时，优先加载外部静态包以支持一键更新
    const packagedExternal = resolveRendererEntryPath({
      isPackaged: true,
      appPath: "C:/Temp/app/resources/app.asar",
      dirname: "C:/Temp/app/resources/app.asar/dist-electron",
      backendRoot: "D:/portable/tag_manager",
      isFileSync: (p) => {
        const norm = path.resolve(p).toLowerCase();
        return norm === asarEntry.toLowerCase() || norm === externalEntry.toLowerCase();
      },
    });
    expect(path.resolve(packagedExternal)).toBe(externalEntry);

    // 外部 static/app/index.html 不存在或未解析 backendRoot 时，回退 app.asar 内置入口
    const packagedFallback = resolveRendererEntryPath({
      isPackaged: true,
      appPath: "C:/Temp/app/resources/app.asar",
      dirname: "C:/Temp/app/resources/app.asar/dist-electron",
      backendRoot: "D:/portable/tag_manager",
      isFileSync: (p) => path.resolve(p).toLowerCase() === asarEntry.toLowerCase(),
    });
    expect(path.resolve(packagedFallback)).toBe(asarEntry);

    const dev = resolveRendererEntryPath({
      isPackaged: false,
      appPath: "D:/repo/tag_manager/desktop",
      dirname: "D:/repo/tag_manager/desktop/dist-electron",
      isFileSync: (p) => path.resolve(p).toLowerCase() === devEntry.toLowerCase(),
    });
    expect(path.resolve(dev)).toBe(devEntry);
  });

  it("selectAndSaveBackendRoot 校验目录、写入 userData/wardrobe-root.json（无 BOM）并立即重启 Sidecar", async () => {
    const userDataDir = makeTempDir("wardrobe-userdata-");
    const validRepoDir = makeTempDir("wardrobe-repo-");
    const invalidDir = makeTempDir("wardrobe-invalid-");
    fs.writeFileSync(path.join(validRepoDir, "app.py"), "# app\n", "utf-8");
    fs.writeFileSync(path.join(validRepoDir, "run.py"), "# run\n", "utf-8");

    const readyStatus: SidecarStatus = {
      state: "ready",
      apiBaseUrl: "http://127.0.0.1:46666",
      port: 46666,
      pid: 9999,
      pythonExe: "C:\\Python312\\python.exe",
      backendRoot: validRepoDir,
      errorMessage: null,
      logs: [],
      startedAt: "2026-12-01T12:00:00.000Z",
    };

    let currentDir: string | null = null;
    const restartMock = vi.fn().mockResolvedValue(readyStatus);
    const fakeSidecar = {
      getPackageDir: () => currentDir,
      setPackageDir: (dir: string) => {
        currentDir = dir;
      },
      getStatus: () => ({ ...readyStatus, state: "error" as const, backendRoot: currentDir }),
      restart: restartMock,
    };

    // 1. 用户取消目录框
    const canceledRes = await selectAndSaveBackendRoot({
      getWindow: () => null,
      sidecar: fakeSidecar,
      getUserDataDir: () => userDataDir,
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    });
    expect(canceledRes.canceled).toBe(true);
    expect(restartMock).not.toHaveBeenCalled();

    // 2. 选择无效目录（不含 app.py / run.py）被拒绝且不落盘
    const invalidRes = await selectAndSaveBackendRoot({
      getWindow: () => null,
      sidecar: fakeSidecar,
      getUserDataDir: () => userDataDir,
      showOpenDialog: async () => ({ canceled: false, filePaths: [invalidDir] }),
    });
    expect(invalidRes.canceled).toBe(false);
    expect(invalidRes.backendRoot).toBeNull();
    expect(invalidRes.errorMessage).toContain("app.py");
    expect(readSavedBackendRoot(userDataDir)).toBeNull();
    expect(restartMock).not.toHaveBeenCalled();

    // 3. 选择有效目录：落盘 UTF-8 无 BOM JSON + 更新目录 + 立即重启 Sidecar
    const okRes = await selectAndSaveBackendRoot({
      getWindow: () => null,
      sidecar: fakeSidecar,
      getUserDataDir: () => userDataDir,
      showOpenDialog: async () => ({ canceled: false, filePaths: [validRepoDir] }),
    });
    expect(okRes.canceled).toBe(false);
    expect(okRes.errorMessage).toBeNull();
    expect(okRes.backendRoot).toBe(path.resolve(validRepoDir));
    expect(okRes.status.state).toBe("ready");
    expect(restartMock).toHaveBeenCalledTimes(1);

    const savedBytes = fs.readFileSync(path.join(userDataDir, WARDROBE_ROOT_CONFIG_FILE));
    // 确认无 UTF-8 BOM (EF BB BF)
    expect(savedBytes[0]).not.toBe(0xef);
    expect(readSavedBackendRoot(userDataDir)).toBe(path.resolve(validRepoDir));

    // saveBackendRoot 直接写入往返一致
    const anotherSaved = saveBackendRoot(userDataDir, validRepoDir);
    expect(anotherSaved).toBe(path.resolve(validRepoDir));
  });

  it("PythonSidecar 在全新目录未找到 tag_manager 时返回清晰引导错误", async () => {
    const sidecar = new PythonSidecar({
      resolvePackageDir: () => ({
        backendRoot: null,
        source: "none",
        diagnostics: ["便携版所在目录附近未找到 tag_manager 源码"],
      }),
    });

    const status = await sidecar.start();
    expect(status.state).toBe("error");
    expect(status.backendRoot).toBeNull();
    expect(status.errorMessage).toContain("选择后端项目目录（tag_manager）并重试");
  });
});
