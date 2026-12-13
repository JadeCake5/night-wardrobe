import { apiJson } from "../../platform/api";

export interface AppUpdateCheckResult {
  current_version: string;
  remote_version: string;
  status: "behind" | "latest" | "ahead" | "unknown" | string;
  status_label: string;
  message: string;
}

export interface AppUpdateApplyResult {
  current_version: string;
  updated_count: number;
  updated_files: string[];
  message: string;
}

export interface LlmSettings {
  base_url: string;
  model: string;
  has_key: boolean;
  default_system_prompt: string;
  copilot_enabled: boolean;
}

export interface SaveLlmSettingsPayload {
  base_url: string;
  api_key?: string;
  model: string;
  default_system_prompt: string;
  copilot_enabled: boolean;
}

export interface LlmChatReply {
  reply: string;
  model?: string;
}

export async function checkAppUpdate(
  apiBaseUrl: string,
  signal?: AbortSignal,
): Promise<AppUpdateCheckResult> {
  const raw = await apiJson<Record<string, unknown>>(
    "/api/update/check",
    apiBaseUrl,
    { signal },
  );
  const status = String(raw.status ?? "unknown");
  const defaultLabel =
    status === "behind"
      ? "发现新版本"
      : status === "latest" || status === "up_to_date"
        ? "已是最新版本"
        : status === "ahead"
          ? "本地版本更新"
          : "检查失败";
  return {
    current_version: String(raw.current_version ?? ""),
    remote_version: String(raw.remote_version ?? ""),
    status: status === "up_to_date" ? "latest" : status,
    status_label: String(raw.status_label || defaultLabel),
    message: String(raw.message ?? ""),
  };
}

export async function applyAppUpdate(
  apiBaseUrl: string,
): Promise<AppUpdateApplyResult> {
  const raw = await apiJson<Record<string, unknown>>(
    "/api/update/apply",
    apiBaseUrl,
    { method: "POST" },
  );
  const files = Array.isArray(raw.updated_files)
    ? raw.updated_files.map((item) => String(item))
    : [];
  const count =
    typeof raw.updated_count === "number" ? raw.updated_count : files.length;
  return {
    current_version: String(raw.current_version ?? ""),
    updated_count: count,
    updated_files: files,
    message:
      typeof raw.message === "string" && raw.message
        ? raw.message
        : `已更新 ${count} 个文件，请重启应用后生效`,
  };
}

function normalizeLlmSettings(raw: unknown): LlmSettings {
  const root = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const obj = (
    root.settings && typeof root.settings === "object" ? root.settings : root
  ) as Record<string, unknown>;

  const hasKey =
    typeof obj.has_key === "boolean"
      ? obj.has_key
      : typeof obj.api_key_configured === "boolean"
        ? obj.api_key_configured
        : typeof obj.has_api_key === "boolean"
          ? obj.has_api_key
          : Boolean(obj.api_key);

  const copilotRaw =
    obj.copilot_enabled !== undefined ? obj.copilot_enabled : obj.enabled;
  const copilotEnabled =
    copilotRaw === undefined
      ? true
      : copilotRaw === true ||
        copilotRaw === 1 ||
        copilotRaw === "1" ||
        copilotRaw === "true";

  return {
    base_url: String(obj.base_url ?? ""),
    model: String(obj.model ?? ""),
    has_key: hasKey,
    default_system_prompt: String(obj.default_system_prompt ?? ""),
    copilot_enabled: copilotEnabled,
  };
}

export async function fetchLlmSettings(
  apiBaseUrl: string,
  signal?: AbortSignal,
): Promise<LlmSettings> {
  const raw = await apiJson<Record<string, unknown>>(
    "/api/llm/settings",
    apiBaseUrl,
    { signal },
  );
  return normalizeLlmSettings(raw);
}

export async function saveLlmSettings(
  apiBaseUrl: string,
  payload: SaveLlmSettingsPayload,
): Promise<{ settings: LlmSettings; message: string }> {
  const body: Record<string, unknown> = {
    base_url: payload.base_url.trim(),
    model: payload.model.trim(),
    default_system_prompt: payload.default_system_prompt,
    copilot_enabled: payload.copilot_enabled,
  };
  if (payload.api_key && payload.api_key.trim()) {
    body.api_key = payload.api_key.trim();
  }
  const raw = await apiJson<Record<string, unknown>>(
    "/api/llm/settings",
    apiBaseUrl,
    {
      method: "PUT",
      body: JSON.stringify(body),
    },
  );
  return {
    settings: normalizeLlmSettings(raw),
    message:
      typeof raw.message === "string" && raw.message
        ? raw.message
        : "LLM 服务设置已保存",
  };
}

export async function sendLlmTestChat(
  apiBaseUrl: string,
  message: string,
  systemPrompt?: string,
  signal?: AbortSignal,
): Promise<LlmChatReply> {
  const body: Record<string, unknown> = {
    message: message.trim(),
  };
  if (systemPrompt && systemPrompt.trim()) {
    body.system_prompt = systemPrompt.trim();
  }
  const raw = await apiJson<Record<string, unknown>>(
    "/api/llm/chat",
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify(body),
      signal,
    },
  );
  const reply = String(
    raw.reply ?? raw.answer ?? raw.result ?? raw.content ?? raw.message ?? "",
  );
  return {
    reply,
    model: typeof raw.model === "string" ? raw.model : undefined,
  };
}

export async function fetchLlmModelSuggestions(
  apiBaseUrl: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const raw = await apiJson<{ models?: unknown[] }>(
    "/api/gacha/models",
    apiBaseUrl,
    { signal },
  );
  return Array.isArray(raw.models)
    ? raw.models.map((m) => String(m).trim()).filter(Boolean)
    : [];
}
