import {
  apiJson,
  buildApiUrl,
  extractApiErrorMessage,
  type ComfyContainerSummary,
  type ComfyJobSummary,
  type ComfyScriptSummary,
} from "../../platform/api";

export type { ComfyContainerSummary, ComfyJobSummary, ComfyScriptSummary };

export interface ComfyDeployConfig {
  modal_bin: string;
  proxy: string;
  warmup_timeout_sec: number;
  warmup_retries: number;
  max_backups_per_script: number;
  monthly_credit_limit_usd: number;
}

export interface GpuPricing {
  usd_per_second: number;
  memory_gb: number;
  architecture: string;
}

export const GPU_PRICING: Record<string, GpuPricing> = {
  T4: { usd_per_second: 0.000150, memory_gb: 16, architecture: "sm_75" },
  L4: { usd_per_second: 0.000206, memory_gb: 24, architecture: "sm_89" },
  A10: { usd_per_second: 0.000275, memory_gb: 24, architecture: "sm_86" },
  A10G: { usd_per_second: 0.000275, memory_gb: 24, architecture: "sm_86" },
  L40S: { usd_per_second: 0.000553, memory_gb: 48, architecture: "sm_89" },
  A100: { usd_per_second: 0.000608, memory_gb: 40, architecture: "sm_80" },
  "A100-40GB": { usd_per_second: 0.000608, memory_gb: 40, architecture: "sm_80" },
  "A100-80GB": { usd_per_second: 0.000747, memory_gb: 80, architecture: "sm_80" },
  "RTX-PRO-6000": { usd_per_second: 0.000942, memory_gb: 96, architecture: "sm_120" },
  H100: { usd_per_second: 0.001192, memory_gb: 80, architecture: "sm_90" },
  H200: { usd_per_second: 0.001386, memory_gb: 141, architecture: "sm_90" },
  B200: { usd_per_second: 0.002081, memory_gb: 192, architecture: "sm_100" },
  B300: { usd_per_second: 0.002497, memory_gb: 288, architecture: "sm_103" },
};

export function getGpuPricing(gpu: string): GpuPricing | null {
  const [name, countText] = gpu.trim().toUpperCase().split(":");
  const pricing = GPU_PRICING[name];
  const count = countText === undefined ? 1 : Number(countText);
  if (!pricing || !Number.isInteger(count) || count < 1) return null;
  return { ...pricing, usd_per_second: pricing.usd_per_second * count, memory_gb: pricing.memory_gb * count };
}

export type BillingCycle = "this month" | "last month";

export interface ComfyBilling {
  cycle: BillingCycle;
  metered_cost: number;
  billed_cost: number;
  credits_used: number;
  monthly_credit_limit_usd: number;
  estimated_remaining_credits: number;
  compute_cost: number;
  storage_cost: number;
  free_storage_offset: number;
  network_egress_cost: number;
  network_egress_offset: number;
  adjustments: Record<string, number>;
  metered_cost_breakdown: Record<string, number>;
  fetched_at: string;
}

export async function fetchComfyBilling(apiBaseUrl: string, cycle: BillingCycle): Promise<ComfyBilling> {
  const billing = await apiJson<ComfyBilling>(`/api/comfy-deploy/billing?cycle=${encodeURIComponent(cycle)}`, apiBaseUrl);
  const fields = ["metered_cost", "billed_cost", "credits_used", "monthly_credit_limit_usd", "estimated_remaining_credits", "compute_cost", "storage_cost", "free_storage_offset", "network_egress_cost", "network_egress_offset"] as const;
  if (!billing || fields.some((key) => typeof billing[key] !== "number" || !Number.isFinite(billing[key])) || !Number.isFinite(Date.parse(billing.fetched_at))) {
    throw new Error("Modal 账单返回了无法解析的金额或数据格式");
  }
  return billing;
}

export interface ComfyProfileItem {
  name: string;
  active: boolean;
  workspace: string;
}

export interface ComfyEnvInfo {
  available: boolean;
  modal_command: string[];
  modal_bin_resolved: string;
  modal_source: string;
  modal_version: string;
  current_profile: string;
  profiles: ComfyProfileItem[];
  config: ComfyDeployConfig;
  message: string;
}

export interface ComfyCandidateScript {
  filename: string;
  file_path: string;
  suggested_name: string;
  app_name: string;
  volume_name: string;
  gpu_type: string;
  parse_ok: boolean;
  registered: boolean;
  script_id: number | null;
}

export interface ScalarFieldMeta {
  present: boolean;
  value: string | number | null;
  source_kind: string;
  symbol_name: string;
}

export interface ParsedModelItem {
  url: string;
  url_is_none?: boolean;
  filename: string;
  path: string;
  category: string;
  category_label: string;
  raw_format?: string;
}

export interface ParsedModelGroup {
  name: string;
  label: string;
  item_format: string;
  path_key: string;
  editable: boolean;
  count: number;
  category_counts: Record<string, number>;
  items: ParsedModelItem[];
}

export interface ParsedVolumeRef {
  var_name: string;
  name: string;
  const_name: string;
  is_primary: boolean;
}

export interface ComfyParsedScript {
  newline: string;
  scalars: {
    gpu_type: string;
    app_name: string;
    volume_name: string;
    sage_version: string | null;
    comfyui_commit: string | null;
    kjnodes_commit: string | null;
    krea2edit_commit: string | null;
    encrypt_video_node_url: string | null;
    comfyui_port: number | null;
    timeout_seconds: number | null;
    scaledown_window_seconds: number | null;
    max_containers: number | null;
  };
  scalar_fields: Record<string, ScalarFieldMeta>;
  gpu_options: string[];
  gpu_arch_map: Record<string, string>;
  has_gpu_arch_map: boolean;
  volumes: ParsedVolumeRef[];
  custom_nodes: string[];
  has_custom_nodes: boolean;
  custom_nodes_editable: boolean;
  model_mode: string;
  model_groups: ParsedModelGroup[];
  total_models: number;
  category_counts: Record<string, number>;
  category_labels: Record<string, string>;
  has_run_download: boolean;
  run_download_supports_force: boolean;
  warnings: string[];
}

export interface ComfyParsedResponse {
  script: ComfyScriptSummary;
  file_hash: string;
  file_mtime: number;
  file_size: number;
  backups_count: number;
  parsed: ComfyParsedScript;
}

export interface ComfyDiffPayload {
  diff: string;
  has_changes: boolean;
  added_lines: number;
  removed_lines: number;
  file_hash?: string;
  file_mtime?: number;
  backup_id?: string;
  backup_hash?: string;
  current_hash?: string;
  current_mtime?: number;
}

export interface ComfySourceResponse {
  script: ComfyScriptSummary;
  source: string;
  file_hash: string;
  file_mtime: number;
  file_size: number;
  syntax_ok: boolean;
  syntax_error: string;
}

export interface ComfyBackupItem {
  backup_id: string;
  size: number;
  hash: string;
  created_at: string;
}

export interface ComfyAppSummary {
  app_id: string;
  name: string;
  state: string;
  tasks: number | string;
  created_at: string;
  stopped_at: string;
}

export interface ComfyVolumeSummary {
  name: string;
  created_at: string;
}

export interface ComfyVolumeFileItem {
  filename: string;
  path: string;
  type: "dir" | "file";
  size: string;
  modified_at: string;
}

export interface VisualUpdateDraft {
  scalars: Record<string, string | number | null>;
  custom_nodes?: string[];
  model_groups?: Array<{
    name: string;
    items: Array<{
      url: string;
      url_is_none?: boolean;
      filename: string;
      path: string;
    }>;
  }>;
}

export const MODEL_CATEGORY_PRESETS: Array<{
  code: string;
  label: string;
  prefix: string;
}> = [
  { code: "checkpoints", label: "主模型 (checkpoints)", prefix: "models/checkpoints/" },
  {
    code: "diffusion_models",
    label: "扩散模型 (diffusion_models)",
    prefix: "models/diffusion_models/",
  },
  {
    code: "text_encoders",
    label: "文本编码器 (text_encoders)",
    prefix: "models/text_encoders/",
  },
  { code: "vae", label: "VAE (vae)", prefix: "models/vae/" },
  { code: "loras", label: "LoRA (loras)", prefix: "models/loras/" },
  { code: "clip_vision", label: "视觉编码器", prefix: "models/clip_vision/" },
  { code: "controlnet", label: "ControlNet", prefix: "models/controlnet/" },
  { code: "upscale_models", label: "放大模型", prefix: "models/upscale_models/" },
  { code: "embeddings", label: "词嵌入", prefix: "models/embeddings/" },
];

export function classifyModelPathClient(rawPath: string): {
  category: string;
  category_label: string;
} {
  const normalized = rawPath.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
  if (!normalized) return { category: "other", category_label: "其他" };
  const wrapped = `/${normalized}/`;
  if (wrapped.includes("/checkpoints/"))
    return { category: "checkpoints", category_label: "主模型 (checkpoints)" };
  if (wrapped.includes("/diffusion_models/") || wrapped.includes("/unet/"))
    return {
      category: "diffusion_models",
      category_label: "扩散模型 (diffusion_models)",
    };
  if (wrapped.includes("/text_encoders/") || wrapped.includes("/clip/"))
    return { category: "text_encoders", category_label: "文本编码器 (text_encoders)" };
  if (wrapped.includes("/vae/"))
    return { category: "vae", category_label: "VAE (vae)" };
  if (wrapped.includes("/loras/"))
    return { category: "loras", category_label: "LoRA (loras)" };
  if (wrapped.includes("/clip_vision/"))
    return { category: "clip_vision", category_label: "视觉编码器 (clip_vision)" };
  if (wrapped.includes("/controlnet/"))
    return { category: "controlnet", category_label: "ControlNet (controlnet)" };
  if (wrapped.includes("/upscale_models/"))
    return { category: "upscale_models", category_label: "放大模型 (upscale_models)" };
  if (wrapped.includes("/embeddings/"))
    return { category: "embeddings", category_label: "词嵌入 (embeddings)" };
  return { category: "other", category_label: "其他" };
}

export async function fetchComfyEnv(apiBaseUrl: string): Promise<ComfyEnvInfo> {
  return apiJson<ComfyEnvInfo>("/api/comfy-deploy/env", apiBaseUrl);
}

export async function fetchComfyConfig(
  apiBaseUrl: string,
): Promise<ComfyDeployConfig> {
  return apiJson<ComfyDeployConfig>("/api/comfy-deploy/config", apiBaseUrl);
}

export async function saveComfyConfig(
  apiBaseUrl: string,
  payload: Partial<ComfyDeployConfig>,
): Promise<ComfyDeployConfig> {
  return apiJson<ComfyDeployConfig>("/api/comfy-deploy/config", apiBaseUrl, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function fetchComfyCandidates(
  apiBaseUrl: string,
): Promise<ComfyCandidateScript[]> {
  const res = await apiJson<{ candidates?: ComfyCandidateScript[] }>(
    "/api/comfy-deploy/candidates",
    apiBaseUrl,
  );
  return Array.isArray(res.candidates) ? res.candidates : [];
}

export async function registerComfyScript(
  apiBaseUrl: string,
  payload: { file_path: string; name?: string; notes?: string },
): Promise<ComfyScriptSummary> {
  const res = await apiJson<{ script: ComfyScriptSummary }>(
    "/api/comfy-deploy/scripts/register",
    apiBaseUrl,
    { method: "POST", body: JSON.stringify(payload) },
  );
  return res.script;
}

export async function createComfyScript(
  apiBaseUrl: string,
  payload: {
    name: string;
    filename?: string;
    app_name: string;
    volume_name: string;
    gpu_type: string;
    timeout_seconds: number;
    scaledown_window_seconds: number;
    notes?: string;
  },
): Promise<ComfyScriptSummary> {
  const res = await apiJson<{ script: ComfyScriptSummary }>(
    "/api/comfy-deploy/scripts/create",
    apiBaseUrl,
    { method: "POST", body: JSON.stringify(payload) },
  );
  return res.script;
}

export async function patchComfyScriptMeta(
  apiBaseUrl: string,
  scriptId: number,
  payload: { name?: string; notes?: string; last_deploy_url?: string },
): Promise<ComfyScriptSummary> {
  const res = await apiJson<{ script: ComfyScriptSummary }>(
    `/api/comfy-deploy/scripts/${scriptId}`,
    apiBaseUrl,
    { method: "PATCH", body: JSON.stringify(payload) },
  );
  return res.script;
}

export async function deleteComfyScript(
  apiBaseUrl: string,
  scriptId: number,
): Promise<{ ok: boolean; message?: string }> {
  return apiJson<{ ok: boolean; message?: string }>(
    `/api/comfy-deploy/scripts/${scriptId}`,
    apiBaseUrl,
    { method: "DELETE" },
  );
}

export async function fetchComfyScriptParsed(
  apiBaseUrl: string,
  scriptId: number,
): Promise<ComfyParsedResponse> {
  return apiJson<ComfyParsedResponse>(
    `/api/comfy-deploy/scripts/${scriptId}/parsed`,
    apiBaseUrl,
  );
}

export async function previewComfyVisualDiff(
  apiBaseUrl: string,
  scriptId: number,
  updates: VisualUpdateDraft,
): Promise<ComfyDiffPayload> {
  return apiJson<ComfyDiffPayload>(
    `/api/comfy-deploy/scripts/${scriptId}/preview-diff`,
    apiBaseUrl,
    { method: "POST", body: JSON.stringify({ updates }) },
  );
}

export async function saveComfyVisual(
  apiBaseUrl: string,
  scriptId: number,
  updates: VisualUpdateDraft,
  expectedHash: string,
  expectedMtime?: number,
): Promise<{
  changed: boolean;
  script: ComfyScriptSummary;
  file_hash: string;
  file_mtime: number;
  parsed: ComfyParsedScript;
  message: string;
}> {
  return apiJson(
    `/api/comfy-deploy/scripts/${scriptId}/save-visual`,
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify({
        updates,
        expected_hash: expectedHash,
        expected_mtime: expectedMtime,
      }),
    },
  );
}

export async function fetchComfyScriptSource(
  apiBaseUrl: string,
  scriptId: number,
): Promise<ComfySourceResponse> {
  return apiJson<ComfySourceResponse>(
    `/api/comfy-deploy/scripts/${scriptId}/source`,
    apiBaseUrl,
  );
}

export async function saveComfyScriptSource(
  apiBaseUrl: string,
  scriptId: number,
  source: string,
  expectedHash: string,
  expectedMtime?: number,
): Promise<{
  changed: boolean;
  script: ComfyScriptSummary;
  file_hash: string;
  file_mtime: number;
  message: string;
}> {
  return apiJson(
    `/api/comfy-deploy/scripts/${scriptId}/source`,
    apiBaseUrl,
    {
      method: "PUT",
      body: JSON.stringify({
        source,
        expected_hash: expectedHash,
        expected_mtime: expectedMtime,
      }),
    },
  );
}

export async function fetchComfyBackups(
  apiBaseUrl: string,
  scriptId: number,
): Promise<ComfyBackupItem[]> {
  const res = await apiJson<{ backups?: ComfyBackupItem[] }>(
    `/api/comfy-deploy/scripts/${scriptId}/backups`,
    apiBaseUrl,
  );
  return Array.isArray(res.backups) ? res.backups : [];
}

export async function fetchComfyBackupDiff(
  apiBaseUrl: string,
  scriptId: number,
  backupId: string,
): Promise<ComfyDiffPayload> {
  return apiJson<ComfyDiffPayload>(
    `/api/comfy-deploy/scripts/${scriptId}/backups/${encodeURIComponent(backupId)}/diff`,
    apiBaseUrl,
  );
}

export async function rollbackComfyBackup(
  apiBaseUrl: string,
  scriptId: number,
  backupId: string,
  expectedHash?: string,
  expectedMtime?: number,
): Promise<{
  rolled_back_to: string;
  script: ComfyScriptSummary;
  file_hash: string;
  file_mtime: number;
  message: string;
}> {
  return apiJson(
    `/api/comfy-deploy/scripts/${scriptId}/backups/${encodeURIComponent(backupId)}/rollback`,
    apiBaseUrl,
    {
      method: "POST",
      body: JSON.stringify({
        expected_hash: expectedHash ?? "",
        expected_mtime: expectedMtime,
      }),
    },
  );
}

export async function triggerComfyScriptJob(
  apiBaseUrl: string,
  scriptId: number,
  payload: {
    action: "deploy" | "deploy_force" | "run_download" | "stop" | "warmup";
    force_download?: boolean;
    url?: string;
  },
): Promise<ComfyJobSummary> {
  const res = await apiJson<{ job: ComfyJobSummary }>(
    `/api/comfy-deploy/scripts/${scriptId}/jobs`,
    apiBaseUrl,
    { method: "POST", body: JSON.stringify(payload) },
  );
  return res.job;
}

export async function fetchComfyJobsScoped(
  apiBaseUrl: string,
  scriptId?: number | null,
  limit = 40,
): Promise<ComfyJobSummary[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (scriptId != null) params.set("script_id", String(scriptId));
  const res = await apiJson<{ jobs?: ComfyJobSummary[] }>(
    `/api/comfy-deploy/jobs?${params.toString()}`,
    apiBaseUrl,
  );
  return Array.isArray(res.jobs) ? res.jobs : [];
}

export async function fetchComfyApps(
  apiBaseUrl: string,
): Promise<ComfyAppSummary[]> {
  const res = await apiJson<{ apps?: ComfyAppSummary[] }>(
    "/api/comfy-deploy/apps",
    apiBaseUrl,
  );
  return Array.isArray(res.apps) ? res.apps : [];
}

export async function fetchComfyVolumes(
  apiBaseUrl: string,
): Promise<ComfyVolumeSummary[]> {
  const res = await apiJson<{ volumes?: ComfyVolumeSummary[] }>(
    "/api/comfy-deploy/volumes",
    apiBaseUrl,
  );
  return Array.isArray(res.volumes) ? res.volumes : [];
}

export async function fetchComfyVolumeFiles(
  apiBaseUrl: string,
  volumeName: string,
  remotePath = "/",
  signal?: AbortSignal,
): Promise<ComfyVolumeFileItem[]> {
  const params = new URLSearchParams({ path: remotePath || "/" });
  const res = await apiJson<{ files?: ComfyVolumeFileItem[] }>(
    `/api/comfy-deploy/volumes/${encodeURIComponent(volumeName)}/files?${params.toString()}`,
    apiBaseUrl,
    { signal },
  );
  return Array.isArray(res.files) ? res.files : [];
}

export async function putComfyVolumeLocalPath(
  apiBaseUrl: string,
  volumeName: string,
  payload: {
    local_path: string;
    remote_path: string;
    force: boolean;
    script_id?: number | null;
  },
): Promise<ComfyJobSummary> {
  const res = await apiJson<{ job: ComfyJobSummary }>(
    `/api/comfy-deploy/volumes/${encodeURIComponent(volumeName)}/put`,
    apiBaseUrl,
    { method: "POST", body: JSON.stringify(payload) },
  );
  return res.job;
}

export async function removeComfyVolumePath(
  apiBaseUrl: string,
  volumeName: string,
  payload: {
    remote_path: string;
    recursive: boolean;
    script_id?: number | null;
  },
): Promise<ComfyJobSummary> {
  const res = await apiJson<{ job: ComfyJobSummary }>(
    `/api/comfy-deploy/volumes/${encodeURIComponent(volumeName)}/rm`,
    apiBaseUrl,
    { method: "POST", body: JSON.stringify(payload) },
  );
  return res.job;
}

export function uploadComfyVolumeFileWithProgress(
  apiBaseUrl: string,
  volumeName: string,
  params: {
    file: File;
    remotePath: string;
    force: boolean;
    scriptId?: number | null;
    onProgress?: (percent: number) => void;
    signal?: AbortSignal;
  },
): Promise<ComfyJobSummary> {
  const url = buildApiUrl(
    apiBaseUrl,
    `/api/comfy-deploy/volumes/${encodeURIComponent(volumeName)}/upload`,
  );
  const fd = new FormData();
  fd.append("file", params.file);
  fd.append("remote_path", params.remotePath || "/");
  fd.append("force", params.force ? "true" : "false");
  if (params.scriptId != null) {
    fd.append("script_id", String(params.scriptId));
  }

  return new Promise<ComfyJobSummary>((resolve, reject) => {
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
        params.onProgress?.(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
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
        const job = (parsed as { job?: ComfyJobSummary })?.job;
        if (job) {
          params.onProgress?.(100);
          resolve(job);
          return;
        }
      }
      reject(
        new Error(
          extractApiErrorMessage(parsed, `上传失败（HTTP ${xhr.status}）`),
        ),
      );
    });
    xhr.addEventListener("error", () => {
      cleanup();
      reject(new Error("网络异常，文件上传中断"));
    });
    xhr.addEventListener("abort", () => {
      cleanup();
      reject(new DOMException("上传已取消", "AbortError"));
    });
    xhr.send(fd);
  });
}

export async function fetchComfyProfiles(
  apiBaseUrl: string,
): Promise<{ current_profile: string; profiles: ComfyProfileItem[] }> {
  return apiJson("/api/comfy-deploy/profiles", apiBaseUrl);
}

export async function activateComfyProfile(
  apiBaseUrl: string,
  profile: string,
): Promise<{
  activated: string;
  current_profile: string;
  profiles: ComfyProfileItem[];
  message: string;
}> {
  return apiJson("/api/comfy-deploy/profiles/activate", apiBaseUrl, {
    method: "POST",
    body: JSON.stringify({ profile }),
  });
}
