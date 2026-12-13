import * as React from "react";
import {
  getGpuPricing,
  type ComfyAppSummary,
  type ComfyContainerSummary,
  type ComfyScriptSummary,
} from "./api";

export function parseContainerStart(raw: string, detectedAt: number): number | null {
  const text = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}[T ]/.test(text)) {
    const timestamp = Date.parse(text);
    return Number.isFinite(timestamp) ? Math.min(detectedAt, timestamp) : null;
  }
  const relative = text.replace(/\s+ago$/i, "").trim();
  const parts = [...relative.matchAll(/(\d+(?:\.\d+)?)\s*(d|h|m|s)/gi)];
  if (!parts.length || relative.replace(/(\d+(?:\.\d+)?)\s*(d|h|m|s)/gi, "").trim()) {
    return null;
  }
  const multipliers: Record<string, number> = { d: 86400, h: 3600, m: 60, s: 1 };
  const seconds = parts.reduce(
    (sum, part) => sum + Number(part[1]) * multipliers[part[2].toLowerCase()],
    0,
  );
  if (!Number.isFinite(seconds)) return null;
  return detectedAt - seconds * 1000;
}

export function formatElapsed(seconds: number): string {
  const value = Math.floor(Math.max(0, seconds));
  return `${Math.floor(value / 3600)}小时 ${Math.floor(value % 3600 / 60)}分钟 ${value % 60}秒`;
}

export interface ContainerCost {
  container: ComfyContainerSummary;
  gpu: string;
  elapsedSeconds: number;
  rate: number | null;
  cost: number | null;
  detectedStart: boolean;
}

export function useContainerCosts(
  containers: ComfyContainerSummary[],
  scripts: ComfyScriptSummary[],
  selected: ComfyScriptSummary | null,
  selectedGpu: string | undefined,
  apps: ComfyAppSummary[],
): ContainerCost[] {
  const [origins, setOrigins] = React.useState<
    Record<string, { start: number; detectedStart: boolean }>
  >({});
  const [now, setNow] = React.useState(Date.now);
  React.useEffect(() => {
    const detectedAt = Date.now();
    setNow(detectedAt);
    setOrigins((previous) => Object.fromEntries(
      containers.map((container) => {
        const parsed = parseContainerStart(container.start_time || "", detectedAt);
        return [container.container_id, previous[container.container_id] ?? {
          start: parsed ?? detectedAt,
          detectedStart: parsed === null,
        }];
      }),
    ));
  }, [containers]);
  React.useEffect(() => {
    if (!containers.length) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [containers.length]);
  return containers.map((container) => {
    const appName = container.app_name ||
      apps.find((app) => app.app_id === container.app_id)?.name;
    const owner = scripts.find((script) => script.app_name === appName) ?? selected;
    const gpu = (owner?.id === selected?.id ? selectedGpu : undefined) ||
      owner?.gpu_type || "";
    const pricing = getGpuPricing(gpu);
    const origin = origins[container.container_id];
    const elapsedSeconds = Math.max(0, (now - (origin?.start ?? now)) / 1000);
    return {
      container,
      gpu,
      elapsedSeconds,
      rate: pricing?.usd_per_second ?? null,
      cost: pricing ? elapsedSeconds * pricing.usd_per_second : null,
      detectedStart: origin?.detectedStart ?? true,
    };
  });
}
