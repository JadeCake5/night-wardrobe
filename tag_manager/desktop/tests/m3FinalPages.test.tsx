import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SidecarStatus, WardrobeDesktopApi } from "../electron/types";
import { AppContent } from "../renderer/src/App";
import { createPlatformBridge } from "../renderer/src/platform/bridge";
import { MODULES } from "../renderer/src/shell/navigation";

function jsonResp(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

class MockXhr extends EventTarget {
  static instances: MockXhr[] = [];
  upload = new EventTarget();
  status = 202;
  responseText = "{}";
  method = "";
  url = "";
  body: FormData | null = null;
  headers: Record<string, string> = {};

  constructor() {
    super();
    MockXhr.instances.push(this);
  }

  open = vi.fn((method: string, url: string) => {
    this.method = method;
    this.url = url;
  });

  setRequestHeader = vi.fn((key: string, val: string) => {
    this.headers[key] = val;
  });

  send = vi.fn((body?: Document | XMLHttpRequestBodyInit | null) => {
    this.body = body instanceof FormData ? body : null;
  });

  abort = vi.fn(() => {
    this.dispatchEvent(new Event("abort"));
  });
}

function createDesktopMockApi(overrides?: Partial<WardrobeDesktopApi>) {
  const readySidecar: SidecarStatus = {
    state: "ready",
    apiBaseUrl: "http://127.0.0.1:45678",
    port: 45678,
    pid: 7777,
    pythonExe: "C:\\Python312\\python.exe",
    backendRoot: "D:\\workspace\\tag_manager",
    errorMessage: null,
    logs: [],
    startedAt: "2026-12-01T10:00:00.000Z",
  };
  const api: WardrobeDesktopApi = {
    isDesktop: true,
    getApiBaseUrl: vi.fn().mockResolvedValue("http://127.0.0.1:45678"),
    getSidecarStatus: vi.fn().mockResolvedValue(readySidecar),
    restartSidecar: vi.fn().mockResolvedValue(readySidecar),
    selectBackendRoot: vi.fn().mockResolvedValue({
      canceled: false,
      backendRoot: "D:\\workspace\\tag_manager",
      errorMessage: null,
      status: readySidecar,
    }),
    minimize: vi.fn().mockResolvedValue(undefined),
    toggleMaximize: vi.fn().mockResolvedValue(false),
    close: vi.fn().mockResolvedValue(undefined),
    isMaximized: vi.fn().mockResolvedValue(false),
    onMaximizeChange: vi.fn().mockReturnValue(() => {}),
    pickFile: vi.fn().mockResolvedValue([]),
    pickDirectory: vi.fn().mockResolvedValue("D:\\MangaOut"),
    pickAndReadSafetensorsHeaders: vi.fn().mockResolvedValue([]),
    readSafetensorsHeader: vi.fn().mockResolvedValue({
      filename: "demo.safetensors",
      header_b64: "",
    }),
    showItemInFolder: vi.fn().mockResolvedValue(true),
    openExternal: vi.fn().mockResolvedValue(true),
    updateBillingStatus: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return { api, sidecar: readySidecar, bridge: createPlatformBridge(api) };
}

function renderRoute(
  initialRoute: string,
  options?: { desktop?: boolean; desktopOverrides?: Partial<WardrobeDesktopApi> },
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: 0 } },
  });
  const desktop = options?.desktop
    ? createDesktopMockApi(options.desktopOverrides)
    : null;
  const bridge = desktop ? desktop.bridge : createPlatformBridge(null);

  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialRoute]}>
        <AppContent
          bridge={bridge}
          initialSidecarStatus={desktop?.sidecar}
          initialApiBaseUrl={desktop ? "http://127.0.0.1:45678" : ""}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  return { ...view, desktop };
}

describe("M3 收官四模块（视频解密 / 漫画下载 / 更新与 LLM 设置 / 抽卡工坊）集成测试", () => {
  afterEach(() => {
    MockXhr.instances = [];
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("全站 14 个菜单路由已 100% 原生化，不再残留任何 legacyPath", () => {
    expect(MODULES.length).toBeGreaterThanOrEqual(13);
    expect(MODULES.every((m) => !m.legacyPath)).toBe(true);
    const routes = MODULES.map((m) => m.route);
    expect(routes).toEqual(
      expect.arrayContaining([
        "/video-decrypt",
        "/manga",
        "/update",
        "/settings",
        "/gacha",
      ]),
    );
  });

  it("视频解密（/video-decrypt）：状态卡渲染、XHR 带进度上传、下载链接与删除闭环", async () => {
    vi.stubGlobal("XMLHttpRequest", MockXhr);
    const deleteCalls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      if (url.includes("/api/video-decrypt/state")) {
        return jsonResp({
          runtime: {
            available: true,
            core_version: "2.0.1",
            algorithm: "AES-256-GCM / Scrypt",
            av_version: "13.1.0",
            cryptography_version: "43.0.1",
            file_extension: ".evideo",
            message: "视频解密运行环境可用",
          },
          jobs: [
            {
              id: 12,
              source_name: "demo_clip.evideo",
              output_name: "demo_clip_restored.mp4",
              input_size: 4 * 1024 * 1024,
              status: "succeeded",
              status_label: "已完成",
              error_code: "",
              error_message: "",
              progress: 1,
              progress_message: "",
              created_at: "2026-12-01 10:20:00",
              can_download: true,
              can_delete: true,
            },
          ],
        });
      }
      if (url.includes("/video-decrypt/jobs/12/delete") && method === "POST") {
        deleteCalls.push(url);
        return jsonResp({ ok: true, message: "视频解密任务已删除" });
      }
      if (url.includes("/api/health")) {
        return jsonResp({ ok: true, status: "ok", version: "1.28.0" });
      }
      return jsonResp({});
    });

    renderRoute("/video-decrypt");

    expect(await screen.findByTestId("video-decrypt-page")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("video-runtime-card")).toHaveTextContent("运行环境可用");
      expect(screen.getByTestId("video-runtime-card")).toHaveTextContent("AES-256-GCM / Scrypt");
      expect(screen.getByTestId("video-job-12")).toHaveTextContent("demo_clip.evideo");
    });

    const downloadLink = screen.getByTestId("video-job-download-12") as HTMLAnchorElement;
    expect(downloadLink.getAttribute("href")).toContain("/video-decrypt/jobs/12/download");
    expect(downloadLink.getAttribute("href")).not.toContain("/api/video-decrypt/jobs/12/download");

    // 选择 .evideo 文件 + 密码，触发 XHR 上传并实时渲染上传进度条
    const fileInput = screen.getByTestId("video-file-input") as HTMLInputElement;
    const evideoFile = new File(["cipher-bytes"], "secret.evideo", {
      type: "application/octet-stream",
    });
    fireEvent.change(fileInput, { target: { files: [evideoFile] } });
    fireEvent.change(screen.getByTestId("video-output-name-input"), {
      target: { value: "my_clip.mp4" },
    });
    fireEvent.change(screen.getByTestId("video-password-input"), {
      target: { value: "pass123" },
    });
    fireEvent.click(screen.getByTestId("video-submit-btn"));

    await waitFor(() => expect(MockXhr.instances.length).toBe(1));
    const xhr = MockXhr.instances[0];
    expect(xhr.method).toBe("POST");
    expect(xhr.url).toContain("/video-decrypt/jobs");
    expect(xhr.body?.get("password")).toBe("pass123");
    expect(xhr.body?.get("output_name")).toBe("my_clip.mp4");

    // 模拟 65% XHR 上传进度
    act(() => {
      const progressEvent = new Event("progress") as ProgressEvent;
      Object.defineProperty(progressEvent, "lengthComputable", { value: true });
      Object.defineProperty(progressEvent, "loaded", { value: 65 });
      Object.defineProperty(progressEvent, "total", { value: 100 });
      xhr.upload.dispatchEvent(progressEvent);
    });
    expect(screen.getByTestId("video-upload-progress")).toHaveTextContent("65%");

    // 模拟 202 响应完成，任务插入队列
    xhr.status = 202;
    xhr.responseText = JSON.stringify({
      id: 15,
      source_name: "secret.evideo",
      output_name: "my_clip.mp4",
      input_size: 12,
      status: "queued",
      status_label: "排队中",
      error_code: "",
      error_message: "",
      progress: 0,
      progress_message: "",
      created_at: "2026-12-01 10:25:00",
      can_download: false,
      can_delete: true,
    });
    await act(async () => {
      xhr.dispatchEvent(new Event("load"));
    });
    await waitFor(() => {
      expect(screen.getByTestId("video-job-15")).toHaveTextContent("secret.evideo");
    });

    // 删除已有任务 #12
    fireEvent.click(screen.getByTestId("video-job-delete-12"));
    fireEvent.click(await screen.findByTestId("video-delete-confirm-btn"));
    await waitFor(() => {
      expect(deleteCalls.length).toBe(1);
    });
  });

  it("漫画下载（/manga）：加载配置、桌面端原生选目录保存 PUT /api/manga/config、提交下载与删除", async () => {
    vi.stubGlobal("XMLHttpRequest", MockXhr);
    let savedConfigPayload: Record<string, unknown> | null = null;
    const deletedUrls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      if (url.includes("/api/manga/state")) {
        return jsonResp({
          config: {
            output_dir: "C:/default/manga_downloads",
            proxy: "",
            domains: [],
            duration_ms: 500,
            cover_duration_ms: 2000,
            loop: 0,
            resize: "pad",
          },
          resize_strategies: [
            ["pad", "居中留白"],
            ["stretch", "拉伸"],
            ["crop", "居中裁剪"],
          ],
          jobs: [
            {
              id: 31,
              kind: "download",
              kind_label: "漫画下载",
              jmid: "422866",
              title: "测试漫画合集",
              format: "pdf",
              format_label: "PDF",
              status: "succeeded",
              status_label: "已完成",
              progress_label: "",
              output_size: 10 * 1024 * 1024,
              error_code: "",
              error_message: "",
              created_at: "2026-12-01 11:00:00",
              can_download: true,
              can_delete: true,
            },
          ],
        });
      }
      if (url.includes("/api/manga/config") && method === "PUT") {
        savedConfigPayload = JSON.parse(String(init?.body || "{}"));
        return jsonResp({
          config: savedConfigPayload,
          message: "漫画下载配置已保存",
        });
      }
      if (url.includes("/api/manga/jobs/31") && method === "DELETE") {
        deletedUrls.push(url);
        return jsonResp({ ok: true, message: "漫画任务已删除" });
      }
      if (url.includes("/api/health")) {
        return jsonResp({ ok: true, status: "ok", version: "1.28.0" });
      }
      return jsonResp({});
    });

    const { desktop } = renderRoute("/manga", { desktop: true });
    expect(await screen.findByTestId("manga-page")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("manga-job-31")).toHaveTextContent("测试漫画合集");
    });

    const dlLink = screen.getByTestId("manga-job-download-31") as HTMLAnchorElement;
    expect(dlLink.getAttribute("href")).toContain("/manga/jobs/31/download");
    expect(dlLink.getAttribute("href")).not.toContain("/api/manga/jobs/31/download");

    // 桌面模式下点击「浏览」调用 pickDirectory 并写入 output_dir 后提交 PUT /api/manga/config
    fireEvent.click(screen.getByTestId("manga-pick-dir-btn"));
    await waitFor(() => {
      expect(desktop?.api.pickDirectory).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("manga-config-output-dir")).toHaveValue("D:\\MangaOut");
    });
    fireEvent.change(screen.getByTestId("manga-config-proxy"), {
      target: { value: "http://127.0.0.1:7890" },
    });
    fireEvent.click(screen.getByTestId("manga-config-save-btn"));
    await waitFor(() => {
      expect(savedConfigPayload).toMatchObject({
        output_dir: "D:\\MangaOut",
        proxy: "http://127.0.0.1:7890",
      });
    });

    // 提交 JM 漫画下载任务
    fireEvent.change(screen.getByTestId("manga-jmid-input"), {
      target: { value: "518888" },
    });
    fireEvent.click(screen.getByTestId("manga-download-submit-btn"));
    await waitFor(() => expect(MockXhr.instances.length).toBe(1));
    expect(MockXhr.instances[0].url).toContain("/manga/jobs/download");
    expect(MockXhr.instances[0].body?.get("jmid")).toBe("518888");
    expect(MockXhr.instances[0].body?.get("format")).toBe("pdf");

    // 切换到 APNG 合成标签并提交封面 + 多帧
    fireEvent.click(screen.getByTestId("manga-tab-compose"));
    fireEvent.change(screen.getByTestId("manga-compose-cover-input"), {
      target: { files: [new File(["c"], "cover.png", { type: "image/png" })] },
    });
    fireEvent.change(screen.getByTestId("manga-compose-frames-input"), {
      target: {
        files: [
          new File(["f1"], "01.png", { type: "image/png" }),
          new File(["f2"], "02.png", { type: "image/png" }),
        ],
      },
    });
    fireEvent.click(screen.getByTestId("manga-compose-submit-btn"));
    await waitFor(() => expect(MockXhr.instances.length).toBe(2));
    expect(MockXhr.instances[1].url).toContain("/manga/jobs/compose");
    expect(MockXhr.instances[1].body?.getAll("frames").length).toBe(2);

    // 删除任务 #31（DELETE /api/manga/jobs/31）
    fireEvent.click(screen.getByTestId("manga-job-delete-31"));
    fireEvent.click(await screen.findByTestId("manga-delete-confirm-btn"));
    await waitFor(() => {
      expect(deletedUrls.length).toBe(1);
    });
  });

  it("检查更新（/update）：版本对比、受保护目录清单与一键更新反馈", async () => {
    let applied = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      if (url.includes("/api/update/check")) {
        return jsonResp({
          current_version: "1.28.0",
          remote_version: "1.29.0",
          status: "behind",
          status_label: "发现新版本",
          message: "发现新版本 v1.29.0，建议立即更新",
        });
      }
      if (url.includes("/api/update/apply") && method === "POST") {
        applied = true;
        return jsonResp({
          current_version: "1.28.0",
          updated_count: 3,
          updated_files: ["app.py", "static/app/index.html", "README.md"],
          message: "已更新 3 个文件，请手动重启应用后生效",
        });
      }
      if (url.includes("/api/health")) {
        return jsonResp({ ok: true, status: "ok", version: "1.28.0" });
      }
      return jsonResp({});
    });

    renderRoute("/update");
    expect(await screen.findByTestId("update-page")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("update-current-version")).toHaveTextContent("v1.28.0");
      expect(screen.getByTestId("update-remote-version")).toHaveTextContent("v1.29.0");
      expect(screen.getByText("tag_wardrobe.sqlite3")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("update-apply-btn"));
    await waitFor(() => {
      expect(applied).toBe(true);
      expect(screen.getByTestId("update-apply-result")).toHaveTextContent("已更新 3 个文件");
      expect(screen.getByTestId("update-apply-result")).toHaveTextContent("static/app/index.html");
    });
  });

  it("LLM 设置（/settings）：留空保留已保存密钥（PUT）与快速测试对话（POST /api/llm/chat）", async () => {
    let lastPutBody: Record<string, unknown> | null = null;
    let lastChatBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      if (url.includes("/api/llm/settings") && method === "GET") {
        return jsonResp({
          base_url: "https://api.example.invalid/v1",
          model: "gpt-4o-mini",
          has_key: true,
          default_system_prompt: "你是夜之主衣柜助手",
          copilot_enabled: true,
        });
      }
      if (url.includes("/api/llm/settings") && method === "PUT") {
        lastPutBody = JSON.parse(String(init?.body || "{}"));
        return jsonResp({
          settings: {
            base_url: lastPutBody?.base_url,
            model: lastPutBody?.model,
            has_key: true,
            default_system_prompt: lastPutBody?.default_system_prompt,
            copilot_enabled: lastPutBody?.copilot_enabled,
          },
          message: "LLM 服务设置已保存",
        });
      }
      if (url.includes("/api/llm/chat") && method === "POST") {
        lastChatBody = JSON.parse(String(init?.body || "{}"));
        return jsonResp({
          reply: "连接正常，夜之主衣柜 LLM 测试通过。",
        });
      }
      if (url.includes("/api/health")) {
        return jsonResp({ ok: true, status: "ok", version: "1.28.0" });
      }
      return jsonResp({});
    });

    renderRoute("/settings");
    expect(await screen.findByTestId("settings-page")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("llm-base-url-input")).toHaveValue(
        "https://api.example.invalid/v1",
      );
      expect(screen.getByTestId("llm-model-input")).toHaveValue("gpt-4o-mini");
    });

    // 修改模型名，保持 API Key 留空，确认 PUT 请求不携带空 api_key 覆盖旧密钥
    fireEvent.change(screen.getByTestId("llm-model-input"), {
      target: { value: "deepseek-chat" },
    });
    fireEvent.click(screen.getByTestId("llm-save-btn"));
    await waitFor(() => {
      expect(lastPutBody).toMatchObject({
        base_url: "https://api.example.invalid/v1",
        model: "deepseek-chat",
        copilot_enabled: true,
      });
      expect(lastPutBody).not.toHaveProperty("api_key");
    });

    // 发送快速测试对话
    fireEvent.change(screen.getByTestId("llm-chat-input"), {
      target: { value: "你好测试" },
    });
    fireEvent.click(screen.getByTestId("llm-chat-send-btn"));
    await waitFor(() => {
      expect(lastChatBody).toMatchObject({ message: "你好测试" });
      expect(screen.getByTestId("llm-chat-test-panel")).toHaveTextContent(
        "连接正常，夜之主衣柜 LLM 测试通过。",
      );
    });
  });

  it("抽卡工坊（/gacha）：展示大模型联动顶栏、承载无边框 /gacha 与新标签打开", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/gacha/settings")) {
        return jsonResp({
          base_url: "https://api.example.invalid/v1",
          model: "gpt-4o-mini",
          has_key: true,
        });
      }
      if (url.includes("/api/health")) {
        return jsonResp({ ok: true, status: "ok", version: "1.28.0" });
      }
      return jsonResp({});
    });

    const { desktop } = renderRoute("/gacha", { desktop: true });
    expect(await screen.findByTestId("gacha-page")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("gacha-llm-status")).toHaveTextContent(
        "已联动模型：gpt-4o-mini",
      );
    });

    const iframe = screen.getByTestId("gacha-iframe") as HTMLIFrameElement;
    expect(iframe.src).toBe("http://127.0.0.1:45678/gacha?embed=1");

    fireEvent.click(screen.getByTestId("gacha-open-external-btn"));
    expect(desktop?.api.openExternal).toHaveBeenCalledWith(
      "http://127.0.0.1:45678/gacha",
    );
  });

  it("抽卡工坊（/gacha）：iframe 超过 8 秒未触发 onLoad 时展示降级提示而非无限转圈", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/gacha/settings")) {
        return jsonResp({ base_url: "", model: "", has_key: false });
      }
      if (url.includes("/api/health")) {
        return jsonResp({ ok: true, status: "ok", version: "1.28.0" });
      }
      return jsonResp({});
    });

    try {
      renderRoute("/gacha", { desktop: true });
      expect(await screen.findByTestId("gacha-page")).toBeInTheDocument();
      expect(screen.queryByTestId("gacha-timeout-notice")).not.toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_100);
      });
      expect(screen.getByTestId("gacha-timeout-notice")).toBeInTheDocument();

      fireEvent.click(screen.getByTestId("gacha-timeout-dismiss-btn"));
      expect(screen.queryByTestId("gacha-timeout-notice")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
