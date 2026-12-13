import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppContent } from "../renderer/src/App";
import { WORKSHOP_DRAFT_STORAGE_KEY } from "../renderer/src/features/workshop/WorkshopPage";
import { createPlatformBridge } from "../renderer/src/platform/bridge";
import { MODULES } from "../renderer/src/shell/navigation";

interface FetchRecord {
  url: string;
  method: string;
  body?: string;
}

function jsonResp(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderAtRoute(initialRoute: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: 0 } },
  });
  const bridge = createPlatformBridge(null);
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialRoute]}>
        <AppContent bridge={bridge} initialApiBaseUrl="" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("M2 创作主链路五页原生化冒烟测试", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("提示词工坊草稿持久化：切页返回自动恢复，点击清空同步移除本地草稿", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/sessions")) return jsonResp({ sessions: [] });
      return jsonResp({});
    });

    const firstMount = renderAtRoute("/workshop");
    const pos = (await screen.findByTestId("workshop-positive-input")) as HTMLTextAreaElement;
    const neg = screen.getByTestId("workshop-negative-input") as HTMLTextAreaElement;
    fireEvent.change(pos, { target: { value: "masterpiece, silver hair" } });
    fireEvent.change(neg, { target: { value: "lowres, blurry" } });
    firstMount.unmount();

    expect(window.localStorage.getItem(WORKSHOP_DRAFT_STORAGE_KEY)).toContain(
      "masterpiece, silver hair",
    );

    const secondMount = renderAtRoute("/workshop");
    expect(
      ((await screen.findByTestId("workshop-positive-input")) as HTMLTextAreaElement).value,
    ).toBe("masterpiece, silver hair");
    expect(
      (screen.getByTestId("workshop-negative-input") as HTMLTextAreaElement).value,
    ).toBe("lowres, blurry");

    fireEvent.click(screen.getByTestId("workshop-clear-btn"));
    expect(window.localStorage.getItem(WORKSHOP_DRAFT_STORAGE_KEY)).toBeNull();
    secondMount.unmount();
    expect(window.localStorage.getItem(WORKSHOP_DRAFT_STORAGE_KEY)).toBeNull();
  });

  it("M3 收口后全站所有模块均已原生化，无遗留旧页嵌入", () => {
    expect(MODULES.filter((module) => module.legacyPath)).toEqual([]);
  });

  it("快速编辑取消释义查询后仍会重新查询未缓存词条", async () => {
    const queries: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/tags/lookup")) {
        const q = new URL(url, "http://localhost").searchParams.get("q")!;
        queries.push(q);
        if (queries.length === 1) return new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new DOMException("已取消", "AbortError"))));
        return jsonResp({ cat: { tag: "cat", zh: "猫" } });
      }
      if (url.endsWith("/sessions")) return jsonResp({ sessions: [{ id: "s" }] });
      if (url.includes("/sessions/")) return jsonResp({ session: { id: "s" }, messages: [] });
      return jsonResp({});
    });
    renderAtRoute("/workshop");
    const input = await screen.findByTestId("workshop-positive-input");
    fireEvent.change(input, { target: { value: "cat" } });
    await waitFor(() => expect(queries).toEqual(["cat"]));
    fireEvent.change(input, { target: { value: "cat, moon" } });
    await waitFor(() => expect(queries).toEqual(["cat", "cat,moon"]));
  });

  it("提示词工坊（/workshop）：bootstrap 优雅回退、插入角色/服装与 Tag、保存配方、Copilot 发送并应用 Diff", async () => {
    const calls: FetchRecord[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      calls.push({
        url,
        method,
        body: typeof init?.body === "string" ? init.body : undefined,
      });

      if (url.includes("/api/health")) {
        return jsonResp({ ok: true, status: "ok", version: "1.28.0" });
      }
      if (url.includes("/api/workshop/bootstrap")) {
        // 模拟旧后端未实现 bootstrap，验证自动并行回退
        return new Response("Not Found", { status: 404 });
      }
      if (url.includes("/api/characters")) {
        return jsonResp([
          {
            id: 1,
            name: "月夜少女",
            lora: "moon_girl_v1",
            lora_weight: 0.8,
            trigger_words: "moon_girl",
            appearance: "silver hair, violet eyes",
            outfits: [{ id: 11, name: "星夜礼服", tags: "evening gown, lace gloves" }],
          },
        ]);
      }
      if (url.includes("/api/recipes") && method === "GET") {
        return jsonResp([
          {
            id: 5,
            name: "柔和紫月画风",
            type: "style",
            positive_prompt: "masterpiece, pale lavender lighting",
            negative_prompt: "lowres, worst quality",
          },
        ]);
      }
      if (url.includes("/api/recipes") && method === "POST") {
        return jsonResp({ id: 99, name: "测试工坊配方", type: "scene" });
      }
      if (url.includes("/api/tags/filter") || url.includes("/api/tags/page")) {
        return jsonResp({
          rows: [
            { id: 101, tag: "masterpiece", zh: "杰作", category: "质量", subcategory: "", rating: 5 },
          ],
          categories: [{ category: "质量", count: 1 }],
          has_more: false,
          next_offset: 1,
        });
      }
      if (url.includes("/api/tags/lookup")) {
        return jsonResp({
          moon_girl: { tag: "moon_girl", zh: "月夜少女" },
          "silver hair": { tag: "silver hair", zh: "银发" },
        });
      }
      if (url.includes("/api/copilot/settings")) {
        return jsonResp({
          enabled: true,
          base_url: "https://api.example.com/v1",
          model: "gpt-4o-mini",
          has_key: true,
          default_system_prompt: "",
          timeout: 60000,
          retries: 3,
        });
      }
      if (url.includes("/api/workshop/copilot/sessions/sess-1/messages/")) {
        return jsonResp({ id: "msg-a1", content: { applied: true } });
      }
      if (url.includes("/api/workshop/copilot/sessions/sess-1")) {
        return jsonResp({
          session: { id: "sess-1", title: "默认会话", updated_at: "2026-12-01 10:00" },
          messages: [],
        });
      }
      if (url.includes("/api/workshop/copilot/sessions")) {
        return jsonResp({
          sessions: [{ id: "sess-1", title: "默认会话", updated_at: "2026-12-01 10:00" }],
        });
      }
      if (url.includes("/api/workshop/copilot") && method === "POST") {
        return jsonResp({
          id: "sug-1",
          summary: "建议补充月光构图词条",
          session_id: "sess-1",
          user_message_id: "msg-u1",
          assistant_message_id: "msg-a1",
          operations: [
            {
              kind: "add",
              target: "positive",
              tag: "cinematic moonlight",
              reason: "强化夜色氛围",
            },
            { kind: "add", target: "negative", tag: "blur" },
          ],
          diagnostics: [{ id: "d1", level: "info", message: "整体结构清晰" }],
        });
      }
      return jsonResp({ scripts: [], containers: [], jobs: [] });
    });

    renderAtRoute("/workshop");

    // 验证三栏渲染与角色/服装一键插入
    expect(await screen.findByTestId("workshop-page")).toBeInTheDocument();
    fireEvent.click(await screen.findByTestId("workshop-insert-char-1"));
    fireEvent.click(screen.getByTestId("workshop-insert-outfit-11"));

    const posInput = screen.getByTestId("workshop-positive-input") as HTMLTextAreaElement;
    expect(posInput.value).toContain("<lora:moon_girl_v1:0.8>");
    expect(posInput.value).toContain("evening gown");

    // 切换 Tag Tab 并点选插入
    fireEvent.click(screen.getByTestId("workshop-tab-tags"));
    fireEvent.click(await screen.findByTestId("workshop-tag-chip-masterpiece"));
    expect(posInput.value).toContain("masterpiece");

    // 触发 Copilot 发送并应用 Diff 回中栏
    fireEvent.change(screen.getByTestId("copilot-chat-input"), {
      target: { value: "增强月夜氛围" },
    });
    fireEvent.click(screen.getByTestId("copilot-send-btn"));
    expect(await screen.findByTestId("copilot-diff-card")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("copilot-apply-all-btn"));
    await waitFor(() => {
      expect(posInput.value).toContain("cinematic moonlight");
      expect((screen.getByTestId("workshop-negative-input") as HTMLTextAreaElement).value).toContain("blur");
    });

    // 保存为新配方 -> POST /api/recipes
    fireEvent.click(screen.getByTestId("workshop-save-recipe-open-btn"));
    fireEvent.change(await screen.findByTestId("workshop-recipe-name-input"), {
      target: { value: "测试工坊配方" },
    });
    fireEvent.click(screen.getByTestId("workshop-recipe-save-submit"));
    await waitFor(() => {
      expect(
        calls.some((c) => c.method === "POST" && c.url.includes("/api/recipes")),
      ).toBe(true);
    });
  });

  it("工坊聚合接口首次无 Tag 时可继续分页，跳转参数保留特殊字符", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/workshop/bootstrap")) return jsonResp({ characters: [], recipes: [], categories: [] });
      if (url.includes("/api/tags/page")) {
        const second = new URL(url, "http://localhost").searchParams.get("offset") === "1";
        return jsonResp({ rows: [{ id: second ? 2 : 1, tag: second ? "moonlight" : "cat" }], next_offset: second ? 2 : 1, has_more: !second });
      }
      if (url.endsWith("/sessions")) return jsonResp({ sessions: [{ id: "s" }] });
      if (url.includes("/sessions/")) return jsonResp({ session: { id: "s" }, messages: [] });
      return jsonResp({});
    });
    const positive = "a+b & 中文, (cat:1.2)";
    const negative = "blur#?";
    renderAtRoute(`/workshop?${new URLSearchParams({ positive, negative })}`);
    const input = await screen.findByTestId("workshop-positive-input");
    await waitFor(() => expect(input).toHaveValue(positive));
    expect(screen.getByTestId("workshop-negative-input")).toHaveValue(negative);
    fireEvent.click(screen.getByTestId("workshop-tab-tags"));
    fireEvent.click(await screen.findByText("加载更多 Tag"));
    expect(await screen.findByTestId("workshop-tag-chip-moonlight")).toBeInTheDocument();
  });

  it("角色卡（/characters）：卡片网格渲染、右侧抽屉编辑基础信息与新增/删除服装", async () => {
    const calls: FetchRecord[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      calls.push({
        url,
        method,
        body: typeof init?.body === "string" ? init.body : undefined,
      });

      if (url.includes("/api/health")) return jsonResp({ ok: true, status: "ok" });
      if (url.includes("/api/characters/page")) {
        return jsonResp({
          rows: [
            {
              id: 10,
              name: "莉莉丝",
              lora: "lilith_xl",
              lora_weight: 0.85,
              trigger_words: "lilith_night",
              appearance: "long black hair, crimson eyes",
              notes: "夜之主核心角色",
              outfits: [{ id: 101, name: "哥特长裙", tags: "gothic dress" }],
            },
          ],
          next_offset: 1,
          has_more: false,
          limit: 60,
        });
      }
      if (url.includes("/api/characters/10/outfits/101") && method === "DELETE") {
        return jsonResp({ ok: true });
      }
      if (url.includes("/api/characters/10/outfits") && method === "POST") {
        return jsonResp({
          character: { id: 10, name: "莉莉丝", outfits: [
            { id: 101, name: "哥特长裙", tags: "gothic dress" },
            { id: 102, name: "月影斗篷", tags: "dark cloak, silver clasp", notes: "" },
          ] },
        });
      }
      if (url.includes("/api/characters/10") && method === "PATCH") {
        return jsonResp({
          character: { id: 10, name: "莉莉丝", notes: "已更新设定" },
        });
      }
      return jsonResp({ scripts: [], containers: [], jobs: [] });
    });

    renderAtRoute("/characters");

    expect(await screen.findByTestId("character-card-10")).toBeInTheDocument();
    expect(screen.getByText("1 套服装")).toBeInTheDocument();

    // 点击卡片打开 Drawer，新增服装 + 删除已有服装 + 保存角色
    fireEvent.click(screen.getByTestId("character-card-10"));
    expect(await screen.findByTestId("character-detail-drawer")).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("outfit-name-input"), {
      target: { value: "月影斗篷" },
    });
    fireEvent.change(screen.getByTestId("outfit-tags-input"), {
      target: { value: "dark cloak, silver clasp" },
    });
    fireEvent.click(screen.getByTestId("outfit-add-submit-btn"));
    expect(await screen.findByTestId("character-outfit-row-102")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("character-delete-outfit-101"));
    await waitFor(() => {
      expect(
        calls.some(
          (c) => c.method === "DELETE" && c.url.includes("/api/characters/10/outfits/101"),
        ),
      ).toBe(true);
    });

    fireEvent.change(screen.getByTestId("character-notes-input"), {
      target: { value: "已更新设定" },
    });
    fireEvent.click(screen.getByTestId("character-drawer-save-btn"));
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" &&
            c.url.includes("/api/characters/10") &&
            c.body?.includes("已更新设定"),
        ),
      ).toBe(true);
    });
  });

  it("配方库（/recipes）：类型筛选胶囊、抽屉编辑与一键发送到提示词工坊", async () => {
    const calls: FetchRecord[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });

      if (url.includes("/api/health")) return jsonResp({ ok: true, status: "ok" });
      if (url.includes("/api/recipes/list")) {
        return jsonResp({
          rows: [
            {
              id: 31,
              name: "幽蓝古堡场景",
              type: "scene",
              positive_prompt: "gothic castle, moonlit courtyard",
              negative_prompt: "daylight, blurry",
              params_json: "",
              notes: "夜色建筑",
            },
          ],
          count_map: { scene: 1, style: 0 },
        });
      }
      if (url.includes("/api/workshop/bootstrap")) {
        return jsonResp({ characters: [], recipes: [], categories: [], tags: [] });
      }
      if (url.includes("/api/workshop/copilot/sessions")) {
        return jsonResp({ sessions: [] });
      }
      return jsonResp({ scripts: [], containers: [], jobs: [] });
    });

    renderAtRoute("/recipes");

    expect(await screen.findByTestId("recipe-card-31")).toBeInTheDocument();

    // 点击「场景」筛选胶囊触发 GET /api/recipes/list?type=scene
    fireEvent.click(screen.getByTestId("recipe-filter-scene"));
    await waitFor(() => {
      expect(calls.some((c) => c.url.includes("/api/recipes/list?type=scene"))).toBe(true);
    });

    // 等待筛选结果重新渲染后，一键发送到提示词工坊 -> 跳转到 /workshop 且自动带入正负向提示词
    const sendBtn = await screen.findByTestId("recipe-send-workshop-31");
    fireEvent.click(sendBtn);
    const workshopPos = (await screen.findByTestId(
      "workshop-positive-input",
    )) as HTMLTextAreaElement;
    expect(workshopPos.value).toContain("gothic castle, moonlit courtyard");
  });

  it("图库（/gallery）：目录导航、懒加载网格、勾选批量操作与点击查看元数据详情", async () => {
    const calls: FetchRecord[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });

      if (url.includes("/api/health")) return jsonResp({ ok: true, status: "ok" });
      if (url.includes("/api/gallery/77")) {
        return jsonResp({
          id: 77,
          src: "/gallery-files/night/moon.png",
          title: "月下圣殿成图",
          positive: "cathedral at night, stained glass",
          negative: "lowres, bad hands",
          checkpoint: "Illustrious-XL-v2",
          loras: "velvet_nocturne:0.75",
          parameters: "Steps: 28, CFG: 7",
          metadata: '{"sampler":"Euler"}',
          metadataSource: "ComfyUI",
        });
      }
      if (url.includes("/api/gallery?")) {
        return jsonResp({
          rows: [
            {
              id: 77,
              path: "night/moon.png",
              title: "月下圣殿成图",
              checkpoint: "Illustrious-XL-v2",
              loras: "velvet_nocturne",
            },
          ],
          folders: [{ name: "night", path: "night", count: 1, cover: "night/moon.png" }],
          folder: "",
          breadcrumbs: [{ name: "图库", folder: "" }],
          folder_options: [
            { path: "", label: "根目录", depth: 0 },
            { path: "night", label: "night", depth: 1 },
          ],
          has_more: false,
        });
      }
      if (url.includes("/api/gallery/images/move") && method === "POST") {
        return jsonResp({ ok: true, moved: 1 });
      }
      return jsonResp({ scripts: [], containers: [], jobs: [] });
    });

    renderAtRoute("/gallery");

    expect(await screen.findByTestId("gallery-card-77")).toBeInTheDocument();
    expect(screen.getByTestId("gallery-folder-night")).toBeInTheDocument();

    // 勾选图片 -> 显示批量工具栏
    fireEvent.click(screen.getByTestId("gallery-select-77"));
    expect(await screen.findByTestId("gallery-batch-bar")).toBeInTheDocument();

    // 点击卡片打开 Lightbox 并拉取 GET /api/gallery/77 元数据
    fireEvent.click(screen.getByTestId("gallery-card-77"));
    expect(await screen.findByTestId("gallery-lightbox-dialog")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("gallery-detail-positive")).toHaveTextContent(
        "cathedral at night, stained glass",
      );
      expect(screen.getByTestId("gallery-detail-negative")).toHaveTextContent(
        "lowres, bad hands",
      );
    });
  });

  it("工作流（/workflows）：列表渲染、右侧抽屉编辑保存与删除工作流", async () => {
    const calls: FetchRecord[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });

      if (url.includes("/api/health")) return jsonResp({ ok: true, status: "ok" });
      if (url.includes("/api/workflows/55") && method === "PATCH") {
        return jsonResp({
          workflow: { id: 55, title: "Flux 高清文生图 v2", category: "Flux", notes: "已更新备注" },
        });
      }
      if (url.includes("/api/workflows/55") && method === "DELETE") {
        return jsonResp({ ok: true });
      }
      if (url.includes("/api/workflows")) {
        return jsonResp({
          rows: [
            {
              id: 55,
              path: "flux/flux_t2i.json",
              title: "Flux 高清文生图",
              category: "文生图",
              node_count: 24,
              checkpoint: "flux1-dev.safetensors",
              loras: "",
              notes: "常用底图工作流",
              updated_at: "2026-12-01 12:00",
            },
          ],
          folders: [{ name: "flux", path: "flux", count: 1 }],
          folder: "",
          breadcrumbs: [{ name: "工作流", folder: "" }],
          folder_options: [{ path: "", label: "根目录", depth: 0 }],
        });
      }
      return jsonResp({ scripts: [], containers: [], jobs: [] });
    });

    renderAtRoute("/workflows");

    expect(await screen.findByTestId("workflow-row-55")).toBeInTheDocument();

    // 点击行打开右侧 Drawer 编辑标题/分类/备注并保存
    fireEvent.click(screen.getByTestId("workflow-row-55"));
    expect(await screen.findByTestId("workflow-detail-drawer")).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("workflow-title-input"), {
      target: { value: "Flux 高清文生图 v2" },
    });
    fireEvent.change(screen.getByTestId("workflow-category-input"), {
      target: { value: "Flux" },
    });
    fireEvent.click(screen.getByTestId("workflow-drawer-save-btn"));

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" &&
            c.url.includes("/api/workflows/55") &&
            c.body?.includes("Flux 高清文生图 v2"),
        ),
      ).toBe(true);
    });

    // 再次打开抽屉执行删除确认
    fireEvent.click(screen.getByTestId("workflow-row-55"));
    fireEvent.click(await screen.findByTestId("workflow-drawer-delete-btn"));
    fireEvent.click(await screen.findByTestId("workflow-confirm-delete-btn"));

    await waitFor(() => {
      expect(
        calls.some((c) => c.method === "DELETE" && c.url.includes("/api/workflows/55")),
      ).toBe(true);
    });
  });
});
