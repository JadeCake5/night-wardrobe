import { useLocation, useNavigate } from "react-router-dom";
import {
  BookOpen,
  Cloud,
  Code2,
  Dices,
  FlaskConical,
  Home,
  Image,
  Layers,
  Lock,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Tag,
  UserSquare2,
  Workflow,
  Wrench,
  X,
} from "lucide-react";
import { Button, cn } from "../design-system";
import {
  getModulesByDomain,
  type ModuleConfig,
  type NavIconName,
} from "./navigation";
import { useShell } from "./ShellContext";

const MODULE_ICONS: Record<NavIconName, typeof Home> = {
  home: Home,
  sparkles: Sparkles,
  dice: Dices,
  tag: Tag,
  "user-card": UserSquare2,
  flask: FlaskConical,
  image: Image,
  layers: Layers,
  workflow: Workflow,
  cloud: Cloud,
  lock: Lock,
  book: BookOpen,
  refresh: RefreshCw,
  sliders: SlidersHorizontal,
  wrench: Wrench,
};

function renderModuleIcon(iconName: NavIconName) {
  const Icon = MODULE_ICONS[iconName] ?? Home;
  return <Icon className="w-[14px] h-[14px] shrink-0" strokeWidth={1.7} />;
}

/**
 * 方案 B 可折叠 228px 上下文二级面板（Context Sidebar）：
 * 根据当前主域展示对应模块导航与快捷上下文（云端域支持实时展示已登记 ComfyApp 部署脚本）。
 */
export function ContextSidebar() {
  const {
    activeDomain,
    activeDomainConfig,
    activeModule,
    sidebarOpen,
    setSidebarOpen,
    comfyScripts,
    activeContainers,
    bridge,
    health,
  } = useShell();
  const navigate = useNavigate();
  const location = useLocation();

  const modules = getModulesByDomain(activeDomain);
  const currentScriptParam = new URLSearchParams(location.search).get("script");

  const handleOpenModule = (mod: ModuleConfig) => {
    navigate(mod.route);
  };

  return (
    <aside
      aria-label="上下文二级面板"
      aria-hidden={!sidebarOpen}
      data-testid="context-sidebar"
      data-open={sidebarOpen ? "true" : "false"}
      className={cn(
        "shrink-0 bg-[var(--bg-explorer)] border-r border-[var(--border)] flex flex-col overflow-hidden transition-[width,opacity] duration-150 ease-out select-none",
        sidebarOpen ? "w-[228px] opacity-100" : "w-0 opacity-0 border-r-0 pointer-events-none",
      )}
    >
      {/* 二级面板标题头 */}
      <div className="h-[36px] px-3 pr-2 border-b border-[var(--border-subtle)] flex items-center justify-between shrink-0">
        <span className="text-[11px] font-semibold tracking-[0.04em] text-[var(--text-2)] truncate">
          {activeDomainConfig.sidebarTitle}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => setSidebarOpen(false)}
          title="收起二级面板"
          aria-label="收起二级面板"
          data-testid="sidebar-close-btn"
        >
          <X className="w-3.5 h-3.5" />
        </Button>
      </div>

      {/* 导航主体 */}
      <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-3">
        <div>
          <div className="text-[10.5px] font-semibold text-[var(--text-3)] px-2 pb-1.5 flex items-center justify-between">
            <span>功能模块</span>
            <span className="mono-num">{modules.length}</span>
          </div>
          <div className="flex flex-col gap-0.5">
            {modules.map((mod) => {
              const isActive = activeModule.id === mod.id && !currentScriptParam;
              return (
                <button
                  key={mod.id}
                  type="button"
                  data-testid={`sidebar-module-${mod.id}`}
                  onClick={() => handleOpenModule(mod)}
                  className={cn(
                    "w-full min-h-[28px] px-2 py-1 rounded-[6px] flex items-center gap-2 text-[12px] text-left transition-colors cursor-pointer",
                    isActive
                      ? "bg-[var(--accent-soft)] text-[var(--text-1)] font-medium"
                      : "text-[var(--text-2)] hover:bg-[rgba(226,222,245,0.05)] hover:text-[var(--text-1)]",
                  )}
                >
                  <span className={isActive ? "text-[var(--accent)]" : "text-[var(--text-3)]"}>
                    {renderModuleIcon(mod.icon)}
                  </span>
                  <span className="flex-1 truncate">{mod.label}</span>
                  {mod.id === "comfy-deploy" && activeContainers.length > 0 && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--green)] shrink-0" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* 云端域专属上下文：实时拉取已登记 ComfyApp 部署脚本 */}
        {activeDomain === "cloud" && (
          <div>
            <div className="text-[10.5px] font-semibold text-[var(--text-3)] px-2 pb-1.5 flex items-center justify-between">
              <span>已登记部署脚本</span>
              <span className="mono-num">{comfyScripts.length}</span>
            </div>
            {comfyScripts.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                {comfyScripts.map((sc) => {
                  const selected =
                    activeModule.id === "comfy-deploy" &&
                    currentScriptParam === String(sc.id);
                  return (
                    <button
                      key={sc.id}
                      type="button"
                      data-testid={`sidebar-comfy-script-${sc.id}`}
                      onClick={() => navigate(`/comfy-deploy?script=${sc.id}`)}
                      title={sc.file_path || sc.name}
                      className={cn(
                        "w-full min-h-[28px] px-2 py-1 rounded-[6px] flex items-center gap-2 text-[11.5px] text-left transition-colors cursor-pointer",
                        selected
                          ? "bg-[var(--accent-soft)] text-[var(--text-1)]"
                          : "text-[var(--text-2)] hover:bg-[rgba(226,222,245,0.05)] hover:text-[var(--text-1)]",
                      )}
                    >
                      <Code2 className="w-3.5 h-3.5 shrink-0 text-[var(--text-3)]" />
                      <span className="flex-1 truncate mono-num">{sc.name}</span>
                      {sc.is_busy && (
                        <span
                          className="w-1.5 h-1.5 rounded-full bg-[var(--sky)] animate-pulse shrink-0"
                          title="该脚本正在执行后台作业"
                        />
                      )}
                      {sc.gpu_type && (
                        <span className="mono-num text-[10px] text-[var(--text-3)] shrink-0">
                          {sc.gpu_type}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="px-2 py-2 rounded-[6px] bg-[var(--bg-l1)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-3)] leading-relaxed">
                暂未读取到已登记脚本，可在右侧部署管理页发现或新建脚本。
              </div>
            )}
          </div>
        )}

        {/* 系统域专属上下文：运行环境摘要 */}
        {activeDomain === "system" && (
          <div className="mt-auto pt-2 border-t border-[var(--border-subtle)] px-1">
            <div className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border)] p-2.5 flex flex-col gap-1.5 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-3)]">运行形态</span>
                <span className="text-[var(--text-1)] font-medium">
                  {bridge.isDesktop ? "Electron 桌面端" : "浏览器 Web"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-3)]">后端版本</span>
                <span className="mono-num text-[var(--text-2)]">
                  {health?.version ? `v${health.version}` : "待连接"}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
