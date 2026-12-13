import { useNavigate } from "react-router-dom";
import {
  Cloud,
  Layers,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Wrench,
} from "lucide-react";
import { SimpleTooltip, cn } from "../design-system";
import { MAIN_DOMAINS, type DomainId } from "./navigation";
import { useShell } from "./ShellContext";

const DOMAIN_ICONS: Record<Exclude<DomainId, "system">, typeof Sparkles> = {
  create: Sparkles,
  assets: Layers,
  cloud: Cloud,
  tools: Wrench,
};

/**
 * 方案 B 最左侧 48px 主域图标轨（Activity Bar）：
 * 上部为 4 大业务域（创作 / 资产 / 云端 / 工具），底部为检查更新与设置。
 * 点击当前已激活的主域可切换二级面板展开/收起。
 */
export function ActivityRail() {
  const {
    activeDomain,
    activeModule,
    sidebarOpen,
    selectDomain,
    setSidebarOpen,
    activeContainers,
    hasUpdateAvailable,
    remoteVersion,
  } = useShell();
  const navigate = useNavigate();

  return (
    <nav
      aria-label="主域图标轨"
      data-testid="activity-rail"
      className="w-[48px] shrink-0 bg-[var(--bg-l1)] border-r border-[var(--border)] flex flex-col items-center justify-between py-2 select-none"
    >
      {/* 上部 4 大业务主域 */}
      <div className="flex flex-col items-center gap-1 w-full">
        {MAIN_DOMAINS.map((domain) => {
          const Icon = DOMAIN_ICONS[domain.id as Exclude<DomainId, "system">];
          const isActive = activeDomain === domain.id;
          const showCloudDot = domain.id === "cloud" && activeContainers.length > 0;

          return (
            <SimpleTooltip
              key={domain.id}
              side="right"
              content={`${domain.label}域 · ${domain.description}${
                isActive ? `（点击${sidebarOpen ? "收起" : "展开"}侧栏）` : ""
              }`}
            >
              <button
                type="button"
                data-testid={`rail-domain-${domain.id}`}
                aria-label={`${domain.label}域`}
                aria-pressed={isActive}
                onClick={() => selectDomain(domain.id)}
                className={cn(
                  "relative w-[36px] h-[36px] rounded-[8px] flex items-center justify-center transition-colors cursor-pointer",
                  isActive
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "text-[var(--text-3)] hover:bg-[rgba(226,222,245,0.05)] hover:text-[var(--text-1)]",
                )}
              >
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute -left-[6px] top-2 bottom-2 w-[2px] rounded-full bg-[var(--accent)]"
                  />
                )}
                <Icon className="w-[16px] h-[16px]" strokeWidth={1.75} />
                {showCloudDot && (
                  <span
                    aria-hidden="true"
                    className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--green)]"
                  />
                )}
              </button>
            </SimpleTooltip>
          );
        })}
      </div>

      {/* 底部系统功能：检查更新 & 设置 */}
      <div className="flex flex-col items-center gap-1 w-full">
        <SimpleTooltip
          side="right"
          content={
            hasUpdateAvailable && remoteVersion
              ? `检查更新 · 发现新版本 v${remoteVersion}`
              : "检查更新"
          }
        >
          <button
            type="button"
            data-testid="rail-action-update"
            aria-label="检查更新"
            onClick={() => {
              setSidebarOpen(true);
              navigate("/update");
            }}
            className={cn(
              "relative w-[36px] h-[36px] rounded-[8px] flex items-center justify-center transition-colors cursor-pointer",
              activeModule.id === "update"
                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                : "text-[var(--text-3)] hover:bg-[rgba(226,222,245,0.05)] hover:text-[var(--text-1)]",
            )}
          >
            <RefreshCw className="w-[15px] h-[15px]" strokeWidth={1.75} />
            {hasUpdateAvailable && (
              <span
                aria-hidden="true"
                className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--accent)]"
              />
            )}
          </button>
        </SimpleTooltip>

        <SimpleTooltip side="right" content="LLM 与应用设置">
          <button
            type="button"
            data-testid="rail-action-settings"
            aria-label="设置"
            onClick={() => {
              setSidebarOpen(true);
              navigate("/settings");
            }}
            className={cn(
              "relative w-[36px] h-[36px] rounded-[8px] flex items-center justify-center transition-colors cursor-pointer",
              activeModule.id === "settings"
                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                : "text-[var(--text-3)] hover:bg-[rgba(226,222,245,0.05)] hover:text-[var(--text-1)]",
            )}
          >
            <SlidersHorizontal className="w-[15px] h-[15px]" strokeWidth={1.75} />
          </button>
        </SimpleTooltip>
      </div>
    </nav>
  );
}
