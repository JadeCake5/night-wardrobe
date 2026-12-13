import { apiJson } from "../../platform/api";

export interface TagRecord {
  id: number;
  tag: string;
  zh: string;
  category: string;
  subcategory: string;
  source: string;
  rating: number;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface TagPageResponse {
  items: TagRecord[];
  total: number;
  offset: number;
  limit: number;
  next_offset: number | null;
  has_more: boolean;
}

export interface SubcategorySummary {
  category: string;
  name: string;
  count: number;
}

export interface CategoryRecord {
  id: number;
  name: string;
  kind: "tag" | "group" | "both";
  sort_order: number;
  notes: string;
  tag_count: number;
  subcategories: SubcategorySummary[];
  created_at: string;
  updated_at: string;
}

export interface TagOverviewResponse {
  tag_count: number;
  category_count: number;
  subcategory_count: number;
  latest_update: string | null;
  categories: CategoryRecord[];
}

export interface TagWritePayload {
  tag: string;
  zh: string;
  category: string;
  subcategory: string;
  source?: string;
  rating: number;
  notes: string;
}

export interface TagPatchPayload {
  tag?: string;
  zh?: string;
  category?: string;
  subcategory?: string;
  source?: string;
  rating?: number;
  notes?: string;
}

export interface TagListQueryParams {
  q?: string;
  category?: string;
  subcategory?: string;
  min_rating?: number | null;
  offset?: number;
  limit?: number;
  sort_by?: "rating" | "tag" | "updated_at" | "created_at";
  order?: "asc" | "desc";
}

export interface TagLibraryExportPayload {
  api_version: string;
  exported_at: string;
  categories: Array<{
    name: string;
    kind: "tag" | "group" | "both";
    sort_order: number;
    notes: string;
  }>;
  tags: TagWritePayload[];
}

export interface TagLibraryImportResult {
  categories_upserted: number;
  tags_created: number;
  tags_updated: number;
}

export interface TagLookupInfo {
  tag: string;
  zh: string;
  category?: string;
  subcategory?: string;
  missing?: boolean;
}

export async function fetchTagOverview(
  apiBaseUrl: string,
): Promise<TagOverviewResponse> {
  const [summary, cats] = await Promise.all([
    apiJson<Omit<TagOverviewResponse, "categories">>("/api/v1/tag-library", apiBaseUrl),
    apiJson<{ items: CategoryRecord[]; total: number }>("/api/v1/categories", apiBaseUrl),
  ]);
  return { ...summary, categories: cats.items ?? [] };
}

export async function fetchTags(
  apiBaseUrl: string,
  params: TagListQueryParams,
): Promise<TagPageResponse> {
  const qs = new URLSearchParams();
  if (params.q?.trim()) qs.set("q", params.q.trim());
  if (params.category) qs.set("category", params.category);
  if (params.subcategory) qs.set("subcategory", params.subcategory);
  if (params.min_rating != null) qs.set("min_rating", String(params.min_rating));
  qs.set("offset", String(params.offset ?? 0));
  qs.set("limit", String(params.limit ?? 100));
  qs.set("sort_by", params.sort_by ?? "rating");
  qs.set("order", params.order ?? "desc");
  return apiJson<TagPageResponse>(`/api/v1/tags?${qs.toString()}`, apiBaseUrl);
}

export async function createTag(
  apiBaseUrl: string,
  payload: TagWritePayload,
): Promise<TagRecord> {
  return apiJson<TagRecord>("/api/v1/tags", apiBaseUrl, {
    method: "POST",
    body: JSON.stringify({ source: "desktop-ui", ...payload }),
  });
}

export async function patchTag(
  apiBaseUrl: string,
  tagId: number,
  payload: TagPatchPayload,
): Promise<TagRecord> {
  return apiJson<TagRecord>(`/api/v1/tags/${tagId}`, apiBaseUrl, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function deleteTag(
  apiBaseUrl: string,
  tagId: number,
): Promise<{ deleted: number; ids: number[]; tags: string[] }> {
  return apiJson(`/api/v1/tags/${tagId}`, apiBaseUrl, { method: "DELETE" });
}

export async function bulkDeleteTags(
  apiBaseUrl: string,
  ids: number[],
): Promise<{ deleted: number; ids: number[]; tags: string[] }> {
  return apiJson("/api/v1/tags/bulk-delete", apiBaseUrl, {
    method: "POST",
    body: JSON.stringify({ ids }),
  });
}

export async function createCategory(
  apiBaseUrl: string,
  payload: {
    name: string;
    kind: "tag" | "group" | "both";
    sort_order?: number;
    notes?: string;
  },
): Promise<CategoryRecord> {
  return apiJson<CategoryRecord>("/api/v1/categories", apiBaseUrl, {
    method: "POST",
    body: JSON.stringify({ sort_order: 0, notes: "", ...payload }),
  });
}

export async function patchCategory(
  apiBaseUrl: string,
  categoryId: number,
  payload: {
    name?: string;
    kind?: "tag" | "group" | "both";
    sort_order?: number;
    notes?: string;
  },
): Promise<CategoryRecord> {
  return apiJson<CategoryRecord>(
    `/api/v1/categories/${categoryId}`,
    apiBaseUrl,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export async function deleteCategory(
  apiBaseUrl: string,
  categoryId: number,
  detachTags = true,
): Promise<{ deleted: number; detached_tags: number }> {
  return apiJson(
    `/api/v1/categories/${categoryId}?detach_tags=${detachTags ? "true" : "false"}`,
    apiBaseUrl,
    { method: "DELETE" },
  );
}

export async function renameSubcategory(
  apiBaseUrl: string,
  payload: { category: string; name: string; new_name: string },
): Promise<{
  affected_tags: number;
  category: string;
  old_name: string;
  new_name: string;
}> {
  return apiJson("/api/v1/subcategories/rename", apiBaseUrl, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function clearSubcategory(
  apiBaseUrl: string,
  payload: { category: string; name: string },
): Promise<{
  affected_tags: number;
  category: string;
  old_name: string;
  new_name: string;
}> {
  return apiJson("/api/v1/subcategories/clear", apiBaseUrl, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function exportTagLibrary(
  apiBaseUrl: string,
): Promise<TagLibraryExportPayload> {
  return apiJson<TagLibraryExportPayload>(
    "/api/v1/tag-library/export",
    apiBaseUrl,
  );
}

export async function importTagLibrary(
  apiBaseUrl: string,
  payload: {
    categories: TagLibraryExportPayload["categories"];
    tags: TagWritePayload[];
  },
): Promise<TagLibraryImportResult> {
  return apiJson<TagLibraryImportResult>(
    "/api/v1/tag-library/import",
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function importMagicBook(
  apiBaseUrl: string,
): Promise<Record<string, unknown>> {
  return apiJson<Record<string, unknown>>(
    "/api/v1/tag-library/import-magic-book",
    apiBaseUrl,
    { method: "POST" },
  );
}

/**
 * 批量查询手输英文 Tag 的中文释义与分类信息（复用既有 /api/tags/lookup 接口）。
 */
export async function lookupTags(
  apiBaseUrl: string,
  tags: string[],
  signal?: AbortSignal,
): Promise<Record<string, TagLookupInfo>> {
  const unique = Array.from(
    new Set(tags.map((t) => t.trim()).filter(Boolean)),
  ).slice(0, 150);
  if (unique.length === 0) return {};
  const qs = encodeURIComponent(unique.join(","));
  const raw = await apiJson<Record<string, unknown>>(
    `/api/tags/lookup?q=${qs}`,
    apiBaseUrl,
    { signal },
  );
  const result: Record<string, TagLookupInfo> = {};
  if (raw && typeof raw === "object") {
    for (const [key, val] of Object.entries(raw)) {
      if (val && typeof val === "object") {
        const obj = val as Record<string, unknown>;
        result[key] = {
          tag: String(obj.tag ?? key),
          zh: String(obj.zh ?? ""),
          category: obj.category ? String(obj.category) : undefined,
          subcategory: obj.subcategory ? String(obj.subcategory) : undefined,
        };
      }
    }
  }
  return result;
}
