import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidecarStatus, WardrobeDesktopApi } from "../electron/types";
import { AppContent } from "../renderer/src/App";
import { createPlatformBridge } from "../renderer/src/platform/bridge";

function createTestDesktopBridge() {
  const readySidecar: SidecarStatus = {
    state: "ready",
    apiBaseUrl: "http://127.0.0.1:45678",
    port: 45678,
    pid: 8888,
    pythonExe: "C:\\venv\\python.exe",
    errorMessage: null,
    logs: [
      {
        timestamp: "10:00:01",
        stream: "system",
        message: "本地后端就绪：http://127.0.0.1:45678",
      },
    ],
    startedAt: "2026-12-01T10:00:00.000Z",
  };

  const api: WardrobeDesktopApi = {
    isDesktop: true,
    getApiBaseUrl: vi.fn().mockResolvedValue("http://127.0.0.1:45678"),
    getSidecarStatus: vi.fn().mockResolvedValue(readySidecar),
    restartSidecar: vi.fn().mockResolvedValue(readySidecar),
    selectBackendRoot: vi.fn().mockResolvedValue({
      canceled: false,
      backendRoot: "D:\\tag_manager",
      errorMessage: null,
      status: readySidecar,
    }),
    minimize: vi.fn().mockResolvedValue(undefined),
    toggleMaximize: vi.fn().mockResolvedValue(false),
    close: vi.fn().mockResolvedValue(undefined),
    isMaximized: vi.fn().mockResolvedValue(false),
    onMaximizeChange: vi.fn().mockReturnValue(() => {}),
    pickFile: vi.fn().mockResolvedValue([]),
    pickDirectory: vi.fn().mockResolvedValue(null),
    pickAndReadSafetensorsHeaders: vi.fn().mockResolvedValue([]),
    readSafetensorsHeader: vi.fn().mockResolvedValue({
      filename: "demo.safetensors",
      header_b64: "",
    }),
    showItemInFolder: vi.fn().mockResolvedValue(true),
    openExternal: vi.fn().mockResolvedValue(true),
    updateBillingStatus: vi.fn().mockResolvedValue(undefined),
  };

  return { bridge: createPlatformBridge(api), sidecar: readySidecar, api };
}

function mockBackendFetch(options?: { failDashboard?: boolean }) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/api/health")) {
      return new Response(
        JSON.stringify({ ok: true, status: "ok", version: "1.28.0", port: 45678 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/api/dashboard")) {
      if (options?.failDashboard) {
        return new Response("Not Found", { status: 404 });
      }
      return new Response(
        JSON.stringify({
          stats: {
            tags: 4826,
            characters: 36,
            recipes: 128,
            images: 1940,
            workflows: 24,
            loras: 312,
            comfy_scripts: 2,
          },
          recent_recipes: [
            {
              id: 1,
              name: "月下圣殿 · 礼服概念 v3",
              model: "Illustrious XL",
              updated_at: "2026-12-01 10:12",
            },
          ],
          recent_characters: [],
          recent_images: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/api/comfy-deploy/scripts")) {
      return new Response(
        JSON.stringify({
          scripts: [
            {
              id: 7,
              name: "comfy_flux_studio.py",
              file_path: "D:/scripts/comfy_flux_studio.py",
              app_name: "demo-comfy-flux",
              volume_name: "demo-vol",
              gpu_type: "L40S",
              last_deploy_url: "",
              last_deploy_at: "",
              notes: "",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/api/comfy-deploy/containers")) {
      return new Response(JSON.stringify({ containers: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/api/comfy-deploy/jobs")) {
      return new Response(
        JSON.stringify({
          jobs: [
            {
              id: 101,
              script_id: 7,
              action: "deploy",
              action_label: "部署脚本",
              status: "succeeded",
              status_label: "已完成",
              command: "modal deploy comfy_flux_studio.py",
              exit_code: 0,
              result_url: "",
              error_message: "",
              created_at: "2026-12-01 10:15",
              updated_at: "2026-12-01 10:16",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/api/update/check")) {
      return new Response(JSON.stringify({ status: "up_to_date" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("{}", { status: 200 });
  });
}

function renderAppShell(options?: {
  mode?: "desktop" | "web";
  initialRoute?: string;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: 0 } },
  });
  const mode = options?.mode ?? "desktop";
  const desktopSetup = mode === "desktop" ? createTestDesktopBridge() : null;
  const bridge = desktopSetup ? desktopSetup.bridge : createPlatformBridge(null);

  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[options?.initialRoute ?? "/"]}>
        <AppContent
          bridge={bridge}
          initialSidecarStatus={desktopSetup?.sidecar}
          initialApiBaseUrl={desktopSetup ? "http://127.0.0.1:45678" : ""}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  return { ...view, desktopSetup, queryClient };
}

describe("方案 B 双轨 IDE 工作台 AppShell 交互测试", () => {
  beforeEach(() => {
    mockBackendFetch();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("正确渲染方案 B 结构、桌面窗口控制按钮及首页总览核心计数卡", async () => {
    renderAppShell({ mode: "desktop" });

    expect(screen.getByTestId("app-titlebar")).toBeInTheDocument();
    expect(screen.getByTestId("desktop-window-controls")).toBeInTheDocument();
    expect(screen.getByTestId("activity-rail")).toBeInTheDocument();
    expect(screen.getByTestId("context-sidebar")).toHaveAttribute("data-open", "true");
    expect(screen.getByTestId("terminal-dock")).toHaveAttribute("data-open", "false");

    await waitFor(() => {
      expect(screen.getByText("4,826")).toBeInTheDocument();
      expect(screen.getByText("月下圣殿 · 礼服概念 v3")).toBeInTheDocument();
    });
  });

  it("Web 模式下自动隐藏窗口控制按钮并展示 Web 模式徽标", async () => {
    renderAppShell({ mode: "web" });

    expect(screen.queryByTestId("desktop-window-controls")).not.toBeInTheDocument();
    expect(await screen.findByTestId("web-mode-badge")).toHaveTextContent("Web 模式");
    await waitFor(() => {
      expect(screen.getByText("4,826")).toBeInTheDocument();
    });
  });

  it("点击主域图标可切换上下文域（含云端脚本列表），再次点击当前域可折叠/展开二级面板", async () => {
    renderAppShell({ mode: "desktop" });

    const sidebar = screen.getByTestId("context-sidebar");
    expect(sidebar).toHaveAttribute("data-open", "true");

    // 再次点击当前已激活的「创作域」图标 -> 折叠二级面板
    fireEvent.click(screen.getByTestId("rail-domain-create"));
    expect(sidebar).toHaveAttribute("data-open", "false");

    // 再次点击 -> 展开二级面板
    fireEvent.click(screen.getByTestId("rail-domain-create"));
    expect(sidebar).toHaveAttribute("data-open", "true");

    // 切换到「云端域」 -> 展示 ComfyApp 部署与已登记部署脚本
    fireEvent.click(screen.getByTestId("rail-domain-cloud"));
    await waitFor(() => {
      expect(screen.getByTestId("sidebar-comfy-script-7")).toHaveTextContent(
        "comfy_flux_studio.py",
      );
    });

    // 主工作区已升级为 M1 原生 React ComfyApp 部署驾驶舱
    expect(await screen.findByTestId("comfy-deploy-page")).toBeInTheDocument();
  });

  it("底部终端 Dock 默认折叠，支持一键展开、页签切换与再次收起", async () => {
    renderAppShell({ mode: "desktop" });

    const dock = screen.getByTestId("terminal-dock");
    expect(dock).toHaveAttribute("data-open", "false");
    expect(screen.queryByTestId("terminal-dock-body")).not.toBeInTheDocument();

    // 展开终端 Dock
    fireEvent.click(screen.getByTestId("dock-toggle-btn"));
    expect(dock).toHaveAttribute("data-open", "true");
    expect(screen.getByTestId("terminal-dock-body")).toBeInTheDocument();

    // 验证全局作业日志拉取显示
    await waitFor(() => {
      expect(screen.getByText("部署脚本")).toBeInTheDocument();
    });

    // 切换到 Sidecar 状态页签
    fireEvent.click(screen.getByTestId("dock-tab-sidecar"));
    expect(screen.getByText(/本地后端就绪/)).toBeInTheDocument();

    // 收起终端 Dock
    fireEvent.click(screen.getByTestId("dock-toggle-btn"));
    expect(dock).toHaveAttribute("data-open", "false");
  });

  it("拖拽期间卸载会清除指针监听器与全局快捷键", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const view = renderAppShell({ mode: "web" });
    fireEvent.click(screen.getByTestId("dock-toggle-btn"));
    fireEvent.pointerDown(screen.getByRole("separator", { name: "拖拽调整终端高度" }), { clientY: 500 });
    view.unmount();
    for (const type of ["pointermove", "pointerup", "pointercancel", "keydown"]) {
      const listeners = add.mock.calls.filter(([event]) => event === type);
      expect(listeners.length).toBeGreaterThan(0);
      for (const [event, listener] of listeners) {
        expect(remove.mock.calls.some(([removedEvent, removedListener]) => removedEvent === event && removedListener === listener)).toBe(true);
      }
    }
  });

  it("全局 Ctrl+K 命令面板支持打开、过滤与键盘上下选择回车执行", async () => {
    renderAppShell({ mode: "desktop" });

    // 触发 Ctrl+K
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = await screen.findByTestId("command-palette-input");
    expect(input).toBeInTheDocument();

    // 过滤到 LoRA 库并回车跳转 -> 渲染 M1 原生 LoRA 库页面
    fireEvent.change(input, { target: { value: "LoRA" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(screen.queryByTestId("command-palette")).not.toBeInTheDocument();
      expect(screen.getByTestId("loras-page")).toBeInTheDocument();
    });

    // 过滤到抽卡工坊并跳转 -> 渲染 M3 原生抽卡承载页（无边框 /gacha + 原生顶栏）
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const inputGacha = await screen.findByTestId("command-palette-input");
    fireEvent.change(inputGacha, { target: { value: "抽卡工坊" } });
    fireEvent.keyDown(inputGacha, { key: "Enter" });
    await waitFor(() => {
      expect(screen.getByTestId("gacha-page")).toBeInTheDocument();
      const iframe = screen.getByTitle("抽卡工坊") as HTMLIFrameElement;
      expect(iframe.src).toContain("/gacha?embed=1");
    });

    // 通过命令面板快速开关底部终端 Dock
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input2 = await screen.findByTestId("command-palette-input");
    fireEvent.change(input2, { target: { value: "展开底部终端" } });
    fireEvent.keyDown(input2, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByTestId("terminal-dock")).toHaveAttribute("data-open", "true");
    });
  });

  it("仪表盘接口尚未联调（404）时优雅展示离线提示而不崩溃", async () => {
    vi.restoreAllMocks();
    mockBackendFetch({ failDashboard: true });

    renderAppShell({ mode: "web" });

    await waitFor(() => {
      expect(screen.getByTestId("dashboard-offline-notice")).toBeInTheDocument();
    });
  });

  it("活跃容器同步计费提醒且查询暂时失败不清空已知状态", async () => {
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/health")) {
        return new Response(
          JSON.stringify({ ok: true, status: "ok", version: "1.28.0", port: 45678 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/comfy-deploy/containers")) {
        return new Response(
          JSON.stringify({
            containers: [
              {
                container_id: "ta-demo-01",
                app_id: "ap-demo",
                app_name: "demo-comfy-flux",
                state: "running",
                start_time: "2026-12-01 10:00",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/dashboard")) {
        return new Response(JSON.stringify({ stats: { tags: 10 } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ scripts: [], jobs: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const { desktopSetup, queryClient } = renderAppShell({ mode: "desktop" });

    await waitFor(() => {
      expect(screen.getByTestId("billing-status-pill")).toHaveTextContent(
        "云端计费 · 1 容器",
      );
      expect(desktopSetup?.api.updateBillingStatus).toHaveBeenCalledWith({
        activeContainers: 1,
        summary: "demo-comfy-flux",
      });
    });
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response("暂时不可用", { status: 503 }));
    await act(async () => { await queryClient.refetchQueries({ queryKey: ["comfy-containers"] }); });
    expect(screen.getByTestId("billing-status-pill")).toHaveTextContent("云端计费 · 1 容器");
  });

  it("桌面端 Sidecar 启动失败时展示友好错误诊断视图与重试入口", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: 0 } },
    });
    const errorSidecar: SidecarStatus = {
      state: "error",
      apiBaseUrl: "",
      port: null,
      pid: null,
      pythonExe: null,
      errorMessage: "未找到可用的 Python 3.11+ 解释器",
      logs: [
        {
          timestamp: "10:05:00",
          stream: "stderr",
          message: "[find_python] 未找到 Python 3.11 或更高版本",
        },
      ],
      startedAt: "2026-12-01T10:05:00.000Z",
    };

    const api: WardrobeDesktopApi = {
      isDesktop: true,
      getApiBaseUrl: vi.fn().mockResolvedValue(""),
      getSidecarStatus: vi.fn().mockResolvedValue(errorSidecar),
      restartSidecar: vi.fn().mockResolvedValue(errorSidecar),
      selectBackendRoot: vi.fn().mockResolvedValue({
        canceled: false,
        backendRoot: "D:\\tag_manager",
        errorMessage: null,
        status: errorSidecar,
      }),
      minimize: vi.fn().mockResolvedValue(undefined),
      toggleMaximize: vi.fn().mockResolvedValue(false),
      close: vi.fn().mockResolvedValue(undefined),
      isMaximized: vi.fn().mockResolvedValue(false),
      onMaximizeChange: vi.fn().mockReturnValue(() => {}),
      pickFile: vi.fn().mockResolvedValue([]),
      pickDirectory: vi.fn().mockResolvedValue(null),
      pickAndReadSafetensorsHeaders: vi.fn().mockResolvedValue([]),
      readSafetensorsHeader: vi.fn().mockResolvedValue({
        filename: "demo.safetensors",
        header_b64: "",
      }),
      showItemInFolder: vi.fn().mockResolvedValue(false),
      openExternal: vi.fn().mockResolvedValue(true),
      updateBillingStatus: vi.fn().mockResolvedValue(undefined),
    };

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/"]}>
          <AppContent
            bridge={createPlatformBridge(api)}
            initialSidecarStatus={errorSidecar}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("sidecar-error-view")).toBeInTheDocument();
    expect(screen.getByText(/未找到可用的 Python 3\.11\+ 解释器/)).toBeInTheDocument();
    expect(screen.getByText(/未找到 Python 3\.11 或更高版本/)).toBeInTheDocument();
    const selectRootBtn = screen.getByTestId("select-backend-root-btn");
    expect(selectRootBtn).toHaveTextContent("选择后端项目目录（tag_manager）并重试");
    fireEvent.click(selectRootBtn);
    await waitFor(() => {
      expect(api.selectBackendRoot).toHaveBeenCalledTimes(1);
    });
  });
});
