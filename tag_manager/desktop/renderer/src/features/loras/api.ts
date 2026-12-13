import { ApiError, apiJson, buildApiUrl } from "../../platform/api";

export interface LoraCard {
  id: number;
  name: string;
  filename: string;
  base_model: string;
  net_dim: string;
  net_algo?: string;
  suggested_weight: number;
  trigger_words: string;
  tag_frequency: string;
  civitai_text: string;
  preview_image: string;
  notes: string;
  created_at?: string;
  updated_at?: string;
}

export interface LoraBaseModelCount {
  name: string;
  count: number;
}

export interface LoraListResponse {
  rows: LoraCard[];
  total: number;
  base_models: LoraBaseModelCount[];
  next_offset: number | null;
  has_more: boolean;
  limit: number;
}

export interface LoraPatchPayload {
  suggested_weight?: number;
  trigger_words?: string;
  base_model?: string;
  notes?: string;
  civitai_text?: string;
}

/**
 * 解析并校验 LoRA 的 tag_frequency JSON：
 * 仅当存在至少一条有效的 (tag, 正数频次) 条目时返回排序列表；
 * 对空字符串、"{}"、非法 JSON 或无有效键值一律返回空数组，防止前端出现空占位折叠块。
 */
export function parseValidTagFrequency(
  raw: string | Record<string, unknown> | null | undefined,
): Array<[string, number]> {
  if (!raw) return [];
  let obj: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "{}") return [];
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return [];
  const entries: Array<[string, number]> = [];
  for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
    const cleanKey = key.trim();
    const num = Number(val);
    if (cleanKey && Number.isFinite(num) && num > 0) {
      entries.push([cleanKey, Math.round(num)]);
    }
  }
  entries.sort((a, b) => b[1] - a[1]);
  return entries;
}

function normalizeBaseModels(
  raw: unknown,
  fallbackRows: LoraCard[],
): LoraBaseModelCount[] {
  if (Array.isArray(raw)) {
    const items: LoraBaseModelCount[] = [];
    for (const entry of raw) {
      if (typeof entry === "string" && entry.trim()) {
        items.push({ name: entry.trim(), count: 0 });
      } else if (entry && typeof entry === "object") {
        const o = entry as Record<string, unknown>;
        const name = String(o.name ?? o.base_model ?? "").trim() || "未知";
        const count = Number(o.count ?? 0) || 0;
        items.push({ name, count });
      }
    }
    if (items.length > 0) return items;
  } else if (raw && typeof raw === "object") {
    const items = Object.entries(raw as Record<string, unknown>)
      .map(([k, v]) => ({
        name: k.trim() || "未知",
        count: Number(v) || 0,
      }))
      .filter((x) => x.count > 0 || x.name);
    if (items.length > 0) return items;
  }

  const map = new Map<string, number>();
  for (const row of fallbackRows) {
    const key = (row.base_model || "").trim() || "未知";
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return Array.from(map.entries()).map(([name, count]) => ({ name, count }));
}

export async function fetchLoras(
  apiBaseUrl: string,
  params: {
    q?: string;
    base_model?: string;
    offset?: number;
    limit?: number;
  },
): Promise<LoraListResponse> {
  const qs = new URLSearchParams();
  if (params.q?.trim()) qs.set("q", params.q.trim());
  if (params.base_model) qs.set("base_model", params.base_model);
  qs.set("offset", String(params.offset ?? 0));
  qs.set("limit", String(params.limit ?? 60));

  try {
    const raw = await apiJson<Record<string, unknown>>(
      `/api/loras?${qs.toString()}`,
      apiBaseUrl,
    );
    const rows = Array.isArray(raw.rows) ? (raw.rows as LoraCard[]) : [];
    const total =
      typeof raw.total === "number" ? raw.total : rows.length;
    const limit =
      typeof raw.limit === "number" ? raw.limit : params.limit ?? 60;
    const nextOffset =
      typeof raw.next_offset === "number" ? raw.next_offset : null;
    const hasMore = Boolean(raw.has_more);
    return {
      rows,
      total,
      base_models: normalizeBaseModels(raw.base_models, rows),
      next_offset: nextOffset,
      has_more: hasMore,
      limit,
    };
  } catch (err) {
    // 若后端尚未合入 M1 /api/loras，降级调用既有 /api/loras/page
    if (err instanceof ApiError && err.status === 404) {
      const legacy = await apiJson<{
        rows?: LoraCard[];
        next_offset?: number;
        has_more?: boolean;
        limit?: number;
      }>(
        `/api/loras/page?offset=${params.offset ?? 0}&limit=${params.limit ?? 60}`,
        apiBaseUrl,
      );
      let rows = Array.isArray(legacy.rows) ? legacy.rows : [];
      const baseModels = normalizeBaseModels(null, rows);
      const q = (params.q || "").trim().toLowerCase();
      if (q) {
        rows = rows.filter((r) =>
          `${r.name} ${r.filename} ${r.trigger_words} ${r.base_model} ${r.notes}`
            .toLowerCase()
            .includes(q),
        );
      }
      if (params.base_model) {
        rows = rows.filter(
          (r) => ((r.base_model || "").trim() || "未知") === params.base_model,
        );
      }
      return {
        rows,
        total: rows.length,
        base_models: baseModels,
        next_offset: legacy.next_offset ?? null,
        has_more: Boolean(legacy.has_more),
        limit: legacy.limit ?? 60,
      };
    }
    throw err;
  }
}

export async function parseLoraHeader(
  apiBaseUrl: string,
  payload: { filename: string; header_b64: string },
): Promise<{ card: LoraCard; updated: boolean }> {
  return apiJson("/api/loras/parse", apiBaseUrl, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function applyLoraCivitai(
  apiBaseUrl: string,
  payload: { name: string; civitai_text: string },
): Promise<{ card: LoraCard }> {
  return apiJson("/api/loras/civitai", apiBaseUrl, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function uploadLoraPreview(
  apiBaseUrl: string,
  cardId: number,
  file: File,
): Promise<{ card: LoraCard }> {
  const fd = new FormData();
  fd.append("file", file);
  return apiJson(`/api/loras/${cardId}/preview`, apiBaseUrl, {
    method: "POST",
    body: fd,
  });
}

export async function patchLoraCard(
  apiBaseUrl: string,
  cardId: number,
  payload: LoraPatchPayload,
): Promise<LoraCard> {
  const res = await apiJson<LoraCard | { card: LoraCard }>(
    `/api/loras/${cardId}`,
    apiBaseUrl,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
  return "card" in res && res.card ? res.card : (res as LoraCard);
}

export async function deleteLoraCard(
  apiBaseUrl: string,
  cardId: number,
): Promise<{ ok?: boolean; deleted?: number; message?: string }> {
  return apiJson(`/api/loras/${cardId}`, apiBaseUrl, {
    method: "DELETE",
  });
}

export function getLoraPreviewUrl(
  apiBaseUrl: string,
  previewImage: string,
): string {
  if (!previewImage) return "";
  if (previewImage.startsWith("http://") || previewImage.startsWith("https://")) {
    return previewImage;
  }
  const clean = previewImage.replace(/^\/+/, "");
  const path = clean.startsWith("lora-previews/")
    ? `/${clean}`
    : `/lora-previews/${clean}`;
  return buildApiUrl(apiBaseUrl, path);
}
