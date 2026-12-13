// @vitest-environment node
import path from "node:path";
import vm from "node:vm";
import { build } from "vite";
import { describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../electron/types";

describe("沙箱 preload 单文件构建与最小白名单", () => {
  it("仅依赖 electron 并且事件订阅可以完整解绑", async () => {
    const output = await build({
      configFile: false, logLevel: "silent",
      build: {
        write: false, minify: false,
        lib: { entry: path.resolve("electron/preload.ts"), formats: ["cjs"] },
        rolldownOptions: { external: ["electron"] },
      },
    });
    const result = Array.isArray(output) ? output[0] : output;
    if (!("output" in result)) throw new Error("未生成 preload 构建内容");
    const chunk = result.output.find((item) => item.type === "chunk");
    if (!chunk || chunk.type !== "chunk") throw new Error("未生成 preload 脚本");
    const expose = vi.fn();
    const ipc = { invoke: vi.fn().mockResolvedValue(true), on: vi.fn(), removeListener: vi.fn() };
    const require = vi.fn((name: string) => {
      if (name !== "electron") throw new Error(`沙箱禁止加载模块：${name}`);
      return { contextBridge: { exposeInMainWorld: expose }, ipcRenderer: ipc };
    });
    vm.runInNewContext(chunk.code, { require, exports: {} });
    expect(require.mock.calls.every(([name]) => name === "electron")).toBe(true);
    const [name, api] = expose.mock.calls[0];
    expect(name).toBe("wardrobeDesktop");
    expect(Object.keys(api).sort()).toEqual([
      "isDesktop", "getApiBaseUrl", "getSidecarStatus", "restartSidecar", "selectBackendRoot",
      "minimize", "toggleMaximize", "close",
      "isMaximized", "onMaximizeChange", "pickFile", "pickDirectory", "pickAndReadSafetensorsHeaders",
      "readSafetensorsHeader", "showItemInFolder", "openExternal", "updateBillingStatus",
    ].sort());
    await api.openExternal("https://example.invalid");
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, "https://example.invalid");
    const callback = vi.fn();
    const dispose = api.onMaximizeChange(callback);
    const listener = ipc.on.mock.calls[0][1];
    listener({}, true);
    expect(callback).toHaveBeenCalledWith(true);
    dispose();
    expect(ipc.removeListener).toHaveBeenCalledWith(IPC_CHANNELS.WINDOW_MAXIMIZE_CHANGED, listener);
  });
});
