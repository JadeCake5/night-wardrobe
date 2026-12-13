import { apiJson, buildApiUrl, ApiError, extractApiErrorMessage } from "../../platform/api";
import { encodeRelativePath, triggerBlobDownload } from "../../platform/clipboard";

export interface GalleryFolder {
  name: string;
  path: string;
  count: number;
  cover: string;
  folder_count: number;
  tracked_file_count: number;
  other_file_count: number;
  is_empty: boolean;
}

export interface FolderBreadcrumb {
  name: string;
  folder: string;
}

export interface FolderOption {
  path: string;
  label: string;
  depth: number;
}

export interface GalleryImageItem {
  id: number;
  path: string;
  src: string;
  title: string;
  category: string;
  checkpoint: string;
  loras: string;
  positive_prompt: string;
  negative_prompt: string;
  parameters: string;
  notes: string;
  updated_at: string;
}

export interface GalleryImageDetail {
  id: number;
  src: string;
  title: string;
  positive: string;
  negative: string;
  checkpoint: string;
  loras: string;
  parameters: string;
  metadata: string;
  metadataSource: string;
}

export interface GalleryPageResponse {
  rows: GalleryImageItem[];
  folders: GalleryFolder[];
  folder: string;
  breadcrumbs: FolderBreadcrumb[];
  folder_options: FolderOption[];
  total: number;
  next_offset: number;
  has_more: boolean;
}

export function resolveGalleryImageUrl(
  apiBaseUrl: string,
  srcOrPath: string,
): string {
  if (!srcOrPath) return "";
  if (
    srcOrPath.startsWith("http://") ||
    srcOrPath.startsWith("https://") ||
    srcOrPath.startsWith("data:")
  ) {
    return srcOrPath;
  }
  if (srcOrPath.startsWith("/gallery-files/")) {
    return buildApiUrl(apiBaseUrl, srcOrPath);
  }
  return buildApiUrl(
    apiBaseUrl,
    `/gallery-files/${encodeRelativePath(srcOrPath)}`,
  );
}

function buildFallbackBreadcrumbs(folder: string): FolderBreadcrumb[] {
  const crumbs: FolderBreadcrumb[] = [{ name: "图库", folder: "" }];
  const parts = folder.split("/").filter(Boolean);
  let acc = "";
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    crumbs.push({ name: part, folder: acc });
  }
  return crumbs;
}

function normalizeFolder(raw: unknown): GalleryFolder {
  const f = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const count = Number(f.count ?? f.tracked_file_count ?? 0);
  const folderCount = Number(f.folder_count ?? 0);
  const otherCount = Number(f.other_file_count ?? 0);
  return {
    name: String(f.name ?? ""),
    path: String(f.path ?? ""),
    count,
    cover: String(f.cover ?? ""),
    folder_count: folderCount,
    tracked_file_count: Number(f.tracked_file_count ?? count),
    other_file_count: otherCount,
    is_empty:
      f.is_empty !== undefined
        ? Boolean(f.is_empty)
        : count === 0 && folderCount === 0 && otherCount === 0,
  };
}

function normalizeImageItem(raw: unknown): GalleryImageItem {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const relPath = String(r.path ?? "");
  return {
    id: Number(r.id ?? 0),
    path: relPath,
    src: String(r.src ?? r.url ?? ""),
    title: String(r.title || relPath.split("/").pop() || `图片 #${r.id ?? ""}`),
    category: String(r.category ?? ""),
    checkpoint: String(r.checkpoint ?? ""),
    loras: String(r.loras ?? ""),
    positive_prompt: String(r.positive_prompt ?? r.positive ?? ""),
    negative_prompt: String(r.negative_prompt ?? r.negative ?? ""),
    parameters: String(r.generation_params ?? r.parameters ?? ""),
    notes: String(r.notes ?? ""),
    updated_at: String(r.updated_at ?? r.created_at ?? ""),
  };
}

export async function fetchGalleryPage(
  apiBaseUrl: string,
  params: { folder?: string; q?: string; offset?: number; limit?: number },
): Promise<GalleryPageResponse> {
  const sp = new URLSearchParams();
  if (params.folder) sp.set("folder", params.folder);
  if (params.q) sp.set("q", params.q);
  sp.set("offset", String(params.offset ?? 0));
  sp.set("limit", String(params.limit ?? 60));

  const raw = await apiJson<Record<string, unknown>>(
    `/api/gallery?${sp.toString()}`,
    apiBaseUrl,
  );
  const folder = String(raw.folder ?? params.folder ?? "");
  const rowsRaw = Array.isArray(raw.rows)
    ? raw.rows
    : Array.isArray(raw.items)
      ? raw.items
      : Array.isArray(raw.images)
        ? raw.images
        : [];
  const rows = rowsRaw.map(normalizeImageItem);
  const folders = Array.isArray(raw.folders)
    ? raw.folders.map(normalizeFolder)
    : [];

  const breadcrumbs: FolderBreadcrumb[] = Array.isArray(raw.breadcrumbs)
    ? raw.breadcrumbs.map((b) => {
        const obj = b as Record<string, unknown>;
        return {
          name: String(obj.name ?? "图库"),
          folder: String(obj.folder ?? ""),
        };
      })
    : buildFallbackBreadcrumbs(folder);

  const folderOptions: FolderOption[] = Array.isArray(raw.folder_options)
    ? raw.folder_options.map((opt) => {
        const obj = opt as Record<string, unknown>;
        return {
          path: String(obj.path ?? ""),
          label: String(obj.label ?? (obj.path ? String(obj.path) : "根目录")),
          depth: Number(obj.depth ?? 0),
        };
      })
    : [
        { path: "", label: "根目录", depth: 0 },
        ...folders.map((f) => ({ path: f.path, label: f.path, depth: 1 })),
      ];

  return {
    rows,
    folders,
    folder,
    breadcrumbs,
    folder_options: folderOptions,
    total: Number(raw.total ?? rows.length),
    next_offset: Number(raw.next_offset ?? (params.offset ?? 0) + rows.length),
    has_more: Boolean(raw.has_more),
  };
}

export async function fetchGalleryImageDetail(
  apiBaseUrl: string,
  imageId: number,
): Promise<GalleryImageDetail> {
  const raw = await apiJson<Record<string, unknown>>(
    `/api/gallery/${imageId}`,
    apiBaseUrl,
  );
  return {
    id: Number(raw.id ?? imageId),
    src: String(raw.src ?? raw.path ?? ""),
    title: String(raw.title ?? ""),
    positive: String(raw.positive ?? raw.positive_prompt ?? ""),
    negative: String(raw.negative ?? raw.negative_prompt ?? ""),
    checkpoint: String(raw.checkpoint ?? ""),
    loras: String(raw.loras ?? ""),
    parameters: String(raw.parameters ?? raw.generation_params ?? ""),
    metadata: String(raw.metadata ?? raw.metadata_json ?? ""),
    metadataSource: String(raw.metadataSource ?? raw.metadata_source ?? ""),
  };
}

export async function scanGallery(
  apiBaseUrl: string,
  folder: string,
): Promise<Record<string, unknown>> {
  return apiJson<Record<string, unknown>>("/api/gallery/scan", apiBaseUrl, {
    method: "POST",
    body: JSON.stringify({ folder }),
  });
}

export async function uploadGalleryImages(
  apiBaseUrl: string,
  folder: string,
  files: File[],
): Promise<Record<string, unknown>> {
  const form = new FormData();
  form.append("folder", folder);
  for (const file of files) {
    form.append("files", file);
  }
  return apiJson<Record<string, unknown>>("/api/gallery/upload", apiBaseUrl, {
    method: "POST",
    body: form,
  });
}

export async function moveGalleryImages(
  apiBaseUrl: string,
  ids: number[],
  destination: string,
): Promise<Record<string, unknown>> {
  return apiJson<Record<string, unknown>>(
    "/api/gallery/images/move",
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify({ ids, destination }),
    },
  );
}

export async function deleteGalleryImages(
  apiBaseUrl: string,
  ids: number[],
): Promise<Record<string, unknown>> {
  return apiJson<Record<string, unknown>>(
    "/api/gallery/images/delete",
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify({ ids }),
    },
  );
}

export async function createGalleryFolder(
  apiBaseUrl: string,
  folder: string,
  name: string,
): Promise<Record<string, unknown>> {
  return apiJson<Record<string, unknown>>("/api/gallery/folders", apiBaseUrl, {
    method: "POST",
    body: JSON.stringify({ parent: folder, name }),
  });
}

export async function moveGalleryFolder(
  apiBaseUrl: string,
  source: string,
  destination: string,
): Promise<Record<string, unknown>> {
  return apiJson<Record<string, unknown>>(
    "/api/gallery/folders/move",
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify({ source, destination }),
    },
  );
}

export async function deleteGalleryFolder(
  apiBaseUrl: string,
  folder: string,
  recursive: boolean,
): Promise<Record<string, unknown>> {
  return apiJson<Record<string, unknown>>(
    "/api/gallery/folders/delete",
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify({ folder, recursive }),
    },
  );
}

export async function exportGalleryZip(apiBaseUrl: string): Promise<void> {
  const url = buildApiUrl(apiBaseUrl, "/gallery/export");
  const resp = await fetch(url, { method: "POST" });
  if (!resp.ok) {
    const txt = await resp.text();
    throw new ApiError(extractApiErrorMessage(txt, `导出失败 (HTTP ${resp.status})`), resp.status);
  }
  const blob = await resp.blob();
  triggerBlobDownload(blob, "gallery_export.zip");
}
