import * as React from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Dices,
  ExternalLink,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import { Badge, Button, Spinner, StatusPill } from "../../design-system";
import { apiJson, buildApiUrl } from "../../platform/api";
import { useShell } from "../../shell/ShellContext";

interface GachaLlmSettings {
  base_url: string;
  model: string;
  has_key: boolean;
}

async function fetchGachaSettings(
  apiBaseUrl: string,
  signal?: AbortSignal,
): Promise<GachaLlmSettings> {
  const raw = await apiJson<Record<string, unknown>>(
    "/api/gacha/settings",
    apiBaseUrl,
    { signal },
  );
  return {
    base_url: String(raw.base_url ?? ""),
    model: String(raw.model ?? ""),
    has_key: Boolean(raw.has_key),
  };
}

function buildStandaloneGachaUrl(apiBaseUrl: string): string {
  const cleanBase = apiBaseUrl.replace(/\/+$/, "");
  if (cleanBase) {
    return `${cleanBase}/gacha`;
  }
  if (typeof window !== "undefined" && window.location.origin.startsWith("http")) {
    return `${window.location.origin}/gacha`;
  }
  return "/gacha";
}

const GACHA_LOAD_TIMEOUT_MS = 8_000;

/**
 * 抽卡工坊原生承载页（/gacha）：
 * 紧凑方案 B 原生顶栏（当前大模型配置联动提示 / 重新加载 / 新标签打开）+ 全高自适应无边框承载完整 `/gacha` 工坊。
 */
export function GachaPage() {
  const { apiBaseUrl, bridge } = useShell();
  const navigate = useNavigate();

  const [reloadNonce, setReloadNonce] = React.useState(0);
  const [iframeLoading, setIframeLoading] = React.useState(true);
  const [iframeTimedOut, setIframeTimedOut] = React.useState(false);

  const gachaSettingsQuery = useQuery({
    queryKey: ["gacha-settings", apiBaseUrl],
    queryFn: ({ signal }) => fetchGachaSettings(apiBaseUrl, signal),
    staleTime: 30_000,
    retry: 0,
  });

  const iframeSrc = React.useMemo(
    () => buildApiUrl(apiBaseUrl, "/gacha?embed=1"),
    [apiBaseUrl],
  );
  const standaloneUrl = React.useMemo(
    () => buildStandaloneGachaUrl(apiBaseUrl),
    [apiBaseUrl],
  );

  React.useEffect(() => {
    setIframeLoading(true);
    setIframeTimedOut(false);
  }, [iframeSrc, reloadNonce]);

  // 弱网或外部 CDN 阻塞时 8 秒降级提示，避免无限转圈遮挡界面
  React.useEffect(() => {
    if (!iframeLoading) return;
    const timer = setTimeout(() => {
      setIframeTimedOut(true);
    }, GACHA_LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [iframeLoading, iframeSrc, reloadNonce]);

  const llm = gachaSettingsQuery.data;
  const llmReady = Boolean(llm?.base_url && llm?.model && llm?.has_key);

  const handleReload = () => {
    setReloadNonce((n) => n + 1);
    void gachaSettingsQuery.refetch();
  };

  return (
    <div
      data-testid="gacha-page"
      className="flex-1 min-h-0 flex flex-col bg-[var(--bg-l0)] overflow-hidden"
    >
      {/* 紧凑方案 B 原生顶栏 */}
      <div className="h-[38px] shrink-0 px-3.5 bg-[var(--bg-l1)] border-b border-[var(--border)] flex items-center justify-between gap-2 select-none">
        <div className="flex items-center gap-2 min-w-0">
          <Dices className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <span className="text-[12.5px] font-medium text-[var(--text-1)] shrink-0">
            抽卡工坊
          </span>
          <div
            data-testid="gacha-llm-status"
            className="flex items-center gap-1.5 min-w-0"
          >
            {gachaSettingsQuery.isLoading ? (
              <Badge tone="neutral" className="text-[10.5px] py-0">
                检测模型联动...
              </Badge>
            ) : llmReady ? (
              <StatusPill tone="green" className="py-0 text-[10.5px] max-w-[260px]">
                <span className="truncate">已联动模型：{llm?.model}</span>
              </StatusPill>
            ) : (
              <StatusPill tone="amber" className="py-0 text-[10.5px]">
                未配置 LLM 接口（部分 AI 抽卡功能需先设置）
              </StatusPill>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            data-testid="gacha-goto-settings-btn"
            variant="ghost"
            size="xs"
            onClick={() => navigate("/settings")}
            title="前往全局 LLM 设置调整抽卡联动接口"
          >
            <SlidersHorizontal className="w-3 h-3" />
            LLM 设置
          </Button>
          <Button
            data-testid="gacha-reload-btn"
            variant="ghost"
            size="xs"
            onClick={handleReload}
            title="重新加载抽卡工坊与当前大模型配置"
          >
            <RefreshCw className="w-3 h-3" />
            重新加载
          </Button>
          <Button
            data-testid="gacha-open-external-btn"
            variant="default"
            size="xs"
            onClick={() => void bridge.openExternal(standaloneUrl)}
            title="在系统浏览器或新标签页独立打开抽卡工坊"
          >
            <ExternalLink className="w-3 h-3" />
            新标签打开
          </Button>
        </div>
      </div>

      {/* 全高自适应无边框承载 /gacha?embed=1 */}
      <div className="relative flex-1 min-h-0 w-full overflow-hidden">
        {iframeLoading && !iframeTimedOut && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-[var(--bg-l0)]/90">
            <Spinner size="md" label="正在载入抽卡工坊..." />
          </div>
        )}
        {iframeLoading && iframeTimedOut && (
          <div
            data-testid="gacha-timeout-notice"
            className="absolute inset-x-4 top-4 z-20 mx-auto max-w-[520px] rounded-[10px] border border-[var(--amber-border)] bg-[var(--bg-l1)]/95 p-3.5 shadow-[var(--shadow-float)] backdrop-blur-sm"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-[var(--amber)] shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-medium text-[var(--text-1)]">
                  抽卡工坊加载超时，当前网络可能较慢或外部 CDN 受限
                </div>
                <p className="text-[11.5px] text-[var(--text-2)] mt-1 mb-0">
                  已停止等待遮罩，你可重新加载、在外部浏览器打开，或先隐藏此提示继续查看页面。
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <Button
                    data-testid="gacha-timeout-reload-btn"
                    variant="default"
                    size="xs"
                    onClick={handleReload}
                  >
                    <RefreshCw className="w-3 h-3" />
                    重新加载
                  </Button>
                  <Button
                    variant="subtle"
                    size="xs"
                    onClick={() => void bridge.openExternal(standaloneUrl)}
                  >
                    <ExternalLink className="w-3 h-3" />
                    新标签打开
                  </Button>
                  <Button
                    data-testid="gacha-timeout-dismiss-btn"
                    variant="ghost"
                    size="xs"
                    onClick={() => setIframeLoading(false)}
                  >
                    隐藏提示
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
        <iframe
          key={`${iframeSrc}#${reloadNonce}`}
          data-testid="gacha-iframe"
          title="抽卡工坊"
          src={iframeSrc}
          onLoad={() => {
            setIframeLoading(false);
            setIframeTimedOut(false);
          }}
          className="w-full h-full border-0 block bg-[var(--bg-l0)]"
        />
      </div>
    </div>
  );
}
