import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowRight,
  Cloud,
  FlaskConical,
  Image,
  Layers,
  RefreshCw,
  Sparkles,
  Tag,
  UserSquare2,
  Workflow,
  Wrench,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  Spinner,
  StatusPill,
} from "../../design-system";
import { fetchDashboard } from "../../platform/api";
import { useShell } from "../../shell/ShellContext";

function formatNumber(val: number | undefined): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "—";
  return val.toLocaleString("zh-CN");
}

/**
 * 原生首页总览（无巨型横幅）：
 * 对接 GET /api/dashboard 与 GET /api/health，展示核心资产计数卡、四域快捷入口与最近动态；
 * 在 M0 后端尚未联调或离线状态下提供优雅降级提示。
 */
export function DashboardPage() {
  const navigate = useNavigate();
  const {
    apiBaseUrl,
    health,
    healthError,
    activeContainers,
    comfyScripts,
    comfyJobs,
    setCmdOpen,
  } = useShell();

  const dashboardQuery = useQuery({
    queryKey: ["dashboard", apiBaseUrl],
    queryFn: () => fetchDashboard(apiBaseUrl),
    retry: 0,
    staleTime: 20_000,
  });

  const stats = dashboardQuery.data?.stats;
  const recentRecipes = dashboardQuery.data?.recentRecipes ?? [];
  const recentCharacters = dashboardQuery.data?.recentCharacters ?? [];
  const recentImages = dashboardQuery.data?.recentImages ?? [];
  const isOffline = dashboardQuery.isError || healthError;

  const kpiCards = [
    {
      id: "tags",
      label: "Tag 词条库",
      value: formatNumber(stats?.tags),
      sub: "支持多级分类与译名检索",
      icon: Tag,
      route: "/tags",
    },
    {
      id: "loras",
      label: "LoRA 模型库",
      value: formatNumber(stats?.loras),
      sub: "触发词与预览图统一归档",
      icon: Layers,
      route: "/loras",
    },
    {
      id: "characters",
      label: "角色卡",
      value: formatNumber(stats?.characters),
      sub: "外观特征与服装预设",
      icon: UserSquare2,
      route: "/characters",
    },
    {
      id: "recipes",
      label: "提示词配方",
      value: formatNumber(stats?.recipes),
      sub: "正负向词与采样参数",
      icon: FlaskConical,
      route: "/recipes",
    },
    {
      id: "images",
      label: "图库素材",
      value: formatNumber(stats?.images),
      sub: "本地成图与元数据解析",
      icon: Image,
      route: "/gallery",
    },
    {
      id: "workflows",
      label: "工作流 & 云端脚本",
      value: stats
        ? `${formatNumber(stats.workflows)} / ${formatNumber(
            stats.comfyScripts || comfyScripts.length,
          )}`
        : formatNumber(comfyScripts.length || undefined),
      sub:
        activeContainers.length > 0
          ? `${activeContainers.length} 个云端容器计费中`
          : "ComfyUI 工作流与部署脚本",
      icon: Workflow,
      route: "/comfy-deploy",
    },
  ];

  const domainShortcuts = [
    {
      domain: "创作",
      title: "提示词工坊与抽卡",
      desc: "词条胶囊点选组合、AI Copilot 润色与随机抽卡灵感。",
      icon: Sparkles,
      badgeTone: "accent" as const,
      route: "/workshop",
    },
    {
      domain: "资产",
      title: "Tag / 角色 / LoRA / 图库",
      desc: "高密度资产检索、配方沉淀与本地成图工作流管理。",
      icon: Layers,
      badgeTone: "neutral" as const,
      route: "/tags",
    },
    {
      domain: "云端",
      title: "ComfyApp 部署管理",
      desc: "多脚本切换、GPU 算力切卡、模型挂载与 Volume 缓存。",
      icon: Cloud,
      badgeTone: activeContainers.length > 0 ? ("green" as const) : ("sky" as const),
      route: "/comfy-deploy",
    },
    {
      domain: "工具",
      title: "视频解密与漫画下载",
      desc: "本地离线媒体实用工具集，支持队列进度查看与导出。",
      icon: Wrench,
      badgeTone: "neutral" as const,
      route: "/video-decrypt",
    },
  ];

  return (
    <div
      data-testid="dashboard-page"
      className="flex-1 min-h-0 overflow-y-auto px-5 py-4 bg-[var(--bg-l0)]"
    >
      <div className="max-w-[1320px] mx-auto flex flex-col gap-4">
        {/* 克制顶部页头（无巨型横幅） */}
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-[15px] font-semibold text-[var(--text-1)] m-0">
                工作台总览
              </h1>
              <StatusPill
                dotTone={health?.ok ? "green" : isOffline ? "amber" : "sky"}
                tone={health?.ok ? "green" : isOffline ? "amber" : "neutral"}
              >
                {health?.ok
                  ? `服务正常 · v${health.version}`
                  : isOffline
                    ? "离线 / 待联调"
                    : "连接探测中"}
              </StatusPill>
            </div>
            <p className="text-[12px] text-[var(--text-3)] m-0 mt-0.5">
              按{" "}
              <button
                type="button"
                onClick={() => setCmdOpen(true)}
                className="kbd-chip cursor-pointer hover:text-[var(--text-1)]"
              >
                Ctrl+K
              </button>{" "}
              快速直达任意模块、部署脚本或切换终端 Dock
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="default"
              size="sm"
              onClick={() => navigate("/comfy-deploy")}
            >
              <Cloud className="w-3.5 h-3.5" />
              进入云端部署
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => navigate("/workshop")}
            >
              <Sparkles className="w-3.5 h-3.5" />
              打开提示词工坊
            </Button>
          </div>
        </div>

        {/* 离线 / 接口未就绪优雅提示条 */}
        {isOffline && (
          <div
            data-testid="dashboard-offline-notice"
            className="rounded-[10px] bg-[var(--bg-l2)] border border-[var(--amber-border)] px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 text-[var(--amber)] shrink-0" />
              <div className="text-[12px] text-[var(--text-2)]">
                <strong className="text-[var(--text-1)] font-medium">
                  仪表盘统计接口暂未就绪
                </strong>
                <span className="ml-1.5 text-[var(--text-3)]">
                  （请确认 FastAPI 后端已启动且包含 /api/dashboard 与 /api/health，左侧模块仍可正常切换）
                </span>
              </div>
            </div>
            <Button
              variant="default"
              size="xs"
              onClick={() => void dashboardQuery.refetch()}
            >
              <RefreshCw className="w-3 h-3" />
              重新加载
            </Button>
          </div>
        )}

        {/* 核心资产计数卡 */}
        <section aria-label="核心资产统计">
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-2.5">
            {kpiCards.map((kpi) => {
              const Icon = kpi.icon;
              return (
                <Card
                  key={kpi.id}
                  interactive
                  onClick={() => navigate(kpi.route)}
                  className="p-3 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between text-[11.5px] text-[var(--text-2)]">
                    <span className="truncate">{kpi.label}</span>
                    <Icon className="w-3.5 h-3.5 text-[var(--text-3)] shrink-0" />
                  </div>
                  <div className="mono-num text-[20px] font-semibold text-[var(--text-1)] tracking-tight leading-tight">
                    {dashboardQuery.isLoading ? (
                      <Spinner size="sm" />
                    ) : (
                      kpi.value
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--text-3)] truncate">
                    {kpi.sub}
                  </div>
                </Card>
              );
            })}
          </div>
        </section>

        {/* 四大主域快捷入口 */}
        <section aria-label="四域快捷入口">
          <div className="text-[11.5px] font-semibold text-[var(--text-3)] mb-2 tracking-[0.03em]">
            四大主域快速启动
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
            {domainShortcuts.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.domain}
                  type="button"
                  onClick={() => navigate(item.route)}
                  className="bg-[var(--bg-l2)] border border-[var(--border)] rounded-[10px] p-3 text-left flex flex-col gap-2 hover:border-[var(--border-hover)] hover:bg-[var(--bg-l2-hover)] transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between w-full">
                    <span className="w-7 h-7 rounded-[7px] bg-[var(--bg-l1)] border border-[var(--border)] inline-flex items-center justify-center text-[var(--accent)]">
                      <Icon className="w-3.5 h-3.5" />
                    </span>
                    <Badge tone={item.badgeTone}>{item.domain}域</Badge>
                  </div>
                  <div className="text-[13px] font-semibold text-[var(--text-1)]">
                    {item.title}
                  </div>
                  <p className="text-[11.5px] text-[var(--text-2)] m-0 leading-relaxed">
                    {item.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </section>

        {/* 最近动态双栏 */}
        <section
          aria-label="最近动态"
          className="grid grid-cols-1 lg:grid-cols-2 gap-3.5"
        >
          <Card>
            <CardHeader>
              <CardTitle>最近配方与角色卡</CardTitle>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => navigate("/recipes")}
              >
                查看全部 <ArrowRight className="w-3 h-3" />
              </Button>
            </CardHeader>
            <CardContent>
              {recentRecipes.length + recentCharacters.length > 0 ? (
                <div className="flex flex-col">
                  {[...recentRecipes.slice(0, 4), ...recentCharacters.slice(0, 3)].map(
                    (entry) => (
                      <button
                        key={`${entry.kind}-${entry.id}`}
                        type="button"
                        onClick={() => navigate(entry.route)}
                        className="w-full py-2 px-1.5 rounded-[6px] border-b border-[var(--border-subtle)] last:border-b-0 flex items-center justify-between gap-2.5 text-left hover:bg-[rgba(226,222,245,0.03)] transition-colors cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <Badge
                              tone={entry.kind === "recipe" ? "accent" : "neutral"}
                              className="text-[10px] py-0"
                            >
                              {entry.kind === "recipe" ? "配方" : "角色卡"}
                            </Badge>
                            <span className="text-[12.5px] font-medium text-[var(--text-1)] truncate">
                              {entry.title}
                            </span>
                          </div>
                          {entry.subtitle && (
                            <div className="text-[11px] text-[var(--text-3)] truncate mt-0.5">
                              {entry.subtitle}
                            </div>
                          )}
                        </div>
                        <span className="mono-num text-[11px] text-[var(--text-3)] shrink-0">
                          {entry.updatedAt ? entry.updatedAt.slice(0, 16) : ""}
                        </span>
                      </button>
                    ),
                  )}
                </div>
              ) : (
                <EmptyState
                  icon={<FlaskConical className="w-4 h-4" />}
                  title="暂无最近配方或角色动态"
                  description="前往提示词工坊保存首个配方，或连接本地后端查看资产记录。"
                  action={
                    <Button
                      variant="default"
                      size="xs"
                      onClick={() => navigate("/workshop")}
                    >
                      前往提示词工坊
                    </Button>
                  }
                />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>最近图库与云端部署动态</CardTitle>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => navigate("/comfy-deploy")}
              >
                云端控制台 <ArrowRight className="w-3 h-3" />
              </Button>
            </CardHeader>
            <CardContent>
              {comfyJobs.length > 0 || recentImages.length > 0 ? (
                <div className="flex flex-col">
                  {comfyJobs.slice(0, 3).map((job) => (
                    <button
                      key={`job-${job.id}`}
                      type="button"
                      onClick={() => navigate("/comfy-deploy")}
                      className="w-full py-2 px-1.5 rounded-[6px] border-b border-[var(--border-subtle)] last:border-b-0 flex items-center justify-between gap-2.5 text-left hover:bg-[rgba(226,222,245,0.03)] transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Badge
                          tone={
                            job.status === "succeeded"
                              ? "green"
                              : job.status === "failed"
                                ? "red"
                                : "sky"
                          }
                          className="text-[10px] py-0"
                        >
                          {job.status_label || job.status}
                        </Badge>
                        <span className="text-[12.5px] text-[var(--text-1)] truncate">
                          #{job.id} {job.action_label || job.action}
                        </span>
                      </div>
                      <span className="mono-num text-[11px] text-[var(--text-3)] shrink-0">
                        {job.updated_at ? job.updated_at.slice(0, 16) : ""}
                      </span>
                    </button>
                  ))}

                  {recentImages.slice(0, 4).map((img) => (
                    <button
                      key={`img-${img.id}`}
                      type="button"
                      onClick={() => navigate("/gallery")}
                      className="w-full py-2 px-1.5 rounded-[6px] border-b border-[var(--border-subtle)] last:border-b-0 flex items-center justify-between gap-2.5 text-left hover:bg-[rgba(226,222,245,0.03)] transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Badge tone="neutral" className="text-[10px] py-0">
                          图库
                        </Badge>
                        <span className="text-[12.5px] text-[var(--text-1)] truncate">
                          {img.title}
                        </span>
                      </div>
                      <span className="mono-num text-[11px] text-[var(--text-3)] shrink-0">
                        {img.updatedAt ? img.updatedAt.slice(0, 16) : ""}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <EmptyState
                  icon={<Cloud className="w-4 h-4" />}
                  title="暂无图库或云端部署动态"
                  description="管理本地成图素材，或在云端域发起 ComfyApp 无服务器部署任务。"
                  action={
                    <Button
                      variant="default"
                      size="xs"
                      onClick={() => navigate("/comfy-deploy")}
                    >
                      打开 ComfyApp 部署
                    </Button>
                  }
                />
              )}
            </CardContent>
          </Card>
        </section>
      </div>
    </div>
  );
}
