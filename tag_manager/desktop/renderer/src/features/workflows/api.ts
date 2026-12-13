import { apiJson, buildApiUrl, ApiError, extractApiErrorMessage } from "../../platform/api";
import { triggerBlobDownload } from "../../platform/clipboard";

export interface WorkflowFolder {
  name: string;
  path: string;
  count: number;
  folder_count: number;
  tracked_file_count: number;
  other_file_count: number;
  is_empty: boolean;
}

export interface WorkflowBreadcrumb {
  name: string;
  folder: string;
}

export interface WorkflowFolderOption {
  path: string;
  label: string;
  depth: number;
}

export interface WorkflowRecord {
  id: number;
  path: string;
  title: string;
  category: string;
  node_count: number;
  checkpoint: string;
  loras: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface WorkflowsListResponse {
  rows: WorkflowRecord[];
  folders: WorkflowFolder[];
  folder: string;
  breadcrumbs: WorkflowBreadcrumb[];
  folder_options: WorkflowFolderOption[];
}

function buildFallbackBreadcrumbs(folder: string): WorkflowBreadcrumb[] {
  const crumbs: WorkflowBreadcrumb[] = [{ name: "工作流", folder: "" }];
  const parts = folder.split("/").filter(Boolean);
  let acc = "";
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    crumbs.push({ name: part, folder: acc });
  }
  return crumbs;
}

function normalizeFolder(raw: unknown): WorkflowFolder {
  const f = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const count = Number(f.count ?? f.tracked_file_count ?? 0);
  const folderCount = Number(f.folder_count ?? 0);
  const otherCount = Number(f.other_file_count ?? 0);
  return {
    name: String(f.name ?? ""),
    path: String(f.path ?? ""),
    count,
    folder_count: folderCount,
    tracked_file_count: Number(f.tracked_file_count ?? count),
    other_file_count: otherCount,
    is_empty:
      f.is_empty !== undefined
        ? Boolean(f.is_empty)
        : count === 0 && folderCount === 0 && otherCount === 0,
  };
}

function normalizeWorkflow(raw: unknown): WorkflowRecord {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const relPath = String(r.path ?? "");
  return {
    id: Number(r.id ?? 0),
    path: relPath,
    title: String(r.title || relPath.split("/").pop() || `工作流 #${r.id ?? ""}`),
    category: String(r.category ?? ""),
    node_count: Number(r.node_count ?? 0),
    checkpoint: String(r.checkpoint ?? ""),
    loras: String(r.loras ?? ""),
    notes: String(r.notes ?? ""),
    created_at: String(r.created_at ?? ""),
    updated_at: String(r.updated_at ?? r.created_at ?? ""),
  };
}

export async function fetchWorkflows(
  apiBaseUrl: string,
  params: { folder?: string; q?: string },
): Promise<WorkflowsListResponse> {
  const sp = new URLSearchParams();
  if (params.folder) sp.set("folder", params.folder);
  if (params.q) sp.set("q", params.q);
  const qs = sp.toString();
  const raw = await apiJson<Record<string, unknown>>(
    qs ? `/api/workflows?${qs}` : "/api/workflows",
    apiBaseUrl,
  );
  const folder = String(raw.folder ?? params.folder ?? "");
  const rowsRaw = Array.isArray(raw.rows)
    ? raw.rows
    : Array.isArray(raw.items)
      ? raw.items
      : Array.isArray(raw.workflows)
        ? raw.workflows
        : [];
  const rows = rowsRaw.map(normalizeWorkflow);
  const folders = Array.isArray(raw.folders)
    ? raw.folders.map(normalizeFolder)
    : [];

  const breadcrumbs: WorkflowBreadcrumb[] = Array.isArray(raw.breadcrumbs)
    ? raw.breadcrumbs.map((b) => {
        const obj = b as Record<string, unknown>;
        return {
          name: String(obj.name ?? "工作流"),
          folder: String(obj.folder ?? ""),
        };
      })
    : buildFallbackBreadcrumbs(folder);

  const folderOptions: WorkflowFolderOption[] = Array.isArray(raw.folder_options)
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

  return { rows, folders, folder, breadcrumbs, folder_options: folderOptions };
}

export async function scanWorkflows(
  apiBaseUrl: string,
  folder: string,
): Promise<Record<string, unknown>> {
  return apiJson<Record<string, unknown>>("/api/workflows/scan", apiBaseUrl, {
    method: "POST",
    body: JSON.stringify({ folder }),
  });
}

export async function uploadWorkflowFile(
  apiBaseUrl: string,
  folder: string,
  file: File,
  meta?: { title?: string; category?: string; notes?: string },
): Promise<Record<string, unknown>> {
  const form = new FormData();
  form.append("file", file);
  form.append("folder", folder);
  if (meta?.title) form.append("title", meta.title);
  if (meta?.category) form.append("category", meta.category);
  if (meta?.notes) form.append("notes", meta.notes);
  return apiJson<Record<string, unknown>>("/api/workflows/upload", apiBaseUrl, {
    method: "POST",
    body: form,
  });
}

export async function patchWorkflow(
  apiBaseUrl: string,
  id: number,
  payload: { title: string; category: string; notes: string },
): Promise<WorkflowRecord> {
  const raw = await apiJson<Record<string, unknown>>(
    `/api/workflows/${id}`,
    apiBaseUrl,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
  return normalizeWorkflow(raw.workflow ?? raw.row ?? raw);
}

export async function deleteWorkflow(
  apiBaseUrl: string,
  id: number,
): Promise<void> {
  await apiJson<unknown>(`/api/workflows/${id}`, apiBaseUrl, {
    method: "DELETE",
  });
}

export async function createWorkflowFolder(
  apiBaseUrl: string,
  folder: string,
  name: string,
): Promise<Record<string, unknown>> {
  return apiJson<Record<string, unknown>>("/api/workflows/folders", apiBaseUrl, {
    method: "POST",
    body: JSON.stringify({ parent: folder, name }),
  });
}

export async function moveWorkflowFolder(
  apiBaseUrl: string,
  source: string,
  destination: string,
): Promise<Record<string, unknown>> {
  return apiJson<Record<string, unknown>>(
    "/api/workflows/folders/move",
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify({ source, destination }),
    },
  );
}

export async function deleteWorkflowFolder(
  apiBaseUrl: string,
  folder: string,
  recursive: boolean,
): Promise<Record<string, unknown>> {
  return apiJson<Record<string, unknown>>(
    "/api/workflows/folders/delete",
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify({ folder, recursive }),
    },
  );
}

export function getWorkflowDownloadUrl(
  apiBaseUrl: string,
  workflowId: number,
): string {
  return buildApiUrl(apiBaseUrl, `/workflow-download/${workflowId}`);
}

export async function exportWorkflowsZip(apiBaseUrl: string): Promise<void> {
  const url = buildApiUrl(apiBaseUrl, "/workflows/export");
  const resp = await fetch(url, { method: "POST" });
  if (!resp.ok) {
    const txt = await resp.text();
    throw new ApiError(extractApiErrorMessage(txt, `导出失败 (HTTP ${resp.status})`), resp.status);
  }
  const blob = await resp.blob();
  triggerBlobDownload(blob, "workflow_export.zip");
}
