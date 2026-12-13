import { apiJson } from "../../platform/api";

export interface RecipeRecord {
  id: number;
  name: string;
  type: string;
  positive_prompt: string;
  negative_prompt: string;
  params_json: string;
  notes: string;
  source: string;
  created_at?: string;
  updated_at?: string;
}

export interface RecipeTypeOption {
  value: string;
  label: string;
}

export interface RecipesListResponse {
  rows: RecipeRecord[];
  count_map: Record<string, number>;
  recipe_types: RecipeTypeOption[];
}

export interface RecipePayload {
  name: string;
  type: string;
  positive_prompt: string;
  negative_prompt: string;
  params_json: string;
  notes: string;
}

export const DEFAULT_RECIPE_TYPES: RecipeTypeOption[] = [
  { value: "style", label: "画风" },
  { value: "scene", label: "场景" },
  { value: "quality", label: "质量" },
  { value: "character", label: "人物" },
  { value: "other", label: "其他" },
];

export const RECIPE_TYPE_LABEL_MAP: Record<string, string> = {
  style: "画风",
  artist_mix: "画风",
  scene: "场景",
  quality: "质量",
  character: "人物",
  negative: "负面模板",
  params: "绘图参数",
  other: "其他",
};

export function getRecipeTypeLabel(type: string): string {
  return RECIPE_TYPE_LABEL_MAP[type] || type || "其他";
}

function normalizeRecipe(raw: unknown): RecipeRecord {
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
    created_at: r.created_at ? String(r.created_at) : undefined,
    updated_at: r.updated_at ? String(r.updated_at) : undefined,
  };
}

function normalizeRecipeTypes(raw: unknown): RecipeTypeOption[] {
  if (!Array.isArray(raw)) return [];
  const list: RecipeTypeOption[] = [];
  for (const item of raw) {
    if (Array.isArray(item) && item.length >= 2) {
      list.push({ value: String(item[0]), label: String(item[1]) });
    } else if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      const value = String(obj.value ?? obj.id ?? obj.type ?? obj.key ?? "");
      if (value) {
        list.push({
          value,
          label: String(obj.label ?? obj.name ?? getRecipeTypeLabel(value)),
        });
      }
    }
  }
  return list;
}

export async function fetchRecipesList(
  apiBaseUrl: string,
  params: { type?: string; q?: string },
): Promise<RecipesListResponse> {
  const sp = new URLSearchParams();
  if (params.type) sp.set("type", params.type);
  if (params.q) sp.set("q", params.q);
  const queryStr = sp.toString();
  const endpoint = queryStr ? `/api/recipes/list?${queryStr}` : "/api/recipes/list";

  try {
    const raw = await apiJson<Record<string, unknown>>(endpoint, apiBaseUrl);
    const rowsRaw = Array.isArray(raw)
      ? raw
      : Array.isArray(raw.rows)
        ? raw.rows
        : Array.isArray(raw.items)
          ? raw.items
          : Array.isArray(raw.recipes)
            ? raw.recipes
            : [];
    const rows = rowsRaw.map(normalizeRecipe);
    const countMapRaw = (raw.count_map ?? raw.counts ?? {}) as Record<string, unknown>;
    const count_map: Record<string, number> = {};
    if (countMapRaw && typeof countMapRaw === "object") {
      for (const [k, v] of Object.entries(countMapRaw)) {
        count_map[k] = Number(v ?? 0);
      }
    }
    const recipe_types = normalizeRecipeTypes(raw.recipe_types ?? raw.types);
    return { rows, count_map, recipe_types };
  } catch {
    // 兼容旧版未挂载 /api/recipes/list 时回退到 /api/recipes
    const fallbackUrl = params.type
      ? `/api/recipes?type=${encodeURIComponent(params.type)}`
      : "/api/recipes";
    const listRaw = await apiJson<unknown>(fallbackUrl, apiBaseUrl);
    const all = (Array.isArray(listRaw) ? listRaw : []).map(normalizeRecipe);
    const q = (params.q || "").trim().toLowerCase();
    const filtered = q
      ? all.filter(
          (r) =>
            r.name.toLowerCase().includes(q) ||
            r.positive_prompt.toLowerCase().includes(q) ||
            r.negative_prompt.toLowerCase().includes(q) ||
            r.notes.toLowerCase().includes(q),
        )
      : all;
    return { rows: filtered, count_map: {}, recipe_types: [] };
  }
}

export async function createRecipe(
  apiBaseUrl: string,
  payload: RecipePayload,
): Promise<RecipeRecord> {
  const raw = await apiJson<Record<string, unknown>>("/api/recipes", apiBaseUrl, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normalizeRecipe(raw.recipe ?? raw.row ?? raw);
}

export async function updateRecipe(
  apiBaseUrl: string,
  id: number,
  payload: RecipePayload,
): Promise<RecipeRecord> {
  const raw = await apiJson<Record<string, unknown>>(
    `/api/recipes/${id}`,
    apiBaseUrl,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
  return normalizeRecipe(raw.recipe ?? raw.row ?? raw);
}

export async function deleteRecipe(
  apiBaseUrl: string,
  id: number,
): Promise<void> {
  await apiJson<unknown>(`/api/recipes/${id}`, apiBaseUrl, {
    method: "DELETE",
  });
}
