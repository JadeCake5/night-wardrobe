import * as React from "react";
import { useNavigate } from "react-router-dom";
import {
  Copy,
  Globe,
  Minus,
  PanelBottom,
  PanelLeft,
  Search,
  Square,
  X,
} from "lucide-react";
import { Badge, Button, cn } from "../design-system";
import { useShell } from "./ShellContext";

/**
 * 方案 B 顶部自定义标题栏（固定 40px 高）：
 * 品牌徽标 + 当前域/模块面包屑 + Ctrl+K 全局搜索触发框 + 云端计费状态胶囊 + 桌面窗口控制/Web 徽标
 */
export function TitleBar() {
  const {
    bridge,
    activeDomainConfig,
    activeModule,
    sidebarOpen,
    toggleSidebar,
    dockOpen,
    toggleDock,
    setCmdOpen,
    activeContainers,
    billingSummary,
  } = useShell();
  const navigate = useNavigate();
  const [maximized, setMaximized] = React.useState(false);

  React.useEffect(() => {
    if (!bridge.capabilities.windowControls) return;
    let mounted = true;
    void bridge.isMaximized().then((val) => {
      if (mounted) setMaximized(val);
    });
    const unsubscribe = bridge.onMaximizeChange((val) => {
      setMaximized(val);
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [bridge]);

  const hasBilling = activeContainers.length > 0;

  return (
    <header
      className="h-[40px] shrink-0 bg-[var(--bg-l1)] border-b border-[var(--border)] flex items-center justify-between pl-3 pr-0 gap-2.5 select-none app-drag"
      data-testid="app-titlebar"
    >
      {/* 左侧：品牌徽标与域/模块面包屑 */}
      <div className="flex items-center gap-2 min-w-0 shrink-0 app-no-drag">
        <button
          type="button"
          onClick={() => navigate("/")}
          title="返回首页总览"
          className="w-5 h-5 rounded-[5px] bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] inline-flex items-center justify-center shrink-0 cursor-pointer hover:bg-[rgba(159,133,247,0.18)] transition-colors"
        >
          <svg viewBox="0 0 16 16" className="w-3 h-3" aria-hidden="true">
            <path d="M9.1 2.6C7.4 2 5.9 3.2 6 4.8C6.1 6.2 7.7 7.2 9.2 6.3C7.7 6.3 7 5.2 7.4 4.1C7.7 3.4 8.3 2.9 9.1 2.6Z" fill="currentColor" />
            <path d="M8 6.7V7.5L3.7 10.6C3 11.1 3.4 12 4.2 12H11.8C12.6 12 13 11.1 12.3 10.6L8 7.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
          </svg>
        </button>
        <nav
          aria-label="当前路径"
          className="flex items-center gap-1.5 text-[12px] text-[var(--text-2)] whitespace-nowrap overflow-hidden text-ellipsis"
        >
          <span className="font-medium text-[var(--text-2)] hidden sm:inline">
            夜之主衣柜
          </span>
          <span className="text-[var(--text-3)] hidden sm:inline">/</span>
          <span>{activeDomainConfig.label}</span>
          <span className="text-[var(--text-3)]">/</span>
          <span className="text-[var(--text-1)] font-medium">
            {activeModule.label}
          </span>
        </nav>
      </div>

      {/* 中央：Ctrl+K 全局命令搜索触发框 */}
      <div className="flex-1 flex items-center justify-center min-w-0 max-w-[420px] app-no-drag">
        <button
          type="button"
          data-testid="cmd-palette-trigger"
          onClick={() => setCmdOpen(true)}
          className="h-[26px] w-full max-w-[320px] min-w-[150px] px-2.5 bg-[var(--bg-l0)] border border-[var(--border)] rounded-[6px] flex items-center justify-between gap-2 text-[var(--text-3)] text-[12px] hover:border-[var(--border-hover)] hover:text-[var(--text-2)] transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-1.5 min-w-0 truncate">
            <Search className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">搜索模块、脚本或快捷操作...</span>
          </span>
          <span className="kbd-chip shrink-0">Ctrl+K</span>
        </button>
      </div>

      {/* 右侧：布局开关 + 云端容器计费胶囊 + 窗口控制 / Web 模式徽标 */}
      <div className="flex items-center gap-1.5 h-full shrink-0 app-no-drag">
        <Button
          variant="ghost"
          size="icon-sm"
          active={sidebarOpen}
          onClick={toggleSidebar}
          title={sidebarOpen ? "收起上下文二级面板" : "展开上下文二级面板"}
          aria-label="切换上下文二级面板"
          data-testid="titlebar-toggle-sidebar"
        >
          <PanelLeft className="w-3.5 h-3.5" />
        </Button>

        <Button
          variant="ghost"
          size="icon-sm"
          active={dockOpen}
          onClick={toggleDock}
          title={dockOpen ? "收起底部终端 Dock" : "展开底部终端 Dock"}
          aria-label="切换底部终端 Dock"
          data-testid="titlebar-toggle-dock"
        >
          <PanelBottom className="w-3.5 h-3.5" />
        </Button>

        {/* 云端容器计费状态胶囊 */}
        <button
          type="button"
          data-testid="billing-status-pill"
          onClick={() => navigate("/comfy-deploy")}
          title={
            hasBilling
              ? `当前有 ${activeContainers.length} 个云端容器计费中${billingSummary ? `：${billingSummary}` : ""}，点击前往管理`
              : "查看 ComfyApp 云端部署与容器计费状态"
          }
          className={cn(
            "h-[24px] px-2 rounded-[6px] border text-[11px] inline-flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer",
            hasBilling
              ? "border-[var(--green-border)] bg-[rgba(74,222,128,0.08)] text-[var(--text-1)] hover:border-[var(--green)]"
              : "border-[var(--border)] bg-[var(--bg-l2)] text-[var(--text-2)] hover:border-[var(--border-hover)] hover:text-[var(--text-1)]",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "w-1.5 h-1.5 rounded-full shrink-0",
              hasBilling ? "bg-[var(--green)]" : "bg-[var(--text-3)]",
            )}
          />
          {hasBilling ? (
            <span className="mono-num">
              云端计费 · {activeContainers.length} 容器
            </span>
          ) : (
            <span>云端空闲</span>
          )}
        </button>

        {/* Desktop 模式窗口三键 vs Web 模式徽标 */}
        {bridge.capabilities.windowControls ? (
          <div
            className="flex items-stretch h-full ml-1"
            aria-label="窗口控制"
            data-testid="desktop-window-controls"
          >
            <button
              type="button"
              title="最小化"
              aria-label="最小化"
              onClick={() => void bridge.minimize()}
              className="w-[38px] h-full inline-flex items-center justify-center text-[var(--text-3)] hover:bg-[rgba(226,222,245,0.07)] hover:text-[var(--text-1)] transition-colors cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title={maximized ? "还原窗口" : "最大化"}
              aria-label={maximized ? "还原窗口" : "最大化"}
              onClick={() => void bridge.toggleMaximize().then(setMaximized)}
              className="w-[38px] h-full inline-flex items-center justify-center text-[var(--text-3)] hover:bg-[rgba(226,222,245,0.07)] hover:text-[var(--text-1)] transition-colors cursor-pointer"
            >
              {maximized ? (
                <Copy className="w-3 h-3" />
              ) : (
                <Square className="w-3 h-3" />
              )}
            </button>
            <button
              type="button"
              title="关闭窗口"
              aria-label="关闭窗口"
              onClick={() => void bridge.close()}
              className="w-[38px] h-full inline-flex items-center justify-center text-[var(--text-3)] hover:bg-[rgba(248,113,113,0.22)] hover:text-[var(--red)] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <div className="pr-2.5 pl-0.5 flex items-center" data-testid="web-mode-badge">
            <Badge tone="neutral" className="gap-1">
              <Globe className="w-3 h-3 text-[var(--accent)]" />
              <span>Web 模式</span>
            </Badge>
          </div>
        )}
      </div>
    </header>
  );
}
