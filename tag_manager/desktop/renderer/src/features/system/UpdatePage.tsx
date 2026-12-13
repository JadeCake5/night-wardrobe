import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  DownloadCloud,
  RefreshCw,
  RotateCw,
  ShieldCheck,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Spinner,
  StatusPill,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { useShell } from "../../shell/ShellContext";
import {
  applyAppUpdate,
  checkAppUpdate,
  type AppUpdateApplyResult,
} from "./api";

const PROTECTED_DIRECTORIES = [
  { name: "tag_wardrobe.sqlite3", desc: "核心词条、角色卡、配方、图库与设置数据库" },
  { name: "gallery/ · workflows/ · tag_library.json", desc: "本地成图、工作流 JSON 与导出的词库快照" },
  { name: "manga/ · manga_downloads/ · manga_config.json", desc: "漫画下载缓存、成品与下载配置" },
  { name: "video_decrypt/ · comfy_deploy/ · comfy_deploy_config.json", desc: "视频解密产物与云端部署脚本配置" },
  { name: ".venv/ · desktop/node_modules/ · desktop/release/", desc: "本地 Python 虚拟环境与桌面构建产物" },
];

function getStatusTone(
  status?: string,
): "green" | "amber" | "sky" | "red" | "neutral" {
  switch (status) {
    case "latest":
      return "green";
    case "behind":
      return "amber";
    case "ahead":
      return "sky";
    case "unknown":
      return "red";
    default:
      return "neutral";
  }
}

/**
 * 原生检查更新页（/update）：
 * 对接 GET /api/update/check 与 POST /api/update/apply，展示版本对比、受保护目录清单与一键更新反馈。
 */
export function UpdatePage() {
  const { apiBaseUrl, health, bridge, restartSidecar } = useShell();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const [applying, setApplying] = React.useState(false);
  const [applyResult, setApplyResult] = React.useState<AppUpdateApplyResult | null>(
    null,
  );
  const [applyError, setApplyError] = React.useState("");
  const [restarting, setRestarting] = React.useState(false);

  const checkQuery = useQuery({
    queryKey: ["system-update-check", apiBaseUrl],
    queryFn: ({ signal }) => checkAppUpdate(apiBaseUrl, signal),
    retry: 0,
  });

  const info = checkQuery.data;
  const currentVersion = info?.current_version || health?.version || "";
  const remoteVersion = info?.remote_version || "";
  const hasNewVersion = info?.status === "behind";

  const handleCheck = async () => {
    setApplyError("");
    const result = await checkQuery.refetch();
    if (result.data) {
      void queryClient.invalidateQueries({ queryKey: ["update-check"] });
      showToast(
        result.data.message || result.data.status_label,
        result.data.status === "unknown" ? "error" : "success",
      );
    } else if (result.error) {
      showToast(
        extractApiErrorMessage(result.error, "检查更新失败，请检查网络或代理设置"),
        "error",
      );
    }
  };

  const handleApplyUpdate = async () => {
    if (applying) return;
    setApplying(true);
    setApplyError("");
    try {
      const res = await applyAppUpdate(apiBaseUrl);
      setApplyResult(res);
      showToast(res.message, "success");
      void queryClient.invalidateQueries({ queryKey: ["update-check"] });
      void queryClient.invalidateQueries({ queryKey: ["system-update-check"] });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "应用更新失败，已保持原有文件");
      setApplyError(msg);
      showToast(msg, "error");
    } finally {
      setApplying(false);
    }
  };

  const handleRestartSidecar = async () => {
    if (restarting) return;
    setRestarting(true);
    try {
      const status = await restartSidecar();
      if (status.state === "ready") {
        // 失效更新检查缓存并刷新渲染页，确保便携版立刻加载最新 static/app 静态资源
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["update-check"] }),
          queryClient.invalidateQueries({ queryKey: ["system-update-check"] }),
        ]);
        showToast(
          "本地 Python 后端已重启，正在刷新界面加载新版资源...",
          "success",
        );
        window.location.reload();
      } else {
        showToast("后端重启未就绪，请检查启动诊断日志", "warning");
      }
    } finally {
      setRestarting(false);
    }
  };

  return (
    <div
      data-testid="update-page"
      className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg-l0)]"
    >
      <div className="max-w-[960px] mx-auto p-5 flex flex-col gap-4">
        {/* 顶栏 */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div>
            <div className="flex items-center gap-2">
              <RefreshCw className="w-4 h-4 text-[var(--accent)]" />
              <h1 className="text-[16px] font-semibold text-[var(--text-1)] m-0">
                检查更新
              </h1>
              <StatusPill tone={getStatusTone(info?.status)} pulse={checkQuery.isFetching}>
                {checkQuery.isFetching
                  ? "正在检查..."
                  : info?.status_label || "等待检查"}
              </StatusPill>
            </div>
            <p className="text-[12px] text-[var(--text-3)] mt-1 mb-0">
              从上游发布源比对版本并安全覆盖本地代码与界面静态包；失败自动回滚，绝不覆盖个人数据。
            </p>
          </div>
          <Button
            data-testid="update-check-btn"
            variant="default"
            size="sm"
            disabled={checkQuery.isFetching || applying}
            onClick={() => void handleCheck()}
          >
            <RefreshCw
              className={cn(
                "w-3.5 h-3.5",
                checkQuery.isFetching && "animate-spin",
              )}
            />
            {checkQuery.isFetching ? "检查中..." : "重新检查"}
          </Button>
        </div>

        {/* 版本对比主卡片 */}
        <Card>
          <CardHeader>
            <CardTitle>
              <ArrowUpCircle className="w-4 h-4 text-[var(--accent)]" />
              版本状态与一键更新
            </CardTitle>
            {info && (
              <Badge tone={getStatusTone(info.status)}>
                {info.status_label}
              </Badge>
            )}
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {checkQuery.isLoading ? (
              <div className="py-8 flex justify-center">
                <Spinner label="正在连接上游检查最新版本..." />
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="rounded-[9px] bg-[var(--bg-l1)] border border-[var(--border)] p-3.5 flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-3)]">
                      当前本地版本
                    </span>
                    <strong
                      data-testid="update-current-version"
                      className="text-[20px] font-semibold mono-num text-[var(--text-1)]"
                    >
                      {currentVersion ? `v${currentVersion}` : "—"}
                    </strong>
                    <span className="text-[11px] text-[var(--text-3)]">
                      正在运行中的本地服务端版本
                    </span>
                  </div>
                  <div className="rounded-[9px] bg-[var(--bg-l1)] border border-[var(--border)] p-3.5 flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-3)]">
                      上游最新版本
                    </span>
                    <strong
                      data-testid="update-remote-version"
                      className={cn(
                        "text-[20px] font-semibold mono-num",
                        hasNewVersion
                          ? "text-[var(--accent)]"
                          : "text-[var(--text-1)]",
                      )}
                    >
                      {remoteVersion ? `v${remoteVersion}` : "—"}
                    </strong>
                    <span className="text-[11px] text-[var(--text-2)]">
                      {info?.message || "点击右上角「重新检查」拉取最新版本号"}
                    </span>
                  </div>
                </div>

                {checkQuery.isError && (
                  <div
                    role="alert"
                    className="rounded-[8px] bg-[var(--red-soft)] border border-[var(--red-border)] px-3 py-2 text-[12px] text-[var(--red)] flex items-center gap-2"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      {extractApiErrorMessage(
                        checkQuery.error,
                        "检查远程版本失败，请检查网络连接或漫画页中的 HTTP 代理配置。",
                      )}
                    </span>
                  </div>
                )}

                {applyError && (
                  <div
                    role="alert"
                    className="rounded-[8px] bg-[var(--red-soft)] border border-[var(--red-border)] px-3 py-2 text-[12px] text-[var(--red)] flex items-center gap-2"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{applyError}</span>
                  </div>
                )}

                {applyResult && (
                  <div
                    data-testid="update-apply-result"
                    className="rounded-[8px] bg-[var(--green-soft)] border border-[var(--green-border)] p-3 flex flex-col gap-2"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--green)]">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>{applyResult.message}</span>
                      </div>
                      {bridge.isDesktop && (
                        <Button
                          variant="default"
                          size="xs"
                          disabled={restarting}
                          onClick={() => void handleRestartSidecar()}
                        >
                          <RotateCw
                            className={cn(
                              "w-3 h-3",
                              restarting && "animate-spin",
                            )}
                          />
                          {restarting ? "重启中..." : "立即重启本地后端"}
                        </Button>
                      )}
                    </div>
                    {applyResult.updated_files.length > 0 && (
                      <div className="rounded-[6px] bg-[var(--bg-l0)]/70 border border-[var(--border)] p-2 max-h-[140px] overflow-y-auto font-mono text-[11px] text-[var(--text-2)]">
                        <div className="text-[var(--text-3)] mb-1">
                          已同步 {applyResult.updated_count} 个文件：
                        </div>
                        {applyResult.updated_files.slice(0, 40).map((f) => (
                          <div key={f} className="truncate">
                            {f}
                          </div>
                        ))}
                        {applyResult.updated_files.length > 40 && (
                          <div className="text-[var(--text-3)] mt-1">
                            … 其余 {applyResult.updated_files.length - 40} 个文件已省略
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-between gap-3 pt-1 flex-wrap">
                  <span className="text-[11.5px] text-[var(--text-3)]">
                    更新过程支持写入异常自动回滚；完成后需重启应用使新版代码生效。
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      data-testid="update-apply-btn"
                      variant={hasNewVersion ? "primary" : "default"}
                      size="sm"
                      disabled={applying || checkQuery.isFetching || !hasNewVersion}
                      onClick={() => void handleApplyUpdate()}
                    >
                      <DownloadCloud className="w-3.5 h-3.5" />
                      {applying
                        ? "正在下载并同步文件..."
                        : hasNewVersion
                          ? `一键更新至 v${remoteVersion}`
                          : "当前无需更新"}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* 受保护目录说明 */}
        <Card>
          <CardHeader>
            <CardTitle>
              <ShieldCheck className="w-4 h-4 text-[var(--green)]" />
              受保护本地目录与文件清单
            </CardTitle>
            <Badge tone="green">更新时绝不覆盖</Badge>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <p className="text-[12px] text-[var(--text-2)] m-0 leading-relaxed">
              一键更新仅同步应用源代码与构建好的界面资源（含 <code className="mono-num text-[var(--accent)]">static/app/</code>），以下本地数据、配置与运行环境位于保护白名单内，更新期间一律原样保留：
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-1">
              {PROTECTED_DIRECTORIES.map((item) => (
                <div
                  key={item.name}
                  className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border-subtle)] px-3 py-2 flex flex-col gap-0.5"
                >
                  <span className="mono-num text-[11.5px] text-[var(--text-1)] font-medium">
                    {item.name}
                  </span>
                  <span className="text-[11px] text-[var(--text-3)]">
                    {item.desc}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
