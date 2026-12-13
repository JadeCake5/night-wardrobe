// @vitest-environment node
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ messageBox: vi.fn(), tooltip: vi.fn(), image: vi.fn(), menu: vi.fn(), createImage: vi.fn((_buffer: Buffer) => ({ addRepresentation: vi.fn() })), packaged: false }));
vi.mock("electron", () => ({
  app: { get isPackaged() { return mocks.packaged; }, getAppPath: () => path.resolve("desktop-test-app.asar") },
  Menu: { buildFromTemplate: (items: unknown) => items },
  Tray: class {
    on() {}
    setImage = mocks.image;
    setToolTip = mocks.tooltip;
    setContextMenu = mocks.menu;
    destroy() {}
  },
  dialog: { showMessageBox: mocks.messageBox },
  nativeImage: { createFromBuffer: mocks.createImage },
  ipcMain: { handle: vi.fn() },
  shell: {},
}));

import { createTrayIcon, resolveIconPath } from "../electron/icons";
import { TrayController } from "../electron/tray";
import { isAllowedExternalUrl, sanitizeBillingStatus } from "../electron/ipc";

describe("托盘计费提醒和 IPC 输入契约", () => {
  beforeEach(() => vi.clearAllMocks());

  it("图标路径支持开发目录和打包后的 asar", () => {
    mocks.packaged = false;
    expect(resolveIconPath("icon.ico")).toMatch(/[\\/]resources[\\/]icons[\\/]icon.ico$/);
    mocks.packaged = true;
    expect(resolveIconPath("icon.ico")).toBe(path.resolve("desktop-test-app.asar/resources/icons/icon.ico"));
    mocks.packaged = false;
  });

  it("空闲与计费图标包含 16 和 32 像素表示", () => {
    for (const billing of [false, true]) {
      const image = createTrayIcon(billing);
      const buffer = mocks.createImage.mock.lastCall![0] as Buffer;
      expect(buffer.readUInt32BE(16)).toBe(16);
      expect(image.addRepresentation).toHaveBeenCalledWith({ scaleFactor: 2, buffer: expect.any(Buffer) });
      const highDpi = vi.mocked(image.addRepresentation).mock.lastCall![0].buffer!;
      expect(highDpi.readUInt32BE(16)).toBe(32);
    }
  });

  it("活跃容器显示提示并允许取消或二次确认退出", async () => {
    const tray = new TrayController({ getWindow: () => null, onRequestQuit: () => {} });
    tray.init();
    tray.updateBillingStatus({ activeContainers: 2, summary: "隔离模拟容器" });
    expect(mocks.tooltip).toHaveBeenLastCalledWith(expect.stringContaining("2 个云端容器计费中"));
    mocks.messageBox.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 });
    expect(await tray.confirmCloseWithBilling()).toBe(false);
    expect(await tray.confirmCloseWithBilling()).toBe(true);
    expect(mocks.messageBox).toHaveBeenCalledWith(expect.objectContaining({ defaultId: 0, cancelId: 0 }));
    tray.destroy();
  });

  it("空闲容器退出不弹出计费确认且状态输入被规范化", async () => {
    const tray = new TrayController({ getWindow: () => null, onRequestQuit: () => {} });
    expect(await tray.confirmCloseWithBilling()).toBe(true);
    expect(mocks.messageBox).not.toHaveBeenCalled();
    expect(sanitizeBillingStatus({ activeContainers: -2, summary: " 测试 " })).toEqual({ activeContainers: 0, summary: "测试" });
    expect(sanitizeBillingStatus({ activeContainers: 2.9, summary: "甲".repeat(300) })).toEqual({ activeContainers: 2, summary: "甲".repeat(200) });
  });

  it("主进程仅接受 HTTP 或 HTTPS 的外链协议", () => {
    for (const url of ["https://example.invalid", " http://127.0.0.1:8765/ "]) expect(isAllowedExternalUrl(url)).toBe(true);
    for (const url of ["", "file:///C:/Windows/win.ini", "javascript:void(0)", "data:text/html,测试", "mailto:test@example.invalid"]) expect(isAllowedExternalUrl(url)).toBe(false);
  });
});
