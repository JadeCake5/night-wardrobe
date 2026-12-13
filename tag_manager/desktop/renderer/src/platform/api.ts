import { getPlatformBridge } from "./bridge";

export interface HealthResponse {
  ok: boolean;
  status: string;
  version: string;
  port?: number | null;
  uptimeSeconds?: number | null;
  dbReady: boolean;
  appBundleReady: boolean;
  pid: number | null;
  startedAt: string;
}

export interface DashboardStats {
  tags: number;
  characters: number;
  recipes: number;
  images: number;
  workflows: number;
  loras: number;
  comfyScripts: number;
}

export interface DashboardRecentItem {
  id: number | string;
  title: string;
  subtitle: string;
  updatedAt: string;
  route: string;
  kind: "recipe" | "character" | "image" | "job";
}

export interface DashboardResponse {
  stats: DashboardStats;
  recentRecipes: DashboardRecentItem[];
  recentCharacters: DashboardRecentItem[];
  recentImages: DashboardRecentItem[];
  offline?: boolean;
  errorMessage?: string;
}

export interface ComfyScriptSummary {
  id: number;
  name: string;
  file_path: string;
  app_name: string;
  volume_name: string;
  gpu_type: string;
  last_deploy_url: string;
  last_deploy_at: string;
  notes: string;
  created_at?: string;
  updated_at?: string;
  file_exists?: boolean;
  file_mtime?: number;
  file_size?: number;
  is_managed?: boolean;
  active_job_id?: number | null;
  is_busy?: boolean;
}

export interface ComfyContainerSummary {
  container_id: string;
  app_id: string;
  app_name: string;
  state: string;
  start_time: string;
}

export interface ComfyJobSummary {
  id: number;
  script_id: number | null;
  action: string;
  action_label: string;
  status: string;
  status_label: string;
  command: string;
  args?: Record<string, unknown>;
  exit_code: number | null;
  result_url: string;
  error_code?: string;
  error_message: string;
  created_at: string;
  started_at?: string;
  completed_at?: string;
  updated_at: string;
  can_cancel?: boolean;
  is_terminal?: boolean;
}

export interface UpdateCheckResponse {
  status: string;
  current_version?: string;
  remote_version?: string;
  message?: string;
}

/**
 * 拼接后端完整 API 地址（Desktop 指向 127.0.0.1:<port>，Web 使用同源相对路径）
 */
export function buildApiUrl(apiBaseUrl: string, endpointPath: string): string {
  const cleanBase = apiBaseUrl.replace(/\/+$/, "");
  const cleanPath = endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`;
  return `${cleanBase}${cleanPath}`;
}

export interface ApiErrorOptions {
  code?: string;
  details?: Record<string, unknown>;
  payload?: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;
  readonly payload?: unknown;

  constructor(message: string, status: number, options?: ApiErrorOptions) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = options?.code ?? "";
    this.details = options?.details;
    this.payload = options?.payload;
  }
}

function formatValidationDetailItem(item: unknown): string {
  if (typeof item === "string") return item.trim();
  if (!item || typeof item !== "object") return "";
  const obj = item as Record<string, unknown>;
  const msg =
    typeof obj.msg === "string"
      ? obj.msg.trim()
      : typeof obj.message === "string"
        ? obj.message.trim()
        : "";
  if (!msg) return "";
  if (Array.isArray(obj.loc) && obj.loc.length > 0) {
    const parts = obj.loc
      .map((seg) => String(seg))
      .filter((seg, idx) => !(idx === 0 && (seg === "body" || seg === "query" || seg === "path")));
    if (parts.length > 0) {
      return `${parts.join(".")}: ${msg}`;
    }
  }
  return msg;
}

/**
 * 统一错误消息提取器，完整兼容项目三种后端错误体：
 * 1. ComfyDeploy: `{ error: { code, message, details } }`
 * 2. FastAPI / Tag API: `{ detail: { code, message } }` / `{ detail: "string" }` / `{ detail: [{ msg, loc }] }`
 * 3. LoRA: `{ error: "string" }`
 */
export function extractApiErrorMessage(
  payload: unknown,
  fallback = "请求失败",
): string {
  if (payload == null) return fallback;
  if (typeof payload === "string") {
    return payload.trim() || fallback;
  }
  if (payload instanceof Error) {
    return payload.message.trim() || fallback;
  }
  if (typeof payload !== "object") {
    return fallback;
  }

  const obj = payload as Record<string, unknown>;

  // 1. ComfyDeploy `{ error: { message } }` 或 LoRA `{ error: "string" }`
  if (typeof obj.error === "string" && obj.error.trim()) {
    return obj.error.trim();
  }
  if (obj.error && typeof obj.error === "object") {
    const errObj = obj.error as Record<string, unknown>;
    if (typeof errObj.message === "string" && errObj.message.trim()) {
      return errObj.message.trim();
    }
  }

  // 2. FastAPI / Tag API `{ detail: ... }`
  if (typeof obj.detail === "string" && obj.detail.trim()) {
    return obj.detail.trim();
  }
  if (Array.isArray(obj.detail)) {
    const formatted = obj.detail
      .map(formatValidationDetailItem)
      .filter(Boolean);
    if (formatted.length > 0) {
      return formatted.join("；");
    }
  }
  if (obj.detail && typeof obj.detail === "object") {
    const detailObj = obj.detail as Record<string, unknown>;
    if (typeof detailObj.message === "string" && detailObj.message.trim()) {
      return detailObj.message.trim();
    }
  }

  // 3. 通用 `{ message: "..." }`
  if (typeof obj.message === "string" && obj.message.trim()) {
    return obj.message.trim();
  }

  return fallback;
}

function extractApiErrorMeta(payload: unknown): {
  code?: string;
  details?: Record<string, unknown>;
} {
  if (!payload || typeof payload !== "object") return {};
  const obj = payload as Record<string, unknown>;
  const nested =
    (obj.error && typeof obj.error === "object"
      ? (obj.error as Record<string, unknown>)
      : null) ??
    (obj.detail && typeof obj.detail === "object" && !Array.isArray(obj.detail)
      ? (obj.detail as Record<string, unknown>)
      : null);
  if (!nested) return {};
  return {
    code: typeof nested.code === "string" ? nested.code : undefined,
    details:
      nested.details && typeof nested.details === "object"
        ? (nested.details as Record<string, unknown>)
        : undefined,
  };
}

export async function apiJson<T>(
  endpointPath: string,
  apiBaseUrl?: string,
  init?: RequestInit,
): Promise<T> {
  const base =
    apiBaseUrl !== undefined ? apiBaseUrl : await getPlatformBridge().getApiBaseUrl();
  const url = buildApiUrl(base, endpointPath);
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (
    init?.body &&
    typeof init.body === "string" &&
    !(init.headers && "Content-Type" in (init.headers as Record<string, string>))
  ) {
    headers["Content-Type"] = "application/json";
  }
  const resp = await fetch(url, {
    ...init,
    headers: {
      ...headers,
      ...(init?.headers ?? {}),
    },
  });

  const text = await resp.text();
  let parsed: unknown = null;
  let isJson = false;
  if (text) {
    try {
      parsed = JSON.parse(text);
      isJson = true;
    } catch {
      parsed = text;
    }
  }

  if (!resp.ok) {
    const httpFallback = `HTTP ${resp.status}${resp.statusText ? ` ${resp.statusText}` : ""}`;
    const message = isJson
      ? extractApiErrorMessage(parsed, httpFallback)
      : text.trim()
        ? `${httpFallback}：${text.trim().slice(0, 180)}`
        : httpFallback;
    const meta = isJson ? extractApiErrorMeta(parsed) : {};
    throw new ApiError(message, resp.status, {
      ...meta,
      payload: parsed,
    });
  }

  return (isJson ? parsed : {}) as T;
}

async function fetchJson<T>(
  endpointPath: string,
  apiBaseUrl?: string,
  init?: RequestInit,
): Promise<T> {
  return apiJson<T>(endpointPath, apiBaseUrl, init);
}

export async function fetchHealth(apiBaseUrl?: string): Promise<HealthResponse> {
  const raw = await fetchJson<Record<string, unknown>>("/api/health", apiBaseUrl);
  const ok = raw.ok === true && raw.status === "ok" && raw.db_ready !== false;
  return {
    ok,
    status: typeof raw.status === "string" ? raw.status : ok ? "ok" : "error",
    version:
      typeof raw.version === "string" && raw.version.trim()
        ? raw.version.trim()
        : "1.28.0",
    port: typeof raw.port === "number" ? raw.port : null,
    dbReady: raw.db_ready === true,
    appBundleReady: raw.app_bundle_ready === true,
    pid: typeof raw.pid === "number" ? raw.pid : null,
    startedAt: typeof raw.started_at === "string" ? raw.started_at : "",
    uptimeSeconds:
      typeof raw.uptime_seconds === "number"
        ? raw.uptime_seconds
        : typeof raw.uptime === "number"
          ? raw.uptime
          : null,
  };
}

function toSafeNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function normalizeRecentList(
  rawList: unknown,
  kind: DashboardRecentItem["kind"],
  route: string,
): DashboardRecentItem[] {
  if (!Array.isArray(rawList)) return [];
  return rawList.slice(0, 8).map((item, idx) => {
    const obj = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const title = String(
      obj.name || obj.title || obj.filename || obj.rel_path || obj.path || `记录 #${idx + 1}`,
    );
    const subtitle = String(
      obj.model ||
        obj.base_model ||
        obj.folder ||
        obj.category ||
        obj.description ||
        obj.notes ||
        obj.prompt ||
        "",
    ).slice(0, 72);
    const updatedAt = String(obj.updated_at || obj.created_at || "");
    return {
      id: (obj.id as number | string | undefined) ?? `${kind}-${idx}`,
      title,
      subtitle,
      updatedAt,
      route,
      kind,
    };
  });
}

export async function fetchDashboard(apiBaseUrl?: string): Promise<DashboardResponse> {
  const raw = await fetchJson<Record<string, unknown>>("/api/dashboard", apiBaseUrl);
  const statsSource = (
    raw.stats && typeof raw.stats === "object" ? raw.stats : raw
  ) as Record<string, unknown>;

  return {
    stats: {
      tags: toSafeNumber(statsSource.tags ?? statsSource.tag_count),
      characters: toSafeNumber(statsSource.characters ?? statsSource.character_count),
      recipes: toSafeNumber(statsSource.recipes ?? statsSource.recipe_count),
      images: toSafeNumber(
        statsSource.images ?? statsSource.gallery_images ?? statsSource.gallery_count,
      ),
      workflows: toSafeNumber(statsSource.workflows ?? statsSource.workflow_count),
      loras: toSafeNumber(statsSource.loras ?? statsSource.lora_count),
      comfyScripts: toSafeNumber(
        statsSource.comfy_scripts ?? statsSource.scripts ?? statsSource.comfy_script_count,
      ),
    },
    recentRecipes: normalizeRecentList(raw.recent_recipes, "recipe", "/recipes"),
    recentCharacters: normalizeRecentList(raw.recent_characters, "character", "/characters"),
    recentImages: normalizeRecentList(raw.recent_images, "image", "/gallery"),
  };
}

export async function fetchComfyScripts(
  apiBaseUrl?: string,
): Promise<ComfyScriptSummary[]> {
  try {
    const data = await fetchJson<{ scripts?: ComfyScriptSummary[] }>(
      "/api/comfy-deploy/scripts",
      apiBaseUrl,
    );
    return Array.isArray(data.scripts) ? data.scripts : [];
  } catch {
    return [];
  }
}

export async function fetchComfyContainers(
  apiBaseUrl?: string,
): Promise<ComfyContainerSummary[]> {
  // 让 React Query 在临时查询失败时保留最近一次已知的活跃容器，避免误清计费提醒。
  const data = await fetchJson<{ containers?: ComfyContainerSummary[] }>(
    "/api/comfy-deploy/containers",
    apiBaseUrl,
  );
  return Array.isArray(data.containers) ? data.containers : [];
}

export async function fetchComfyJobs(
  apiBaseUrl?: string,
  limit = 12,
): Promise<ComfyJobSummary[]> {
  try {
    const data = await fetchJson<{ jobs?: ComfyJobSummary[] }>(
      `/api/comfy-deploy/jobs?limit=${limit}`,
      apiBaseUrl,
    );
    return Array.isArray(data.jobs) ? data.jobs : [];
  } catch {
    return [];
  }
}

export async function cancelComfyJob(
  jobId: number,
  apiBaseUrl?: string,
): Promise<{ job: ComfyJobSummary; message?: string }> {
  return apiJson<{ job: ComfyJobSummary; message?: string }>(
    `/api/comfy-deploy/jobs/${jobId}/cancel`,
    apiBaseUrl,
    { method: "POST" },
  );
}

export async function fetchUpdateCheck(
  apiBaseUrl?: string,
): Promise<UpdateCheckResponse | null> {
  try {
    return await fetchJson<UpdateCheckResponse>("/api/update/check", apiBaseUrl);
  } catch {
    return null;
  }
}
