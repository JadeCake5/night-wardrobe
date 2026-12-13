import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  PythonSidecar,
  allocateEphemeralPort,
  resolvePythonExecutable,
  resolveSidecarPort,
  terminateProcessTree,
  type SidecarDeps,
} from "../electron/pythonSidecar";

function createFakeChild(pid = 43210) {
  const proc = new EventEmitter() as ChildProcess & {
    stdout: PassThrough;
    stderr: PassThrough;
    pid: number;
  };
  proc.pid = pid;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  return proc;
}

describe("electron/pythonSidecar 解释器解析、端口分配与进程树回收", () => {
  const pkgDir = path.resolve("C:/workspace/tag_manager");
  const venvPy = path.join(pkgDir, ".venv", "Scripts", "python.exe");
  const findPy = path.join(pkgDir, "find_python.py");

  it("解释器解析严格按 WARDROBE_PYTHON -> .venv -> find_python.py 顺序执行", () => {
    const envPy = "D:\\CustomPy\\python.exe";
    const foundPy = "C:\\Python312\\python.exe";

    // 1. WARDROBE_PYTHON 命中时最高优先级
    const resEnv = resolvePythonExecutable(pkgDir, {
      platform: "win32",
      env: { WARDROBE_PYTHON: `"${envPy}"` },
      isFileSync: (p) => p === envPy || p === venvPy,
    });
    expect(resEnv.pythonExe).toBe(envPy);
    expect(resEnv.source).toBe("env");

    // 2. WARDROBE_PYTHON 未设置时命中项目 .venv
    const resVenv = resolvePythonExecutable(pkgDir, {
      platform: "win32",
      env: {},
      isFileSync: (p) => p === venvPy,
    });
    expect(resVenv.pythonExe).toBe(venvPy);
    expect(resVenv.source).toBe("venv");

    // 3. 无 .venv 时回退到本机 python/py 执行 find_python.py
    const spawnSyncMock = vi.fn((cmd: string) => {
      if (cmd === "python") {
        return {
          status: 1,
          stdout: "",
          stderr: "python 3.9 too old",
          error: undefined,
        };
      }
      return {
        status: 0,
        stdout: `${foundPy}\r\n`,
        stderr: "[find_python] 合格 3.12.4",
        error: undefined,
      };
    });

    const resFinder = resolvePythonExecutable(pkgDir, {
      platform: "win32",
      env: {},
      isFileSync: (p) => p === findPy || p === foundPy,
      spawnSyncProcess: spawnSyncMock,
    });

    expect(resFinder.pythonExe).toBe(foundPy);
    expect(resFinder.source).toBe("find_python");
    expect(spawnSyncMock).toHaveBeenCalledWith(
      "python",
      [findPy],
      expect.objectContaining({ windowsHide: true }),
    );
    expect(spawnSyncMock).toHaveBeenCalledWith(
      "py",
      [findPy],
      expect.objectContaining({ windowsHide: true }),
    );
  });

  it("找不到任何 Python 3.11+ 解释器时抛出清晰中文诊断信息", () => {
    expect(() =>
      resolvePythonExecutable(pkgDir, {
        platform: "win32",
        env: {},
        isFileSync: () => false,
      }),
    ).toThrow(/无法定位可用的 Python 3\.11\+/);
  });

  it("端口解析支持 WARDROBE_PORT 覆盖并能向系统申请本地空闲端口", async () => {
    expect(
      await resolveSidecarPort({
        env: { WARDROBE_PORT: "18765" },
      }),
    ).toBe(18765);

    await expect(
      resolveSidecarPort({
        env: { WARDROBE_PORT: "99999" },
      }),
    ).rejects.toThrow(/WARDROBE_PORT 无效/);

    const port = await allocateEphemeralPort();
    expect(port).toBeGreaterThan(0);
    expect(port).toBeLessThanOrEqual(65535);
  });

  it("正常启动后端子进程：传参/环境/cwd 正确，健康探针就绪并记录日志", async () => {
    const fakeChild = createFakeChild(54321);
    const spawnSpy = vi.fn().mockReturnValue(fakeChild);
    const spawnSyncSpy = vi.fn().mockReturnValue({
      status: 0,
      stdout: "",
      stderr: "",
      error: undefined,
    });

    let healthCalls = 0;
    const fetchSpy = vi.fn().mockImplementation(async () => {
      healthCalls += 1;
      if (healthCalls === 1) {
        fakeChild.stdout.emit("data", "INFO: Uvicorn running on 127.0.0.1:41234\n");
        throw new Error("ECONNREFUSED");
      }
      return new Response(JSON.stringify({ ok: true, status: "ok", db_ready: true }));
    });

    const sidecar = new PythonSidecar({
      packageDir: pkgDir,
      healthTimeoutMs: 5_000,
      pollIntervalMs: 10,
      deps: {
        platform: "win32",
        env: { PATH: "C:\\Windows" },
        isFileSync: (p) => p === venvPy,
        allocateFreePort: async () => 41234,
        spawnProcess: spawnSpy,
        spawnSyncProcess: spawnSyncSpy,
        fetchFn: fetchSpy,
        sleep: async () => {},
      },
    });

    const status = await sidecar.start();
    expect(status.state).toBe("ready");
    expect(status.port).toBe(41234);
    expect(status.apiBaseUrl).toBe("http://127.0.0.1:41234");
    expect(status.pid).toBe(54321);
    expect(status.logs.some((l) => l.message.includes("Uvicorn running"))).toBe(true);

    // 验证启动命令、cwd 与 UTF-8 / windowsHide 约束
    expect(spawnSpy).toHaveBeenCalledWith(
      venvPy,
      [path.join(pkgDir, "run.py"), "--host", "127.0.0.1", "--port", "41234", "--no-reload"],
      expect.objectContaining({
        cwd: path.dirname(pkgDir),
        windowsHide: true,
        env: expect.objectContaining({
          PYTHONUTF8: "1",
          PYTHONIOENCODING: "utf-8",
        }),
      }),
    );

    // 停止时在 Windows 上通过 taskkill /PID <pid> /T /F 彻底清理进程树
    await sidecar.stop();
    expect(spawnSyncSpy).toHaveBeenCalledWith(
      "taskkill",
      ["/PID", "54321", "/T", "/F"],
      expect.objectContaining({ windowsHide: true }),
    );
    expect(sidecar.getStatus().state).toBe("stopped");
  });

  it("后端健康检查超时或进程提前退出时进入 error 状态并回收子进程", async () => {
    const fakeChild = createFakeChild(60001);
    const spawnSyncSpy = vi.fn().mockReturnValue({
      status: 0,
      stdout: "",
      stderr: "",
      error: undefined,
    });

    let currentMs = 1000;
    const sidecar = new PythonSidecar({
      packageDir: pkgDir,
      healthTimeoutMs: 500,
      pollIntervalMs: 200,
      deps: {
        platform: "win32",
        env: {},
        isFileSync: (p) => p === venvPy,
        allocateFreePort: async () => 41235,
        spawnProcess: () => fakeChild,
        spawnSyncProcess: spawnSyncSpy,
        fetchFn: vi.fn().mockRejectedValue(new Error("connect refused")),
        now: () => currentMs,
        sleep: async (ms) => {
          currentMs += ms;
        },
      },
    });

    const status = await sidecar.start();
    expect(status.state).toBe("error");
    expect(status.errorMessage).toContain("超时");
    expect(spawnSyncSpy).toHaveBeenCalledWith(
      "taskkill",
      ["/PID", "60001", "/T", "/F"],
      expect.objectContaining({ windowsHide: true }),
    );
  });

  it("非 Windows 平台退出清理先发 SIGTERM，仍存活时升级为 SIGKILL", async () => {
    let clock = 0;
    const signals: Array<{ pid: number; signal: unknown }> = [];
    const killPid: SidecarDeps["killPid"] = (pid, signal) => {
      signals.push({ pid, signal });
    };

    await terminateProcessTree(9876, {
      platform: "linux",
      killPid,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });

    expect(signals[0]).toEqual({ pid: -9876, signal: "SIGTERM" });
    expect(signals[signals.length - 1]).toEqual({ pid: -9876, signal: "SIGKILL" });
  });

  function setupLifecycle() {
    const children = [createFakeChild(61001), createFakeChild(61002)];
    const spawnProcess = vi.fn().mockImplementation(() => children[spawnProcess.mock.calls.length - 1]);
    const spawnSyncProcess = vi.fn().mockReturnValue({ status: 0, stdout: "", stderr: "" });
    const fetchFn = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ ok: true, status: "ok", db_ready: true })),
    );
    const deps = {
      platform: "win32" as const, env: {}, isFileSync: (p: string) => p === venvPy,
      allocateFreePort: async () => 41236, spawnProcess, spawnSyncProcess, fetchFn,
    };
    return { children, deps };
  }

  it("端口分配期间取消启动不会继续产生孤儿后端", async () => {
    const { deps } = setupLifecycle();
    let allocate!: (port: number) => void;
    const allocation = new Promise<number>((resolve) => { allocate = resolve; });
    deps.allocateFreePort = () => allocation;
    const sidecar = new PythonSidecar({ packageDir: pkgDir, deps });
    const start = sidecar.start();
    await vi.waitFor(() => expect(sidecar.getStatus().state).toBe("starting"));
    await sidecar.stop();
    allocate(41236);
    expect((await start).state).toBe("stopped");
    expect(deps.spawnProcess).not.toHaveBeenCalled();
  });

  it("健康请求期间停止后即使收到成功响应也不能恢复为就绪", async () => {
    const { deps } = setupLifecycle();
    let respond!: (response: Response) => void;
    deps.fetchFn.mockImplementation(() => new Promise<Response>((resolve) => { respond = resolve; }));
    const sidecar = new PythonSidecar({ packageDir: pkgDir, deps });
    const start = sidecar.start();
    await vi.waitFor(() => expect(deps.fetchFn).toHaveBeenCalled());
    await sidecar.stop();
    respond(new Response(JSON.stringify({ ok: true, status: "ok" })));
    expect((await start).state).toBe("stopped");
    expect(sidecar.getStatus().pid).toBeNull();
  });

  it("重启确实更换进程且旧进程退出事件不污染新状态", async () => {
    const { deps, children } = setupLifecycle();
    const sidecar = new PythonSidecar({ packageDir: pkgDir, deps });
    expect((await sidecar.start()).pid).toBe(61001);
    expect((await sidecar.restart()).pid).toBe(61002);
    children[0].emit("exit", 0, null);
    expect(sidecar.getStatus()).toMatchObject({ state: "ready", pid: 61002 });
    children[1].emit("exit", 1, null);
    expect(sidecar.getStatus()).toMatchObject({ state: "error", pid: null });
  });

  it("HTTP 200 但数据库未就绪时不能误报启动成功", async () => {
    const { deps } = setupLifecycle();
    deps.fetchFn.mockImplementation(async () => new Response(JSON.stringify({ ok: true, status: "ok", db_ready: false })));
    const sidecar = new PythonSidecar({ packageDir: pkgDir, deps, healthTimeoutMs: 30, pollIntervalMs: 5 });
    expect((await sidecar.start()).state).toBe("error");
    expect(deps.spawnSyncProcess).toHaveBeenCalled();
  });
});
