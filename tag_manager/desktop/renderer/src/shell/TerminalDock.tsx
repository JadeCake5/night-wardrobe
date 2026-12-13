import * as React from "react";
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  RefreshCw,
  Square,
  Terminal,
  Trash2,
  XCircle,
} from "lucide-react";
import { Badge, Button, Input, StatusPill, cn, useToast } from "../design-system";
import { extractApiErrorMessage } from "../platform/api";
import { useShell } from "./ShellContext";

function downloadTextAsFile(filename: string, text: string): void {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/**
 * 方案 B 底部可折叠 / 可拖拽高度集成终端 Dock：
 * - 默认折叠为极细底部状态条（显示后端健康状态、版本、端口、实时流指示与一键展开按钮）
 * - 展开后支持顶部手柄拖拽调高、快速高度预设，支持「全局作业日志」「实时日志流（SSE 联动）」「Sidecar 状态」三标签切换
 */
export function TerminalDock() {
  const {
    bridge,
    sidecarStatus,
    refreshSidecarStatus,
    dockOpen,
    setDockOpen,
    toggleDock,
    dockHeight,
    setDockHeight,
    dockTab,
    setDockTab,
    health,
    healthLoading,
    healthError,
    refetchHealth,
    comfyJobs,
    comfyStream,
    subscribeJobStream,
    stopComfyStream,
    clearComfyStream,
    cancelStreamingJob,
    customLogs,
    clearCustomLogs,
  } = useShell();
  const { showToast } = useToast();

  const [filterText, setFilterText] = React.useState("");
  const [autoScroll, setAutoScroll] = React.useState(true);
  const bodyRef = React.useRef<HTMLDivElement | null>(null);
  const draggingRef = React.useRef<{ startY: number; startHeight: number } | null>(
    null,
  );

  React.useEffect(() => {
    if (!dockOpen) return;
    const onMove = (event: PointerEvent) => {
      const state = draggingRef.current;
      if (state) setDockHeight(state.startHeight + state.startY - event.clientY);
    };
    const onEnd = () => { draggingRef.current = null; };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    return () => {
      onEnd();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
    };
  }, [dockOpen, setDockHeight]);

  // 顶部拖拽调高交互
  const handleResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dockOpen) return;
    event.preventDefault();
    draggingRef.current = {
      startY: event.clientY,
      startHeight: dockHeight,
    };
  };

  const healthOk = Boolean(health?.ok) && !healthError;
  const displayVersion = health?.version ? `v${health.version}` : "v1.28.0";
  const displayPort = sidecarStatus.port
    ? `127.0.0.1:${sidecarStatus.port}`
    : health?.port
      ? `127.0.0.1:${health.port}`
      : bridge.isDesktop
        ? "未分配端口"
        : "同源 Web";

  const keyword = filterText.trim().toLowerCase();

  const filteredSidecarLogs = React.useMemo(() => {
    if (!keyword) return sidecarStatus.logs;
    return sidecarStatus.logs.filter(
      (entry) =>
        entry.message.toLowerCase().includes(keyword) ||
        entry.stream.toLowerCase().includes(keyword),
    );
  }, [sidecarStatus.logs, keyword]);

  const filteredJobs = React.useMemo(() => {
    if (!keyword) return comfyJobs;
    return comfyJobs.filter(
      (job) =>
        `${job.action_label} ${job.status_label} ${job.command} ${job.error_message}`
          .toLowerCase()
          .includes(keyword),
    );
  }, [comfyJobs, keyword]);

  const filteredLiveLines = React.useMemo(() => {
    if (!keyword) return comfyStream.lines;
    return comfyStream.lines.filter((line) =>
      line.text.toLowerCase().includes(keyword),
    );
  }, [comfyStream.lines, keyword]);

  React.useEffect(() => {
    if (!dockOpen || dockTab !== "live" || !autoScroll) return;
    const el = bodyRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [dockOpen, dockTab, autoScroll, filteredLiveLines.length]);

  const isStreaming =
    comfyStream.status === "streaming" || comfyStream.status === "connecting";
  const canCancelJob =
    comfyStream.mode === "job" &&
    Boolean(
      comfyStream.job &&
        (comfyStream.job.can_cancel ||
          comfyStream.job.status === "running" ||
          comfyStream.job.status === "queued"),
    );

  const getActiveLogText = () => {
    if (dockTab === "live") {
      return comfyStream.lines.map((l) => l.text).join("\n");
    }
    if (dockTab === "sidecar") {
      return sidecarStatus.logs
        .map((l) => `[${l.timestamp}] [${l.stream}] ${l.message}`)
        .join("\n");
    }
    return [
      ...customLogs.map((l) => `[${l.timestamp}] [${l.source}] ${l.message}`),
      ...comfyJobs.map((j) =>
        `#${j.id} [${j.status_label}] ${j.action_label} ${j.command || ""}`.trim(),
      ),
    ].join("\n");
  };

  const handleCopyLogs = async () => {
    const text = getActiveLogText();
    if (!text.trim()) {
      showToast("当前暂无可复制的终端日志", "info");
      return;
    }
    const ok = await bridge.copyText(text);
    showToast(
      ok ? "已复制终端日志到剪贴板" : "复制失败，请手动选中复制",
      ok ? "success" : "warning",
    );
  };

  const handleDownloadLogs = () => {
    const text = getActiveLogText();
    if (!text.trim()) {
      showToast("当前暂无可下载的日志内容", "info");
      return;
    }
    const name =
      dockTab === "live" && comfyStream.job
        ? `comfy-job-${comfyStream.job.id}.log`
        : dockTab === "live"
          ? `comfy-app-logs.log`
          : dockTab === "sidecar"
            ? "sidecar.log"
            : "comfy-jobs.log";
    downloadTextAsFile(name, text + "\n");
    showToast(`已下载 ${name}`, "success");
  };

  const handleCancelJob = async () => {
    try {
      await cancelStreamingJob();
      showToast("已发送中止作业信号", "warning");
    } catch (err) {
      showToast(extractApiErrorMessage(err, "中止作业失败"), "error");
    }
  };

  return (
    <section
      aria-label="底部集成终端 Dock"
      data-testid="terminal-dock"
      data-open={dockOpen ? "true" : "false"}
      style={{ height: dockOpen ? dockHeight : 30 }}
      className="shrink-0 bg-[var(--bg-l0)] border-t border-[var(--border)] flex flex-col overflow-hidden"
    >
      {/* 拖拽调高条（仅展开时可拖拽） */}
      {dockOpen && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="拖拽调整终端高度"
          onPointerDown={handleResizePointerDown}
          className="h-[4px] w-full shrink-0 cursor-ns-resize bg-transparent hover:bg-[var(--accent-border)] transition-colors"
        />
      )}

      {/* 极细底栏状态条 / 终端页签头 */}
      <div className="h-[30px] shrink-0 bg-[var(--bg-l1)] border-b border-[var(--border-subtle)] px-2.5 flex items-center justify-between gap-2 select-none">
        <div className="flex items-center gap-2 min-w-0">
          {!dockOpen ? (
            <>
              <StatusPill
                dotTone={healthOk ? "green" : healthLoading ? "sky" : "amber"}
                tone={healthOk ? "green" : healthLoading ? "sky" : "neutral"}
                className="py-0.5 text-[10.5px]"
              >
                {healthOk
                  ? "后端就绪"
                  : healthLoading
                    ? "探测后端..."
                    : "后端未连接"}
              </StatusPill>
              <span className="mono-num text-[11px] text-[var(--text-3)]">
                {displayVersion}
              </span>
              <span className="text-[var(--text-3)] text-[10px]">·</span>
              <span className="mono-num text-[11px] text-[var(--text-3)] truncate">
                {displayPort}
              </span>
              {comfyStream.mode !== "idle" && (
                <button
                  type="button"
                  onClick={() => {
                    setDockTab("live");
                    setDockOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 text-[11px] text-[var(--sky)] hover:underline cursor-pointer truncate ml-1"
                >
                  <span
                    className={cn(
                      "w-1.5 h-1.5 rounded-full shrink-0",
                      isStreaming
                        ? "bg-[var(--sky)] animate-pulse"
                        : comfyStream.status === "error"
                          ? "bg-[var(--red)]"
                          : "bg-[var(--green)]",
                    )}
                  />
                  <span className="truncate">{comfyStream.title}</span>
                </button>
              )}
            </>
          ) : (
            <div className="flex items-center gap-1">
              <Terminal className="w-3.5 h-3.5 text-[var(--text-3)] mr-1" />
              <button
                type="button"
                data-testid="dock-tab-jobs"
                onClick={() => setDockTab("jobs")}
                className={cn(
                  "h-[22px] px-2 rounded-[5px] text-[11.5px] inline-flex items-center gap-1.5 transition-colors cursor-pointer",
                  dockTab === "jobs"
                    ? "bg-[var(--bg-l2)] text-[var(--text-1)] font-medium"
                    : "text-[var(--text-3)] hover:text-[var(--text-2)]",
                )}
              >
                <span>全局作业日志</span>
                {comfyJobs.length > 0 && (
                  <span className="mono-num text-[10px] text-[var(--text-3)]">
                    {comfyJobs.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                data-testid="dock-tab-live"
                onClick={() => setDockTab("live")}
                className={cn(
                  "h-[22px] px-2 rounded-[5px] text-[11.5px] inline-flex items-center gap-1.5 transition-colors cursor-pointer",
                  dockTab === "live"
                    ? "bg-[var(--bg-l2)] text-[var(--text-1)] font-medium"
                    : "text-[var(--text-3)] hover:text-[var(--text-2)]",
                )}
              >
                <span>实时日志流</span>
                {comfyStream.mode !== "idle" && (
                  <span
                    className={cn(
                      "w-1.5 h-1.5 rounded-full",
                      isStreaming
                        ? "bg-[var(--sky)] animate-pulse"
                        : comfyStream.status === "error"
                          ? "bg-[var(--red)]"
                          : "bg-[var(--green)]",
                    )}
                  />
                )}
                {comfyStream.lines.length > 0 && (
                  <span className="mono-num text-[10px] text-[var(--text-3)]">
                    {comfyStream.lines.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                data-testid="dock-tab-sidecar"
                onClick={() => setDockTab("sidecar")}
                className={cn(
                  "h-[22px] px-2 rounded-[5px] text-[11.5px] inline-flex items-center gap-1.5 transition-colors cursor-pointer",
                  dockTab === "sidecar"
                    ? "bg-[var(--bg-l2)] text-[var(--text-1)] font-medium"
                    : "text-[var(--text-3)] hover:text-[var(--text-2)]",
                )}
              >
                <span>Sidecar 状态</span>
                <span
                  className={cn(
                    "w-1.5 h-1.5 rounded-full",
                    healthOk ? "bg-[var(--green)]" : "bg-[var(--amber)]",
                  )}
                />
              </button>
            </div>
          )}
        </div>

        {/* 右侧操作区 */}
        <div className="flex items-center gap-1 shrink-0">
          {dockOpen && (
            <>
              <Input
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="过滤关键字..."
                className="h-[22px] w-[132px] text-[11px] px-2"
                aria-label="过滤终端日志"
              />
              {dockTab === "live" && (
                <>
                  <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-3)] px-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoScroll}
                      onChange={(e) => setAutoScroll(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>自动滚动</span>
                  </label>
                  {isStreaming && (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={stopComfyStream}
                      title="停止当前日志流订阅"
                    >
                      <Square className="w-3 h-3 text-[var(--amber)]" />
                      <span>断流</span>
                    </Button>
                  )}
                  {canCancelJob && (
                    <Button
                      variant="danger"
                      size="xs"
                      onClick={() => void handleCancelJob()}
                      title="中止执行中的云端作业"
                    >
                      <XCircle className="w-3 h-3" />
                      <span>中止</span>
                    </Button>
                  )}
                </>
              )}
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setDockHeight(200)}
                title="恢复标准高度"
              >
                标准
              </Button>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setDockHeight(320)}
                title="切换到高视野高度"
              >
                高视野
              </Button>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => void handleCopyLogs()}
                title="复制当前日志"
              >
                <Copy className="w-3 h-3" />
              </Button>
              <Button
                variant="ghost"
                size="xs"
                onClick={handleDownloadLogs}
                title="下载日志文件"
              >
                <Download className="w-3 h-3" />
              </Button>
              {dockTab === "live" && comfyStream.lines.length > 0 && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={clearComfyStream}
                  title="清空实时流显示"
                >
                  <Trash2 className="w-3 h-3" />
                </Button>
              )}
              {dockTab === "jobs" && customLogs.length > 0 && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={clearCustomLogs}
                  title="清空前端事件日志"
                >
                  <Trash2 className="w-3 h-3" />
                </Button>
              )}
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  refetchHealth();
                  void refreshSidecarStatus();
                }}
                title="刷新状态"
              >
                <RefreshCw className="w-3 h-3" />
              </Button>
            </>
          )}

          <Button
            variant="ghost"
            size="xs"
            data-testid="dock-toggle-btn"
            onClick={toggleDock}
            className="gap-1 text-[var(--text-2)]"
          >
            {dockOpen ? (
              <>
                <ChevronDown className="w-3.5 h-3.5" />
                <span>收起终端</span>
              </>
            ) : (
              <>
                <Terminal className="w-3 h-3 text-[var(--accent)]" />
                <span>展开终端</span>
                <ChevronUp className="w-3.5 h-3.5" />
              </>
            )}
          </Button>
        </div>
      </div>

      {/* 展开后的终端正文区 */}
      {dockOpen && (
        <div
          ref={bodyRef}
          data-testid="terminal-dock-body"
          className="flex-1 min-h-0 overflow-y-auto px-3 py-2 font-mono text-[11.5px] leading-[1.6] bg-[var(--bg-l0)]"
        >
          {dockTab === "live" ? (
            <div className="flex flex-col gap-1" data-testid="dock-live-stream">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 mb-1 border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-2)]">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-semibold text-[var(--text-1)] truncate">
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
                  {comfyStream.job?.status_label && (
                    <Badge tone="neutral" className="py-0 text-[10px]">
                      {comfyStream.job.status_label}
                    </Badge>
                  )}
                </div>
                <span className="text-[var(--text-3)]">
                  {filteredLiveLines.length} 行
                </span>
              </div>

              {comfyStream.errorMessage && (
                <div className="text-[var(--red)] text-[11px] py-1">
                  [错误] {comfyStream.errorMessage}
                </div>
              )}

              {filteredLiveLines.length > 0 ? (
                filteredLiveLines.map((line) => (
                  <div
                    key={line.seq}
                    className="flex items-start gap-2.5 whitespace-pre-wrap break-all"
                  >
                    <span className="text-[var(--text-3)] select-none w-8 text-right shrink-0">
                      {line.seq}
                    </span>
                    <span className="text-[#D7D4E8] flex-1">{line.text}</span>
                  </div>
                ))
              ) : (
                <div className="text-[var(--text-3)] py-3">
                  {comfyStream.mode === "idle"
                    ? "尚未连接实时日志流。在 ComfyApp 部署页面发起部署/预热、点击作业历史或点击「实时应用日志」即可在此实时查看。"
                    : isStreaming
                      ? "已建立 SSE 通道，正在等待日志输出..."
                      : "当前日志流暂无匹配输出。"}
                </div>
              )}
            </div>
          ) : dockTab === "jobs" ? (
            <div className="flex flex-col gap-1">
              {customLogs.map((log) => (
                <div key={log.id} className="flex items-start gap-2.5">
                  <span className="text-[var(--text-3)] shrink-0">
                    {log.timestamp}
                  </span>
                  <span
                    className={cn(
                      "w-11 shrink-0 font-semibold uppercase",
                      log.level === "ok" && "text-[var(--green)]",
                      log.level === "warn" && "text-[var(--amber)]",
                      log.level === "err" && "text-[var(--red)]",
                      log.level === "info" && "text-[var(--sky)]",
                    )}
                  >
                    {log.level}
                  </span>
                  <span className="text-[var(--text-2)] break-all">
                    [{log.source}] {log.message}
                  </span>
                </div>
              ))}

              {filteredJobs.length > 0 ? (
                filteredJobs.map((job) => (
                  <button
                    key={job.id}
                    type="button"
                    onClick={() => subscribeJobStream(job, { openDock: true })}
                    className="w-full text-left flex items-center justify-between gap-3 py-0.5 px-1 rounded-[4px] border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[rgba(226,222,245,0.04)] cursor-pointer"
                    title="点击订阅或回放该作业日志"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[var(--text-3)] shrink-0">
                        #{job.id}
                      </span>
                      <Badge
                        tone={
                          job.status === "succeeded"
                            ? "green"
                            : job.status === "running" || job.status === "queued"
                              ? "sky"
                              : job.status === "failed"
                                ? "red"
                                : "neutral"
                        }
                        className="text-[10px] py-0"
                      >
                        {job.status_label || job.status}
                      </Badge>
                      <span className="text-[var(--text-1)] shrink-0">
                        {job.action_label || job.action}
                      </span>
                      <span className="text-[var(--text-3)] truncate">
                        {job.error_message || job.result_url || job.command}
                      </span>
                    </div>
                    <span className="text-[var(--text-3)] text-[10.5px] shrink-0">
                      {job.updated_at || job.created_at}
                    </span>
                  </button>
                ))
              ) : (
                <div className="text-[var(--text-3)] py-3">
                  暂无云端部署作业记录。在 ComfyApp 部署页面发起任务后，实时日志将自动汇聚至此。
                  <button
                    type="button"
                    onClick={() => setDockOpen(false)}
                    className="ml-2 text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    收起面板
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-3 pb-1.5 mb-1 border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-2)]">
                <span>
                  模式：<strong className="text-[var(--text-1)]">{bridge.isDesktop ? "Electron Sidecar" : "浏览器 Web"}</strong>
                </span>
                <span>
                  端点：<span className="text-[var(--accent)]">{displayPort}</span>
                </span>
                <span>
                  版本：<span className="text-[var(--text-1)]">{displayVersion}</span>
                </span>
                {sidecarStatus.pid && (
                  <span>
                    PID：<span className="text-[var(--text-1)]">{sidecarStatus.pid}</span>
                  </span>
                )}
                {sidecarStatus.pythonExe && (
                  <span className="truncate max-w-[360px]" title={sidecarStatus.pythonExe}>
                    Python：<span className="text-[var(--text-3)]">{sidecarStatus.pythonExe}</span>
                  </span>
                )}
              </div>

              {filteredSidecarLogs.length > 0 ? (
                filteredSidecarLogs.map((entry, idx) => (
                  <div
                    key={`${entry.timestamp}-${idx}`}
                    className="flex items-start gap-2.5"
                  >
                    <span className="text-[var(--text-3)] shrink-0">
                      {entry.timestamp}
                    </span>
                    <span
                      className={cn(
                        "w-12 shrink-0 uppercase font-semibold",
                        entry.stream === "stderr"
                          ? "text-[var(--red)]"
                          : entry.stream === "system"
                            ? "text-[var(--accent)]"
                            : "text-[var(--text-2)]",
                      )}
                    >
                      {entry.stream}
                    </span>
                    <span className="text-[#D7D4E8] break-all">
                      {entry.message}
                    </span>
                  </div>
                ))
              ) : (
                <div className="text-[var(--text-3)] py-2">
                  {bridge.isDesktop
                    ? "暂无匹配的 Sidecar 启动日志。"
                    : "当前处于浏览器 Web 模式，后端进程由外部 FastAPI 服务托管。"}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
