import {
  apiJson,
  buildApiUrl,
  extractApiErrorMessage,
} from "../../platform/api";

export interface VideoDecryptRuntime {
  available: boolean;
  core_version: string;
  algorithm: string;
  av_version: string;
  cryptography_version: string;
  file_extension: string;
  message: string;
}

export type VideoDecryptJobStatus =
  | "uploading"
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "interrupted"
  | string;

export interface VideoDecryptJob {
  id: number;
  source_name: string;
  output_name: string;
  input_size: number;
  status: VideoDecryptJobStatus;
  status_label: string;
  error_code: string;
  error_message: string;
  progress: number;
  progress_message: string;
  created_at: string;
  started_at?: string | null;
  completed_at?: string | null;
  updated_at?: string | null;
  can_download: boolean;
  can_delete: boolean;
}

export interface VideoDecryptStateResponse {
  runtime: VideoDecryptRuntime;
  jobs: VideoDecryptJob[];
}

export const VIDEO_DECRYPT_ERROR_LABELS: Record<string, string> = {
  interrupted: "应用重启导致中断",
  authentication_failed: "密码错误或密文已损坏",
  unsupported_protocol: "文件不是受支持的 .evideo 密文",
  unsupported_version: "密文协议版本不受支持",
  corrupted_file: "密文文件头损坏",
  remux_failed: "MP4 播放索引整理失败",
  disk_full: "磁盘空间不足",
  upload_failed: "上传失败",
  output_missing: "解密器未生成输出文件",
  unexpected_error: "解密失败",
};

export function isVideoJobActive(status: string): boolean {
  return status === "uploading" || status === "queued" || status === "running";
}

function normalizeRuntime(raw: unknown): VideoDecryptRuntime {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    available: Boolean(obj.available),
    core_version: String(obj.core_version ?? ""),
    algorithm: String(obj.algorithm ?? ""),
    av_version: String(obj.av_version ?? ""),
    cryptography_version: String(obj.cryptography_version ?? ""),
    file_extension: String(obj.file_extension ?? ".evideo"),
    message: String(obj.message ?? ""),
  };
}

function normalizeJob(raw: unknown): VideoDecryptJob {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const status = String(obj.status ?? "queued");
  return {
    id: Number(obj.id ?? 0),
    source_name: String(obj.source_name ?? ""),
    output_name: String(obj.output_name ?? ""),
    input_size: Number(obj.input_size ?? 0) || 0,
    status,
    status_label: String(obj.status_label ?? status),
    error_code: String(obj.error_code ?? ""),
    error_message: String(obj.error_message ?? ""),
    progress: Number(obj.progress ?? 0) || 0,
    progress_message: String(obj.progress_message ?? ""),
    created_at: String(obj.created_at ?? ""),
    started_at: obj.started_at ? String(obj.started_at) : null,
    completed_at: obj.completed_at ? String(obj.completed_at) : null,
    updated_at: obj.updated_at ? String(obj.updated_at) : null,
    can_download:
      typeof obj.can_download === "boolean"
        ? obj.can_download
        : status === "succeeded",
    can_delete:
      typeof obj.can_delete === "boolean"
        ? obj.can_delete
        : status !== "running" && status !== "uploading",
  };
}

export async function fetchVideoDecryptState(
  apiBaseUrl: string,
  signal?: AbortSignal,
): Promise<VideoDecryptStateResponse> {
  const raw = await apiJson<Record<string, unknown>>(
    "/api/video-decrypt/state",
    apiBaseUrl,
    { signal },
  );
  const rawJobs = Array.isArray(raw.jobs) ? raw.jobs : [];
  return {
    runtime: normalizeRuntime(raw.runtime),
    jobs: rawJobs.map(normalizeJob),
  };
}

export async function fetchVideoDecryptJob(
  apiBaseUrl: string,
  jobId: number,
  signal?: AbortSignal,
): Promise<VideoDecryptJob> {
  const raw = await apiJson<Record<string, unknown>>(
    `/api/video-decrypt/jobs/${jobId}`,
    apiBaseUrl,
    { signal },
  );
  return normalizeJob(raw.job && typeof raw.job === "object" ? raw.job : raw);
}

export function buildVideoDecryptDownloadUrl(
  apiBaseUrl: string,
  jobId: number,
): string {
  return buildApiUrl(apiBaseUrl, `/video-decrypt/jobs/${jobId}/download`);
}

export async function deleteVideoDecryptJob(
  apiBaseUrl: string,
  jobId: number,
): Promise<{ ok: boolean; message: string }> {
  const res = await apiJson<Record<string, unknown>>(
    `/video-decrypt/jobs/${jobId}/delete`,
    apiBaseUrl,
    {
      method: "POST",
      headers: { Accept: "application/json" },
    },
  );
  return {
    ok: res.ok !== false,
    message: typeof res.message === "string" && res.message ? res.message : "视频解密任务已删除",
  };
}

export interface UploadVideoDecryptJobParams {
  file: File;
  password: string;
  outputName?: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

/**
 * 通过 XMLHttpRequest 上传 .evideo 文件并实时上报上传进度（支持 AbortSignal 取消）
 */
export function uploadVideoDecryptJobWithProgress(
  apiBaseUrl: string,
  params: UploadVideoDecryptJobParams,
): Promise<VideoDecryptJob> {
  const url = buildApiUrl(apiBaseUrl, "/video-decrypt/jobs");
  const fd = new FormData();
  fd.append("file", params.file, params.file.name);
  fd.append("password", params.password);
  if (params.outputName?.trim()) {
    fd.append("output_name", params.outputName.trim());
  }

  return new Promise<VideoDecryptJob>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const cancel = () => {
      xhr.abort();
      reject(new DOMException("上传已取消", "AbortError"));
    };
    if (params.signal?.aborted) {
      cancel();
      return;
    }
    params.signal?.addEventListener("abort", cancel, { once: true });
    const cleanup = () => params.signal?.removeEventListener("abort", cancel);

    xhr.open("POST", url);
    xhr.setRequestHeader("Accept", "application/json");
    xhr.upload.addEventListener("progress", (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        const percent = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
        params.onProgress?.(percent);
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
        params.onProgress?.(100);
        const obj = (parsed && typeof parsed === "object" ? parsed : {}) as Record<
          string,
          unknown
        >;
        resolve(normalizeJob(obj.job && typeof obj.job === "object" ? obj.job : obj));
        return;
      }
      reject(
        new Error(
          extractApiErrorMessage(parsed, `创建任务失败（HTTP ${xhr.status}）`),
        ),
      );
    });
    xhr.addEventListener("error", () => {
      cleanup();
      reject(new Error(`上传 ${params.file.name} 失败，请检查本地服务后重试`));
    });
    xhr.addEventListener("abort", () => {
      cleanup();
      reject(new DOMException("上传已取消", "AbortError"));
    });
    xhr.send(fd);
  });
}
