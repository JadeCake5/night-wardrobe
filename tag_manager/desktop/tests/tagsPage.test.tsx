import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppContent } from "../renderer/src/App";
import {
  STORAGE_KEY_DENSITY,
  STORAGE_KEY_DRAWER_COLLAPSED,
  STORAGE_KEY_DRAWER_WIDTH,
  STORAGE_KEY_SELECTED_TAGS,
} from "../renderer/src/features/tags/tagSelectionUtils";
import { createPlatformBridge } from "../renderer/src/platform/bridge";

const SAMPLE_OVERVIEW = {
  tag_count: 2,
  category_count: 2,
  subcategory_count: 1,
  latest_update: "2026-12-01 12:00:00",
  categories: [
    {
      id: 1,
      name: "2.人物",
      kind: "tag",
      sort_order: 1,
      notes: "",
      tag_count: 1,
      subcategories: [{ category: "2.人物", name: "人数", count: 1 }],
      created_at: "2026-12-01",
      updated_at: "2026-12-01",
    },
    {
      id: 2,
      name: "3.服饰",
      kind: "tag",
      sort_order: 2,
      notes: "",
      tag_count: 1,
      subcategories: [],
      created_at: "2026-12-01",
      updated_at: "2026-12-01",
    },
  ],
};

const SAMPLE_TAGS = [
  {
    id: 11,
    tag: "1girl",
    zh: "1名女性",
    category: "2.人物",
    subcategory: "人数",
    source: "magic",
    rating: 5,
    notes: "基础主体词",
    created_at: "2026-12-01",
    updated_at: "2026-12-01",
  },
  {
    id: 12,
    tag: "velvet_gown",
    zh: "天鹅绒礼服",
    category: "3.服饰",
    subcategory: "",
    source: "manual",
    rating: 4,
    notes: "夜之主风格",
    created_at: "2026-12-01",
    updated_at: "2026-12-01",
  },
];

interface FetchCall {
  url: string;
  method: string;
  body?: string;
}

function setupMockApi(calls: FetchCall[]) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    calls.push({
      url,
      method,
      body: typeof init?.body === "string" ? init.body : undefined,
    });

    if (url.includes("/api/health")) {
      return new Response(
        JSON.stringify({ ok: true, status: "ok", version: "1.28.0" }),
        { status: 200 },
      );
    }
    if (url.endsWith("/api/v1/tag-library")) {
      return new Response(JSON.stringify(SAMPLE_OVERVIEW), { status: 200 });
    }
    if (url.endsWith("/api/v1/categories") && method === "GET") {
      return new Response(
        JSON.stringify({ items: SAMPLE_OVERVIEW.categories, total: 2 }),
        { status: 200 },
      );
    }
    if (url.endsWith("/api/v1/categories") && method === "POST") {
      return new Response(
        JSON.stringify({
          id: 9,
          name: "7.氛围",
          kind: "tag",
          sort_order: 0,
          notes: "",
          tag_count: 0,
          subcategories: [],
          created_at: "2026-12-01",
          updated_at: "2026-12-01",
        }),
        { status: 201 },
      );
    }
    if (url.includes("/api/v1/categories/") && method === "DELETE") {
      return new Response(
        JSON.stringify({ deleted: 1, detached_tags: 1 }),
        { status: 200 },
      );
    }
    if (url.includes("/api/v1/subcategories/clear") && method === "POST") {
      return new Response(
        JSON.stringify({
          affected_tags: 1,
          category: "2.人物",
          old_name: "人数",
          new_name: "",
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/tags/lookup")) {
      return new Response(
        JSON.stringify({
          moonlight_halo: {
            tag: "moonlight_halo",
            zh: "月光光晕",
            category: "7.氛围",
            subcategory: "光影",
          },
          "1girl": {
            tag: "1girl",
            zh: "1名女性",
            category: "2.人物",
            subcategory: "人数",
          },
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/workshop/bootstrap")) {
      return new Response(
        JSON.stringify({
          characters: [],
          recipes: [],
          categories: [],
          tags: [],
          has_more: false,
          next_offset: 0,
          copilot_settings: null,
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/workshop/copilot/sessions")) {
      return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
    }
    if (url.includes("/api/v1/tags/bulk-delete") && method === "POST") {
      return new Response(
        JSON.stringify({
          deleted: 2,
          ids: [11, 12],
          tags: ["1girl", "velvet_gown"],
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/v1/tags/11") && method === "PATCH") {
      return new Response(
        JSON.stringify({ ...SAMPLE_TAGS[0], zh: "单人女性角色" }),
        { status: 200 },
      );
    }
    if (url.includes("/api/v1/tag-library/export")) {
      return new Response(
        JSON.stringify({
          api_version: "v1",
          exported_at: "2026-12-01T10:00:00Z",
          categories: [],
          tags: SAMPLE_TAGS,
        }),
        { status: 200 },
      );
    }
    if (
      url.includes("/api/v1/tag-library/import-magic-book") &&
      method === "POST"
    ) {
      return new Response(
        JSON.stringify({ ok: true, message: "魔导书导入成功（新增 12 条）" }),
        { status: 200 },
      );
    }
    if (url.includes("/api/v1/tag-library/import") && method === "POST") {
      return new Response(
        JSON.stringify({
          categories_upserted: 1,
          tags_created: 1,
          tags_updated: 0,
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/v1/tags?")) {
      const parsed = new URL(url, "http://127.0.0.1");
      const cat = parsed.searchParams.get("category") || "";
      const sub = parsed.searchParams.get("subcategory") || "";
      let items = SAMPLE_TAGS;
      if (cat) items = items.filter((t) => t.category === cat);
      if (sub) items = items.filter((t) => t.subcategory === sub);
      return new Response(
        JSON.stringify({
          items,
          total: items.length,
          offset: 0,
          limit: 80,
          next_offset: null,
          has_more: false,
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({ scripts: [], containers: [], jobs: [] }),
      { status: 200 },
    );
  });
}

function renderTagsPage(bridgeOverride = createPlatformBridge(null)) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: 0 } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/tags"]}>
        <AppContent bridge={bridgeOverride} initialApiBaseUrl="" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Tag 库工作台原生页面测试", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("支持瓷砖卡片网格点选加入/再次点击取消、两级分类胶囊筛选、密度切换与已选工作台完整流转", async () => {
    const calls: FetchCall[] = [];
    setupMockApi(calls);

    const bridge = createPlatformBridge(null);
    const copySpy = vi.spyOn(bridge, "copyText").mockResolvedValue(true);

    renderTagsPage(bridge);

    // 首次加载渲染卡片网格与计数摘要
    expect(await screen.findByTestId("tags-tile-grid")).toBeInTheDocument();
    expect(screen.getByTestId("tags-count-summary")).toHaveTextContent(
      "已加载 2 / 当前筛选 2，总计 2",
    );
    expect(calls.some((c) => c.url.includes("/api/v1/overview"))).toBe(false);

    // 1. 单击卡片直接加入右侧已选工作台，再次点击移除（toggle）
    const tile11Btn = screen.getByTestId("tag-tile-btn-11");
    const tile12Btn = screen.getByTestId("tag-tile-btn-12");
    const textarea = screen.getByTestId(
      "workbench-selected-textarea",
    ) as HTMLTextAreaElement;

    fireEvent.click(tile11Btn);
    expect(textarea.value).toBe("1girl");
    expect(screen.getByTestId("workbench-count-badge")).toHaveTextContent("1");
    expect(screen.getByTestId("tag-tile-11")).toHaveAttribute(
      "data-selected",
      "true",
    );
    expect(
      screen.getByTestId("tag-tile-selected-badge-11"),
    ).toBeInTheDocument();
    expect(window.localStorage.getItem(STORAGE_KEY_SELECTED_TAGS)).toBe("1girl");

    fireEvent.click(tile12Btn);
    expect(textarea.value).toBe("1girl, velvet_gown");
    expect(screen.getByTestId("workbench-count-badge")).toHaveTextContent("2");

    // 再次点击 1girl 移除
    fireEvent.click(tile11Btn);
    expect(textarea.value).toBe("velvet_gown");
    expect(screen.getByTestId("tag-tile-11")).toHaveAttribute(
      "data-selected",
      "false",
    );
    expect(screen.getByTestId("workbench-count-badge")).toHaveTextContent("1");

    // 2. 手改文本框双向同步数量徽标与卡片高亮 + 规范化（中文逗号/换行/空格/重复）
    fireEvent.change(textarea, {
      target: { value: "1girl，velvet_gown\n1girl   moonlight_halo" },
    });
    expect(screen.getByTestId("tag-tile-11")).toHaveAttribute(
      "data-selected",
      "true",
    );
    fireEvent.click(screen.getByTestId("workbench-normalize-btn"));
    expect(textarea.value).toBe("1girl, velvet_gown, moonlight_halo");
    expect(screen.getByTestId("workbench-count-badge")).toHaveTextContent("3");

    // 3. 复制已选 Tag
    fireEvent.click(screen.getByTestId("workbench-copy-btn"));
    await waitFor(() => {
      expect(copySpy).toHaveBeenCalledWith("1girl, velvet_gown, moonlight_halo");
    });

    // 4. 开启「Tag 预览」，调用 /api/tags/lookup 补全手输词中文含义并支持 × 一键移除
    fireEvent.click(screen.getByTestId("workbench-preview-toggle"));
    expect(
      await screen.findByTestId("workbench-preview-list"),
    ).toBeInTheDocument();
    expect(await screen.findByText("月光光晕")).toBeInTheDocument();
    expect(
      calls.some((c) => c.url.includes("/api/tags/lookup?q=moonlight_halo")),
    ).toBe(true);

    fireEvent.click(screen.getByTestId("preview-remove-velvet_gown"));
    expect(textarea.value).toBe("1girl, moonlight_halo");
    expect(screen.getByTestId("tag-tile-12")).toHaveAttribute(
      "data-selected",
      "false",
    );

    // 5. 手输关键词回车追加，以及「+ 新增 Tag」预填英文词条
    const keywordInput = screen.getByTestId(
      "workbench-keyword-input",
    ) as HTMLInputElement;
    fireEvent.change(keywordInput, { target: { value: "starry_sky" } });
    fireEvent.keyDown(keywordInput, { key: "Enter" });
    expect(textarea.value).toBe("1girl, moonlight_halo, starry_sky");
    expect(keywordInput.value).toBe("");

    fireEvent.change(keywordInput, { target: { value: "silver_crown" } });
    fireEvent.click(screen.getByTestId("workbench-add-tag-btn"));
    expect(await screen.findByTestId("tag-editor-drawer")).toBeInTheDocument();
    expect(
      (screen.getByTestId("tag-drawer-en-input") as HTMLInputElement).value,
    ).toBe("silver_crown");
    fireEvent.keyDown(window, { key: "Escape" });

    // 6. 收起工作台到右下角悬浮胶囊，点击浮钮重新展开 + 拖拽调宽
    const resizer = screen.getByTestId("workbench-resizer");
    fireEvent.mouseDown(resizer, { clientX: 900 });
    fireEvent.mouseMove(window, { clientX: 840 });
    fireEvent.mouseUp(window);
    expect(window.localStorage.getItem(STORAGE_KEY_DRAWER_WIDTH)).toBe("400");

    fireEvent.click(screen.getByTestId("workbench-collapse-btn"));
    expect(
      screen.queryByTestId("tag-workbench-drawer"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("workbench-fab")).toBeInTheDocument();
    expect(screen.getByTestId("workbench-fab-count")).toHaveTextContent("3");
    expect(window.localStorage.getItem(STORAGE_KEY_DRAWER_COLLAPSED)).toBe("1");

    fireEvent.click(screen.getByTestId("workbench-fab"));
    expect(screen.getByTestId("tag-workbench-drawer")).toBeInTheDocument();
    expect(window.localStorage.getItem(STORAGE_KEY_DRAWER_COLLAPSED)).toBe("0");

    // 7. 密度切换（舒适 / 紧凑，持久化到 localStorage）
    fireEvent.click(screen.getByTestId("tags-density-compact"));
    expect(screen.getByTestId("tags-page")).toHaveAttribute(
      "data-density",
      "compact",
    );
    expect(window.localStorage.getItem(STORAGE_KEY_DENSITY)).toBe("compact");

    // 8. 横向两级分类胶囊筛选
    fireEvent.click(screen.getByTestId("cat-tab-2.人物"));
    await waitFor(() => {
      expect(screen.queryByTestId("tag-tile-12")).not.toBeInTheDocument();
      expect(screen.getByTestId("tag-tile-11")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("subcat-tab-2.人物-人数"));
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.url.includes("/api/v1/tags?") &&
            c.url.includes("subcategory=%E4%BA%BA%E6%95%B0"),
        ),
      ).toBe(true);
    });
    fireEvent.click(screen.getByTestId("cat-tab-all"));
    expect(await screen.findByTestId("tag-tile-12")).toBeInTheDocument();

    // 9. 点击「带入工坊 ↗」跳转 /workshop 并将当前已选 Tag 带入提示词工坊正向框
    fireEvent.click(screen.getByTestId("workbench-send-workshop-btn"));
    const workshopPos = (await screen.findByTestId(
      "workshop-positive-input",
    )) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(workshopPos.value).toBe("1girl, moonlight_halo, starry_sky");
    });
  });

  it("支持「Tag 修改」开关控制编辑/批量删除/分类删除，以及维护下拉菜单的导入导出与新增分类", async () => {
    const user = userEvent.setup();
    const calls: FetchCall[] = [];
    setupMockApi(calls);

    const createUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:mock-tags");
    const revokeSpy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    renderTagsPage();

    expect(await screen.findByTestId("tag-tile-11")).toBeInTheDocument();

    // 默认关闭「Tag 修改」：卡片不露出编辑按钮与勾选框，分类不露出 × 删除按钮
    expect(screen.queryByTestId("tag-edit-btn-11")).not.toBeInTheDocument();
    expect(screen.queryByTestId("tag-checkbox-11")).not.toBeInTheDocument();
    expect(screen.queryByTestId("cat-delete-2.人物")).not.toBeInTheDocument();

    // 开启「Tag 修改」开关
    fireEvent.click(screen.getByTestId("tags-edit-mode-toggle"));
    expect(screen.getByTestId("tag-edit-btn-11")).toBeInTheDocument();
    expect(screen.getByTestId("tag-checkbox-11")).toBeInTheDocument();
    expect(screen.getByTestId("cat-delete-2.人物")).toBeInTheDocument();
    expect(screen.getByTestId("subcat-delete-2.人物-人数")).toBeInTheDocument();

    // 1. 点击卡片「编辑」滑出 Drawer 并保存修改
    fireEvent.click(screen.getByTestId("tag-edit-btn-11"));
    expect(await screen.findByTestId("tag-editor-drawer")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("tag-drawer-zh-input"), {
      target: { value: "单人女性角色" },
    });
    fireEvent.click(screen.getByTestId("tag-drawer-save-btn"));

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" &&
            c.url.includes("/api/v1/tags/11") &&
            c.body?.includes("单人女性角色"),
        ),
      ).toBe(true);
    });

    // 2. 勾选卡片多选框并批量删除
    fireEvent.click(screen.getByTestId("tag-checkbox-11"));
    fireEvent.click(screen.getByTestId("tag-checkbox-12"));
    fireEvent.click(screen.getByTestId("tags-bulk-delete-btn"));
    fireEvent.click(await screen.findByTestId("tags-confirm-bulk-delete-btn"));

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "POST" &&
            c.url.includes("/api/v1/tags/bulk-delete") &&
            c.body?.includes("11") &&
            c.body?.includes("12"),
        ),
      ).toBe(true);
    });

    // 3. 点击二级分类胶囊「×」清空归属 + 点击一级分类胶囊「×」删除分类
    fireEvent.click(screen.getByTestId("subcat-delete-2.人物-人数"));
    fireEvent.click(
      await screen.findByTestId("tags-confirm-taxonomy-delete-btn"),
    );
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "POST" &&
            c.url.includes("/api/v1/subcategories/clear"),
        ),
      ).toBe(true);
    });

    fireEvent.click(screen.getByTestId("cat-delete-2.人物"));
    fireEvent.click(
      await screen.findByTestId("tags-confirm-taxonomy-delete-btn"),
    );
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "DELETE" && c.url.includes("/api/v1/categories/1"),
        ),
      ).toBe(true);
    });

    // 4. 点击「+ 新增分类」快速创建分类
    fireEvent.click(screen.getByTestId("tags-quick-add-cat-btn"));
    fireEvent.change(await screen.findByTestId("quick-cat-name-input"), {
      target: { value: "7.氛围" },
    });
    fireEvent.click(screen.getByTestId("quick-cat-submit-btn"));
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "POST" &&
            c.url.endsWith("/api/v1/categories") &&
            c.body?.includes("7.氛围"),
        ),
      ).toBe(true);
    });

    // 5. 通过维护下拉菜单执行导出 JSON、导入魔导书与导入 JSON
    await user.click(screen.getByTestId("tags-maintenance-menu-btn"));
    await user.click(await screen.findByTestId("tags-menu-export-json"));
    await waitFor(() => {
      expect(
        calls.some((c) => c.url.includes("/api/v1/tag-library/export")),
      ).toBe(true);
      expect(createUrlSpy).toHaveBeenCalled();
    });

    await user.click(screen.getByTestId("tags-maintenance-menu-btn"));
    await user.click(await screen.findByTestId("tags-menu-import-magic"));
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "POST" &&
            c.url.includes("/api/v1/tag-library/import-magic-book"),
        ),
      ).toBe(true);
    });

    const jsonFile = new File(
      [
        JSON.stringify({
          categories: [
            { name: "7.风格", kind: "tag", sort_order: 0, notes: "" },
          ],
          tags: [
            {
              tag: "moonlight",
              zh: "月光",
              category: "7.风格",
              subcategory: "",
              rating: 5,
              notes: "",
            },
          ],
        }),
      ],
      "export.json",
      { type: "application/json" },
    );
    fireEvent.change(screen.getByTestId("tags-import-file-input"), {
      target: { files: [jsonFile] },
    });
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "POST" &&
            c.url.includes("/api/v1/tag-library/import") &&
            !c.url.includes("magic-book"),
        ),
      ).toBe(true);
    });

    anchorClickSpy.mockRestore();
    revokeSpy.mockRestore();
  });

  it("开启「Tag 修改」模式后单击卡片主体切换批量勾选框，不再误塞入右侧已选工作台", async () => {
    const calls: FetchCall[] = [];
    setupMockApi(calls);
    renderTagsPage();

    expect(await screen.findByTestId("tag-tile-11")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("tags-edit-mode-toggle"));

    const checkbox = screen.getByTestId("tag-checkbox-11") as HTMLInputElement;
    expect(checkbox.checked).toBe(false);

    // 单击卡片主体 -> 勾选复选框，不塞入右侧工作台
    fireEvent.click(screen.getByTestId("tag-tile-btn-11"));
    expect(checkbox.checked).toBe(true);
    expect(screen.getByTestId("tag-tile-11")).toHaveAttribute("data-selected", "false");
    expect(screen.getByTestId("tag-tile-11")).toHaveAttribute("data-checked", "true");
    expect(
      (screen.getByTestId("workbench-selected-textarea") as HTMLTextAreaElement).value,
    ).toBe("");

    // 再次单击卡片主体 -> 取消勾选
    fireEvent.click(screen.getByTestId("tag-tile-btn-11"));
    expect(checkbox.checked).toBe(false);
  });

  it("中文预览查询在请求被 abort 后释放待查标记，且超过 150 词时按每批 150 词分批查询", async () => {
    const lookupBatches: string[][] = [];
    let firstAborted = false;
    const okJson = (data: unknown) =>
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/health")) {
        return okJson({ ok: true, status: "ok", version: "1.28.0" });
      }
      if (url.includes("/api/v1/tags/overview")) {
        return okJson({ total: 0, categories: [] });
      }
      if (url.includes("/api/v1/tags?")) {
        return okJson({ total: 0, limit: 180, offset: 0, items: [] });
      }
      if (url.includes("/api/tags/lookup")) {
        const q = new URL(url, "http://localhost").searchParams.get("q") || "";
        const terms = q.split(",").filter(Boolean);
        lookupBatches.push(terms);
        if (!firstAborted) {
          firstAborted = true;
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          });
        }
        const payload: Record<string, { tag: string; zh: string; category: string; subcategory: string }> = {};
        for (const term of terms) {
          payload[term] = {
            tag: term,
            zh: `释义_${term}`,
            category: "测试",
            subcategory: "",
          };
        }
        return okJson(payload);
      }
      return okJson({});
    });

    renderTagsPage();
    expect(await screen.findByTestId("tags-page")).toBeInTheDocument();

    const textarea = screen.getByTestId("workbench-selected-textarea");
    // 先触发一次被 abort 的查询（输入 1 词开启预览，立刻改写为 160 词）
    fireEvent.change(textarea, { target: { value: "tag_001" } });
    fireEvent.click(screen.getByTestId("workbench-preview-toggle"));
    await waitFor(() => expect(lookupBatches.length).toBe(1));

    const manyTags = Array.from({ length: 160 }, (_, idx) => `tag_${String(idx + 1).padStart(3, "0")}`);
    fireEvent.change(textarea, { target: { value: manyTags.join(", ") } });

    await waitFor(() => {
      expect(screen.getByTestId("workbench-preview-list")).toHaveTextContent("释义_tag_001");
      expect(screen.getByTestId("workbench-preview-list")).toHaveTextContent("释义_tag_160");
    });

    // 验证后续查询按 150 + 10 分批完成，且被中断的 tag_001 被重新查询并成功解析
    const subsequentSizes = lookupBatches.slice(1).map((b) => b.length);
    expect(subsequentSizes).toEqual([150, 10]);
  });
});
