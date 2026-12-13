import {
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnOptions,
  type SpawnSyncReturns,
} from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type { SidecarLogEntry, SidecarState, SidecarStatus } from "./types";

const MAX_LOG_ENTRIES = 400;
const DEFAULT_HEALTH_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 250;

export const WARDROBE_ROOT_CONFIG_FILE = "wardrobe-root.json";

export type BackendRootSource =
  | "env"
  | "saved"
  | "portable_dir"
  | "exec_dir"
  | "cwd"
  | "app_path"
  | "none";

export interface BackendRootResolutionResult {
  backendRoot: string | null;
  source: BackendRootSource;
  diagnostics: string[];
}

export interface ResolveBackendRootOptions {
  env?: NodeJS.ProcessEnv;
  userDataDir?: string | null;
  execPath?: string;
  cwd?: string;
  appPath?: string;
  dirname?: string;
  platform?: NodeJS.Platform;
  isFileSync?: (target: string) => boolean;
  readFileSync?: (target: string, encoding: BufferEncoding) => string;
}

export interface ResolveRendererEntryOptions {
  isPackaged?: boolean;
  appPath?: string;
  resourcesPath?: string;
  dirname?: string;
  backendRoot?: string | null;
  isFileSync?: (target: string) => boolean;
}

export interface PythonResolutionResult {
  pythonExe: string;
  source: "env" | "venv" | "find_python";
  diagnostics: string[];
}

export interface SidecarDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  existsSync: (target: string) => boolean;
  isFileSync: (target: string) => boolean;
  spawnProcess: (
    command: string,
    args: string[],
    options: SpawnOptions,
  ) => ChildProcess;
  spawnSyncProcess: (
    command: string,
    args: string[],
    options?: {
      encoding?: BufferEncoding;
      timeout?: number;
      windowsHide?: boolean;
      env?: NodeJS.ProcessEnv;
      cwd?: string;
    },
  ) => Pick<SpawnSyncReturns<string>, "status" | "stdout" | "stderr" | "error">;
  fetchFn: typeof fetch;
  allocateFreePort: () => Promise<number>;
  killPid: (pid: number, signal?: NodeJS.Signals | number) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export interface PythonSidecarOptions {
  /** 显式指定的 tag_manager 根目录路径；省略时由 resolvePackageDir 动态探测 */
  packageDir?: string | null;
  /** 动态探测 tag_manager 后端目录回调（用于 Portable 便携版） */
  resolvePackageDir?: () => BackendRootResolutionResult;
  /** 就绪探测超时毫秒数，默认 15000ms */
  healthTimeoutMs?: number;
  /** 就绪探测轮询间隔毫秒数，默认 250ms */
  pollIntervalMs?: number;
  /** 仅用于测试的依赖注入 */
  deps?: Partial<SidecarDeps>;
}

function defaultIsFileSync(target: string): boolean {
  try {
    return fs.existsSync(target) && fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

export function allocateEphemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("无法向系统申请本地空闲端口")));
        return;
      }
      const { port } = addr;
      server.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
        } else {
          resolve(port);
        }
      });
    });
  });
}

function defaultDeps(): SidecarDeps {
  return {
    platform: process.platform,
    env: process.env,
    existsSync: (target) => fs.existsSync(target),
    isFileSync: defaultIsFileSync,
    spawnProcess: (command, args, options) => spawn(command, args, options),
    spawnSyncProcess: (command, args, options) =>
      spawnSync(command, args, {
        encoding: "utf-8",
        windowsHide: true,
        ...options,
      }),
    fetchFn: (...args) => fetch(...args),
    allocateFreePort: allocateEphemeralPort,
    killPid: (pid, signal) => process.kill(pid, signal),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  };
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * 校验目录是否为有效的 tag_manager 后端源码目录（同时包含 app.py 与 run.py）
 */
export function isBackendRootDir(
  dir: string,
  isFileSync: (target: string) => boolean = defaultIsFileSync,
): boolean {
  const trimmed = stripQuotes(dir);
  if (!trimmed) return false;
  const resolved = path.resolve(trimmed);
  return (
    isFileSync(path.join(resolved, "app.py")) &&
    isFileSync(path.join(resolved, "run.py"))
  );
}

/**
 * 检查候选目录本身及其直接子目录 tag_manager 是否包含 app.py 与 run.py
 */
export function resolveValidBackendRootCandidate(
  rawDir: string,
  isFileSync: (target: string) => boolean = defaultIsFileSync,
): string | null {
  const trimmed = stripQuotes(rawDir);
  if (!trimmed) return null;
  const direct = path.resolve(trimmed);
  if (isBackendRootDir(direct, isFileSync)) {
    return direct;
  }
  const nested = path.join(direct, "tag_manager");
  if (isBackendRootDir(nested, isFileSync)) {
    return nested;
  }
  return null;
}

export function getSavedBackendRootConfigPath(userDataDir: string): string {
  return path.join(path.resolve(userDataDir), WARDROBE_ROOT_CONFIG_FILE);
}

/**
 * 读取 userData/wardrobe-root.json 中用户此前手动指定的后端目录
 */
export function readSavedBackendRoot(
  userDataDir: string,
  readFileSync: (target: string, encoding: BufferEncoding) => string = (t, enc) =>
    fs.readFileSync(t, enc),
): string | null {
  if (!userDataDir?.trim()) return null;
  const configPath = getSavedBackendRootConfigPath(userDataDir);
  try {
    const raw = readFileSync(configPath, "utf-8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const candidate =
      typeof parsed?.backendRoot === "string"
        ? parsed.backendRoot
        : typeof parsed?.root === "string"
          ? parsed.root
          : typeof parsed?.packageDir === "string"
            ? parsed.packageDir
            : "";
    const cleaned = stripQuotes(candidate);
    return cleaned ? path.resolve(cleaned) : null;
  } catch {
    return null;
  }
}

/**
 * 将用户选定的后端目录保存到 userData/wardrobe-root.json（UTF-8 无 BOM）
 */
export function saveBackendRoot(
  userDataDir: string,
  backendRoot: string,
  fsDeps?: {
    mkdirSync?: (target: string, options: { recursive: boolean }) => unknown;
    writeFileSync?: (target: string, content: string, encoding: BufferEncoding) => void;
  },
): string {
  const resolvedRoot = path.resolve(stripQuotes(backendRoot));
  const resolvedUserData = path.resolve(userDataDir);
  const configPath = getSavedBackendRootConfigPath(resolvedUserData);
  const mkdir = fsDeps?.mkdirSync ?? ((target, opts) => fs.mkdirSync(target, opts));
  const write =
    fsDeps?.writeFileSync ?? ((target, content, enc) => fs.writeFileSync(target, content, enc));
  mkdir(resolvedUserData, { recursive: true });
  const payload = `${JSON.stringify(
    {
      backendRoot: resolvedRoot,
      updatedAt: new Date().toISOString(),
    },
    null,
    2,
  )}\n`;
  write(configPath, payload, "utf-8");
  return resolvedRoot;
}

function collectAncestors(startDir: string, maxLevels: number): string[] {
  const dirs: string[] = [];
  let current = path.resolve(startDir);
  for (let i = 0; i <= maxLevels; i += 1) {
    dirs.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

/**
 * 按便携版安全优先级探测包含 app.py 与 run.py 的 tag_manager 源码目录：
 * 1. process.env.WARDROBE_ROOT（兼容 WARDROBE_PACKAGE_DIR）
 * 2. userData/wardrobe-root.json 中保存过的目录
 * 3. process.env.PORTABLE_EXECUTABLE_DIR（自身、子目录 tag_manager、父目录、父目录 tag_manager 及上级）
 * 4. path.dirname(process.execPath)（自身、子目录及向上层级）
 * 5. process.cwd() 与 app.getAppPath()（含 __dirname）向上查找（开发态与 start_desktop.bat 兜底）
 */
export function resolveBackendRoot(
  options: ResolveBackendRootOptions = {},
): BackendRootResolutionResult {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFileSync = options.isFileSync ?? defaultIsFileSync;
  const readFileSync =
    options.readFileSync ?? ((target, enc) => fs.readFileSync(target, enc));
  const diagnostics: string[] = [];
  const visited = new Set<string>();

  const normalizeKey = (dir: string) => {
    const resolved = path.resolve(dir);
    return platform === "win32" ? resolved.toLowerCase() : resolved;
  };

  const tryDir = (candidate: string): string | null => {
    const trimmed = stripQuotes(candidate);
    if (!trimmed) return null;
    const resolved = path.resolve(trimmed);
    const key = normalizeKey(resolved);
    if (visited.has(key)) return null;
    visited.add(key);
    return isBackendRootDir(resolved, isFileSync) ? resolved : null;
  };

  const tryDirAndSubdir = (baseDir: string): string | null => {
    return tryDir(baseDir) ?? tryDir(path.join(baseDir, "tag_manager"));
  };

  // 1. 环境变量 WARDROBE_ROOT（兼容旧 WARDROBE_PACKAGE_DIR）
  const envRoot = env.WARDROBE_ROOT?.trim();
  if (envRoot) {
    const found = tryDirAndSubdir(envRoot);
    if (found) {
      diagnostics.push(`命中环境变量 WARDROBE_ROOT：${found}`);
      return { backendRoot: found, source: "env", diagnostics };
    }
    diagnostics.push(`环境变量 WARDROBE_ROOT 目录未包含 app.py 与 run.py：${stripQuotes(envRoot)}`);
  }

  const legacyEnvPkg = env.WARDROBE_PACKAGE_DIR?.trim();
  if (legacyEnvPkg) {
    const found = tryDirAndSubdir(legacyEnvPkg);
    if (found) {
      diagnostics.push(`命中环境变量 WARDROBE_PACKAGE_DIR：${found}`);
      return { backendRoot: found, source: "env", diagnostics };
    }
    diagnostics.push(
      `环境变量 WARDROBE_PACKAGE_DIR 目录未包含 app.py 与 run.py：${stripQuotes(legacyEnvPkg)}`,
    );
  }

  // 2. userData/wardrobe-root.json 中用户保存过的目录
  if (options.userDataDir?.trim()) {
    const saved = readSavedBackendRoot(options.userDataDir, readFileSync);
    if (saved) {
      const found = tryDirAndSubdir(saved);
      if (found) {
        diagnostics.push(`命中用户已保存的后端目录（${WARDROBE_ROOT_CONFIG_FILE}）：${found}`);
        return { backendRoot: found, source: "saved", diagnostics };
      }
      diagnostics.push(`已保存目录无效（缺少 app.py 与 run.py）：${saved}`);
    }
  }

  // 3. process.env.PORTABLE_EXECUTABLE_DIR（自身、子目录 tag_manager、父目录、父目录 tag_manager 及向上兜底）
  const portableDirRaw = env.PORTABLE_EXECUTABLE_DIR?.trim();
  if (portableDirRaw) {
    const portableDir = path.resolve(stripQuotes(portableDirRaw));
    const parentDir = path.dirname(portableDir);
    const grandParentDir = path.dirname(parentDir);
    const portableCandidates = [
      portableDir,
      path.join(portableDir, "tag_manager"),
      parentDir,
      path.join(parentDir, "tag_manager"),
      grandParentDir,
      path.join(grandParentDir, "tag_manager"),
    ];
    for (const candidate of portableCandidates) {
      const found = tryDir(candidate);
      if (found) {
        diagnostics.push(`命中便携版目录（PORTABLE_EXECUTABLE_DIR）：${found}`);
        return { backendRoot: found, source: "portable_dir", diagnostics };
      }
    }
    diagnostics.push(`便携版所在目录附近未找到 tag_manager 源码：${portableDir}`);
  }

  // 4. path.dirname(process.execPath)（自身、子目录与向上层级）
  const execPath = options.execPath ?? process.execPath;
  if (execPath?.trim()) {
    const execDir = path.dirname(path.resolve(stripQuotes(execPath)));
    for (const dir of collectAncestors(execDir, 4)) {
      const found = tryDirAndSubdir(dir);
      if (found) {
        diagnostics.push(`命中可执行文件所在层级：${found}`);
        return { backendRoot: found, source: "exec_dir", diagnostics };
      }
    }
    diagnostics.push(`可执行文件目录层级未找到 tag_manager 源码：${execDir}`);
  }

  // 5. process.cwd() 与 app.getAppPath()（及 __dirname）向上查找（开发态与 start_desktop.bat 兜底）
  const cwd = options.cwd ?? process.cwd();
  if (cwd?.trim()) {
    for (const dir of collectAncestors(cwd, 5)) {
      const found = tryDirAndSubdir(dir);
      if (found) {
        diagnostics.push(`命中当前工作目录层级（cwd）：${found}`);
        return { backendRoot: found, source: "cwd", diagnostics };
      }
    }
  }

  const appAnchors = [options.appPath, options.dirname].filter(
    (item): item is string => Boolean(item && item.trim()),
  );
  for (const anchor of appAnchors) {
    for (const dir of collectAncestors(anchor, 5)) {
      const found = tryDirAndSubdir(dir);
      if (found) {
        diagnostics.push(`命中应用包目录层级（appPath）：${found}`);
        return { backendRoot: found, source: "app_path", diagnostics };
      }
    }
  }

  diagnostics.push("所有候选路径均未找到包含 app.py 与 run.py 的 tag_manager 后端目录");
  return { backendRoot: null, source: "none", diagnostics };
}

/**
 * 解析渲染进程 index.html 入口路径：
 * - 打包态（Portable/ASAR）：若已解析到有效 backendRoot 且外部 static/app/index.html 存在，优先加载它以支持一键更新；
 *   否则回退到应用包内置的 renderer-dist/index.html，确保任意目录都能打开 UI
 * - 开发态优先加载仓库内 static/app/index.html，兼顾 renderer-dist 兜底
 */
export function resolveRendererEntryPath(
  options: ResolveRendererEntryOptions = {},
): string {
  const isFileSync = options.isFileSync ?? defaultIsFileSync;
  const appPath = options.appPath?.trim() ? path.resolve(options.appPath) : "";
  const resourcesPath = options.resourcesPath?.trim()
    ? path.resolve(options.resourcesPath)
    : "";
  const dirname = options.dirname?.trim() ? path.resolve(options.dirname) : "";
  const backendRoot = options.backendRoot?.trim()
    ? path.resolve(options.backendRoot)
    : "";

  const externalStaticEntry = backendRoot
    ? path.join(backendRoot, "static", "app", "index.html")
    : "";

  const packagedCandidates = [
    appPath ? path.join(appPath, "renderer-dist", "index.html") : "",
    appPath ? path.join(appPath, "dist-electron", "renderer-dist", "index.html") : "",
    dirname ? path.join(dirname, "renderer-dist", "index.html") : "",
    dirname ? path.resolve(dirname, "..", "renderer-dist", "index.html") : "",
    resourcesPath ? path.join(resourcesPath, "renderer-dist", "index.html") : "",
    resourcesPath ? path.join(resourcesPath, "static", "app", "index.html") : "",
  ];

  const devCandidates = [
    dirname ? path.resolve(dirname, "..", "..", "static", "app", "index.html") : "",
    externalStaticEntry,
  ];

  const ordered = Array.from(
    new Set(
      (options.isPackaged
        ? [externalStaticEntry, ...packagedCandidates, ...devCandidates]
        : [...devCandidates, ...packagedCandidates]
      ).filter(Boolean),
    ),
  );

  for (const candidate of ordered) {
    if (isFileSync(candidate)) {
      return candidate;
    }
  }

  return (
    ordered[0] ??
    path.resolve(dirname || process.cwd(), "..", "..", "static", "app", "index.html")
  );
}

function formatNowTime(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * 按约定顺序解析本机 Python 解释器：
 * 1. WARDROBE_PYTHON 环境变量
 * 2. tag_manager/.venv/Scripts/python.exe（非 Windows 同时检查 .venv/bin/python）
 * 3. 调用本机 python/py 运行 tag_manager/find_python.py 探测 Python 3.11+
 */
export function resolvePythonExecutable(
  packageDir: string,
  customDeps?: Partial<SidecarDeps>,
): PythonResolutionResult {
  const deps: SidecarDeps = { ...defaultDeps(), ...customDeps };
  const diagnostics: string[] = [];

  // 1. WARDROBE_PYTHON 环境变量优先
  const envPyRaw = deps.env.WARDROBE_PYTHON;
  if (envPyRaw && envPyRaw.trim()) {
    const candidate = stripQuotes(envPyRaw);
    if (deps.isFileSync(candidate)) {
      diagnostics.push(`使用 WARDROBE_PYTHON 指定的解释器：${candidate}`);
      return { pythonExe: candidate, source: "env", diagnostics };
    }
    diagnostics.push(`WARDROBE_PYTHON 路径不存在，已跳过：${candidate}`);
  }

  // 2. 项目内置虚拟环境 .venv
  const venvCandidates =
    deps.platform === "win32"
      ? [path.join(packageDir, ".venv", "Scripts", "python.exe")]
      : [
          path.join(packageDir, ".venv", "bin", "python"),
          path.join(packageDir, ".venv", "Scripts", "python.exe"),
        ];

  for (const venvPy of venvCandidates) {
    if (deps.isFileSync(venvPy)) {
      diagnostics.push(`命中项目虚拟环境解释器：${venvPy}`);
      return { pythonExe: venvPy, source: "venv", diagnostics };
    }
  }
  diagnostics.push(`未检测到虚拟环境解释器（${venvCandidates[0]}）`);

  // 3. 通过本机 python / py 执行 find_python.py 获取 Python 3.11+
  const finderScript = path.join(packageDir, "find_python.py");
  if (!deps.isFileSync(finderScript)) {
    diagnostics.push(`未找到 Python 探测脚本：${finderScript}`);
    throw new Error(
      `无法定位可用的 Python 3.11+ 解释器。\n${diagnostics.join("\n")}`,
    );
  }

  const launchers =
    deps.platform === "win32"
      ? ["python", "py", "python3"]
      : ["python3", "python"];

  for (const launcher of launchers) {
    const res = deps.spawnSyncProcess(launcher, [finderScript], {
      encoding: "utf-8",
      timeout: 12_000,
      windowsHide: true,
      cwd: packageDir,
      env: {
        ...deps.env,
        PYTHONUTF8: "1",
        PYTHONIOENCODING: "utf-8",
      },
    });

    if (res.error) {
      diagnostics.push(`引导器 ${launcher} 执行失败：${res.error.message}`);
      continue;
    }

    const stderrText = (res.stderr || "").trim();
    if (stderrText) {
      diagnostics.push(`[${launcher} find_python.py]\n${stderrText}`);
    }

    if (res.status === 0 && res.stdout) {
      const lines = res.stdout
        .split(/\r?\n/)
        .map((line) => stripQuotes(line))
        .filter(Boolean);
      for (const found of lines) {
        if (deps.isFileSync(found)) {
          diagnostics.push(`通过 ${launcher} + find_python.py 选中：${found}`);
          return { pythonExe: found, source: "find_python", diagnostics };
        }
      }
      diagnostics.push(
        `${launcher} 执行 find_python.py 返回了路径，但文件不可访问：${lines.join(", ")}`,
      );
    } else {
      diagnostics.push(
        `${launcher} 执行 find_python.py 退出码 ${String(res.status ?? "unknown")}`,
      );
    }
  }

  throw new Error(
    `未找到可用的 Python 3.11+ 解释器，请确认已安装 Python 3.11+ 或先运行 setup_venv.bat。\n诊断详情：\n${diagnostics.join("\n")}`,
  );
}

/**
 * 解析端口：优先使用 WARDROBE_PORT，否则向系统动态申请 127.0.0.1 空闲端口
 */
export async function resolveSidecarPort(
  customDeps?: Partial<SidecarDeps>,
): Promise<number> {
  const deps: SidecarDeps = { ...defaultDeps(), ...customDeps };
  const rawPort = deps.env.WARDROBE_PORT?.trim();
  if (rawPort) {
    const parsed = Number(rawPort);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      return parsed;
    }
    throw new Error(`环境变量 WARDROBE_PORT 无效：${rawPort}（需为 1~65535 的整数）`);
  }
  return deps.allocateFreePort();
}

/**
 * 彻底回收后端子进程树（Windows 使用 taskkill /PID <pid> /T /F，非 Windows 使用 SIGTERM -> SIGKILL）
 */
export async function terminateProcessTree(
  pid: number,
  customDeps?: Partial<SidecarDeps>,
): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;
  const deps: SidecarDeps = { ...defaultDeps(), ...customDeps };

  if (deps.platform === "win32") {
    deps.spawnSyncProcess("taskkill", ["/PID", String(pid), "/T", "/F"], {
      encoding: "utf-8",
      timeout: 8_000,
      windowsHide: true,
    });
    return;
  }

  // 非 Windows：先尝试杀进程组，再回退杀单进程
  try {
    deps.killPid(-pid, "SIGTERM");
  } catch {
    try {
      deps.killPid(pid, "SIGTERM");
    } catch {
      return;
    }
  }

  // 等待进程优雅退出，最多 1.5s
  const deadline = deps.now() + 1_500;
  while (deps.now() < deadline) {
    try {
      deps.killPid(pid, 0);
      await deps.sleep(100);
    } catch {
      return;
    }
  }

  try {
    deps.killPid(-pid, "SIGKILL");
  } catch {
    try {
      deps.killPid(pid, "SIGKILL");
    } catch {
      // 进程已退出
    }
  }
}

/**
 * 同步版本进程树回收（用于 Electron will-quit / Node process exit 兜底）
 */
export function terminateProcessTreeSync(
  pid: number,
  customDeps?: Partial<SidecarDeps>,
): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  const deps: SidecarDeps = { ...defaultDeps(), ...customDeps };

  if (deps.platform === "win32") {
    deps.spawnSyncProcess("taskkill", ["/PID", String(pid), "/T", "/F"], {
      encoding: "utf-8",
      timeout: 5_000,
      windowsHide: true,
    });
    return;
  }

  try {
    deps.killPid(-pid, "SIGKILL");
  } catch {
    try {
      deps.killPid(pid, "SIGKILL");
    } catch {
      // 忽略已退出错误
    }
  }
}

/**
 * 轻量模式 Python FastAPI 后端托管器
 */
export class PythonSidecar {
  private packageDir: string | null = null;
  private manualPackageDir: string | null = null;
  private readonly resolvePackageDir?: () => BackendRootResolutionResult;
  private readonly healthTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly deps: SidecarDeps;

  private child: ChildProcess | null = null;
  private state: SidecarState = "stopped";
  private port: number | null = null;
  private pid: number | null = null;
  private pythonExe: string | null = null;
  private errorMessage: string | null = null;
  private startedAt: string | null = null;
  private logs: SidecarLogEntry[] = [];
  private stopping = false;
  private startPromise: Promise<SidecarStatus> | null = null;
  private generation = 0;

  constructor(options: PythonSidecarOptions = {}) {
    if (options.packageDir && options.packageDir.trim()) {
      const resolved = path.resolve(options.packageDir.trim());
      this.packageDir = resolved;
      this.manualPackageDir = resolved;
    }
    this.resolvePackageDir = options.resolvePackageDir;
    this.healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.deps = { ...defaultDeps(), ...options.deps };
  }

  public getPackageDir(): string | null {
    return this.packageDir;
  }

  public setPackageDir(dir: string): void {
    const resolved = path.resolve(stripQuotes(dir));
    this.packageDir = resolved;
    this.manualPackageDir = resolved;
  }

  public getStatus(): SidecarStatus {
    return {
      state: this.state,
      apiBaseUrl: this.port ? `http://127.0.0.1:${this.port}` : "",
      port: this.port,
      pid: this.pid,
      pythonExe: this.pythonExe,
      backendRoot: this.packageDir,
      errorMessage: this.errorMessage,
      logs: [...this.logs],
      startedAt: this.startedAt,
    };
  }

  public getApiBaseUrl(): string {
    return this.port ? `http://127.0.0.1:${this.port}` : "";
  }

  private pushLog(stream: SidecarLogEntry["stream"], raw: string): void {
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trimEnd();
      if (!trimmed) continue;
      this.logs.push({
        timestamp: formatNowTime(),
        stream,
        message: trimmed,
      });
      if (this.logs.length > MAX_LOG_ENTRIES) {
        this.logs.splice(0, this.logs.length - MAX_LOG_ENTRIES);
      }
    }
  }

  public async start(): Promise<SidecarStatus> {
    if (this.startPromise) {
      return this.startPromise;
    }
    const generation = ++this.generation;
    this.startPromise = this.doStart(generation).finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  public async restart(): Promise<SidecarStatus> {
    await this.stop();
    await this.startPromise;
    return this.start();
  }

  private async doStart(generation: number): Promise<SidecarStatus> {
    if (this.child && this.state === "ready") {
      return this.getStatus();
    }

    await this.stopChild();
    if (generation !== this.generation) return this.getStatus();
    this.stopping = false;
    this.state = "starting";
    this.errorMessage = null;
    this.startedAt = new Date().toISOString();
    this.logs = [];

    try {
      let activePackageDir = this.manualPackageDir ?? this.packageDir;
      if (!this.manualPackageDir && this.resolvePackageDir) {
        const rootRes = this.resolvePackageDir();
        for (const diag of rootRes.diagnostics) {
          this.pushLog("system", diag);
        }
        activePackageDir = rootRes.backendRoot;
        this.packageDir = activePackageDir;
      }

      if (!activePackageDir) {
        this.pythonExe = null;
        throw new Error(
          "未定位到夜之主衣柜后端项目目录（需包含 app.py 与 run.py）。请点击「选择后端项目目录（tag_manager）并重试」手动指定一次目录，或将便携版 .exe 放置在 tag_manager 目录旁。",
        );
      }

      this.pushLog("system", `使用后端源码目录：${activePackageDir}`);
      const resolved = resolvePythonExecutable(activePackageDir, this.deps);
      this.pythonExe = resolved.pythonExe;
      for (const diag of resolved.diagnostics) {
        this.pushLog("system", diag);
      }

      const port = await resolveSidecarPort(this.deps);
      if (generation !== this.generation) return this.getStatus();
      this.port = port;
      const cwd = path.dirname(activePackageDir);
      const args = [
        path.join(activePackageDir, "run.py"),
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--no-reload",
      ];

      this.pushLog(
        "system",
        `启动本地后端：${this.pythonExe} ${args.join(" ")} (cwd=${cwd})`,
      );

      const child = this.deps.spawnProcess(this.pythonExe, args, {
        cwd,
        env: {
          ...this.deps.env,
          PYTHONUTF8: "1",
          PYTHONIOENCODING: "utf-8",
        },
        windowsHide: true,
        detached: this.deps.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });

      this.child = child;
      this.pid = child.pid ?? null;

      let earlyExitInfo: string | null = null;

      child.stdout?.on("data", (chunk: Buffer | string) => {
        this.pushLog("stdout", String(chunk));
      });
      child.stderr?.on("data", (chunk: Buffer | string) => {
        this.pushLog("stderr", String(chunk));
      });

      child.on("error", (err: Error) => {
        if (this.child !== child) return;
        earlyExitInfo = `子进程启动异常：${err.message}`;
        this.pushLog("stderr", earlyExitInfo);
        if (!this.stopping && this.state === "ready") {
          this.state = "error";
          this.errorMessage = earlyExitInfo;
        }
      });

      child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
        const msg = `后端进程已退出（code=${String(code)}, signal=${String(signal)}）`;
        earlyExitInfo = earlyExitInfo ?? msg;
        // 旧进程延迟到达的退出事件不能清空新一轮启动的 PID。
        if (this.child !== child) return;
        this.pushLog("system", msg);
        if (!this.stopping) {
          this.state = "error";
          if (!this.errorMessage) {
            this.errorMessage = msg;
          }
        }
        this.child = null;
        this.pid = null;
      });

      const ready = await this.waitForHealth(port, () => earlyExitInfo, generation);
      if (generation !== this.generation) return this.getStatus();
      if (!ready.ok) {
        this.state = "error";
        this.errorMessage = ready.reason;
        this.pushLog("stderr", `后端健康检查失败：${ready.reason}`);
        await this.stop({ keepErrorState: true });
        return this.getStatus();
      }

      this.state = "ready";
      this.errorMessage = null;
      this.pushLog("system", `本地后端就绪：http://127.0.0.1:${port}`);
      return this.getStatus();
    } catch (err) {
      if (generation !== this.generation) return this.getStatus();
      const message = err instanceof Error ? err.message : String(err);
      this.state = "error";
      this.errorMessage = message;
      this.pushLog("stderr", message);
      await this.stop({ keepErrorState: true });
      return this.getStatus();
    }
  }

  private async waitForHealth(
    port: number,
    getEarlyExit: () => string | null,
    generation: number,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const healthUrl = `http://127.0.0.1:${port}/api/health`;
    const deadline = this.deps.now() + this.healthTimeoutMs;

    while (this.deps.now() <= deadline) {
      if (generation !== this.generation) return { ok: false, reason: "启动已取消" };
      const exited = getEarlyExit();
      if (exited) {
        return {
          ok: false,
          reason: `本地 FastAPI 后端在就绪前意外退出：${exited}`,
        };
      }

      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1_500);
        try {
          const resp = await this.deps.fetchFn(healthUrl, {
            method: "GET",
            signal: controller.signal,
            headers: { Accept: "application/json" },
          });
          if (resp.ok) {
            const health = await resp.json() as Record<string, unknown>;
            if (!getEarlyExit() && health.ok === true && health.status === "ok" && health.db_ready !== false) {
              return { ok: true };
            }
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // 服务尚未监听或正在初始化，继续等待
      }

      if (this.deps.now() >= deadline) {
        break;
      }
      await this.deps.sleep(this.pollIntervalMs);
    }

    return {
      ok: false,
      reason: `等待后端就绪超时（>${Math.round(this.healthTimeoutMs / 1000)}秒），请检查 Python 依赖或端口 127.0.0.1:${port} 是否可用。`,
    };
  }

  private async stopChild(): Promise<void> {
    this.stopping = true;
    const pid = this.pid ?? this.child?.pid ?? null;
    this.child = null;
    this.pid = null;

    if (pid) {
      this.pushLog("system", `正在回收本地后端进程树（PID=${pid}）...`);
      await terminateProcessTree(pid, this.deps);
    }
  }

  public async stop(options?: { keepErrorState?: boolean }): Promise<void> {
    ++this.generation;
    await this.stopChild();
    if (!options?.keepErrorState) this.state = "stopped";
  }

  public stopSync(): void {
    ++this.generation;
    this.stopping = true;
    const pid = this.pid ?? this.child?.pid ?? null;
    this.child = null;
    this.pid = null;
    if (pid) {
      terminateProcessTreeSync(pid, this.deps);
    }
    this.state = "stopped";
  }
}
