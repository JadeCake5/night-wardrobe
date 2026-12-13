import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SidecarStatus, WardrobeDesktopApi } from "../electron/types";
import { AppContent } from "../renderer/src/App";
import { parseValidTagFrequency } from "../renderer/src/features/loras/api";
import { createPlatformBridge } from "../renderer/src/platform/bridge";

const SAMPLE_LORAS = [
  {
    id: 21,
    name: "velvet_nocturne_v2",
    filename: "velvet_nocturne_v2.safetensors",
    base_model: "SDXL",
    net_dim: "32",
    suggested_weight: 0.75,
    trigger_words: "nocturne_style, pale_lavender",
    tag_frequency: JSON.stringify({ nocturne_style: 120, moonlight: 45 }),
    civitai_text: "适合月夜礼服光影风格",
    preview_image: "21.webp",
    notes: "推荐权重 0.75",
  },
  {
    id: 22,
    name: "empty_freq_lora",
    filename: "empty_freq_lora.safetensors",
    base_model: "Flux",
    net_dim: "16",
    suggested_weight: 0.8,
    trigger_words: "",
    tag_frequency: "{}",
    civitai_text: "",
    preview_image: "",
    notes: "",
  },
];

function createDesktopBridgeWithSafetensors() {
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
  const api: WardrobeDesktopApi = {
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
    pickFile: vi.fn().mockResolvedValue([]),
    pickDirectory: vi.fn().mockResolvedValue(null),
    pickAndReadSafetensorsHeaders: vi.fn().mockResolvedValue([
      { filename: "new_moon_lora.safetensors", header_b64: "CAAAAAAAAAB7fQ==" },
    ]),
    readSafetensorsHeader: vi.fn().mockResolvedValue({
      filename: "new_moon_lora.safetensors",
      header_b64: "CAAAAAAAAAB7fQ==",
    }),
    showItemInFolder: vi.fn().mockResolvedValue(true),
    openExternal: vi.fn().mockResolvedValue(true),
    updateBillingStatus: vi.fn().mockResolvedValue(undefined),
  };
  return { bridge: createPlatformBridge(api), sidecar: readySidecar, api };
}

describe("LoRA 库原生页面测试", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parseValidTagFrequency 严格过滤空字符串、{} 与无效 JSON", () => {
    expect(parseValidTagFrequency("")).toEqual([]);
    expect(parseValidTagFrequency("{}")).toEqual([]);
    expect(parseValidTagFrequency("   {}  ")).toEqual([]);
    expect(parseValidTagFrequency("{invalid")).toEqual([]);
    expect(parseValidTagFrequency(JSON.stringify({ zero: 0, neg: -1 }))).toEqual([]);
    expect(parseValidTagFrequency(JSON.stringify({ a: 5, b: 20 }))).toEqual([
      ["b", 20],
      ["a", 5],
    ]);
  });

  it("渲染 LoRA 卡片、自动隐藏空词频折叠项、支持只读头导入及抽屉编辑删除", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      calls.push({
        url,
        method,
        body: typeof init?.body === "string" ? init.body : undefined,
      });

      if (url.includes("/api/health")) {
        return new Response(JSON.stringify({ ok: true, status: "ok", version: "1.28.0" }), { status: 200 });
      }
      if (url.includes("/api/loras/parse") && method === "POST") {
        return new Response(
          JSON.stringify({
            card: { ...SAMPLE_LORAS[0], id: 23, name: "new_moon_lora" },
            updated: false,
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/loras/21") && method === "PATCH") {
        return new Response(
          JSON.stringify({
            card: {
              ...SAMPLE_LORAS[0],
              suggested_weight: 0.65,
              notes: "已更新备注",
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/loras/21") && method === "DELETE") {
        return new Response(JSON.stringify({ ok: true, deleted: 1 }), { status: 200 });
      }
      if (url.includes("/api/loras?")) {
        return new Response(
          JSON.stringify({
            rows: SAMPLE_LORAS,
            total: 2,
            base_models: [
              { name: "SDXL", count: 1 },
              { name: "Flux", count: 1 },
            ],
            next_offset: null,
            has_more: false,
            limit: 60,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ scripts: [], containers: [], jobs: [] }), { status: 200 });
    });

    const { bridge, sidecar, api } = createDesktopBridgeWithSafetensors();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: 0 } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/loras"]}>
          <AppContent
            bridge={bridge}
            initialSidecarStatus={sidecar}
            initialApiBaseUrl="http://127.0.0.1:45678"
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // 验证两张卡片渲染
    expect(await screen.findByTestId("lora-card-21")).toBeInTheDocument();
    expect(screen.getByTestId("lora-card-22")).toBeInTheDocument();

    // 卡片 21 有效词频展示折叠项；卡片 22 的 "{}" 空词频严禁出现折叠项
    expect(screen.getByTestId("lora-tag-freq-21")).toBeInTheDocument();
    expect(screen.queryByTestId("lora-tag-freq-22")).not.toBeInTheDocument();

    // 卡片 22 无预览图显示几何占位且安静显示「未提供触发词」
    expect(screen.getByTestId("lora-geometric-placeholder")).toBeInTheDocument();
    expect(screen.getByText("未提供触发词")).toBeInTheDocument();

    // 点击「导入 .safetensors」调用只读头桥接并 POST /api/loras/parse
    fireEvent.click(screen.getByTestId("loras-import-safetensors-btn"));
    await waitFor(() => {
      expect(api.pickAndReadSafetensorsHeaders).toHaveBeenCalledWith(true);
      expect(
        calls.some(
          (c) =>
            c.method === "POST" &&
            c.url.includes("/api/loras/parse") &&
            c.body?.includes("new_moon_lora.safetensors"),
        ),
      ).toBe(true);
    });

    // 点击卡片滑出右侧 Drawer 修改权重/备注并保存
    fireEvent.click(screen.getByTestId("lora-card-21"));
    expect(await screen.findByTestId("lora-detail-drawer")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("lora-drawer-weight-input"), {
      target: { value: "0.65" },
    });
    fireEvent.change(screen.getByTestId("lora-drawer-notes-input"), {
      target: { value: "已更新备注" },
    });
    fireEvent.change(screen.getByTestId("lora-drawer-base-input"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("lora-drawer-save-btn"));

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" &&
            c.url.includes("/api/loras/21") &&
            c.body?.includes("0.65") &&
            c.body?.includes("已更新备注"),
        ),
      ).toBe(true);
    });
    const patchCall = calls.find((c) => c.method === "PATCH" && c.url.includes("/api/loras/21"));
    expect(JSON.parse(patchCall!.body!).base_model).toBe("");

    // 点击安全删除 -> 弹出二次确认 -> 调用 DELETE /api/loras/21
    fireEvent.click(screen.getByTestId("lora-drawer-delete-btn"));
    fireEvent.click(await screen.findByTestId("lora-confirm-delete-btn"));
    await waitFor(() => {
      expect(
        calls.some(
          (c) => c.method === "DELETE" && c.url.includes("/api/loras/21"),
        ),
      ).toBe(true);
    });

    // 切换列表视图并按底模筛选
    fireEvent.click(screen.getByTestId("loras-view-list"));
    expect(await screen.findByTestId("loras-list-table")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("lora-base-filter-未知"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("base_model=__unknown__"))).toBe(true));
    fireEvent.click(await screen.findByTestId("lora-base-filter-Flux"));
    await waitFor(() => {
      expect(
        calls.some((c) => c.url.includes("/api/loras?") && c.url.includes("base_model=Flux")),
      ).toBe(true);
    });
  });
});
