import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComfyJobSummary } from "../renderer/src/platform/api";
import { createPlatformBridge } from "../renderer/src/platform/bridge";
import { ShellProvider, useShell, type ShellContextValue } from "../renderer/src/shell/ShellContext";

class TestEventSource {
  static instances: TestEventSource[] = [];
  static CLOSED = 2;
  closed = false;
  onerror = null;
  constructor(readonly url: string) { TestEventSource.instances.push(this); }
  addEventListener() {}
  close() { this.closed = true; }
}

describe("部署流的路由生命周期", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(["job", "app"])("%s 流离页即关闭，迟到回调及卸载后均不可重建，作业轮询停止", async (mode) => {
    TestEventSource.instances = [];
    vi.stubGlobal("EventSource", TestEventSource);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      return new Response(JSON.stringify(url.includes("/api/health")
        ? { ok: true, status: "ok", db_ready: true }
        : { scripts: [], jobs: [], containers: [] }));
    });
    let shell!: ShellContextValue;
    let navigate!: ReturnType<typeof useNavigate>;
    function Probe() {
      shell = useShell();
      navigate = useNavigate();
      return null;
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: 0 } } });
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/comfy-deploy"]}>
          <ShellProvider bridge={createPlatformBridge(null)}><Probe /></ShellProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(shell.health?.ok).toBe(true));
    const job = { id: 9, action: "deploy", script_id: 1 } as ComfyJobSummary;
    const lateCallback = mode === "job"
      ? () => shell.subscribeJobStream(job, { openDock: true })
      : () => shell.subscribeAppLogs(1, "测试应用", { openDock: true });
    const oldSubscribe = shell.subscribeJobStream;
    act(lateCallback);
    expect(TestEventSource.instances).toHaveLength(1);
    act(() => navigate("/tags"));
    expect(TestEventSource.instances[0].closed).toBe(true);
    act(() => { lateCallback(); oldSubscribe(job); });
    expect(TestEventSource.instances).toHaveLength(1);
    const jobRequests = () => fetchSpy.mock.calls.filter(([url]) => String(url).includes("/api/comfy-deploy/jobs")).length;
    const before = jobRequests();
    vi.useFakeTimers();
    await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
    expect(jobRequests()).toBe(before);
    act(() => navigate("/comfy-deploy"));
    act(lateCallback);
    expect(TestEventSource.instances).toHaveLength(2);
    view.unmount();
    oldSubscribe(job);
    expect(TestEventSource.instances[1].closed).toBe(true);
    expect(TestEventSource.instances).toHaveLength(2);
    client.clear();
  });

  it("Sidecar 状态无变化时不触发重渲染，端口切换期间保留已知活跃容器直到新端口返回成功结果", async () => {
    let currentPort = 45678;
    const makeSidecar = (port: number) => ({
      state: "ready" as const,
      apiBaseUrl: `http://127.0.0.1:${port}`,
      port,
      pid: 1001,
      pythonExe: "python.exe",
      errorMessage: null,
      logs: [{ timestamp: "10:00:00", stream: "system" as const, message: "ready" }],
      startedAt: "2026-12-01T10:00:00.000Z",
    });

    const updateBillingStatus = vi.fn().mockResolvedValue(undefined);
    const getSidecarStatus = vi.fn(async () => makeSidecar(currentPort));
    const restartSidecar = vi.fn(async () => {
      currentPort = 46789;
      return makeSidecar(currentPort);
    });
    const desktopApi = {
      isDesktop: true,
      getApiBaseUrl: vi.fn(async () => `http://127.0.0.1:${currentPort}`),
      getSidecarStatus,
      restartSidecar,
      selectBackendRoot: vi.fn(),
      minimize: vi.fn(),
      toggleMaximize: vi.fn(),
      close: vi.fn(),
      isMaximized: vi.fn().mockResolvedValue(false),
      onMaximizeChange: vi.fn().mockReturnValue(() => {}),
      pickFile: vi.fn(),
      pickDirectory: vi.fn(),
      pickAndReadSafetensorsHeaders: vi.fn(),
      readSafetensorsHeader: vi.fn(),
      showItemInFolder: vi.fn(),
      openExternal: vi.fn(),
      updateBillingStatus,
    };

    let resolveNewPortContainers: ((res: Response) => void) | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/health")) {
        return new Response(JSON.stringify({ ok: true, status: "ok", db_ready: true }));
      }
      if (url.includes("45678/api/comfy-deploy/containers")) {
        return new Response(
          JSON.stringify({
            containers: [
              {
                container_id: "ta-1",
                app_id: "ap-1",
                app_name: "demo-app",
                state: "running",
                start_time: "2026-12-01 10:00",
              },
            ],
          }),
        );
      }
      if (url.includes("46789/api/comfy-deploy/containers")) {
        return new Promise<Response>((resolve) => {
          resolveNewPortContainers = resolve;
        });
      }
      return new Response(JSON.stringify({ scripts: [], jobs: [], containers: [] }));
    });

    let shell!: ShellContextValue;
    let renderCount = 0;
    function Probe() {
      shell = useShell();
      renderCount += 1;
      return null;
    }

    const client = new QueryClient({ defaultOptions: { queries: { retry: 0 } } });
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/"]}>
          <ShellProvider
            bridge={createPlatformBridge(desktopApi as never)}
            initialSidecarStatus={makeSidecar(45678)}
            initialApiBaseUrl="http://127.0.0.1:45678"
          >
            <Probe />
          </ShellProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(shell.activeContainers).toHaveLength(1);
      expect(updateBillingStatus).toHaveBeenLastCalledWith({
        activeContainers: 1,
        summary: "demo-app",
      });
    });

    // 状态字段完全相同时，refreshSidecarStatus 不触发任何组件重渲染
    const rendersBeforeNoopRefresh = renderCount;
    await act(async () => {
      await shell.refreshSidecarStatus();
    });
    expect(renderCount).toBe(rendersBeforeNoopRefresh);

    // Sidecar 重启切换动态端口，在新端口容器查询未完成期间保留已知活跃容器，不向托盘归零
    await act(async () => {
      await shell.restartSidecar();
    });
    await waitFor(() => expect(shell.apiBaseUrl).toBe("http://127.0.0.1:46789"));
    expect(shell.activeContainers).toHaveLength(1);
    expect(updateBillingStatus).not.toHaveBeenCalledWith({
      activeContainers: 0,
      summary: "",
    });

    // 仅在新端口请求成功返回空列表时归零上报托盘
    await waitFor(() => expect(resolveNewPortContainers).not.toBeNull());
    await act(async () => {
      resolveNewPortContainers!(new Response(JSON.stringify({ containers: [] })));
    });
    await waitFor(() => {
      expect(shell.activeContainers).toHaveLength(0);
      expect(updateBillingStatus).toHaveBeenLastCalledWith({
        activeContainers: 0,
        summary: "",
      });
    });

    view.unmount();
    client.clear();
  });
});
