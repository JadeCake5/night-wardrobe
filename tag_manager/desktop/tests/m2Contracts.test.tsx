import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../renderer/src/design-system";
import * as gallery from "../renderer/src/features/gallery/api";
import * as workflows from "../renderer/src/features/workflows/api";
import { createRecipe, updateRecipe } from "../renderer/src/features/recipes/api";
import { CopilotPanel } from "../renderer/src/features/workshop/CopilotPanel";
import { CopilotSettingsDialog } from "../renderer/src/features/workshop/CopilotSettingsDialog";
import { applyPromptOperations, saveWorkshopRecipe } from "../renderer/src/features/workshop/api";

const json = (data: unknown) => new Response(JSON.stringify(data), {
  headers: { "Content-Type": "application/json" },
});

afterEach(() => vi.restoreAllMocks());

describe("M2 真实前后端协议回归", () => {
  it.each([
    ["图库", gallery.createGalleryFolder, gallery.moveGalleryFolder, gallery.deleteGalleryFolder],
    ["工作流", workflows.createWorkflowFolder, workflows.moveWorkflowFolder, workflows.deleteWorkflowFolder],
  ] as const)("%s 的目录请求不携带旧表单字段", async (_, create, move, remove) => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ ok: true }));
    await create("", "父目录", "子目录");
    await move("", "父目录/子目录", "目标");
    await remove("", "目标/子目录", true);
    expect(fetch.mock.calls.map((call) => JSON.parse(String(call[1]?.body)))).toEqual([
      { parent: "父目录", name: "子目录" },
      { source: "父目录/子目录", destination: "目标" },
      { folder: "目标/子目录", recursive: true },
    ]);
  });

  it("图库批量请求、分页与已编码图片地址一致", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({
      images: [{ id: 1, path: "中文/图#%.png", url: "/gallery-files/中文/图%23%25.png" }],
      next_offset: null, has_more: false, total: 1,
      folders: [{ path: "中文", tracked_file_count: 1, other_file_count: 1, is_empty: false }],
    }));
    const result = await gallery.fetchGalleryPage("", { limit: 1 });
    expect(result.rows[0].src).toBe("/gallery-files/中文/图%23%25.png");
    expect(gallery.resolveGalleryImageUrl("", result.rows[0].src)).toBe(result.rows[0].src);
    expect(result.has_more).toBe(false);
    expect(result.folders[0]).toMatchObject({ count: 1, other_file_count: 1, is_empty: false });
    await gallery.moveGalleryImages("", [1], "目标");
    await gallery.deleteGalleryImages("", [1]);
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ ids: [1], destination: "目标" });
    expect(JSON.parse(String(fetch.mock.calls[2][1]?.body))).toEqual({ ids: [1] });
  });

  it("两处配方入口完整提交提示词与绘图参数", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ recipe: { id: 1 } }));
    const payload = { name: "配方", type: "scene", positive_prompt: "a+b & 月光", negative_prompt: "blur", params_json: '{"steps":28}', notes: "" };
    await createRecipe("", payload);
    await updateRecipe("", 1, payload);
    await saveWorkshopRecipe("", payload);
    for (const call of fetch.mock.calls) expect(JSON.parse(String(call[1]?.body))).toEqual(payload);
  });

  it("工作流上传使用表单且下载 URL 与后端一致", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ ok: true }));
    await workflows.uploadWorkflowFile("", "中文", new File(["{}"], "工作流.json"), { title: "标题" });
    const form = fetch.mock.calls[0][1]?.body as FormData;
    expect(form.get("folder")).toBe("中文");
    expect(form.get("title")).toBe("标题");
    expect((form.get("file") as File).name).toBe("工作流.json");
    expect(workflows.getWorkflowDownloadUrl("", 3)).toBe("/workflow-download/3");
  });

  it("Diff 按整段操作保留权重并准确统计无效修改", () => {
    expect(applyPromptOperations("(cat:1.2), moon", [
      { kind: "replace", target: "positive", from: "moon", to: "moonlight" },
      { kind: "remove", target: "positive", tag: "不存在" },
      { kind: "add", target: "positive", tag: "(cat:1.2)" },
    ])).toEqual({ text: "(cat:1.2), moonlight", appliedCount: 1 });
  });

  it("Copilot 卸载取消待返回建议，且不触发应用回调", async () => {
    let pendingSignal: AbortSignal | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/sessions")) return json({ sessions: [{ id: "会话", title: "会话" }] });
      if (url.includes("/sessions/")) return json({ session: { id: "会话" }, messages: [] });
      pendingSignal = init?.signal as AbortSignal;
      return new Promise<Response>((_, reject) => pendingSignal?.addEventListener("abort", () => reject(new DOMException("已取消", "AbortError"))));
    });
    const onApply = vi.fn();
    const view = render(<ToastProvider><CopilotPanel apiBaseUrl="" positive="cat" negative="" recipeContext={{}} contextSnapshot={{ character: "", outfit: "", artist: "", scene: "", negative_template: "", positive_preview: "cat", negative_preview: "" }} initialSettings={null} onApplyOperations={onApply} /></ToastProvider>);
    await waitFor(() => expect(screen.queryByText("加载会话中...")).not.toBeInTheDocument());
    fireEvent.change(screen.getByTestId("copilot-chat-input"), { target: { value: "优化" } });
    fireEvent.click(screen.getByTestId("copilot-send-btn"));
    await waitFor(() => expect(pendingSignal).toBeDefined());
    view.unmount();
    expect(pendingSignal?.aborted).toBe(true);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("设置弹窗留空不提交密钥且关闭取消请求", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => json(init?.method === "POST" ? { settings: settings } : settings));
    const settings = { enabled: true, base_url: "https://example.invalid/v1", model: "测试", has_key: true, default_system_prompt: "", timeout: 60000, retries: 0 };
    const view = render(<ToastProvider><CopilotSettingsDialog open onOpenChange={() => {}} apiBaseUrl="" initialSettings={settings} /></ToastProvider>);
    await screen.findByTestId("copilot-settings-baseurl");
    fireEvent.click(screen.getByText("保存设置"));
    await waitFor(() => expect(fetch.mock.calls.some((call) => call[1]?.method === "POST")).toBe(true));
    const saved = fetch.mock.calls.find((call) => call[1]?.method === "POST")!;
    expect(JSON.parse(String(saved[1]?.body))).not.toHaveProperty("api_key");
    const signal = fetch.mock.calls[0][1]?.signal;
    view.unmount();
    expect(signal?.aborted).toBe(true);
  });
});
