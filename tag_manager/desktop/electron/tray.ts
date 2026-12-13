import {
  Menu,
  Tray,
  dialog,
  type BrowserWindow,
} from "electron";
import { createTrayIcon } from "./icons";
import type { BillingStatus } from "./types";

export interface TrayControllerOptions {
  getWindow: () => BrowserWindow | null;
  onRequestQuit: () => void;
}

/**
 * 系统托盘控制器：状态展示、显隐切换、云端计费防遗忘提示与退出二次确认
 */
export class TrayController {
  private readonly getWindow: () => BrowserWindow | null;
  private readonly onRequestQuit: () => void;
  private tray: Tray | null = null;
  private billingStatus: BillingStatus = { activeContainers: 0, summary: "" };

  constructor(options: TrayControllerOptions) {
    this.getWindow = options.getWindow;
    this.onRequestQuit = options.onRequestQuit;
  }

  public init(): void {
    if (this.tray) return;
    this.tray = new Tray(createTrayIcon(false));
    this.tray.on("click", () => {
      this.toggleWindowVisibility();
    });
    this.refreshTrayUi();
  }

  public getBillingStatus(): BillingStatus {
    return { ...this.billingStatus };
  }

  public updateBillingStatus(status: BillingStatus): void {
    const changed =
      this.billingStatus.activeContainers !== status.activeContainers ||
      this.billingStatus.summary !== status.summary;
    this.billingStatus = { ...status };
    if (changed) {
      this.refreshTrayUi();
    }
  }

  public toggleWindowVisibility(): void {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isVisible() && !win.isMinimized()) {
      win.hide();
    } else {
      if (win.isMinimized()) {
        win.restore();
      }
      win.show();
      win.focus();
    }
    this.refreshTrayUi();
  }

  public showWindow(): void {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) {
      win.restore();
    }
    win.show();
    win.focus();
    this.refreshTrayUi();
  }

  /**
   * 退出前检查是否有活跃云端容器，防止忘记停止云端实例持续计费
   */
  public async confirmCloseWithBilling(
    parentWindow?: BrowserWindow | null,
  ): Promise<boolean> {
    const { activeContainers, summary } = this.billingStatus;
    if (activeContainers <= 0) {
      return true;
    }

    const detailLines = [
      `检测到当前有 ${activeContainers} 个云端容器正在运行并计费。`,
      summary ? `状态摘要：${summary}` : "",
      "关闭桌面客户端不会自动停止云端容器，建议先在「ComfyApp 部署」页停止计费后再退出。",
    ].filter(Boolean);

    const dialogOptions = {
      type: "warning" as const,
      title: "云端容器仍在计费",
      message: "确定要退出夜之主衣柜吗？",
      detail: detailLines.join("\n"),
      buttons: ["取消并保留窗口", "仍要退出"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };

    const result =
      parentWindow && !parentWindow.isDestroyed()
        ? await dialog.showMessageBox(parentWindow, dialogOptions)
        : await dialog.showMessageBox(dialogOptions);

    return result.response === 1;
  }

  private refreshTrayUi(): void {
    if (!this.tray) return;
    const { activeContainers, summary } = this.billingStatus;
    const hasBilling = activeContainers > 0;
    const win = this.getWindow();
    const isVisible = Boolean(win && !win.isDestroyed() && win.isVisible());

    this.tray.setImage(createTrayIcon(hasBilling));

    const tooltip = hasBilling
      ? `夜之主衣柜 · 注意：${activeContainers} 个云端容器计费中${summary ? `（${summary}）` : ""}`
      : "夜之主衣柜 · 桌面工作台运行中";
    this.tray.setToolTip(tooltip);

    const statusLabel = hasBilling
      ? `云端计费提醒：${activeContainers} 个活跃容器${summary ? ` · ${summary}` : ""}`
      : "夜之主衣柜 · 本地后端运行中";

    const menu = Menu.buildFromTemplate([
      {
        label: statusLabel,
        enabled: false,
      },
      { type: "separator" },
      {
        label: isVisible ? "隐藏主窗口" : "显示主窗口",
        click: () => this.toggleWindowVisibility(),
      },
      { type: "separator" },
      {
        label: "退出夜之主衣柜",
        click: () => this.onRequestQuit(),
      },
    ]);
    this.tray.setContextMenu(menu);
  }

  public destroy(): void {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}
