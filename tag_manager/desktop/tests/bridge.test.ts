import { describe, expect, it, vi, afterEach } from "vitest";
import {
  MAX_SAFETENSORS_HEADER_BYTES,
  type SidecarStatus,
  type WardrobeDesktopApi,
} from "../electron/types";
import {
  createPlatformBridge,
  getPlatformBridge,
  readSafetensorsHeaderFromBlob,
  resetPlatformBridgeForTest,
} from "../renderer/src/platform/bridge";

function buildMockSafetensorsBytes(
  headerObj: unknown,
  trailingWeightBytes = 64,
): Uint8Array<ArrayBuffer> {
  const headerBytes = new TextEncoder().encode(JSON.stringify(headerObj));
  const buf = new ArrayBuffer(8 + headerBytes.length + trailingWeightBytes);
  const out = new Uint8Array(buf);
  const view = new DataView(buf);
  view.setBigUint64(0, BigInt(headerBytes.length), true);
  out.set(headerBytes, 8);
  out.fill(0xab, 8 + headerBytes.length);
  return out;
}

function createMockDesktopApi(): WardrobeDesktopApi {
  const status: SidecarStatus = {
    state: "ready",
    apiBaseUrl: "http://127.0.0.1:49210",
    port: 49210,
    pid: 12345,
    pythonExe: "C:\\Python312\\python.exe",
    errorMessage: null,
    logs: [],
    startedAt: "2026-12-01T10:00:00.000Z",
  };
  return {
    isDesktop: true,
    getApiBaseUrl: vi.fn().mockResolvedValue("http://127.0.0.1:49210/"),
    getSidecarStatus: vi.fn().mockResolvedValue(status),
    restartSidecar: vi.fn().mockResolvedValue(status),
    selectBackendRoot: vi.fn().mockResolvedValue({
      canceled: false,
      backendRoot: "D:\\tag_manager",
      errorMessage: null,
      status,
    }),
    minimize: vi.fn().mockResolvedValue(undefined),
    toggleMaximize: vi.fn().mockResolvedValue(true),
    close: vi.fn().mockResolvedValue(undefined),
    isMaximized: vi.fn().mockResolvedValue(false),
    onMaximizeChange: vi.fn().mockReturnValue(() => {}),
    pickFile: vi.fn().mockResolvedValue(["D:\\models\\demo.safetensors"]),
    pickDirectory: vi.fn().mockResolvedValue("D:\\models"),
    pickAndReadSafetensorsHeaders: vi.fn().mockResolvedValue([
      { filename: "demo.safetensors", header_b64: "AAAA" },
    ]),
    readSafetensorsHeader: vi.fn().mockResolvedValue({
      filename: "demo.safetensors",
      header_b64: "AAAA",
    }),
    showItemInFolder: vi.fn().mockResolvedValue(true),
    openExternal: vi.fn().mockResolvedValue(true),
    updateBillingStatus: vi.fn().mockResolvedValue(undefined),
  };
}

describe("platform/bridge Desktop 与 Web 双模适配", () => {
  afterEach(() => {
    delete window.wardrobeDesktop;
    resetPlatformBridgeForTest();
    vi.restoreAllMocks();
  });

  it("Desktop 模式下正确识别桌面环境并转发白名单桥接能力", async () => {
    const mockApi = createMockDesktopApi();
    const bridge = createPlatformBridge(mockApi);

    expect(bridge.mode).toBe("desktop");
    expect(bridge.isDesktop).toBe(true);
    expect(bridge.capabilities).toEqual({
      windowControls: true,
      nativeFileDialogs: true,
      revealInFolder: true,
      trayBillingSync: true,
      sidecarManaged: true,
    });

    // 自动去除末尾斜杠
    expect(await bridge.getApiBaseUrl()).toBe("http://127.0.0.1:49210");
    expect((await bridge.getSidecarStatus()).port).toBe(49210);

    await bridge.minimize();
    expect(mockApi.minimize).toHaveBeenCalledTimes(1);

    expect(await bridge.toggleMaximize()).toBe(true);
    expect(await bridge.pickFile({ title: "选择模型" })).toEqual([
      "D:\\models\\demo.safetensors",
    ]);
    expect(await bridge.pickDirectory()).toBe("D:\\models");
    expect(await bridge.showItemInFolder("D:\\models")).toBe(true);

    // 仅允许 http / https 外部链接
    expect(await bridge.openExternal("https://example.org/docs")).toBe(true);
    expect(mockApi.openExternal).toHaveBeenCalledWith("https://example.org/docs");

    expect(await bridge.openExternal("file:///C:/Windows/win.ini")).toBe(false);
    expect(await bridge.openExternal("javascript:alert(1)")).toBe(false);
    expect(mockApi.openExternal).toHaveBeenCalledTimes(1);

    await bridge.updateBillingStatus({ activeContainers: 2, summary: "comfy-flux" });
    expect(mockApi.updateBillingStatus).toHaveBeenCalledWith({
      activeContainers: 2,
      summary: "comfy-flux",
    });
  });

  it("Web 浏览器模式下采用同源请求且原生能力优雅降级零报错", async () => {
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    const bridge = createPlatformBridge(null);

    expect(bridge.mode).toBe("web");
    expect(bridge.isDesktop).toBe(false);
    expect(bridge.capabilities).toEqual({
      windowControls: false,
      nativeFileDialogs: false,
      revealInFolder: false,
      trayBillingSync: false,
      sidecarManaged: false,
    });

    expect(await bridge.getApiBaseUrl()).toBe("");
    const sidecar = await bridge.getSidecarStatus();
    expect(sidecar.state).toBe("ready");
    expect(sidecar.apiBaseUrl).toBe("");

    // 所有原生控制方法在 Web 模式下静默降级、不抛异常
    await expect(bridge.minimize()).resolves.toBeUndefined();
    await expect(bridge.close()).resolves.toBeUndefined();
    expect(await bridge.toggleMaximize()).toBe(false);
    expect(await bridge.isMaximized()).toBe(false);
    expect(bridge.onMaximizeChange(() => {})).toBeTypeOf("function");
    expect(await bridge.pickFile()).toEqual([]);
    expect(await bridge.pickDirectory()).toBeNull();
    expect(await bridge.showItemInFolder("C:\\temp")).toBe(false);
    await expect(
      bridge.updateBillingStatus({ activeContainers: 1, summary: "demo" }),
    ).resolves.toBeUndefined();

    // Web 模式打开合法外链走 window.open，非法协议拦截
    expect(await bridge.openExternal("http://127.0.0.1:8765/tags")).toBe(true);
    expect(openSpy).toHaveBeenCalledWith(
      "http://127.0.0.1:8765/tags",
      "_blank",
      "noopener,noreferrer",
    );
    expect(await bridge.openExternal("javascript:void(0)")).toBe(false);
  });

  it("getPlatformBridge 自动感知 window.wardrobeDesktop 注入", () => {
    expect(getPlatformBridge().mode).toBe("web");

    resetPlatformBridgeForTest();
    window.wardrobeDesktop = createMockDesktopApi();
    expect(getPlatformBridge().mode).toBe("desktop");
  });

  it("浏览器复制失败时清除临时文本框", async () => {
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => { throw new Error("模拟复制不可用"); } });
    expect(await createPlatformBridge(null).copyText("测试文本")).toBe(false);
    expect(document.querySelector("textarea")).toBeNull();
    Reflect.deleteProperty(document, "execCommand");
  });

  it("Web 端只读切片解析 .safetensors 文件头，不读取权重区并严格校验边界", async () => {
    const headerPayload = {
      __metadata__: {
        ss_base_model_version: "sdxl_base_v1-0",
        ss_network_dim: "32",
      },
    };
    const raw = buildMockSafetensorsBytes(headerPayload, 4096);
    const file = new File([raw], "velvet_style.safetensors");
    const sliceSpy = vi.spyOn(file, "slice");

    const res = await readSafetensorsHeaderFromBlob(file);
    expect(res.filename).toBe("velvet_style.safetensors");
    // 解码回字节，确认包含 8 字节长度前缀 + 准确 header JSON，绝不含后续 4096 字节权重
    const decoded = Uint8Array.from(atob(res.header_b64), (c) => c.charCodeAt(0));
    const expectedLen = new TextEncoder().encode(JSON.stringify(headerPayload)).length;
    expect(decoded.byteLength).toBe(8 + expectedLen);
    expect(new DataView(decoded.buffer).getBigUint64(0, true)).toBe(BigInt(expectedLen));
    expect(JSON.parse(new TextDecoder().decode(decoded.subarray(8)))).toEqual(headerPayload);
    // 仅切片前 8 字节和前 8+headerLen 字节，绝不触碰完整文件尾
    expect(sliceSpy).toHaveBeenNthCalledWith(1, 0, 8);
    expect(sliceSpy).toHaveBeenNthCalledWith(2, 0, 8 + expectedLen);

    // 超过 64MB 上限拒绝解析
    const oversized = new Uint8Array(16);
    new DataView(oversized.buffer).setBigUint64(
      0,
      BigInt(MAX_SAFETENSORS_HEADER_BYTES + 1),
      true,
    );
    await expect(
      readSafetensorsHeaderFromBlob(new File([oversized], "bad.safetensors")),
    ).rejects.toThrow(/64MB/);

    // 非 .safetensors 后缀拒绝
    await expect(
      readSafetensorsHeaderFromBlob(new File([raw], "not_weights.bin")),
    ).rejects.toThrow(/safetensors/);

    // 截断损坏文件拒绝
    const truncated = new Uint8Array(12);
    new DataView(truncated.buffer).setBigUint64(0, 200n, true);
    await expect(
      readSafetensorsHeaderFromBlob(new File([truncated], "broken.safetensors")),
    ).rejects.toThrow(/不完整/);

    // Desktop 模式转发 IPC，Web 模式按路径读取报错提示
    const mockApi = createMockDesktopApi();
    const desktopBridge = createPlatformBridge(mockApi);
    expect(await desktopBridge.pickAndReadSafetensorsHeaders(true)).toEqual([
      { filename: "demo.safetensors", header_b64: "AAAA" },
    ]);
    expect(await desktopBridge.readSafetensorsHeader("D:\\demo.safetensors")).toEqual({
      filename: "demo.safetensors",
      header_b64: "AAAA",
    });

    const webBridge = createPlatformBridge(null);
    await expect(
      webBridge.readSafetensorsHeader("D:\\demo.safetensors"),
    ).rejects.toThrow(/Web 浏览器模式/);
  });
});
