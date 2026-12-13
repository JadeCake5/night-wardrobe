import { apiJson } from "../../platform/api";

export interface WorkshopOutfit {
  id: number;
  name: string;
  tags: string;
  notes?: string;
}

export interface WorkshopCharacter {
  id: number;
  name: string;
  lora: string;
  lora_weight: number;
  trigger_words: string;
  appearance: string;
  notes?: string;
  outfits: WorkshopOutfit[];
}

export interface WorkshopRecipe {
  id: number;
  name: string;
  type: string;
  positive_prompt: string;
  negative_prompt: string;
  params_json?: string;
  notes?: string;
  source?: string;
  updated_at?: string;
}

export interface WorkshopTag {
  id: number;
  tag: string;
  zh: string;
  category: string;
  subcategory: string;
  rating: number;
}

export interface WorkshopTagCategory {
  category: string;
  count: number;
}

export interface TagLookupEntry {
  tag: string;
  zh: string;
  category?: string;
  subcategory?: string;
}

export interface CopilotSettings {
  enabled: boolean;
  base_url: string;
  model: string;
  has_key: boolean;
  default_system_prompt: string;
  timeout: number;
  retries: number;
}

export interface WorkshopBootstrapData {
  characters: WorkshopCharacter[];
  recipes: WorkshopRecipe[];
  categories: WorkshopTagCategory[];
  initialTags: WorkshopTag[];
  initialTagsHasMore: boolean;
  initialTagsNextOffset: number;
  copilotSettings: CopilotSettings | null;
}

export type CopilotAction =
  | "diagnose"
  | "reduce_conflicts"
  | "dedupe"
  | "improve_pose"
  | "improve_composition"
  | "enrich_environment"
  | "optimize_negative"
  | "freeform";

export const COPILOT_ACTION_LABELS: Record<CopilotAction, string> = {
  diagnose: "诊断提示词",
  reduce_conflicts: "减少冲突",
  dedupe: "去重整理",
  improve_pose: "优化姿态",
  improve_composition: "强化构图",
  enrich_environment: "丰富环境",
  optimize_negative: "优化负向",
  freeform: "自由对话",
};

export type PromptOperation =
  | {
      kind: "add";
      target: "positive" | "negative";
      tag: string;
      category?: string;
      reason?: string;
    }
  | {
      kind: "remove";
      target: "positive" | "negative";
      tag: string;
      reason?: string;
    }
  | {
      kind: "replace";
      target: "positive" | "negative";
      from: string;
      to: string;
      reason?: string;
    };

export interface CopilotDiagnostic {
  id: string;
  level: "success" | "info" | "warning" | "error";
  message: string;
  relatedTag?: string;
  target?: "positive" | "negative";
}

export interface CopilotToolSummary {
  name: string;
  status: string;
  summary: string;
  result_summary?: string;
}

export interface CopilotExecutionStage {
  label: string;
  detail?: string;
}

export interface PromptSuggestion {
  id: string;
  action: CopilotAction;
  summary: string;
  operations: PromptOperation[];
  diagnostics: CopilotDiagnostic[];
  stages: CopilotExecutionStage[];
  tools: CopilotToolSummary[];
  session_id?: string;
  user_message_id?: string;
  assistant_message_id?: string;
}

export interface CopilotContextSnapshot {
  character: string;
  outfit: string;
  artist: string;
  scene: string;
  negative_template: string;
  positive_preview: string;
  negative_preview: string;
}

export interface CopilotSession {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  context_snapshot: Partial<CopilotContextSnapshot>;
}

export interface CopilotMessagePart {
  type: "text" | "diagnosis" | "diff" | "tool" | "execution" | "error";
  data: Record<string, unknown>;
}

export interface CopilotMessage {
  id: string;
  session_id: string;
  seq: number;
  role: "user" | "assistant" | "error";
  content: {
    id?: string;
    role?: string;
    text?: string;
    action?: CopilotAction;
    contexts?: Array<"positive" | "negative" | "recipe">;
    suggestion_id?: string;
    applied?: boolean;
    discarded?: boolean;
    checked?: boolean[];
    parts?: CopilotMessagePart[];
  };
  created_at: string;
}

export interface CopilotTurn {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
  action?: CopilotAction;
  contexts?: Array<"positive" | "negative" | "recipe">;
  status?: "pending" | "done";
  suggestion?: PromptSuggestion;
  tools?: CopilotToolSummary[];
  applied?: boolean;
  discarded?: boolean;
  checked?: boolean[];
}

export interface WorkshopNavigationState {
  positive?: string;
  negative?: string;
  title?: string;
  mode?: "replace" | "append";
}

function asArray<T>(val: unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : [];
}

function normalizeCharacter(raw: unknown): WorkshopCharacter {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    id: Number(r.id ?? 0),
    name: String(r.name ?? ""),
    lora: String(r.lora ?? ""),
    lora_weight: Number.isFinite(Number(r.lora_weight)) ? Number(r.lora_weight) : 1,
    trigger_words: String(r.trigger_words ?? ""),
    appearance: String(r.appearance ?? ""),
    notes: String(r.notes ?? ""),
    outfits: asArray<Record<string, unknown>>(r.outfits).map((o) => ({
      id: Number(o.id ?? 0),
      name: String(o.name ?? ""),
      tags: String(o.tags ?? ""),
      notes: String(o.notes ?? ""),
    })),
  };
}

function normalizeRecipe(raw: unknown): WorkshopRecipe {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    id: Number(r.id ?? 0),
    name: String(r.name ?? ""),
    type: String(r.type ?? "scene"),
    positive_prompt: String(r.positive_prompt ?? ""),
    negative_prompt: String(r.negative_prompt ?? ""),
    params_json: String(r.params_json ?? ""),
    notes: String(r.notes ?? ""),
    source: String(r.source ?? ""),
    updated_at: String(r.updated_at ?? ""),
  };
}

function normalizeTag(raw: unknown): WorkshopTag {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    id: Number(r.id ?? 0),
    tag: String(r.tag ?? ""),
    zh: String(r.zh ?? ""),
    category: String(r.category ?? ""),
    subcategory: String(r.subcategory ?? ""),
    rating: Number(r.rating ?? 0),
  };
}

function normalizeCategories(raw: unknown): WorkshopTagCategory[] {
  return asArray<unknown>(raw)
    .map((item) => {
      if (typeof item === "string") {
        return { category: item, count: 0 };
      }
      if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        return {
          category: String(obj.category ?? obj.name ?? ""),
          count: Number(obj.count ?? 0),
        };
      }
      return { category: "", count: 0 };
    })
    .filter((c) => Boolean(c.category));
}

function normalizeCopilotSettings(raw: unknown): CopilotSettings | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  return {
    enabled: r.enabled !== undefined ? Boolean(r.enabled) : true,
    base_url: String(r.base_url ?? ""),
    model: String(r.model ?? ""),
    has_key: Boolean(r.has_key),
    default_system_prompt: String(r.default_system_prompt ?? ""),
    timeout: Number.isFinite(Number(r.timeout)) ? Number(r.timeout) : 60000,
    retries: Number.isFinite(Number(r.retries)) ? Number(r.retries) : 3,
  };
}

/**
 * 工坊初始化：优先请求聚合接口 /api/workshop/bootstrap，
 * 若未挂载（404 等）则优雅回退并行拉取 /api/characters、/api/recipes、/api/tags/filter、/api/copilot/settings。
 */
export async function fetchWorkshopBootstrap(
  apiBaseUrl: string,
): Promise<WorkshopBootstrapData> {
  try {
    const data = await apiJson<Record<string, unknown>>(
      "/api/workshop/bootstrap",
      apiBaseUrl,
    );
    const rawTags = data.tags ?? data.initial_tags ?? [];
    const tagsList = Array.isArray(rawTags)
      ? rawTags.map(normalizeTag)
      : rawTags && typeof rawTags === "object"
        ? asArray<unknown>((rawTags as Record<string, unknown>).rows).map(normalizeTag)
        : [];
    const rawCats =
      data.categories ??
      (data.tags && typeof data.tags === "object"
        ? (data.tags as Record<string, unknown>).categories
        : []);
    return {
      characters: asArray<unknown>(data.characters).map(normalizeCharacter),
      recipes: asArray<unknown>(data.recipes).map(normalizeRecipe),
      categories: normalizeCategories(rawCats),
      initialTags: tagsList,
      initialTagsHasMore: Boolean(
        data.has_more ??
          (data.tags && typeof data.tags === "object"
            ? (data.tags as Record<string, unknown>).has_more
            : false),
      ),
      initialTagsNextOffset: Number(
        data.next_offset ?? tagsList.length,
      ),
      copilotSettings: normalizeCopilotSettings(
        data.copilot_settings ?? data.settings,
      ),
    };
  } catch {
    const [charsRes, recipesRes, tagsRes, settingsRes] = await Promise.allSettled([
      apiJson<unknown>("/api/characters", apiBaseUrl),
      apiJson<unknown>("/api/recipes", apiBaseUrl),
      apiJson<Record<string, unknown>>("/api/tags/filter?limit=60", apiBaseUrl),
      apiJson<Record<string, unknown>>("/api/copilot/settings", apiBaseUrl),
    ]);

    const charsRaw =
      charsRes.status === "fulfilled"
        ? Array.isArray(charsRes.value)
          ? charsRes.value
          : asArray<unknown>((charsRes.value as Record<string, unknown>)?.rows)
        : [];
    const recipesRaw =
      recipesRes.status === "fulfilled"
        ? Array.isArray(recipesRes.value)
          ? recipesRes.value
          : asArray<unknown>((recipesRes.value as Record<string, unknown>)?.rows)
        : [];
    const tagsPayload = tagsRes.status === "fulfilled" ? tagsRes.value : {};
    const initialTags = asArray<unknown>(tagsPayload.rows).map(normalizeTag);

    return {
      characters: charsRaw.map(normalizeCharacter),
      recipes: recipesRaw.map(normalizeRecipe),
      categories: normalizeCategories(tagsPayload.categories),
      initialTags,
      initialTagsHasMore: Boolean(tagsPayload.has_more),
      initialTagsNextOffset: Number(tagsPayload.next_offset ?? initialTags.length),
      copilotSettings:
        settingsRes.status === "fulfilled"
          ? normalizeCopilotSettings(settingsRes.value)
          : null,
    };
  }
}

export async function fetchWorkshopTagsPage(
  apiBaseUrl: string,
  params: { q?: string; category?: string; offset?: number; limit?: number },
): Promise<{ rows: WorkshopTag[]; next_offset: number; has_more: boolean }> {
  const sp = new URLSearchParams();
  if (params.q) sp.set("q", params.q);
  if (params.category) sp.set("category", params.category);
  sp.set("offset", String(params.offset ?? 0));
  sp.set("limit", String(params.limit ?? 60));
  const raw = await apiJson<Record<string, unknown>>(
    `/api/tags/page?${sp.toString()}`,
    apiBaseUrl,
  );
  const rows = asArray<unknown>(raw.rows ?? raw.items).map(normalizeTag);
  return {
    rows,
    next_offset: Number(raw.next_offset ?? (params.offset ?? 0) + rows.length),
    has_more: Boolean(raw.has_more),
  };
}

export async function lookupWorkshopTags(
  apiBaseUrl: string,
  tags: string[],
  signal?: AbortSignal,
): Promise<Record<string, TagLookupEntry>> {
  const unique = Array.from(new Set(tags.map((t) => t.trim()).filter(Boolean))).slice(0, 120);
  if (unique.length === 0) return {};
  const q = encodeURIComponent(unique.join(","));
  const raw = await apiJson<Record<string, unknown>>(
    `/api/tags/lookup?q=${q}`,
    apiBaseUrl,
    { signal },
  );
  const result: Record<string, TagLookupEntry> = {};
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw)) {
      if (v && typeof v === "object") {
        const obj = v as Record<string, unknown>;
        result[k] = {
          tag: String(obj.tag ?? k),
          zh: String(obj.zh ?? ""),
          category: obj.category ? String(obj.category) : undefined,
          subcategory: obj.subcategory ? String(obj.subcategory) : undefined,
        };
      }
    }
  }
  return result;
}

export async function optimizePromptWithLlm(
  apiBaseUrl: string,
  prompt: string,
): Promise<string> {
  const res = await apiJson<{ result?: string; error?: string }>(
    "/api/llm/optimize",
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify({ prompt }),
    },
  );
  return String(res.result ?? "");
}

export async function saveWorkshopRecipe(
  apiBaseUrl: string,
  payload: {
    name: string;
    type: string;
    positive_prompt: string;
    negative_prompt: string;
    params_json?: string;
    notes?: string;
  },
): Promise<WorkshopRecipe> {
  const res = await apiJson<Record<string, unknown>>(
    "/api/recipes",
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  const raw = res.recipe ?? res.row ?? res;
  return normalizeRecipe(raw);
}

// ─── Copilot 会话与交互 API ────────────────────────────────────────────────────

export async function listCopilotSessions(
  apiBaseUrl: string,
  q = "",
  signal?: AbortSignal,
): Promise<CopilotSession[]> {
  const endpoint = q
    ? `/api/workshop/copilot/sessions?q=${encodeURIComponent(q)}`
    : "/api/workshop/copilot/sessions";
  const data = await apiJson<{ sessions?: CopilotSession[] }>(endpoint, apiBaseUrl, { signal });
  return asArray<CopilotSession>(data.sessions);
}

export async function createCopilotSession(
  apiBaseUrl: string,
  snapshot?: Partial<CopilotContextSnapshot>,
  title = "",
  signal?: AbortSignal,
): Promise<CopilotSession> {
  return apiJson<CopilotSession>("/api/workshop/copilot/sessions", apiBaseUrl, {
    signal,
    method: "POST",
    body: JSON.stringify({
      context_snapshot: snapshot ?? {},
      title,
    }),
  });
}

export async function getCopilotSessionDetail(
  apiBaseUrl: string,
  sessionId: string,
  signal?: AbortSignal,
): Promise<{ session: CopilotSession; messages: CopilotMessage[] }> {
  const data = await apiJson<{ session: CopilotSession; messages?: CopilotMessage[] }>(
    `/api/workshop/copilot/sessions/${encodeURIComponent(sessionId)}`,
    apiBaseUrl,
    { signal },
  );
  return {
    session: data.session,
    messages: asArray<CopilotMessage>(data.messages),
  };
}

export async function renameCopilotSession(
  apiBaseUrl: string,
  sessionId: string,
  title: string,
  signal?: AbortSignal,
): Promise<CopilotSession> {
  return apiJson<CopilotSession>(
    `/api/workshop/copilot/sessions/${encodeURIComponent(sessionId)}`,
    apiBaseUrl,
    {
      method: "PATCH",
      signal,
      body: JSON.stringify({ title }),
    },
  );
}

export async function deleteCopilotSession(
  apiBaseUrl: string,
  sessionId: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean; id: string; sessions: CopilotSession[] }> {
  const data = await apiJson<{ ok?: boolean; id?: string; sessions?: CopilotSession[] }>(
    `/api/workshop/copilot/sessions/${encodeURIComponent(sessionId)}`,
    apiBaseUrl,
    { method: "DELETE", signal },
  );
  return {
    ok: true,
    id: String(data.id ?? sessionId),
    sessions: asArray<CopilotSession>(data.sessions),
  };
}

export async function patchCopilotMessage(
  apiBaseUrl: string,
  sessionId: string,
  messageId: string,
  patch: { applied?: boolean; discarded?: boolean; checked?: boolean[] },
  signal?: AbortSignal,
): Promise<CopilotMessage> {
  return apiJson<CopilotMessage>(
    `/api/workshop/copilot/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}`,
    apiBaseUrl,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
      signal,
    },
  );
}

export async function requestCopilotSuggestion(
  apiBaseUrl: string,
  request: {
    action: CopilotAction;
    instruction: string;
    positive: string;
    negative: string;
    recipe: Record<string, number>;
    enabledContexts: Array<"positive" | "negative" | "recipe">;
    sessionId?: string;
    contextSnapshot?: Partial<CopilotContextSnapshot>;
  },
  signal?: AbortSignal,
): Promise<PromptSuggestion> {
  const body: Record<string, unknown> = {
    action: request.action,
    instruction: request.instruction,
    context: {
      positive: request.positive,
      negative: request.negative,
      recipe: request.recipe,
      enabled_contexts: request.enabledContexts,
    },
  };
  if (request.sessionId) {
    body.session_id = request.sessionId;
  }
  if (request.contextSnapshot) {
    body.context_snapshot = request.contextSnapshot;
  }
  const data = await apiJson<Record<string, unknown>>(
    "/api/workshop/copilot",
    apiBaseUrl,
    {
      signal,
      method: "POST",
      body: JSON.stringify(body),
    },
  );
  return {
    id: String(data.id ?? `sug-${Date.now()}`),
    action: request.action,
    summary: String(data.summary ?? ""),
    operations: asArray<PromptOperation>(data.operations),
    diagnostics: asArray<CopilotDiagnostic>(data.diagnostics),
    stages: asArray<CopilotExecutionStage>(data.stages),
    tools: asArray<CopilotToolSummary>(data.tools),
    session_id: typeof data.session_id === "string" ? data.session_id : request.sessionId,
    user_message_id:
      typeof data.user_message_id === "string" ? data.user_message_id : undefined,
    assistant_message_id:
      typeof data.assistant_message_id === "string" ? data.assistant_message_id : undefined,
  };
}

export async function fetchCopilotSettings(
  apiBaseUrl: string,
  signal?: AbortSignal,
): Promise<CopilotSettings> {
  const raw = await apiJson<Record<string, unknown>>(
    "/api/copilot/settings",
    apiBaseUrl,
    { signal },
  );
  return (
    normalizeCopilotSettings(raw) ?? {
      enabled: true,
      base_url: "",
      model: "",
      has_key: false,
      default_system_prompt: "",
      timeout: 60000,
      retries: 3,
    }
  );
}

export async function saveCopilotSettings(
  apiBaseUrl: string,
  payload: {
    enabled: boolean;
    base_url: string;
    api_key?: string;
    model: string;
    default_system_prompt: string;
    timeout: number;
    retries: number;
  },
  signal?: AbortSignal,
): Promise<CopilotSettings> {
  const res = await apiJson<Record<string, unknown>>(
    "/api/copilot/settings",
    apiBaseUrl,
    {
      signal,
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return normalizeCopilotSettings(res.settings ?? res) ?? {
    enabled: payload.enabled,
    base_url: payload.base_url,
    model: payload.model,
    has_key: Boolean(payload.api_key),
    default_system_prompt: payload.default_system_prompt,
    timeout: payload.timeout,
    retries: payload.retries,
  };
}

export async function fetchCopilotModels(apiBaseUrl: string, signal?: AbortSignal): Promise<string[]> {
  const res = await apiJson<{ models?: unknown[] }>(
    "/api/copilot/models",
    apiBaseUrl,
    { signal },
  );
  return asArray<unknown>(res.models)
    .map((m) => (typeof m === "string" ? m : String((m as Record<string, unknown>)?.id ?? "")))
    .filter(Boolean);
}

export async function testCopilotConnection(
  apiBaseUrl: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean; result: string }> {
  const res = await apiJson<{ ok?: boolean; result?: string }>(
    "/api/copilot/test",
    apiBaseUrl,
    { method: "POST", signal },
  );
  return { ok: Boolean(res.ok ?? true), result: String(res.result ?? "连接成功") };
}

// ─── Prompt 纯函数工具 ────────────────────────────────────────────────────────

export function splitPromptSegments(text: string): string[] {
  if (!text) return [];
  return text
    .replace(/，/g, ",")
    .split(/[,\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function appendPromptSegment(current: string, addition: string): string {
  const existing = splitPromptSegments(current);
  const incoming = splitPromptSegments(addition);
  if (incoming.length === 0) return current;
  const seen = new Set(existing.map((s) => s.toLowerCase()));
  const next = [...existing];
  for (const seg of incoming) {
    const key = seg.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      next.push(seg);
    }
  }
  return next.join(", ");
}

export function removePromptSegment(current: string, target: string): string {
  const segments = splitPromptSegments(current);
  const idx = segments.findIndex((s) => s === target);
  if (idx === -1) return current;
  segments.splice(idx, 1);
  return segments.join(", ");
}

export function formatAndDedupePrompt(text: string): {
  text: string;
  removedCount: number;
  count: number;
} {
  const rawSegments = splitPromptSegments(text);
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const seg of rawSegments) {
    const normalized = seg.replace(/\s+/g, " ").trim();
    const key = normalized.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(normalized);
  }
  return {
    text: unique.join(", "),
    removedCount: Math.max(0, rawSegments.length - unique.length),
    count: unique.length,
  };
}

/**
 * 提取词条核心文本（去除外层括号与权重如 `(masterpiece:1.2)` -> `masterpiece`），用于中文释义对照查询。
 */
export function extractRawTagKey(segment: string): string {
  let s = segment.trim();
  if (!s || s.startsWith("<lora:")) return "";
  while (
    (s.startsWith("(") && s.endsWith(")")) ||
    (s.startsWith("[") && s.endsWith("]")) ||
    (s.startsWith("{") && s.endsWith("}"))
  ) {
    s = s.slice(1, -1).trim();
  }
  const weightMatch = s.match(/^(.+?):\s*[0-9.]+$/);
  if (weightMatch) {
    s = weightMatch[1].trim();
  }
  return s;
}

/**
 * 按逗号整段匹配应用 Copilot Diff 操作，不破坏权重段内部语法。
 */
export function applyPromptOperations(
  text: string,
  operations: PromptOperation[],
): { text: string; appliedCount: number } {
  const segments = splitPromptSegments(text);
  let appliedCount = 0;
  for (const op of operations) {
    if (op.kind === "add") {
      if (!segments.includes(op.tag)) {
        segments.push(op.tag);
        appliedCount += 1;
      }
    } else if (op.kind === "remove") {
      const idx = segments.indexOf(op.tag);
      if (idx !== -1) {
        segments.splice(idx, 1);
        appliedCount += 1;
      }
    } else if (op.kind === "replace") {
      const idx = segments.indexOf(op.from);
      if (idx !== -1) {
        segments[idx] = op.to;
        appliedCount += 1;
      }
    }
  }
  return { text: segments.join(", "), appliedCount };
}

export function turnsFromMessages(messages: CopilotMessage[]): CopilotTurn[] {
  return (messages || []).map((msg) => {
    const content = msg.content || {};
    const parts = Array.isArray(content.parts) ? content.parts : [];
    const diagPart = parts.find((p) => p.type === "diagnosis");
    const diffPart = parts.find((p) => p.type === "diff");
    const execPart = parts.find((p) => p.type === "execution");
    const toolParts = parts.filter((p) => p.type === "tool");

    const diagnostics = asArray<CopilotDiagnostic>(diagPart?.data?.items);
    const operations = asArray<PromptOperation>(diffPart?.data?.operations);
    const stages = asArray<CopilotExecutionStage>(execPart?.data?.stages);
    const tools: CopilotToolSummary[] = toolParts.map((p) => ({
      name: String(p.data?.name ?? ""),
      status: String(p.data?.status ?? "ok"),
      summary: String(p.data?.summary ?? ""),
      result_summary: p.data?.result_summary ? String(p.data.result_summary) : "",
    }));

    const turn: CopilotTurn = {
      id: msg.id,
      role: msg.role,
      text: content.text || "",
      action: content.action,
      contexts: content.contexts,
      applied: Boolean(content.applied),
      discarded: Boolean(content.discarded),
      checked: Array.isArray(content.checked)
        ? content.checked
        : operations.map(() => true),
    };

    if (msg.role === "assistant") {
      turn.status = "done";
      if (diagnostics.length || operations.length || stages.length || content.text) {
        turn.suggestion = {
          id: content.suggestion_id || msg.id,
          action: (content.action || "freeform") as CopilotAction,
          summary: content.text || "",
          operations,
          diagnostics,
          stages,
          tools,
        };
      }
      if (tools.length) turn.tools = tools;
    }
    return turn;
  });
}
