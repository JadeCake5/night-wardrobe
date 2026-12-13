import * as React from "react";
import { AlertTriangle, Copy, FolderOpen, RefreshCw } from "lucide-react";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, useToast } from "../../design-system";
import { useShell } from "../../shell/ShellContext";

/**
 * 桌面端 Python Sidecar 启动失败时的友好诊断、目录引导选择与日志复制视图
 */
export function SidecarErrorView() {
  const { bridge, sidecarStatus, restartSidecar, selectBackendRoot } = useShell();
  const { showToast } = useToast();
  const [retrying, setRetrying] = React.useState(false);
  const [selectingDir, setSelectingDir] = React.useState(false);

  const fullDiagnosticText = React.useMemo(() => {
    const header = [
      "=== 夜之主衣柜 · 桌面后端启动诊断 ===",
      `错误原因: ${sidecarStatus.errorMessage || "未知错误"}`,
      `后端项目目录: ${sidecarStatus.backendRoot || "未定位"}`,
      `Python 解释器: ${sidecarStatus.pythonExe || "未解析"}`,
      `端口: ${sidecarStatus.port ?? "未分配"}`,
      `启动时间: ${sidecarStatus.startedAt || "-"}`,
      "",
      "=== 启动日志 ===",
    ];
    const logLines = sidecarStatus.logs.map(
      (entry) => `[${entry.timestamp}] [${entry.stream}] ${entry.message}`,
    );
    return [...header, ...logLines].join("\n");
  }, [sidecarStatus]);

  const handleCopy = async () => {
    const ok = await bridge.copyText(fullDiagnosticText);
    showToast(
      ok ? "已复制完整启动诊断日志" : "复制失败，请手动选中文本框内容复制",
      ok ? "success" : "warning",
    );
  };

  const handleRetry = async () => {
    setRetrying(true);
    try {
      await restartSidecar();
    } finally {
      setRetrying(false);
    }
  };

  const handleSelectBackendRoot = async () => {
    setSelectingDir(true);
    try {
      const result = await selectBackendRoot();
      if (result.canceled) return;
      if (result.errorMessage) {
        showToast(result.errorMessage, "error");
        return;
      }
      if (result.status.state === "ready") {
        showToast("已保存后端项目目录并成功启动本地服务", "success");
      } else {
        showToast("已保存后端目录，但后端启动仍未就绪，请查看下方诊断日志", "warning");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`选择后端目录失败：${msg}`, "error");
    } finally {
      setSelectingDir(false);
    }
  };

  const busy = retrying || selectingDir;

  return (
    <div
      data-testid="sidecar-error-view"
      className="flex-1 overflow-y-auto p-6 flex items-center justify-center bg-[var(--bg-l0)]"
    >
      <div className="w-full max-w-[700px] flex flex-col gap-3">
        <Card className="border-[var(--red-border)]">
          <CardHeader>
            <CardTitle className="text-[14px]">
              <AlertTriangle className="w-4 h-4 text-[var(--red)]" />
              本地 Python 后端未能启动
            </CardTitle>
            <Badge tone="red">Sidecar 异常</Badge>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <p className="text-[12.5px] text-[var(--text-2)] m-0 leading-relaxed whitespace-pre-wrap">
              {sidecarStatus.errorMessage ||
                "等待本地 FastAPI 服务就绪失败，请确认已定位 tag_manager 源码目录、安装 Python 3.11+ 并初始化 .venv 依赖。"}
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11.5px]">
              <div className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border-subtle)] px-3 py-2">
                <div className="text-[var(--text-3)] mb-0.5">后端项目目录</div>
                <div
                  className="mono-num text-[var(--text-1)] truncate"
                  title={sidecarStatus.backendRoot || ""}
                >
                  {sidecarStatus.backendRoot || "未定位 tag_manager"}
                </div>
              </div>
              <div className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border-subtle)] px-3 py-2">
                <div className="text-[var(--text-3)] mb-0.5">解析到的解释器</div>
                <div className="mono-num text-[var(--text-1)] truncate" title={sidecarStatus.pythonExe || ""}>
                  {sidecarStatus.pythonExe || "未找到合格 Python 3.11+"}
                </div>
              </div>
              <div className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border-subtle)] px-3 py-2">
                <div className="text-[var(--text-3)] mb-0.5">目标端口</div>
                <div className="mono-num text-[var(--text-1)]">
                  {sidecarStatus.port ? `127.0.0.1:${sidecarStatus.port}` : "未分配"}
                </div>
              </div>
            </div>

            <div className="rounded-[8px] bg-[var(--bg-l0)] border border-[var(--border)] overflow-hidden">
              <div className="px-3 py-1.5 bg-[var(--bg-l1)] border-b border-[var(--border-subtle)] flex items-center justify-between text-[11px] text-[var(--text-3)]">
                <span>启动诊断日志（最近 {sidecarStatus.logs.length} 行）</span>
                <Button variant="ghost" size="xs" onClick={() => void handleCopy()}>
                  <Copy className="w-3 h-3" />
                  复制诊断日志
                </Button>
              </div>
              <pre className="m-0 p-3 max-h-[240px] overflow-auto font-mono text-[11px] leading-[1.6] text-[var(--text-2)] whitespace-pre-wrap break-all">
                {sidecarStatus.logs.length > 0
                  ? sidecarStatus.logs
                      .map((l) => `[${l.timestamp}] [${l.stream}] ${l.message}`)
                      .join("\n")
                  : "暂无输出日志"}
              </pre>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <Button variant="default" size="sm" onClick={() => void handleCopy()}>
                <Copy className="w-3.5 h-3.5" />
                复制完整诊断
              </Button>
              {bridge.isDesktop && (
                <Button
                  data-testid="select-backend-root-btn"
                  variant="default"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleSelectBackendRoot()}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  {selectingDir
                    ? "正在切换目录..."
                    : "选择后端项目目录（tag_manager）并重试"}
                </Button>
              )}
              <Button
                variant="primary"
                size="sm"
                disabled={busy}
                onClick={() => void handleRetry()}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${retrying ? "animate-spin" : ""}`} />
                {retrying ? "正在重试..." : "重试启动后端"}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
