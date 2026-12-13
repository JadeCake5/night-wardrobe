import * as React from "react";
import { useLocation } from "react-router-dom";
import { ExternalLink, RefreshCw } from "lucide-react";
import { Badge, Button, Spinner } from "../../design-system";
import { useShell } from "../../shell/ShellContext";

export interface LegacyEmbedFrameProps {
  title: string;
  legacyPath: string;
}

/**
 * 构造旧版页面同源嵌入 URL：`${apiBaseUrl}/${legacyPath}?embed=1`（保留附加查询参数）
 */
export function buildLegacyEmbedUrl(
  apiBaseUrl: string,
  legacyPath: string,
  extraSearch = "",
): string {
  const cleanBase = apiBaseUrl.replace(/\/+$/, "");
  const cleanPath = legacyPath.replace(/^\/+/, "");
  const params = new URLSearchParams(extraSearch);
  params.set("embed", "1");
  return `${cleanBase}/${cleanPath}?${params.toString()}`;
}

export function buildStandaloneLegacyUrl(
  apiBaseUrl: string,
  legacyPath: string,
  extraSearch = "",
): string {
  const cleanBase = apiBaseUrl.replace(/\/+$/, "");
  const cleanPath = legacyPath.replace(/^\/+/, "");
  const params = new URLSearchParams(extraSearch);
  params.delete("embed");
  const qs = params.toString();
  const suffix = qs ? `?${qs}` : "";
  if (cleanBase) {
    return `${cleanBase}/${cleanPath}${suffix}`;
  }
  if (typeof window !== "undefined" && window.location.origin.startsWith("http")) {
    return `${window.location.origin}/${cleanPath}${suffix}`;
  }
  return `/${cleanPath}${suffix}`;
}

/**
 * M0 过渡期旧版页面同源嵌入容器：
 * 以 `<iframe src="${apiBaseUrl}/${legacyPath}?embed=1" />` 无缝嵌于方案 B 主区，
 * 提供加载态、刷新与新标签打开旧页能力，保障 12 个既有模块零中断可用。
 */
export function LegacyEmbedFrame({ title, legacyPath }: LegacyEmbedFrameProps) {
  const { apiBaseUrl, bridge } = useShell();
  const location = useLocation();
  const [reloadNonce, setReloadNonce] = React.useState(0);
  const [loading, setLoading] = React.useState(true);

  const iframeSrc = React.useMemo(
    () => buildLegacyEmbedUrl(apiBaseUrl, legacyPath, location.search),
    [apiBaseUrl, legacyPath, location.search],
  );

  const standaloneUrl = React.useMemo(
    () => buildStandaloneLegacyUrl(apiBaseUrl, legacyPath, location.search),
    [apiBaseUrl, legacyPath, location.search],
  );

  React.useEffect(() => {
    setLoading(true);
  }, [iframeSrc, reloadNonce]);

  const handleOpenExternal = () => {
    void bridge.openExternal(standaloneUrl);
  };

  return (
    <div
      data-testid="legacy-embed-frame"
      className="flex-1 min-h-0 flex flex-col bg-[var(--bg-l0)] overflow-hidden"
    >
      {/* 精简过渡顶条 */}
      <div className="h-[34px] shrink-0 px-3.5 bg-[var(--bg-l1)] border-b border-[var(--border)] flex items-center justify-between gap-2 select-none">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[12px] font-medium text-[var(--text-1)] truncate">
            {title}
          </span>
          <Badge tone="neutral" className="text-[10.5px] py-0">
            兼容嵌入视图
          </Badge>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setReloadNonce((n) => n + 1)}
            title="重新加载当前模块"
          >
            <RefreshCw className="w-3 h-3" />
            刷新
          </Button>
          <Button
            variant="default"
            size="xs"
            data-testid="legacy-open-external"
            onClick={handleOpenExternal}
            title="在独立标签页或外部浏览器中打开原页面"
          >
            <ExternalLink className="w-3 h-3" />
            新标签打开旧页
          </Button>
        </div>
      </div>

      {/* 自适应高度 iframe 容器 */}
      <div className="relative flex-1 min-h-0 w-full overflow-hidden">
        {loading && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-[var(--bg-l0)]/88">
            <Spinner size="md" label={`正在加载「${title}」...`} />
          </div>
        )}
        <iframe
          key={`${iframeSrc}#${reloadNonce}`}
          title={title}
          src={iframeSrc}
          onLoad={() => setLoading(false)}
          className="w-full h-full border-0 block bg-[var(--bg-l0)]"
        />
      </div>
    </div>
  );
}
