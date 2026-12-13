import * as React from "react";
import {
  ArrowDownToLine,
  Copy,
  Download,
  ExternalLink,
  Flame,
  PanelBottom,
  Radio,
  RefreshCw,
  Save,
  Square,
  Terminal,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  Input,
  Spinner,
  StatusPill,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { useShell } from "../../shell/ShellContext";
import {
  type ComfyAppSummary,
  type ComfyContainerSummary,
  type ComfyJobSummary,
  type ComfyParsedScript,
  type ComfyScriptSummary,
} from "./api";
import { DeployUrlHelpButton } from "./DeployUrlHelpButton";
import { BillingCard, type BillingCardProps } from "./BillingCard";
import { formatElapsed, type ContainerCost } from "./billing";

export interface CockpitTabProps {
  script: ComfyScriptSummary | null;
  parsed: ComfyParsedScript | null;
  apps: ComfyAppSummary[];
  containers: ComfyContainerSummary[];
  costs: ContainerCost[];
  billingProps: BillingCardProps;
  cloudLoading: boolean;
  cloudError: string | null;
  jobs: ComfyJobSummary[];
  jobsScope: "current" | "all";
  onChangeJobsScope: (scope: "current" | "all") => void;
  jobsLoading: boolean;
  onRefreshCloud: () => void;
  onRefreshJobs: () => void;
  onSaveDeployUrl: (url: string) => Promise<void>;
  onTriggerWarmup: (url: string) => Promise<void>;
  onCancelJob: (jobId: number) => Promise<void>;
}

function downloadLogFile(filename: string, text: string): () => void {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  const timer = setTimeout(() => URL.revokeObjectURL(url), 1_000);
  return () => {
    clearTimeout(timer);
    URL.revokeObjectURL(url);
  };
}

function jobStatusTone(status: string): "green" | "sky" | "red" | "amber" | "neutral" {
  if (status === "succeeded") return "green";
  if (status === "running" || status === "queued") return "sky";
  if (status === "failed") return "red";
  if (status === "cancelled" || status === "interrupted") return "amber";
  return "neutral";
}

/**
 * 检测预热地址是否误填了 Modal 的 `-generate` 端点，并给出对应的 `-ui` Web 界面地址。
 */
export function detectGenerateEndpoint(
  rawUrl: string,
): { suggestedUrl: string } | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const hostLower = parsed.hostname.toLowerCase();
    if (
      hostLower.endsWith("-generate.modal.run") ||
      hostLower.includes("-generate.")
    ) {
      const hadTrailingSlash = /\/$/.test(trimmed);
      parsed.hostname = parsed.hostname.replace(/-generate\./i, "-ui.");
      const nextUrl = parsed.toString();
      return {
        suggestedUrl:
          !hadTrailingSlash &&
          parsed.pathname === "/" &&
          !parsed.search &&
          !parsed.hash
            ? nextUrl.replace(/\/$/, "")
            : nextUrl,
      };
    }
    return null;
  } catch {
    if (/-generate\./i.test(trimmed)) {
      return {
        suggestedUrl: trimmed.replace(/-generate\./i, "-ui."),
      };
    }
    return null;
  }
}

export function CockpitTab({
  script,
  parsed,
  apps,
  containers,
  costs,
  billingProps,
  cloudLoading,
  cloudError,
  jobs,
  jobsScope,
  onChangeJobsScope,
  jobsLoading,
  onRefreshCloud,
  onRefreshJobs,
  onSaveDeployUrl,
  onTriggerWarmup,
  onCancelJob,
}: CockpitTabProps) {
  const {
    bridge,
    comfyStream,
    subscribeJobStream,
    subscribeAppLogs,
    stopComfyStream,
    clearComfyStream,
    cancelStreamingJob,
    setDockOpen,
    setDockTab,
  } = useShell();
  const { showToast } = useToast();

  const [urlInput, setUrlInput] = React.useState(script?.last_deploy_url || "");
  const [savingUrl, setSavingUrl] = React.useState(false);
  const [warming, setWarming] = React.useState(false);
  const [autoScroll, setAutoScroll] = React.useState(true);
  const termRef = React.useRef<HTMLDivElement | null>(null);
  const downloadCleanupRef = React.useRef<(() => void) | null>(null);

  React.useEffect(() => () => downloadCleanupRef.current?.(), []);

  React.useEffect(() => {
    setUrlInput(script?.last_deploy_url || "");
  }, [script?.id, script?.last_deploy_url]);

  React.useEffect(() => {
    if (!autoScroll) return;
    const el = termRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [autoScroll, comfyStream.lines.length]);

  const isStreaming =
    comfyStream.status === "streaming" || comfyStream.status === "connecting";
  const canCancelStreamJob =
    comfyStream.mode === "job" &&
    Boolean(
      comfyStream.job &&
        (comfyStream.job.can_cancel ||
          comfyStream.job.status === "running" ||
          comfyStream.job.status === "queued"),
    );

  const handleSaveUrl = async () => {
    if (!script) return;
    setSavingUrl(true);
    try {
      await onSaveDeployUrl(urlInput.trim());
    } finally {
      setSavingUrl(false);
    }
  };

  const handleWarmup = async () => {
    if (!script) return;
    setWarming(true);
    try {
      await onTriggerWarmup(urlInput.trim());
    } finally {
      setWarming(false);
    }
  };

  const handleOpenExternalUrl = async () => {
    const target = urlInput.trim();
    if (!target) {
      showToast("请先填写有效的 ComfyUI Web UI 地址", "warning");
      return;
    }
    const ok = await bridge.openExternal(target);
    if (!ok) {
      showToast("仅支持打开 http:// 或 https:// 链接", "error");
    }
  };

  const handleCopyTerm = async () => {
    const text = comfyStream.lines.map((l) => l.text).join("\n");
    if (!text.trim()) {
      showToast("当前终端暂无可复制日志", "info");
      return;
    }
    const ok = await bridge.copyText(text);
    showToast(ok ? "已复制终端日志" : "复制失败", ok ? "success" : "warning");
  };

  const handleDownloadTerm = () => {
    const text = comfyStream.lines.map((l) => l.text).join("\n");
    if (!text.trim()) {
      showToast("当前终端暂无可下载日志", "info");
      return;
    }
    const fname = comfyStream.job
      ? `comfy-job-${comfyStream.job.id}.log`
      : `comfy-${comfyStream.appName || "app"}-logs.log`;
    downloadCleanupRef.current?.();
    downloadCleanupRef.current = downloadLogFile(fname, text + "\n");
    showToast(`已下载 ${fname}`, "success");
  };

  const handleCancelActiveJob = async () => {
    try {
      await cancelStreamingJob();
      showToast("已发送中止作业信号", "warning");
    } catch (err) {
      showToast(extractApiErrorMessage(err, "中止作业失败"), "error");
    }
  };

  const scaledownSec = parsed?.scalars.scaledown_window_seconds;
  const generateEndpointHint = React.useMemo(
    () => detectGenerateEndpoint(urlInput),
    [urlInput],
  );

  return (
    <div
      data-testid="comfy-cockpit-tab"
      className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 flex flex-col gap-3.5"
    >
      {/* 1. 紧凑冷启动预热唤醒条 */}
      <Card className="p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[12px] font-medium text-[var(--text-1)]">
              部署访问地址
            </span>
            <DeployUrlHelpButton testId="cockpit-url-help-btn" />
          </div>

          <Input
            data-testid="warmup-url-input"
            type="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://<workspace>--<app>-comfyui-ui.modal.run（部署后自动识别）"
            aria-label="部署访问地址"
            disabled={!script}
            className={cn(
              "flex-1 min-w-[240px] mono-num text-[11.5px] transition-[filter,border-color]",
              urlInput.trim() && "blur-sm focus:blur-none",
            )}
          />

          <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
            <Button
              variant="subtle"
              size="sm"
              data-testid="warmup-trigger-btn"
              disabled={!script || warming || !urlInput.trim()}
              onClick={() => void handleWarmup()}
            >
              <Flame className="w-3.5 h-3.5" />
              {warming ? "预热中..." : "冷启动预热"}
            </Button>
            <Button
              variant="default"
              size="sm"
              data-testid="save-deploy-url-btn"
              disabled={!script || savingUrl}
              onClick={() => void handleSaveUrl()}
            >
              <Save className="w-3.5 h-3.5" />
              {savingUrl ? "保存中..." : "保存地址"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-testid="open-deploy-url-btn"
              disabled={!urlInput.trim()}
              onClick={() => void handleOpenExternalUrl()}
            >
              打开页面
              <ExternalLink className="w-3 h-3" />
            </Button>
          </div>
        </div>

        {generateEndpointHint && (
          <div
            data-testid="warmup-generate-url-hint"
            className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[var(--amber-border)] bg-[var(--amber-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--amber)]"
          >
            <span className="min-w-0 flex-1">
              检测到 <code className="mono-num">-generate</code> 接口地址（通常为 POST 端点，预热会报 HTTP 405），建议改为 <code className="mono-num">-ui</code> Web 界面地址。
            </span>
            <Button
              type="button"
              variant="subtle"
              size="xs"
              data-testid="fix-generate-url-btn"
              onClick={() => {
                setUrlInput(generateEndpointHint.suggestedUrl);
                showToast("已将预热地址切换为 -ui 端点", "info");
              }}
              className="shrink-0 border-[var(--amber-border)] text-[var(--amber)] hover:bg-[var(--amber-soft)]"
            >
              一键改为 -ui
            </Button>
          </div>
        )}

        {(scaledownSec != null || script?.last_deploy_at) && (
          <div className="mt-2 pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-3)]">
            {scaledownSec != null && (
              <span>
                保活窗口：<span className="mono-num text-[var(--text-2)]">{scaledownSec}s</span>
              </span>
            )}
            {script?.last_deploy_at && (
              <span>
                最近部署：<span className="mono-num text-[var(--text-2)]">{script.last_deploy_at}</span>
              </span>
            )}
            {script?.file_path && (
              <span className="truncate mono-num" title={script.file_path}>
                脚本路径：{script.file_path}
              </span>
            )}
          </div>
        )}
      </Card>

      <BillingCard {...billingProps} />

      {/* 2. 聚合云端应用与容器计费状态 */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
        <Card>
          <CardHeader>
            <CardTitle>
              <span>云端 Modal 应用</span>
              <Badge tone="neutral" className="mono-num">
                {apps.length}
              </Badge>
            </CardTitle>
            <Button
              variant="ghost"
              size="xs"
              onClick={onRefreshCloud}
              disabled={cloudLoading}
            >
              <RefreshCw className={cn("w-3 h-3", cloudLoading && "animate-spin")} />
              刷新云端状态
            </Button>
          </CardHeader>
          <CardContent>
            {cloudError ? (
              <div className="text-[11.5px] text-[var(--amber)] bg-[var(--amber-soft)] border border-[var(--amber-border)] rounded-[6px] px-2.5 py-2">
                {cloudError}
              </div>
            ) : cloudLoading && apps.length === 0 ? (
              <div className="py-5 flex justify-center">
                <Spinner size="sm" label="正在查询云端应用..." />
              </div>
            ) : apps.length === 0 ? (
              <div className="py-5 text-center text-[11.5px] text-[var(--text-3)]">
                暂无云端应用记录（可点击「刷新云端状态」拉取）
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[11.5px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-[var(--text-3)] text-[11px]">
                      <th className="py-1.5 pr-2 font-medium">应用名</th>
                      <th className="py-1.5 px-2 font-medium">状态</th>
                      <th className="py-1.5 px-2 font-medium">任务</th>
                      <th className="py-1.5 pl-2 font-medium">App ID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {apps.map((app) => {
                      const isCurrent =
                        Boolean(script?.app_name) && app.name === script?.app_name;
                      const isDeployed = app.state.toLowerCase().includes("deploy");
                      return (
                        <tr
                          key={app.app_id || app.name}
                          className={cn(
                            "border-b border-[var(--border-subtle)] last:border-b-0",
                            isCurrent && "bg-[var(--accent-soft)]/40",
                          )}
                        >
                          <td className="py-1.5 pr-2 font-medium text-[var(--text-1)] mono-num">
                            {app.name || "—"}
                            {isCurrent && (
                              <Badge tone="accent" className="ml-1.5 py-0 text-[9.5px]">
                                当前
                              </Badge>
                            )}
                          </td>
                          <td className="py-1.5 px-2">
                            <Badge tone={isDeployed ? "green" : "neutral"} className="py-0 text-[10px]">
                              {app.state || "未知"}
                            </Badge>
                          </td>
                          <td className="py-1.5 px-2 mono-num text-[var(--text-2)]">
                            {String(app.tasks ?? 0)}
                          </td>
                          <td className="py-1.5 pl-2 mono-num text-[var(--text-3)] truncate max-w-[140px]">
                            {app.app_id || "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <span>运行中容器（计费监测）</span>
              <Badge
                tone={containers.length > 0 ? "green" : "neutral"}
                className="mono-num"
              >
                {containers.length} 活跃
              </Badge>
            </CardTitle>
            <span className="text-[11px] text-[var(--text-3)]">
              用完请及时点击顶栏「停止计费」
            </span>
          </CardHeader>
          <CardContent>
            {containers.length === 0 ? (
              <div className="py-5 text-center text-[11.5px] text-[var(--text-3)]">
                当前无活跃计费容器（$0.00/h）
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[11.5px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-[var(--text-3)] text-[11px]">
                      <th className="py-1.5 pr-2 font-medium">容器 ID</th>
                      <th className="py-1.5 px-2 font-medium">所属应用</th>
                      <th className="py-1.5 px-2 font-medium">状态</th>
                      <th className="py-1.5 pl-2 font-medium">启动时间</th>
                      <th className="py-1.5 px-2 font-medium">已运行时长</th>
                      <th className="py-1.5 px-2 font-medium">预计消耗（GPU）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {costs.map(({ container: c, elapsedSeconds, cost, gpu, detectedStart }) => (
                      <tr
                        key={c.container_id}
                        className="border-b border-[var(--border-subtle)] last:border-b-0"
                      >
                        <td className="py-1.5 pr-2 mono-num text-[var(--text-1)] truncate max-w-[140px]">
                          {c.container_id}
                        </td>
                        <td className="py-1.5 px-2 mono-num text-[var(--text-2)]">
                          {c.app_name || c.app_id}
                        </td>
                        <td className="py-1.5 px-2">
                          <StatusPill dotTone="green" tone="green" pulse className="py-0 text-[10px]">
                            {c.state || "running"}
                          </StatusPill>
                        </td>
                        <td className="py-1.5 pl-2 mono-num text-[var(--text-3)]">
                          {c.start_time || "—"}
                        </td>
                        <td className="py-1.5 px-2 mono-num">{formatElapsed(elapsedSeconds)}{detectedStart && <small className="block">从首次检测起算</small>}</td>
                        <td className="py-1.5 px-2 mono-num" data-testid={`container-cost-${c.container_id}`}>
                          {cost === null ? "单价未知" : `~$${cost.toFixed(4)}`}<small className="block">{gpu || "GPU 未知"}</small>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 3. 页内紧凑实时终端（与底部方案 B TerminalDock 实时联动） */}
      <Card className="p-0 overflow-hidden" data-testid="cockpit-inline-terminal">
        <div className="px-3 py-2 bg-[var(--bg-l1)] border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Terminal className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span className="text-[12px] font-semibold text-[var(--text-1)] truncate">
              {comfyStream.title}
            </span>
            <StatusPill
              dotTone={
                isStreaming
                  ? "sky"
                  : comfyStream.status === "error"
                    ? "red"
                    : comfyStream.status === "done"
                      ? "green"
                      : "muted"
              }
              tone={
                isStreaming
                  ? "sky"
                  : comfyStream.status === "error"
                    ? "red"
                    : comfyStream.status === "done"
                      ? "green"
                      : "neutral"
              }
              pulse={isStreaming}
              className="py-0 text-[10px]"
            >
              {comfyStream.status === "connecting"
                ? "连接中"
                : comfyStream.status === "streaming"
                  ? "实时流中"
                  : comfyStream.status === "done"
                    ? "已结束"
                    : comfyStream.status === "error"
                      ? "连接中断"
                      : "未连接"}
            </StatusPill>
            <span className="mono-num text-[10.5px] text-[var(--text-3)]">
              {comfyStream.lines.length} 行
            </span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <Button
              variant="subtle"
              size="xs"
              data-testid="start-app-logs-btn"
              disabled={!script}
              onClick={() => {
                if (!script) return;
                subscribeAppLogs(script.id, script.app_name || script.name, {
                  openDock: false,
                });
              }}
            >
              <Radio className="w-3 h-3" />
              实时应用日志
            </Button>

            {isStreaming && (
              <Button
                variant="default"
                size="xs"
                data-testid="stop-stream-btn"
                onClick={stopComfyStream}
              >
                <Square className="w-3 h-3 text-[var(--amber)]" />
                停止日志流
              </Button>
            )}

            {canCancelStreamJob && (
              <Button
                variant="danger"
                size="xs"
                data-testid="cancel-stream-job-btn"
                onClick={() => void handleCancelActiveJob()}
              >
                <XCircle className="w-3 h-3" />
                中止作业
              </Button>
            )}

            <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-2)] px-1 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoScroll}
                onChange={(e) => setAutoScroll(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>自动滚动</span>
            </label>

            <Button
              variant="ghost"
              size="xs"
              title="滚至底部"
              onClick={() => {
                if (termRef.current) {
                  termRef.current.scrollTop = termRef.current.scrollHeight;
                }
              }}
            >
              <ArrowDownToLine className="w-3 h-3" />
            </Button>
            <Button
              variant="ghost"
              size="xs"
              title="复制日志"
              onClick={() => void handleCopyTerm()}
            >
              <Copy className="w-3 h-3" />
            </Button>
            <Button
              variant="ghost"
              size="xs"
              title="下载日志"
              onClick={handleDownloadTerm}
            >
              <Download className="w-3 h-3" />
            </Button>
            <Button
              variant="ghost"
              size="xs"
              title="清空显示"
              onClick={clearComfyStream}
            >
              <Trash2 className="w-3 h-3" />
            </Button>
            <Button
              variant="ghost"
              size="xs"
              data-testid="cockpit-open-dock-btn"
              title="在底部集成终端 Dock 中查看"
              onClick={() => {
                setDockTab("live");
                setDockOpen(true);
              }}
            >
              <PanelBottom className="w-3 h-3" />
              底部 Dock
            </Button>
          </div>
        </div>

        <div
          ref={termRef}
          role="log"
          aria-live="polite"
          data-testid="cockpit-terminal-output"
          className="h-[220px] overflow-y-auto px-3 py-2 bg-[var(--bg-l0)] font-mono text-[11.5px] leading-[1.6]"
        >
          {comfyStream.errorMessage && (
            <div className="text-[var(--red)] mb-1">
              [连接提示] {comfyStream.errorMessage}
            </div>
          )}
          {comfyStream.lines.length > 0 ? (
            comfyStream.lines.map((line) => (
              <div
                key={line.seq}
                className="flex items-start gap-2.5 whitespace-pre-wrap break-all"
              >
                <span className="text-[var(--text-3)] select-none w-7 text-right shrink-0">
                  {line.seq}
                </span>
                <span className="text-[#D7D4E8] flex-1">{line.text}</span>
              </div>
            ))
          ) : (
            <div className="h-full flex items-center justify-center text-[var(--text-3)] font-sans text-[12px]">
              点击下方任意历史作业查看日志，或点击「实时应用日志」/「部署」同步推送至此处与底部终端 Dock。
            </div>
          )}
        </div>
      </Card>

      {/* 4. 作业历史表 */}
      <Card>
        <CardHeader>
          <CardTitle>
            <span>作业历史</span>
            <Badge tone="neutral" className="mono-num">
              {jobs.length}
            </Badge>
          </CardTitle>
          <div className="flex items-center gap-1.5">
            <div className="inline-flex items-center rounded-[6px] bg-[var(--bg-l0)] border border-[var(--border)] p-0.5">
              <button
                type="button"
                onClick={() => onChangeJobsScope("current")}
                className={cn(
                  "h-[22px] px-2 rounded-[4px] text-[11px] cursor-pointer",
                  jobsScope === "current"
                    ? "bg-[var(--bg-l2)] text-[var(--text-1)] font-medium"
                    : "text-[var(--text-3)] hover:text-[var(--text-2)]",
                )}
              >
                当前脚本
              </button>
              <button
                type="button"
                onClick={() => onChangeJobsScope("all")}
                className={cn(
                  "h-[22px] px-2 rounded-[4px] text-[11px] cursor-pointer",
                  jobsScope === "all"
                    ? "bg-[var(--bg-l2)] text-[var(--text-1)] font-medium"
                    : "text-[var(--text-3)] hover:text-[var(--text-2)]",
                )}
              >
                全部作业
              </button>
            </div>
            <Button
              variant="ghost"
              size="xs"
              onClick={onRefreshJobs}
              disabled={jobsLoading}
            >
              <RefreshCw className={cn("w-3 h-3", jobsLoading && "animate-spin")} />
              刷新
            </Button>
          </div>
        </CardHeader>

        <CardContent>
          {jobs.length === 0 ? (
            <EmptyState
              title="暂无部署作业记录"
              description="执行部署、预下载、冷启动预热或 Volume 操作后，所有记录与磁盘日志回放将汇聚于此。"
              className="py-5"
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[11.5px]">
                <thead>
                  <tr className="border-b border-[var(--border)] text-[var(--text-3)] text-[11px]">
                    <th className="py-1.5 pr-2 font-medium w-12">#</th>
                    <th className="py-1.5 px-2 font-medium w-28">动作</th>
                    <th className="py-1.5 px-2 font-medium w-24">状态</th>
                    <th className="py-1.5 px-2 font-medium">命令 / 结果</th>
                    <th className="py-1.5 px-2 font-medium w-36">时间</th>
                    <th className="py-1.5 pl-2 font-medium w-24 text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((job) => {
                    const selected =
                      comfyStream.mode === "job" && comfyStream.job?.id === job.id;
                    const cancellable =
                      job.can_cancel ||
                      job.status === "running" ||
                      job.status === "queued";
                    return (
                      <tr
                        key={job.id}
                        data-testid={`comfy-job-row-${job.id}`}
                        onClick={() => subscribeJobStream(job, { openDock: false })}
                        className={cn(
                          "border-b border-[var(--border-subtle)] last:border-b-0 cursor-pointer transition-colors hover:bg-[rgba(226,222,245,0.04)]",
                          selected && "bg-[var(--accent-soft)]/50",
                        )}
                      >
                        <td className="py-2 pr-2 mono-num text-[var(--text-3)]">
                          #{job.id}
                        </td>
                        <td className="py-2 px-2 font-medium text-[var(--text-1)]">
                          {job.action_label || job.action}
                        </td>
                        <td className="py-2 px-2">
                          <Badge tone={jobStatusTone(job.status)} className="py-0 text-[10.5px]">
                            {job.status_label || job.status}
                          </Badge>
                        </td>
                        <td className="py-2 px-2 mono-num text-[var(--text-2)] truncate max-w-[360px]">
                          <span
                            tabIndex={0}
                            className={cn(
                              "transition-[filter] outline-none",
                              (job.result_url || (job.command && job.command.includes(".modal.run"))) && "blur-sm focus:blur-none cursor-text"
                            )}
                          >
                            {job.error_message || job.result_url || job.command || "—"}
                          </span>
                        </td>
                        <td className="py-2 px-2 mono-num text-[var(--text-3)]">
                          {(job.updated_at || job.created_at || "").slice(0, 19)}
                        </td>
                        <td
                          className="py-2 pl-2 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => subscribeJobStream(job, { openDock: false })}
                            >
                              日志
                            </Button>
                            {cancellable && (
                              <Button
                                variant="danger"
                                size="xs"
                                onClick={() => void onCancelJob(job.id)}
                              >
                                中止
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
