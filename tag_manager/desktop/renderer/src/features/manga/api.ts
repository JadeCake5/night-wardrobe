import {
  apiJson,
  buildApiUrl,
  extractApiErrorMessage,
} from "../../platform/api";

export interface MangaConfig {
  output_dir: string;
  proxy: string;
  domains: string[];
  duration_ms: number;
  cover_duration_ms: number;
  loop: number;
  resize: string;
}

export interface MangaResizeStrategy {
  value: string;
  label: string;
}

export type MangaJobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "interrupted"
  | string;

export interface MangaJob {
  id: number;
  kind: "download" | "compose" | string;
  kind_label: string;
  jmid: string;
  title: string;
  format: "pdf" | "apng" | string;
  format_label: string;
  status: MangaJobStatus;
  status_label: string;
  progress_label: string;
  output_size: number;
  error_code: string;
  error_message: string;
  created_at: string;
  completed_at?: string | null;
  can_download: boolean;
  can_delete: boolean;
}

export interface MangaStateResponse {
  config: MangaConfig;
  jobs: MangaJob[];
  resize_strategies: MangaResizeStrategy[];
}

export const DEFAULT_RESIZE_STRATEGIES: MangaResizeStrategy[] = [
  { value: "pad", label: "居中留白" },
  { value: "stretch", label: "拉伸" },
  { value: "crop", label: "居中裁剪" },
];

export function isMangaJobActive(status: string): boolean {
  return status === "queued" || status === "running";
}

function normalizeConfig(raw: unknown): MangaConfig {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  let domains: string[] = [];
  if (Array.isArray(obj.domains)) {
    domains = obj.domains.map((d) => String(d).trim()).filter(Boolean);
  } else if (typeof obj.domains === "string") {
    domains = obj.domains
      .split(/[,\s]+/)
      .map((d) => d.trim())
      .filter(Boolean);
  }
  return {
    output_dir: String(obj.output_dir ?? ""),
    proxy: String(obj.proxy ?? ""),
    domains,
    duration_ms: Number(obj.duration_ms ?? 500) || 500,
    cover_duration_ms: Number(obj.cover_duration_ms ?? 2000) || 2000,
    loop: Math.max(0, Number(obj.loop ?? 0) || 0),
    resize: String(obj.resize || "pad"),
  };
}

function normalizeResizeStrategies(raw: unknown): MangaResizeStrategy[] {
  if (Array.isArray(raw) && raw.length > 0) {
    const mapped = raw
      .map((item): MangaResizeStrategy | null => {
        if (Array.isArray(item) && item.length >= 2) {
          return { value: String(item[0]), label: String(item[1]) };
        }
        if (item && typeof item === "object") {
          const obj = item as Record<string, unknown>;
          const value = String(obj.value ?? obj.key ?? obj.id ?? "");
          const label = String(obj.label ?? obj.name ?? value);
          return value ? { value, label } : null;
        }
        return null;
      })
      .filter((item): item is MangaResizeStrategy => Boolean(item));
    if (mapped.length > 0) return mapped;
  } else if (raw && typeof raw === "object") {
    const entries = Object.entries(raw as Record<string, unknown>).map(
      ([value, label]) => ({ value, label: String(label ?? value) }),
    );
    if (entries.length > 0) return entries;
  }
  return DEFAULT_RESIZE_STRATEGIES;
}

function normalizeJob(raw: unknown): MangaJob {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const status = String(obj.status ?? "queued");
  const fmt = String(obj.format ?? "pdf");
  const kind = String(obj.kind ?? "download");
  return {
    id: Number(obj.id ?? 0),
    kind,
    kind_label: String(
      obj.kind_label ?? (kind === "compose" ? "APNG 合成" : "漫画下载"),
    ),
    jmid: String(obj.jmid ?? ""),
    title: String(obj.title ?? (obj.jmid ? `JM${obj.jmid}` : `任务 #${obj.id ?? ""}`)),
    format: fmt,
    format_label: String(obj.format_label ?? fmt.toUpperCase()),
    status,
    status_label: String(obj.status_label ?? status),
    progress_label: String(obj.progress_label ?? ""),
    output_size: Number(obj.output_size ?? 0) || 0,
    error_code: String(obj.error_code ?? ""),
    error_message: String(obj.error_message ?? ""),
    created_at: String(obj.created_at ?? ""),
    completed_at: obj.completed_at ? String(obj.completed_at) : null,
    can_download:
      typeof obj.can_download === "boolean"
        ? obj.can_download
        : status === "succeeded",
    can_delete:
      typeof obj.can_delete === "boolean" ? obj.can_delete : status !== "running",
  };
}

export async function fetchMangaState(
  apiBaseUrl: string,
  signal?: AbortSignal,
): Promise<MangaStateResponse> {
  const raw = await apiJson<Record<string, unknown>>(
    "/api/manga/state",
    apiBaseUrl,
    { signal },
  );
  const rawJobs = Array.isArray(raw.jobs) ? raw.jobs : [];
  return {
    config: normalizeConfig(raw.config),
    jobs: rawJobs.map(normalizeJob),
    resize_strategies: normalizeResizeStrategies(raw.resize_strategies),
  };
}

export async function saveMangaConfig(
  apiBaseUrl: string,
  payload: MangaConfig,
): Promise<{ config: MangaConfig; message: string }> {
  const raw = await apiJson<Record<string, unknown>>(
    "/api/manga/config",
    apiBaseUrl,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
  const cfg = raw.config && typeof raw.config === "object" ? raw.config : raw;
  return {
    config: normalizeConfig(cfg),
    message:
      typeof raw.message === "string" && raw.message
        ? raw.message
        : "漫画下载配置已保存",
  };
}

export async function fetchMangaJob(
  apiBaseUrl: string,
  jobId: number,
  signal?: AbortSignal,
): Promise<MangaJob> {
  const raw = await apiJson<Record<string, unknown>>(
    `/api/manga/jobs/${jobId}`,
    apiBaseUrl,
    { signal },
  );
  return normalizeJob(raw.job && typeof raw.job === "object" ? raw.job : raw);
}

export function buildMangaDownloadUrl(apiBaseUrl: string, jobId: number): string {
  return buildApiUrl(apiBaseUrl, `/manga/jobs/${jobId}/download`);
}

export async function deleteMangaJob(
  apiBaseUrl: string,
  jobId: number,
): Promise<{ ok: boolean; message: string }> {
  const raw = await apiJson<Record<string, unknown>>(
    `/api/manga/jobs/${jobId}`,
    apiBaseUrl,
    { method: "DELETE" },
  );
  return {
    ok: raw.ok !== false,
    message:
      typeof raw.message === "string" && raw.message
        ? raw.message
        : "漫画任务已删除",
  };
}

function submitMangaFormWithProgress(
  url: string,
  formData: FormData,
  options?: {
    onProgress?: (percent: number) => void;
    signal?: AbortSignal;
  },
): Promise<MangaJob> {
  return new Promise<MangaJob>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const cancel = () => {
      xhr.abort();
      reject(new DOMException("上传已取消", "AbortError"));
    };
    if (options?.signal?.aborted) {
      cancel();
      return;
    }
    options?.signal?.addEventListener("abort", cancel, { once: true });
    const cleanup = () => options?.signal?.removeEventListener("abort", cancel);

    xhr.open("POST", url);
    xhr.setRequestHeader("Accept", "application/json");
    xhr.upload.addEventListener("progress", (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        options?.onProgress?.(
          Math.min(100, Math.round((evt.loaded / evt.total) * 100)),
        );
      }
    });
    xhr.addEventListener("load", () => {
      cleanup();
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(xhr.responseText || "{}");
      } catch {
        parsed = xhr.responseText;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        options?.onProgress?.(100);
        const obj = (parsed && typeof parsed === "object" ? parsed : {}) as Record<
          string,
          unknown
        >;
        resolve(normalizeJob(obj.job && typeof obj.job === "object" ? obj.job : obj));
        return;
      }
      reject(
        new Error(
          extractApiErrorMessage(parsed, `创建漫画任务失败（HTTP ${xhr.status}）`),
        ),
      );
    });
    xhr.addEventListener("error", () => {
      cleanup();
      reject(new Error("上传失败，请检查本地服务后重试"));
    });
    xhr.addEventListener("abort", () => {
      cleanup();
      reject(new DOMException("上传已取消", "AbortError"));
    });
    xhr.send(formData);
  });
}

export interface CreateMangaDownloadJobParams {
  jmid: string;
  format: "pdf" | "apng";
  cover?: File | null;
  durationMs?: string;
  coverDurationMs?: string;
  loop?: string;
  resize?: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export function createMangaDownloadJob(
  apiBaseUrl: string,
  params: CreateMangaDownloadJobParams,
): Promise<MangaJob> {
  const fd = new FormData();
  fd.append("jmid", params.jmid.trim());
  fd.append("format", params.format);
  if (params.durationMs?.trim()) fd.append("duration_ms", params.durationMs.trim());
  if (params.coverDurationMs?.trim()) {
    fd.append("cover_duration_ms", params.coverDurationMs.trim());
  }
  if (params.loop?.trim()) fd.append("loop", params.loop.trim());
  if (params.resize?.trim()) fd.append("resize", params.resize.trim());
  if (params.format === "apng" && params.cover) {
    fd.append("cover", params.cover, params.cover.name);
  }
  return submitMangaFormWithProgress(
    buildApiUrl(apiBaseUrl, "/manga/jobs/download"),
    fd,
    { onProgress: params.onProgress, signal: params.signal },
  );
}

export interface CreateMangaComposeJobParams {
  cover: File;
  frames: File[];
  durationMs?: string;
  coverDurationMs?: string;
  loop?: string;
  resize?: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export function createMangaComposeJob(
  apiBaseUrl: string,
  params: CreateMangaComposeJobParams,
): Promise<MangaJob> {
  const fd = new FormData();
  fd.append("cover", params.cover, params.cover.name);
  for (const frame of params.frames) {
    fd.append("frames", frame, frame.name);
  }
  if (params.durationMs?.trim()) fd.append("duration_ms", params.durationMs.trim());
  if (params.coverDurationMs?.trim()) {
    fd.append("cover_duration_ms", params.coverDurationMs.trim());
  }
  if (params.loop?.trim()) fd.append("loop", params.loop.trim());
  if (params.resize?.trim()) fd.append("resize", params.resize.trim());
  return submitMangaFormWithProgress(
    buildApiUrl(apiBaseUrl, "/manga/jobs/compose"),
    fd,
    { onProgress: params.onProgress, signal: params.signal },
  );
}
