import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidecarStatus, WardrobeDesktopApi } from "../electron/types";
import { AppContent } from "../renderer/src/App";
import { createPlatformBridge } from "../renderer/src/platform/bridge";
import { GPU_PRICING, getGpuPricing, fetchComfyBilling } from "../renderer/src/features/comfy-deploy/api";
import { parseContainerStart, useContainerCosts } from "../renderer/src/features/comfy-deploy/billing";
import { renderHook } from "@testing-library/react";

class MockEventSource {
  static instances: MockEventSource[] = [];
  static CLOSED = 2;

  readonly url: string;
  readyState = 1;
  closed = false;
  onerror: ((ev: Event) => void) | null = null;
  private listeners = new Map<string, Array<(ev: MessageEvent<string>) => void>>();

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, cb: (ev: MessageEvent<string>) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(cb);
    this.listeners.set(type, arr);
  }

  emit(type: string, data: unknown) {
    const ev = { data: JSON.stringify(data) } as MessageEvent<string>;
    for (const cb of this.listeners.get(type) ?? []) {
      cb(ev);
    }
  }

  close() {
    this.closed = true;
    this.readyState = MockEventSource.CLOSED;
  }
}

const SAMPLE_PARSED = {
  script: {
    id: 7,
    name: "comfy_flux_studio.py",
    file_path: "D:/scripts/comfy_flux_studio.py",
    app_name: "demo-comfy-flux",
    volume_name: "demo-vol-cache",
    gpu_type: "L40S",
    last_deploy_url: "",
    last_deploy_at: "",
    notes: "",
    is_busy: false,
  },
  file_hash: "abcdef1234567890",
  file_mtime: 1700000000,
  file_size: 2048,
  backups_count: 1,
  parsed: {
    newline: "LF",
    scalars: {
      gpu_type: "L40S",
      app_name: "demo-comfy-flux",
      volume_name: "demo-vol-cache",
      sage_version: "2.1.1",
      comfyui_commit: "abc123",
      kjnodes_commit: null,
      krea2edit_commit: null,
      encrypt_video_node_url: null,
      comfyui_port: 8188,
      timeout_seconds: 3600,
      scaledown_window_seconds: 300,
      max_containers: 1,
    },
    scalar_fields: {
      gpu_type: { present: true, value: "L40S", source_kind: "constant", symbol_name: "GPU_TYPE" },
      app_name: { present: true, value: "demo-comfy-flux", source_kind: "constant", symbol_name: "APP_NAME" },
      volume_name: { present: true, value: "demo-vol-cache", source_kind: "constant", symbol_name: "MODEL_VOLUME_NAME" },
      comfyui_port: { present: true, value: 8188, source_kind: "constant", symbol_name: "COMFYUI_PORT" },
      timeout_seconds: { present: true, value: 3600, source_kind: "constant", symbol_name: "FUNCTION_TIMEOUT_SECONDS" },
      scaledown_window_seconds: { present: true, value: 300, source_kind: "constant", symbol_name: "SCALEDOWN_WINDOW_SECONDS" },
    },
    gpu_options: ["L4", "L40S", "H100", "RTX-PRO-6000"],
    gpu_arch_map: {
      L4: "sm_89",
      L40S: "sm_89",
      H100: "sm_90",
      "RTX-PRO-6000": "sm_120",
    },
    has_gpu_arch_map: true,
    volumes: [{ var_name: "model_vol", name: "demo-vol-cache", const_name: "MODEL_VOLUME_NAME", is_primary: true }],
    custom_nodes: ["https://github.com/ltdrdata/ComfyUI-Manager.git"],
    has_custom_nodes: true,
    custom_nodes_editable: true,
    model_mode: "single_group",
    model_groups: [
      {
        name: "model_configs",
        label: "模型清单 (model_configs)",
        item_format: "tuple",
        path_key: "path",
        editable: true,
        count: 1,
        category_counts: { checkpoints: 1 },
        items: [
          {
            url: "https://example.invalid/models/demo_xl.safetensors",
            url_is_none: false,
            filename: "demo_xl.safetensors",
            path: "models/checkpoints/demo_xl.safetensors",
            category: "checkpoints",
            category_label: "主模型 (checkpoints)",
          },
        ],
      },
    ],
    total_models: 1,
    category_counts: { checkpoints: 1 },
    category_labels: { checkpoints: "主模型 (checkpoints)" },
    has_run_download: true,
    run_download_supports_force: true,
    warnings: [],
  },
};

function setupComfyMocks(options?: { conflictOnSave?: boolean; hasRunDownload?: boolean; supportsForceDownload?: boolean; activeContainer?: boolean; deployUrl?: string }) {
  let creditLimit = 30;
  const script = { ...SAMPLE_PARSED.script, last_deploy_url: options?.deployUrl ?? "" };
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();

    if (url.includes("/api/comfy-deploy/config")) {
      if (method === "PUT") creditLimit = JSON.parse(String(init?.body)).monthly_credit_limit_usd ?? creditLimit;
      return new Response(JSON.stringify({ modal_bin: "", proxy: "", warmup_timeout_sec: 60, warmup_retries: 6, max_backups_per_script: 30, monthly_credit_limit_usd: creditLimit }), { status: 200 });
    }
    if (url.includes("/api/comfy-deploy/billing")) {
      const cycle = new URL(url, "http://localhost").searchParams.get("cycle") || "this month";
      const credits = cycle === "last month" ? 5 : 10.83;
      return new Response(JSON.stringify({
        cycle, metered_cost: 22.63, billed_cost: 0, credits_used: credits,
        monthly_credit_limit_usd: creditLimit, estimated_remaining_credits: Math.max(0, creditLimit - credits),
        compute_cost: 10.83227353, storage_cost: 11.80141498, free_storage_offset: 11.80141498,
        network_egress_cost: 0.00125889, network_egress_offset: 0.00125889,
        adjustments: {}, metered_cost_breakdown: {}, fetched_at: new Date().toISOString(),
      }), { status: 200 });
    }
    if (url.includes("/api/health")) {
      return new Response(JSON.stringify({ ok: true, status: "ok", version: "1.28.0" }), { status: 200 });
    }
    if (url.includes("/api/update/check")) {
      return new Response(JSON.stringify({ status: "up_to_date" }), { status: 200 });
    }
    if (url.includes("/api/comfy-deploy/env")) {
      return new Response(
        JSON.stringify({
          available: true,
          modal_version: "1.5.0",
          current_profile: "default",
          profiles: [{ name: "default", active: true, workspace: "demo-ws" }],
          config: { modal_bin: "", proxy: "", warmup_timeout_sec: 60, warmup_retries: 6, max_backups_per_script: 30 },
          message: "Modal CLI 1.5.0 就绪",
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/comfy-deploy/apps")) {
      return new Response(
        JSON.stringify({
          apps: [{ app_id: "ap-demo1", name: "demo-comfy-flux", state: "deployed", tasks: 1, created_at: "2026-12-01" }],
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/comfy-deploy/containers")) {
      return new Response(JSON.stringify({ containers: options?.activeContainer ? [{ container_id: "ct-live", app_id: "ap-demo1", app_name: "demo-comfy-flux", state: "running", start_time: "2m ago" }] : [] }), { status: 200 });
    }
    if (url.includes("/api/comfy-deploy/scripts/7/parsed")) {
      return new Response(JSON.stringify({
        ...SAMPLE_PARSED,
        script,
        parsed: {
          ...SAMPLE_PARSED.parsed,
          has_run_download: options?.hasRunDownload ?? true,
          run_download_supports_force: options?.supportsForceDownload ?? true,
        },
      }), { status: 200 });
    }
    if (url.includes("/api/comfy-deploy/scripts/7/jobs") && method === "POST") {
      const payload = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({
        job: {
          id: 89,
          script_id: 7,
          action: payload.action,
          action_label: payload.action,
          status: "queued",
          status_label: "等待执行",
          is_terminal: false,
          can_cancel: true,
        },
      }), { status: 200 });
    }
    if (url.includes("/api/comfy-deploy/scripts/7/preview-diff") && method === "POST") {
      return new Response(
        JSON.stringify({
          has_changes: true,
          added_lines: 1,
          removed_lines: 1,
          diff: '--- comfy_flux_studio.py (当前)\n+++ comfy_flux_studio.py (修改预览)\n@@ -10,1 +10,1 @@\n-GPU_TYPE = "L40S"\n+GPU_TYPE = "H100"',
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/comfy-deploy/scripts/7/save-visual") && method === "POST") {
      if (options?.conflictOnSave) {
        return new Response(
          JSON.stringify({
            error: { code: "conflict", message: "脚本文件已被外部修改，请先刷新最新内容后再保存" },
          }),
          { status: 409 },
        );
      }
      return new Response(
        JSON.stringify({
          changed: true,
          script: SAMPLE_PARSED.script,
          file_hash: "new_hash_999",
          file_mtime: 1700000100,
          parsed: SAMPLE_PARSED.parsed,
          message: "配置已保存并自动备份",
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/comfy-deploy/scripts/7/source")) {
      return new Response(
        JSON.stringify({
          script: SAMPLE_PARSED.script,
          source: 'GPU_TYPE = "L40S"\nAPP_NAME = "demo-comfy-flux"\n',
          file_hash: "abcdef1234567890",
          file_mtime: 1700000000,
          file_size: 48,
          syntax_ok: true,
          syntax_error: "",
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/comfy-deploy/scripts/7/backups/bk_001.py/diff")) {
      return new Response(
        JSON.stringify({
          backup_id: "bk_001.py",
          has_changes: true,
          added_lines: 1,
          removed_lines: 1,
          diff: '--- 当前\n+++ bk_001.py\n@@ -1,1 +1,1 @@\n-GPU_TYPE = "L40S"\n+GPU_TYPE = "L4"',
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/comfy-deploy/scripts/7/backups")) {
      return new Response(
        JSON.stringify({
          backups: [
            {
              backup_id: "bk_001.py",
              size: 1024,
              hash: "112233445566",
              created_at: "2026-12-01 09:00:00",
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/comfy-deploy/scripts")) {
      return new Response(JSON.stringify({ scripts: [script] }), { status: 200 });
    }
    if (url.includes("/api/comfy-deploy/jobs")) {
      return new Response(
        JSON.stringify({
          jobs: [
            {
              id: 88,
              script_id: 7,
              action: "deploy",
              action_label: "部署应用",
              status: "running",
              status_label: "执行中",
              command: "modal deploy comfy_flux_studio.py",
              exit_code: null,
              result_url: "",
              error_message: "",
              created_at: "2026-12-01 10:10:00",
              updated_at: "2026-12-01 10:10:02",
              can_cancel: true,
              is_terminal: false,
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 200 });
  });
  return fetchSpy;
}

function renderComfyApp(initialRoute = "/comfy-deploy?script=7") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: 0 } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialRoute]}>
        <AppContent bridge={createPlatformBridge(null)} initialApiBaseUrl="" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("ComfyApp 部署驾驶舱原生页面测试", () => {
  const origEventSource = globalThis.EventSource;

  beforeEach(() => {
    MockEventSource.instances = [];
    (globalThis as unknown as { EventSource: typeof MockEventSource }).EventSource =
      MockEventSource;
  });

  afterEach(() => {
    (globalThis as unknown as { EventSource: typeof EventSource }).EventSource =
      origEventSource;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("展示显卡每小时与每秒单价、显存和架构", async () => {
    setupComfyMocks();
    renderComfyApp();
    expect(await screen.findByText(/48GB · ~\$1.99\/h/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("comfy-subtab-visual"));
    const card = await screen.findByTestId("gpu-option-L40S");
    expect(card).toHaveTextContent("48GB · sm_89");
    expect(card).toHaveTextContent("~$1.99/h");
    expect(card).toHaveTextContent("$0.000553/s");
    expect(screen.getByText(/容器运行时另计 CPU/)).toBeInTheDocument();
    expect(GPU_PRICING.B300).toEqual({ usd_per_second: 0.002497, memory_gb: 288, architecture: "sm_103" });
    expect(getGpuPricing("A10G")).toEqual(getGpuPricing("A10"));
    expect(getGpuPricing("H100:2")?.usd_per_second).toBe(0.002384);
    expect(getGpuPricing("unknown")).toBeNull();
  });

  it("查询账单、保存额度基准并切换上月与刷新", async () => {
    const fetchSpy = setupComfyMocks();
    renderComfyApp();
    expect(await screen.findByTestId("billing-remaining")).toHaveTextContent("$19.17 / $30.00");
    expect(screen.getByTestId("comfy-billing-card")).toHaveTextContent("免费存储已抵扣 $11.80");
    expect(screen.getByRole("progressbar", { name: "额度使用进度" })).toHaveAttribute("aria-valuenow", "36.1");
    fireEvent.click(screen.getByRole("button", { name: "$100 Team" }));
    await waitFor(() => expect(screen.getByTestId("billing-remaining")).toHaveTextContent("$89.17 / $100.00"));
    const custom = screen.getByLabelText("自定义月度额度上限");
    fireEvent.change(custom, { target: { value: "12.5" } });
    fireEvent.click(screen.getByRole("button", { name: "保存额度上限" }));
    await waitFor(() => expect(screen.getByTestId("billing-remaining")).toHaveTextContent("$1.67 / $12.50"));
    fireEvent.click(screen.getByRole("button", { name: "上月" }));
    await waitFor(() => expect(screen.getByTestId("billing-remaining")).toHaveTextContent("$7.50 / $12.50"));
    fireEvent.click(screen.getByRole("button", { name: "$30 Starter" }));
    await waitFor(() => expect(screen.getByTestId("billing-remaining")).toHaveTextContent("$25.00 / $30.00"));
    fireEvent.click(screen.getByRole("button", { name: "本月" }));
    await waitFor(() => expect(screen.getByTestId("billing-remaining")).toHaveTextContent("$19.17 / $30.00"));
    await waitFor(() => expect(screen.getByRole("button", { name: "刷新账单" })).toBeEnabled());
    const previousCalls = fetchSpy.mock.calls.filter(([url]) => String(url).includes("billing?")).length;
    fireEvent.click(screen.getByRole("button", { name: "刷新账单" }));
    await waitFor(() => expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes("billing?")).length).toBeGreaterThan(previousCalls));
    expect(fetchSpy).toHaveBeenCalledWith("/api/comfy-deploy/config", expect.objectContaining({ method: "PUT", body: JSON.stringify({ monthly_credit_limit_usd: 100 }) }));
  });

  it("在驾驶舱与容器表格展示实时GPU费用", async () => {
    setupComfyMocks({ activeContainer: true });
    renderComfyApp();
    const estimate = await screen.findByTestId("billing-live-estimate");
    await waitFor(() => expect(estimate).toHaveTextContent("~$0.0664"));
    expect(estimate).toHaveTextContent("~$1.99/h");
    expect(estimate).toHaveTextContent("0小时 2分钟");
    expect(estimate).toHaveTextContent("~$19.10");
    expect(screen.getByTestId("container-cost-ct-live")).toHaveTextContent("~$0.0664");
    fireEvent.click(screen.getByRole("button", { name: "上月" }));
    await waitFor(() => expect(screen.getByTestId("billing-live-estimate")).toHaveTextContent("当前活跃容器估算不计入上月账单"));
    expect(screen.getByTestId("billing-live-estimate")).not.toHaveTextContent("扣减在途后预计剩余额度");
  });

  it("账单返回格式异常时报告查询错误", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    await expect(fetchComfyBilling("", "this month")).rejects.toThrow("Modal 账单返回了无法解析的金额或数据格式");
  });

  it("解析启动时间并每秒累计费用，刷新容器数据不会重置起算时间", () => {
    vi.useFakeTimers();
    const now = Date.parse("2026-12-10T12:00:00Z");
    vi.setSystemTime(now);
    expect(parseContainerStart("2m ago", now)).toBe(now - 120000);
    expect(parseContainerStart("1h 12m", now)).toBe(now - 4320000);
    expect(parseContainerStart("45s", now)).toBe(now - 45000);
    expect(parseContainerStart("2026-12-10T11:00:00Z", now)).toBe(now - 3600000);
    expect(parseContainerStart("unavailable", now)).toBeNull();
    const containers = [{ container_id: "ct-clock", app_id: "ap", app_name: "demo-comfy-flux", state: "running", start_time: "2m ago" }];
    const hook = renderHook(({ items }) => useContainerCosts(items, [SAMPLE_PARSED.script], SAMPLE_PARSED.script, "L40S", []), { initialProps: { items: containers } });
    expect(hook.result.current[0].cost).toBeCloseTo(0.06636);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(hook.result.current[0].elapsedSeconds).toBe(121);
    expect(hook.result.current[0].cost).toBeCloseTo(0.066913);
    hook.rerender({ items: [...containers] });
    expect(hook.result.current[0].elapsedSeconds).toBe(121);
    const unknown = [{ ...containers[0], container_id: "ct-unknown", start_time: "unavailable" }];
    hook.rerender({ items: unknown });
    expect(hook.result.current[0].detectedStart).toBe(true);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(hook.result.current[0].elapsedSeconds).toBe(2);
    hook.unmount();
  });

  it("按容器所属脚本匹配GPU，支持通过App ID查找，未知价格保留提示", () => {
    const scripts = [SAMPLE_PARSED.script, { ...SAMPLE_PARSED.script, id: 8, app_name: "other-app", gpu_type: "H100" }];
    const items = [
      { container_id: "ct-other", app_id: "ap-other", app_name: "", state: "running", start_time: "45s" },
      { container_id: "ct-current", app_id: "ap-current", app_name: "demo-comfy-flux", state: "running", start_time: "45s" },
    ];
    const apps = [{ app_id: "ap-other", name: "other-app", state: "deployed", tasks: 1, created_at: "", stopped_at: "" }];
    const hook = renderHook(() => useContainerCosts(items, scripts, SAMPLE_PARSED.script, "unknown", apps));
    expect(hook.result.current[0].gpu).toBe("H100");
    expect(hook.result.current[0].cost).toBeCloseTo(45 * 0.001192);
    expect(hook.result.current[1].rate).toBeNull();
    hook.unmount();
  });

  it("部署菜单说明常规部署、强制重建和预下载的用途", async () => {
    const fetchSpy = setupComfyMocks();
    const user = userEvent.setup();
    renderComfyApp();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "选择部署脚本" })).toHaveValue("7"));
    expect(screen.getByTestId("comfy-deploy-primary-btn")).toHaveAttribute("title", "常规部署：复用云端镜像缓存快速发布应用，日常改参数或启动直接点此按钮");
    await user.click(screen.getByTestId("comfy-deploy-split-menu"));
    expect(await screen.findByRole("menu")).toHaveClass("w-[320px]");
    expect(screen.getByText("跳过云端镜像缓存并重新安装全部环境，适合更新插件或环境损坏时使用，耗时更长。")).toBeInTheDocument();
    expect(screen.getByText("只把脚本登记的模型提前下载到云端缓存目录，不启动完整服务；已存在文件默认跳过。")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "强制重下已有模型（--force-download）" })).toHaveAccessibleDescription("勾选后再点上方预下载模型，会覆盖重下云端同名文件；仅模型损坏或换版本时开启。");
    await user.click(screen.getByRole("menuitem", { name: /强制重建/ }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
      "/api/comfy-deploy/scripts/7/jobs",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ action: "deploy_force" }) }),
    ));
  });

  it.each([false, true])("预下载提交 force_download=%s，切换整行复选框不关闭菜单", async (forceDownload) => {
    const fetchSpy = setupComfyMocks();
    const user = userEvent.setup();
    renderComfyApp();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "选择部署脚本" })).toHaveValue("7"));
    await user.click(screen.getByTestId("comfy-deploy-split-menu"));
    const checkbox = await screen.findByRole("checkbox", { name: "强制重下已有模型（--force-download）" });
    expect(checkbox).not.toBeChecked();
    if (forceDownload) {
      const description = screen.getByText("勾选后再点上方预下载模型，会覆盖重下云端同名文件；仅模型损坏或换版本时开启。");
      await user.click(description);
      expect(checkbox).toBeChecked();
      expect(screen.getByRole("menu")).toBeInTheDocument();
      await user.click(checkbox);
      expect(checkbox).not.toBeChecked();
      await user.click(screen.getByText("强制重下已有模型（--force-download）"));
      expect(checkbox).toBeChecked();
      expect(screen.getByRole("menu")).toBeInTheDocument();
    }
    await user.click(screen.getByRole("menuitem", { name: /预下载模型/ }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
      "/api/comfy-deploy/scripts/7/jobs",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ action: "run_download", force_download: forceDownload }) }),
    ));
  });

  it("脚本缺少 run_download 时说明原因并禁用预下载", async () => {
    const fetchSpy = setupComfyMocks({ hasRunDownload: false, supportsForceDownload: false });
    const user = userEvent.setup();
    renderComfyApp();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "选择部署脚本" })).toHaveValue("7"));
    await user.click(screen.getByTestId("comfy-deploy-split-menu"));
    const downloadItem = await screen.findByRole("menuitem", { name: /预下载模型/ });
    await waitFor(() => expect(downloadItem).toHaveTextContent("当前脚本未定义 run_download 函数，暂不可用。"));
    expect(downloadItem).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("checkbox", { name: /force-download/ })).not.toBeInTheDocument();
    expect(fetchSpy.mock.calls.some(([input, init]) => String(input).endsWith("/scripts/7/jobs") && init?.method === "POST")).toBe(false);
  });

  it("支持问号访问地址说明卡片与停止计费二次确认弹窗", async () => {
    setupComfyMocks();
    renderComfyApp();

    expect(await screen.findByTestId("comfy-deploy-page")).toBeInTheDocument();

    // 点击 `?` 问号图标按钮弹出完整说明卡（含 -generate 注意事项，无真实域名）
    const helpBtn = await screen.findByTestId("cockpit-url-help-btn");
    fireEvent.click(helpBtn);
    const helpCard = await screen.findByTestId("deploy-url-help-card");
    expect(helpCard).toHaveTextContent("部署访问地址说明");
    expect(helpCard).toHaveTextContent("为什么初次登记可能为空");
    expect(helpCard).toHaveTextContent("-generate");

    // 点击唯一红色危险按钮「停止计费」必须弹出二次确认框
    fireEvent.click(screen.getByTestId("comfy-stop-billing-btn"));
    const confirmDialog = await screen.findByTestId("comfy-confirm-dialog");
    expect(confirmDialog).toHaveTextContent("确认停止云端计费");
    expect(confirmDialog).toHaveTextContent("modal app stop -y demo-comfy-flux");
  });

  it("支持 GPU 切卡动态 sm_xx、右侧 Drawer 模型编辑、Diff 弹窗与 409 冲突横幅", async () => {
    setupComfyMocks({ conflictOnSave: true });
    renderComfyApp();

    await screen.findByTestId("comfy-deploy-page");
    fireEvent.click(screen.getByTestId("comfy-subtab-visual"));

    // 切卡到 H100，检查动态架构 sm_90
    const h100Btn = await screen.findByTestId("gpu-option-H100");
    fireEvent.click(h100Btn);
    expect(screen.getByTestId("selected-gpu-arch")).toHaveTextContent("H100 · sm_90");

    // 点击模型行滑出右侧 Drawer 编辑三元组
    const modelRow = screen.getByTestId("model-row-model_configs-0");
    fireEvent.click(modelRow);
    expect(await screen.findByTestId("model-editor-drawer")).toBeInTheDocument();

    const filenameInput = screen.getByTestId("drawer-model-filename");
    fireEvent.change(filenameInput, { target: { value: "updated_xl.safetensors" } });
    fireEvent.click(screen.getByTestId("drawer-save-model-btn"));

    await waitFor(() => {
      expect(screen.queryByTestId("model-editor-drawer")).not.toBeInTheDocument();
      expect(screen.getByText("updated_xl.safetensors")).toBeInTheDocument();
    });

    // 预览 Diff 弹窗
    fireEvent.click(screen.getByTestId("preview-visual-diff-btn"));
    const diffModal = await screen.findByTestId("comfy-diff-modal");
    expect(diffModal).toHaveTextContent('GPU_TYPE = "H100"');
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    // 模拟保存触发 409 乐观锁冲突横幅
    fireEvent.click(screen.getByTestId("save-visual-btn"));
    const conflictBanner = await screen.findByTestId("visual-conflict-banner");
    expect(conflictBanner).toHaveTextContent("HTTP 409");
    expect(conflictBanner).toHaveTextContent("脚本文件已被外部修改");
  });

  it("驾驶舱 SSE 日志流不强行弹开底部 Dock，手动展开同步显示，并在 done 后自动刷新作业表与断连清理", async () => {
    const fetchSpy = setupComfyMocks();
    const view = renderComfyApp();

    const jobRow = await screen.findByTestId("comfy-job-row-88");
    fireEvent.click(jobRow);

    await waitFor(() => {
      expect(MockEventSource.instances.length).toBe(1);
    });
    const es = MockEventSource.instances[0];
    expect(es.url).toContain("/api/comfy-deploy/jobs/88/stream");

    act(() => {
      es.emit("status", { job: { id: 88, status: "running", status_label: "执行中", is_terminal: false } });
      es.emit("log", { seq: 1, line: "[deploy] Building image layer 1/3..." });
      es.emit("log", { seq: 2, line: "[deploy] App deployed successfully" });
    });

    // 页内紧凑终端收到日志且底部 TerminalDock 保持折叠，避免双终端刷屏
    expect(screen.getByTestId("cockpit-terminal-output")).toHaveTextContent(
      "[deploy] Building image layer 1/3...",
    );
    expect(screen.getByTestId("terminal-dock")).toHaveAttribute("data-open", "false");

    // 用户手动点击「底部 Dock」按钮后再展开同步查看
    fireEvent.click(screen.getByTestId("cockpit-open-dock-btn"));
    expect(screen.getByTestId("terminal-dock")).toHaveAttribute("data-open", "true");
    expect(screen.getByTestId("dock-live-stream")).toHaveTextContent(
      "[deploy] App deployed successfully",
    );

    // 收到 done 事件后自动关闭 EventSource 并触发 ["comfy-jobs", "scoped", ...] 作业历史表自动刷新
    const isScopedJobsCall = (input: unknown) => {
      const url = String(input);
      return url.includes("/api/comfy-deploy/jobs") && url.includes("script_id=7");
    };
    const scopedJobsCallsBeforeDone = fetchSpy.mock.calls.filter(([input]) =>
      isScopedJobsCall(input),
    ).length;
    expect(scopedJobsCallsBeforeDone).toBeGreaterThan(0);
    act(() => {
      es.emit("done", { job: { id: 88, status: "succeeded", status_label: "已完成", is_terminal: true } });
    });
    expect(es.closed).toBe(true);
    await waitFor(() => {
      const scopedJobsCallsAfterDone = fetchSpy.mock.calls.filter(([input]) =>
        isScopedJobsCall(input),
      ).length;
      expect(scopedJobsCallsAfterDone).toBeGreaterThan(scopedJobsCallsBeforeDone);
    });

    // 切换到「实时应用日志」并验证卸载时自动断连清理
    fireEvent.click(screen.getByTestId("start-app-logs-btn"));
    await waitFor(() => {
      expect(MockEventSource.instances.length).toBe(2);
    });
    const appLogEs = MockEventSource.instances[1];
    expect(appLogEs.url).toContain("/api/comfy-deploy/scripts/7/app-logs/stream");
    expect(appLogEs.closed).toBe(false);
    view.unmount();
    expect(appLogEs.closed).toBe(true);
  });

  it("顶栏按当前脚本 app_name 精准区分计费容器，预热输入检测 -generate 并支持一键改为 -ui", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/health")) {
        return new Response(JSON.stringify({ ok: true, status: "ok", version: "1.28.0" }), { status: 200 });
      }
      if (url.includes("/api/comfy-deploy/scripts/7/parsed")) {
        return new Response(JSON.stringify(SAMPLE_PARSED), { status: 200 });
      }
      if (url.includes("/api/comfy-deploy/scripts")) {
        return new Response(JSON.stringify({ scripts: [SAMPLE_PARSED.script] }), { status: 200 });
      }
      if (url.includes("/api/comfy-deploy/containers")) {
        return new Response(
          JSON.stringify({
            containers: [
              {
                container_id: "ta-other-01",
                app_id: "ap-other",
                app_name: "other-video-app",
                state: "running",
                start_time: "2026-12-01 10:00",
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ apps: [], jobs: [] }), { status: 200 });
    });

    renderComfyApp();
    await screen.findByTestId("comfy-deploy-page");

    // 当前脚本（demo-comfy-xl）本身无活跃容器，显示空闲，同时额外标明其他脚本正在计费
    await waitFor(() => {
      expect(screen.getByTestId("comfy-current-script-status")).toHaveTextContent("空闲");
      expect(screen.getByTestId("comfy-other-billing-pill")).toHaveTextContent(
        "其他脚本 1 容器计费中",
      );
    });

    // 预热地址误填 -generate.modal.run 时出现黄字提示与一键改为 -ui 按钮
    const urlInput = screen.getByTestId("warmup-url-input") as HTMLInputElement;
    fireEvent.change(urlInput, {
      target: { value: "https://ws--demo-comfyui-generate.modal.run" },
    });
    expect(screen.getByTestId("warmup-generate-url-hint")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("fix-generate-url-btn"));
    expect(urlInput.value).toBe("https://ws--demo-comfyui-ui.modal.run");
    expect(screen.queryByTestId("warmup-generate-url-hint")).not.toBeInTheDocument();
  });

  it("已保存的部署访问地址默认模糊，点击后获得焦点，离开焦点后保留模糊保护", async () => {
    const deployUrl = "https://private-workspace--demo-comfyui-ui.modal.run";
    setupComfyMocks({ deployUrl });
    renderComfyApp();

    const urlInput = await screen.findByTestId("warmup-url-input");
    await waitFor(() => expect(urlInput).toHaveValue(deployUrl));
    expect(urlInput).not.toHaveFocus();
    expect(urlInput).toHaveClass("blur-sm", "focus:blur-none");

    const user = userEvent.setup();
    await user.click(urlInput);
    expect(urlInput).toHaveFocus();
    expect(urlInput).toHaveValue(deployUrl);

    await user.tab();
    expect(urlInput).not.toHaveFocus();
    expect(urlInput).toHaveClass("blur-sm", "focus:blur-none");
    expect(urlInput).toHaveValue(deployUrl);
  });

  it("部署访问地址为空时占位符清晰，输入地址后启用模糊保护，清空后恢复", async () => {
    setupComfyMocks();
    renderComfyApp();

    const urlInput = await screen.findByTestId("warmup-url-input");
    await waitFor(() => expect(urlInput).toBeEnabled());
    expect(urlInput).toHaveValue("");
    expect(urlInput).toHaveAttribute("placeholder", expect.stringContaining("部署后自动识别"));
    expect(urlInput).not.toHaveClass("blur-sm");

    const user = userEvent.setup();
    await user.type(urlInput, "https://private-workspace--demo-comfyui-ui.modal.run");
    expect(urlInput).toHaveFocus();
    expect(urlInput).toHaveClass("blur-sm", "focus:blur-none");

    await user.clear(urlInput);
    await user.tab();
    expect(urlInput).toHaveValue("");
    expect(urlInput).not.toHaveClass("blur-sm");

    fireEvent.change(urlInput, { target: { value: "   " } });
    expect(urlInput).not.toHaveClass("blur-sm");
  });

  it("源码与备份页支持加载 CodeMirror 源码与查看备份对比 Diff", async () => {
    setupComfyMocks();
    renderComfyApp();

    await screen.findByTestId("comfy-deploy-page");
    fireEvent.click(screen.getByTestId("comfy-subtab-source"));

    expect(await screen.findByTestId("source-codemirror-wrap")).toBeInTheDocument();
    const diffBtn = await screen.findByTestId("backup-diff-btn-0");
    fireEvent.click(diffBtn);

    const diffModal = await screen.findByTestId("comfy-diff-modal");
    expect(diffModal).toHaveTextContent("bk_001.py");
    expect(diffModal).toHaveTextContent('GPU_TYPE = "L4"');
  });

  it("Volume 与环境页支持 Desktop 原生文件/目录选择填入 volume put 与浏览目录", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/health")) {
        return new Response(JSON.stringify({ ok: true, status: "ok", version: "1.28.0" }), { status: 200 });
      }
      if (url.includes("/api/comfy-deploy/env")) {
        return new Response(
          JSON.stringify({
            available: true,
            modal_version: "1.5.0",
            current_profile: "default",
            profiles: [
              { name: "default", active: true, workspace: "ws-a" },
              { name: "backup-prof", active: false, workspace: "ws-b" },
            ],
            config: { modal_bin: "", proxy: "", warmup_timeout_sec: 60, warmup_retries: 6, max_backups_per_script: 30 },
            message: "就绪",
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/comfy-deploy/config")) {
        return new Response(
          JSON.stringify({ modal_bin: "", proxy: "", warmup_timeout_sec: 60, warmup_retries: 6, max_backups_per_script: 30 }),
          { status: 200 },
        );
      }
      if (url.includes("/api/comfy-deploy/volumes/demo-vol-cache/files")) {
        return new Response(
          JSON.stringify({
            volume_name: "demo-vol-cache",
            path: "/",
            files: [
              { filename: "models", path: "/models", type: "dir", size: "", modified_at: "2026-12-01" },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/comfy-deploy/volumes")) {
        return new Response(
          JSON.stringify({ volumes: [{ name: "demo-vol-cache", created_at: "2026-12-01" }] }),
          { status: 200 },
        );
      }
      if (url.includes("/api/comfy-deploy/profiles")) {
        return new Response(
          JSON.stringify({
            current_profile: "default",
            profiles: [
              { name: "default", active: true, workspace: "ws-a" },
              { name: "backup-prof", active: false, workspace: "ws-b" },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/comfy-deploy/scripts/7/parsed")) {
        return new Response(JSON.stringify(SAMPLE_PARSED), { status: 200 });
      }
      if (url.includes("/api/comfy-deploy/scripts")) {
        return new Response(JSON.stringify({ scripts: [SAMPLE_PARSED.script] }), { status: 200 });
      }
      return new Response(JSON.stringify({ apps: [], containers: [], jobs: [] }), { status: 200 });
    });

    const readySidecar: SidecarStatus = {
      state: "ready",
      apiBaseUrl: "http://127.0.0.1:45678",
      port: 45678,
      pid: 123,
      pythonExe: "python.exe",
      errorMessage: null,
      logs: [],
      startedAt: "2026-12-01T10:00:00Z",
    };
    const desktopApi: WardrobeDesktopApi = {
      isDesktop: true,
      getApiBaseUrl: vi.fn().mockResolvedValue("http://127.0.0.1:45678"),
      getSidecarStatus: vi.fn().mockResolvedValue(readySidecar),
      restartSidecar: vi.fn().mockResolvedValue(readySidecar),
      selectBackendRoot: vi.fn().mockResolvedValue({
        canceled: true,
        backendRoot: null,
        errorMessage: null,
        status: readySidecar,
      }),
      minimize: vi.fn().mockResolvedValue(undefined),
      toggleMaximize: vi.fn().mockResolvedValue(false),
      close: vi.fn().mockResolvedValue(undefined),
      isMaximized: vi.fn().mockResolvedValue(false),
      onMaximizeChange: vi.fn().mockReturnValue(() => {}),
      pickFile: vi.fn().mockResolvedValue(["D:\\models\\flux_fp8.safetensors"]),
      pickDirectory: vi.fn().mockResolvedValue("D:\\models\\loras"),
      pickAndReadSafetensorsHeaders: vi.fn().mockResolvedValue([]),
      readSafetensorsHeader: vi.fn().mockResolvedValue({ filename: "a.safetensors", header_b64: "" }),
      showItemInFolder: vi.fn().mockResolvedValue(true),
      openExternal: vi.fn().mockResolvedValue(true),
      updateBillingStatus: vi.fn().mockResolvedValue(undefined),
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 0 } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/comfy-deploy?script=7"]}>
          <AppContent
            bridge={createPlatformBridge(desktopApi)}
            initialSidecarStatus={readySidecar}
            initialApiBaseUrl="http://127.0.0.1:45678"
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByTestId("comfy-deploy-page");
    // 脚本异步到达时会重建 Volume 子页，操作前等待当前脚本稳定。
    await waitFor(() => expect(screen.getByRole("combobox", { name: "选择部署脚本" })).toHaveValue("7"));
    fireEvent.click(screen.getByTestId("comfy-subtab-volume"));
    expect(await screen.findByTestId("comfy-volume-tab")).toBeInTheDocument();

    // Desktop 原生选文件按钮填充本机路径
    fireEvent.click(screen.getByTestId("volume-pick-file-btn"));
    await waitFor(() => {
      expect(desktopApi.pickFile).toHaveBeenCalled();
      expect(
        screen.getByDisplayValue("D:\\models\\flux_fp8.safetensors"),
      ).toBeInTheDocument();
    });

    // 加载 Volume 根目录并渲染子目录
    fireEvent.click(screen.getByTestId("volume-browse-btn"));
    expect(await screen.findByText("models")).toBeInTheDocument();
  });
});
