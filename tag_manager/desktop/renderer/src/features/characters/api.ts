import { apiJson } from "../../platform/api";

export interface CharacterOutfit {
  id: number;
  name: string;
  tags: string;
  notes: string;
}

export interface CharacterCard {
  id: number;
  name: string;
  lora: string;
  lora_weight: number;
  trigger_words: string;
  appearance: string;
  notes: string;
  created_at?: string;
  updated_at?: string;
  outfits: CharacterOutfit[];
}

export interface CharactersPageResponse {
  rows: CharacterCard[];
  next_offset: number;
  has_more: boolean;
  limit: number;
  q: string;
}

export interface CharacterInputPayload {
  name: string;
  lora: string;
  lora_weight: number;
  trigger_words: string;
  appearance: string;
  notes: string;
}

function normalizeOutfit(raw: unknown): CharacterOutfit {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    id: Number(o.id ?? 0),
    name: String(o.name ?? ""),
    tags: String(o.tags ?? ""),
    notes: String(o.notes ?? ""),
  };
}

function normalizeCharacter(raw: unknown): CharacterCard {
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    id: Number(c.id ?? 0),
    name: String(c.name ?? ""),
    lora: String(c.lora ?? ""),
    lora_weight: Number.isFinite(Number(c.lora_weight)) ? Number(c.lora_weight) : 1,
    trigger_words: String(c.trigger_words ?? ""),
    appearance: String(c.appearance ?? ""),
    notes: String(c.notes ?? ""),
    created_at: c.created_at ? String(c.created_at) : undefined,
    updated_at: c.updated_at ? String(c.updated_at) : undefined,
    outfits: Array.isArray(c.outfits) ? c.outfits.map(normalizeOutfit) : [],
  };
}

export async function fetchCharactersPage(
  apiBaseUrl: string,
  params: { q?: string; offset?: number; limit?: number },
): Promise<CharactersPageResponse> {
  const sp = new URLSearchParams();
  if (params.q) sp.set("q", params.q);
  sp.set("offset", String(params.offset ?? 0));
  sp.set("limit", String(params.limit ?? 60));
  const raw = await apiJson<Record<string, unknown>>(
    `/api/characters/page?${sp.toString()}`,
    apiBaseUrl,
  );
  const rowsRaw = Array.isArray(raw.rows)
    ? raw.rows
    : Array.isArray(raw.items)
      ? raw.items
      : [];
  const rows = rowsRaw.map(normalizeCharacter);
  return {
    rows,
    next_offset: Number(raw.next_offset ?? (params.offset ?? 0) + rows.length),
    has_more: Boolean(raw.has_more),
    limit: Number(raw.limit ?? params.limit ?? 60),
    q: String(raw.q ?? params.q ?? ""),
  };
}

export async function createCharacter(
  apiBaseUrl: string,
  payload: CharacterInputPayload,
): Promise<CharacterCard> {
  const raw = await apiJson<Record<string, unknown>>(
    "/api/characters",
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return normalizeCharacter(raw.character ?? raw.row ?? raw);
}

export async function updateCharacter(
  apiBaseUrl: string,
  id: number,
  payload: CharacterInputPayload,
): Promise<CharacterCard> {
  const raw = await apiJson<Record<string, unknown>>(
    `/api/characters/${id}`,
    apiBaseUrl,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
  return normalizeCharacter(raw.character ?? raw.row ?? raw);
}

export async function deleteCharacter(
  apiBaseUrl: string,
  id: number,
): Promise<void> {
  await apiJson<unknown>(`/api/characters/${id}`, apiBaseUrl, {
    method: "DELETE",
  });
}

export async function createCharacterOutfit(
  apiBaseUrl: string,
  charId: number,
  payload: { name: string; tags: string; notes: string },
): Promise<CharacterCard> {
  const raw = await apiJson<Record<string, unknown>>(
    `/api/characters/${charId}/outfits`,
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return normalizeCharacter(raw.character);
}

export async function deleteCharacterOutfit(
  apiBaseUrl: string,
  charId: number,
  outfitId: number,
): Promise<void> {
  await apiJson<unknown>(
    `/api/characters/${charId}/outfits/${outfitId}`,
    apiBaseUrl,
    { method: "DELETE" },
  );
}
