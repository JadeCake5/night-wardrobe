import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  apiJson,
  extractApiErrorMessage,
  fetchComfyContainers,
  fetchDashboard,
  fetchHealth,
} from "../renderer/src/platform/api";

describe("后端 M0 字段契约", () => {
  afterEach(() => vi.restoreAllMocks());

  it("健康接口完整读取数据库、构建与进程信息", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      ok: true, status: "ok", version: "1.28.0", db_ready: true, app_bundle_ready: true,
      pid: 1234, started_at: "2026-12-01T00:00:00Z", uptime_seconds: 1.5,
    })));
    expect(await fetchHealth("")).toMatchObject({ ok: true, dbReady: true, appBundleReady: true, pid: 1234, uptimeSeconds: 1.5 });
  });

  it("数据库故障不能显示后端就绪", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ ok: true, status: "ok", db_ready: false })));
    expect((await fetchHealth("")).ok).toBe(false);
  });

  it("容器查询失败不能伪造为空列表", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("暂时不可用", { status: 503 }));
    await expect(fetchComfyContainers("")).rejects.toThrow("503");
  });

  it("总览完整映射后端计数和最近记录字段", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      stats: { tags: 1, characters: 2, recipes: 3, images: 4, workflows: 5, loras: 6, comfy_scripts: 7 },
      recent_recipes: [{ id: 1, name: "测试配方", category: "scene", updated_at: "2026-12-01" }],
      recent_characters: [{ id: 2, name: "测试角色", category: "", updated_at: "2026-12-01" }],
      recent_images: [{ id: 3, title: "测试图片", path: "测试.png", url: "/gallery-files/测试.png", created_at: "2026-12-01" }],
    })));
    expect(await fetchDashboard("")).toMatchObject({
      stats: { tags: 1, characters: 2, recipes: 3, images: 4, workflows: 5, loras: 6, comfyScripts: 7 },
      recentRecipes: [{ title: "测试配方", subtitle: "scene", updatedAt: "2026-12-01" }],
      recentCharacters: [{ title: "测试角色" }], recentImages: [{ title: "测试图片" }],
    });
  });

  it("extractApiErrorMessage 完整兼容 ComfyDeploy / FastAPI Tag / LoRA 三种后端错误体", async () => {
    // 1. ComfyDeploy: { error: { code, message } }
    expect(
      extractApiErrorMessage(
        { error: { code: "conflict", message: "脚本文件已被外部修改" } },
        "兜底",
      ),
    ).toBe("脚本文件已被外部修改");

    // 2. FastAPI / Tag API: { detail: { code, message } }
    expect(
      extractApiErrorMessage(
        { detail: { code: "tag_conflict", message: "Tag「1girl」已存在" } },
        "兜底",
      ),
    ).toBe("Tag「1girl」已存在");

    // 3. FastAPI Pydantic 422 数组: { detail: [{ loc, msg }] }
    expect(
      extractApiErrorMessage(
        {
          detail: [
            { loc: ["body", "tag"], msg: "String should have at least 1 character" },
            { loc: ["body", "rating"], msg: "Input should be a valid integer" },
          ],
        },
        "兜底",
      ),
    ).toBe(
      "tag: String should have at least 1 character；rating: Input should be a valid integer",
    );

    // 4. LoRA: { error: "string" }
    expect(
      extractApiErrorMessage({ error: "header 过大，拒绝解析" }, "兜底"),
    ).toBe("header 过大，拒绝解析");

    // 5. FastAPI 字符串 detail 与兜底
    expect(extractApiErrorMessage({ detail: "资源未找到" }, "兜底")).toBe("资源未找到");
    expect(extractApiErrorMessage({}, "默认错误")).toBe("默认错误");
    expect(extractApiErrorMessage(null, "默认错误")).toBe("默认错误");

    // apiJson 抛出携带 status 与 code 的 ApiError
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: "conflict", message: "检测到并发写入冲突" },
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );
    await expect(apiJson("/api/comfy-deploy/scripts/1/save-visual", "")).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 409 &&
        err.code === "conflict" &&
        err.message === "检测到并发写入冲突",
    );
  });
});
