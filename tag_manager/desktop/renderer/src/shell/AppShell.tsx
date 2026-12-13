import * as React from "react";
import { Spinner } from "../design-system";
import { SidecarErrorView } from "../features/system/SidecarErrorView";
import { ActivityRail } from "./ActivityRail";
import { CommandPalette } from "./CommandPalette";
import { ContextSidebar } from "./ContextSidebar";
import { useShell } from "./ShellContext";
import { TerminalDock } from "./TerminalDock";
import { TitleBar } from "./TitleBar";

export interface AppShellProps {
  children: React.ReactNode;
}

/**
 * 方案 B 双轨 IDE 工作台总壳：
 * 顶部 40px 标题栏 + 最左 48px 主域图标轨 + 可折叠 228px 二级面板 + 主工作区 + 底部可折叠终端 Dock + 全局 Ctrl+K 命令面板
 */
export function AppShell({ children }: AppShellProps) {
  const { bridge, sidecarStatus } = useShell();

  const renderMainContent = () => {
    if (bridge.isDesktop && sidecarStatus.state === "starting") {
      return (
        <div
          data-testid="sidecar-boot-screen"
          className="flex-1 flex flex-col items-center justify-center gap-3 p-6 bg-[var(--bg-l0)]"
        >
          <Spinner size="lg" />
          <div className="text-[13.5px] font-medium text-[var(--text-1)]">
            正在启动本地 Python FastAPI 后端...
          </div>
          <p className="text-[12px] text-[var(--text-3)] m-0">
            正在分配本地空闲端口并等待健康探针就绪
          </p>
        </div>
      );
    }

    if (bridge.isDesktop && sidecarStatus.state === "error") {
      return <SidecarErrorView />;
    }

    return children;
  };

  return (
    <div
      data-testid="app-shell"
      className="w-screen h-screen bg-[var(--bg-l0)] text-[var(--text-1)] flex flex-col overflow-hidden"
    >
      <TitleBar />
      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        <ActivityRail />
        <ContextSidebar />
        <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          <main className="flex-1 min-w-0 min-h-0 flex flex-col bg-[var(--bg-l0)] overflow-hidden">
            {renderMainContent()}
          </main>
          <TerminalDock />
        </div>
      </div>
      <CommandPalette />
    </div>
  );
}
