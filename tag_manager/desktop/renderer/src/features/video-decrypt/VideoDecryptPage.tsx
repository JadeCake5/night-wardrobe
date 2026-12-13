import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileVideo,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Spinner,
  StatusPill,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { useShell } from "../../shell/ShellContext";
import {
  VIDEO_DECRYPT_ERROR_LABELS,
  buildVideoDecryptDownloadUrl,
  deleteVideoDecryptJob,
  fetchVideoDecryptJob,
  fetchVideoDecryptState,
  isVideoJobActive,
  uploadVideoDecryptJobWithProgress,
  type VideoDecryptJob,
} from "./api";

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

function getJobTone(status: string): "green" | "sky" | "amber" | "red" | "neutral" {
  switch (status) {
    case "succeeded":
      return "green";
    case "running":
    case "uploading":
      return "sky";
    case "queued":
      return "amber";
    case "failed":
    case "interrupted":
      return "red";
    default:
      return "neutral";
  }
}

/**
 * 原生视频解密页（/video-decrypt）：
 * 顶部运行环境状态卡 + .evideo 拖拽/多选上传与 XHR 进度条 + 实时轮询队列 + 下载与删除。
 */
export function VideoDecryptPage() {
  const { apiBaseUrl, bridge } = useShell();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const passwordInputRef = React.useRef<HTMLInputElement | null>(null);
  const uploadAbortRef = React.useRef<AbortController | null>(null);

  const [selectedFiles, setSelectedFiles] = React.useState<File[]>([]);
  const [dragOver, setDragOver] = React.useState(false);
  const [outputName, setOutputName] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(false);
  const [formError, setFormError] = React.useState("");

  const [uploading, setUploading] = React.useState(false);
  const [uploadProgress, setUploadProgress] = React.useState<{
    filename: string;
    index: number;
    total: number;
    percent: number;
  } | null>(null);

  const [jobsOverride, setJobsOverride] = React.useState<VideoDecryptJob[] | null>(null);
  const [pollWarning, setPollWarning] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<VideoDecryptJob | null>(null);
  const [deleting, setDeleting] = React.useState(false);

  const stateQuery = useQuery({
    queryKey: ["video-decrypt-state", apiBaseUrl],
    queryFn: ({ signal }) => fetchVideoDecryptState(apiBaseUrl, signal),
    retry: 0,
  });

  React.useEffect(() => {
    if (stateQuery.data?.jobs) {
      setJobsOverride(stateQuery.data.jobs);
    }
  }, [stateQuery.data]);

  const runtime = stateQuery.data?.runtime ?? null;
  const jobs = jobsOverride ?? stateQuery.data?.jobs ?? [];
  const runtimeReady = runtime ? runtime.available : true;

  // 卸载时中止未完成上传，避免状态泄漏
  React.useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
    };
  }, []);

  // 对排队中 / 解密中的任务按 1 秒周期轮询单任务状态
  const activeJobIdsKey = jobs
    .filter((job) => isVideoJobActive(job.status))
    .map((job) => job.id)
    .join(",");

  React.useEffect(() => {
    if (!activeJobIdsKey) {
      setPollWarning(false);
      return;
    }
    const activeIds = activeJobIdsKey
      .split(",")
      .map((item) => Number(item))
      .filter((id) => Number.isFinite(id) && id > 0);
    if (activeIds.length === 0) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let consecutiveFailures = 0;
    let delay = 1000;
    let inFlightController: AbortController | null = null;

    const schedule = () => {
      if (cancelled || document.hidden) return;
      timer = setTimeout(() => {
        void pollOnce();
      }, delay);
    };

    const pollOnce = async () => {
      if (cancelled || document.hidden) return;
      inFlightController = new AbortController();
      let finishedAny = false;
      let allHealthy = true;
      const updates = new Map<number, VideoDecryptJob>();

      for (const id of activeIds) {
        if (cancelled) break;
        try {
          const fresh = await fetchVideoDecryptJob(
            apiBaseUrl,
            id,
            inFlightController.signal,
          );
          updates.set(id, fresh);
          if (!isVideoJobActive(fresh.status)) {
            finishedAny = true;
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") {
            return;
          }
          allHealthy = false;
        }
      }

      if (cancelled) return;

      if (updates.size > 0) {
        setJobsOverride((prev) =>
          (prev ?? []).map((job) => updates.get(job.id) ?? job),
        );
      }

      if (allHealthy) {
        consecutiveFailures = 0;
        delay = 1000;
        setPollWarning(false);
      } else {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 3) {
          delay = Math.min(delay * 2, 12_000);
          setPollWarning(true);
        }
      }

      if (finishedAny) {
        void queryClient.invalidateQueries({
          queryKey: ["video-decrypt-state", apiBaseUrl],
        });
      } else {
        schedule();
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      } else if (!timer) {
        schedule();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    schedule();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      inFlightController?.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [activeJobIdsKey, apiBaseUrl, queryClient]);

  const applyPickedFiles = (fileList: File[]) => {
    const valid = fileList.filter((file) =>
      file.name.toLowerCase().endsWith(".evideo"),
    );
    if (fileList.length > 0 && valid.length === 0) {
      setFormError("仅支持上传插件 2.0 生成的 .evideo 密文文件");
      return;
    }
    if (valid.length < fileList.length) {
      showToast("已自动忽略非 .evideo 后缀文件", "warning");
    }
    setFormError("");
    setSelectedFiles(valid);
  };

  const handleDrop = (event: React.DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (!runtimeReady || uploading) return;
    const dropped = Array.from(event.dataTransfer?.files ?? []);
    applyPickedFiles(dropped);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (uploading) return;
    if (!runtimeReady) {
      setFormError(runtime?.message || "当前解密运行环境不可用");
      return;
    }
    if (selectedFiles.length === 0) {
      setFormError("请先选择一个或多个 .evideo 密文文件");
      return;
    }
    if (!password) {
      setFormError("请输入解密密码");
      passwordInputRef.current?.focus();
      return;
    }

    setFormError("");
    setUploading(true);
    const controller = new AbortController();
    uploadAbortRef.current = controller;

    // 多文件共用同一密码串行入队；自定义输出名仅在单文件时生效
    const singleOutputName = selectedFiles.length === 1 ? outputName.trim() : "";
    let succeededCount = 0;

    try {
      for (let idx = 0; idx < selectedFiles.length; idx += 1) {
        const file = selectedFiles[idx];
        setUploadProgress({
          filename: file.name,
          index: idx + 1,
          total: selectedFiles.length,
          percent: 0,
        });
        const created = await uploadVideoDecryptJobWithProgress(apiBaseUrl, {
          file,
          password,
          outputName: singleOutputName,
          signal: controller.signal,
          onProgress: (percent) => {
            setUploadProgress({
              filename: file.name,
              index: idx + 1,
              total: selectedFiles.length,
              percent,
            });
          },
        });
        succeededCount += 1;
        setJobsOverride((prev) => {
          const current = prev ?? [];
          const filtered = current.filter((j) => j.id !== created.id);
          return [created, ...filtered];
        });
      }

      showToast(
        succeededCount > 1
          ? `已提交 ${succeededCount} 个视频解密任务并入队`
          : "视频上传完成，已加入解密队列",
        "success",
      );
      setSelectedFiles([]);
      setOutputName("");
      setPassword("");
      setShowPassword(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      void queryClient.invalidateQueries({
        queryKey: ["video-decrypt-state", apiBaseUrl],
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        showToast("已取消本次视频上传", "info");
      } else {
        const msg = extractApiErrorMessage(err, "创建视频解密任务失败");
        setFormError(msg);
        showToast(msg, "error");
      }
    } finally {
      uploadAbortRef.current = null;
      setUploading(false);
      setUploadProgress(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const res = await deleteVideoDecryptJob(apiBaseUrl, deleteTarget.id);
      setJobsOverride((prev) =>
        (prev ?? []).filter((item) => item.id !== deleteTarget.id),
      );
      setDeleteTarget(null);
      showToast(res.message, "success");
      void queryClient.invalidateQueries({
        queryKey: ["video-decrypt-state", apiBaseUrl],
      });
    } catch (err) {
      showToast(extractApiErrorMessage(err, "删除视频解密任务失败"), "error");
    } finally {
      setDeleting(false);
    }
  };

  const handleRetryPrefill = (job: VideoDecryptJob) => {
    setOutputName(job.output_name);
    setPassword("");
    setShowPassword(false);
    passwordInputRef.current?.focus();
    showToast("已回填输出文件名，请重新选择 .evideo 密文并输入密码", "warning");
  };

  return (
    <div
      data-testid="video-decrypt-page"
      className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg-l0)]"
    >
      <div className="max-w-[1180px] mx-auto p-5 flex flex-col gap-4">
        {/* 顶栏与运行环境状态卡 */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <h1 className="text-[16px] font-semibold text-[var(--text-1)] m-0">
                视频解密
              </h1>
              <Badge tone="neutral">单任务串行队列</Badge>
            </div>
            <p className="text-[12px] text-[var(--text-3)] mt-1 mb-0">
              验证并解密插件 2.0 生成的 .evideo 密文，无重编码恢复为带完整播放索引的 H.264/AAC MP4。
            </p>
          </div>

          <div
            data-testid="video-runtime-card"
            className={cn(
              "rounded-[10px] border px-3.5 py-2.5 flex items-center gap-3 shrink-0",
              runtime && !runtime.available
                ? "bg-[var(--red-soft)] border-[var(--red-border)]"
                : "bg-[var(--bg-l2)] border-[var(--border)]",
            )}
          >
            <div className="min-w-0 flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                {stateQuery.isLoading ? (
                  <Spinner size="sm" label="检测解密环境..." />
                ) : runtime?.available ? (
                  <StatusPill tone="green" pulse={false}>
                    运行环境可用
                  </StatusPill>
                ) : runtime ? (
                  <StatusPill tone="red">运行环境不可用</StatusPill>
                ) : (
                  <StatusPill tone="amber">待连接后端</StatusPill>
                )}
                {runtime?.algorithm && (
                  <span className="text-[11px] mono-num text-[var(--text-2)]">
                    {runtime.algorithm}
                  </span>
                )}
              </div>
              <div className="text-[11px] text-[var(--text-3)] mono-num">
                {runtime?.available
                  ? `核心 ${runtime.core_version || "-"} · PyAV ${runtime.av_version || "-"} · cryptography ${runtime.cryptography_version || "-"}`
                  : runtime?.message || "正在读取解密核心与 PyAV 依赖信息"}
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => void stateQuery.refetch()}
              title="刷新状态与任务队列"
              aria-label="刷新状态与任务队列"
            >
              <RefreshCw
                className={cn(
                  "w-3.5 h-3.5",
                  stateQuery.isFetching && "animate-spin",
                )}
              />
            </Button>
          </div>
        </div>

        {/* 安全边界说明条 */}
        <div className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border-subtle)] px-3.5 py-2 flex items-center gap-2.5 text-[11.5px] text-[var(--text-2)]">
          <ShieldCheck className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <span>
            密码仅在内存用于当次 Scrypt 密钥派生，绝不写入数据库或本地存储；认证失败或文件损坏会自动清理残留临时文件。
          </span>
        </div>

        {stateQuery.isError && (
          <div className="rounded-[8px] bg-[var(--red-soft)] border border-[var(--red-border)] px-3.5 py-2.5 text-[12px] text-[var(--red)] flex items-center justify-between gap-2">
            <span>
              无法读取视频解密状态：{extractApiErrorMessage(stateQuery.error, "请确认本地后端已启动")}
            </span>
            <Button variant="ghost" size="xs" onClick={() => void stateQuery.refetch()}>
              重试
            </Button>
          </div>
        )}

        {/* 主体双栏：左上传表单 + 右任务列表 */}
        <div className="grid grid-cols-1 lg:grid-cols-[400px_1fr] gap-4 items-start">
          <Card>
            <CardHeader>
              <CardTitle>
                <Upload className="w-4 h-4 text-[var(--accent)]" />
                上传并解密
              </CardTitle>
              <span className="text-[11px] text-[var(--text-3)]">支持多选串行入队</span>
            </CardHeader>
            <CardContent>
              <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3">
                {/* 拖拽/文件选择区 */}
                <label
                  onDragEnter={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDragOver(false);
                    }
                  }}
                  onDrop={handleDrop}
                  className={cn(
                    "rounded-[8px] border border-dashed p-4 flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer select-none",
                    dragOver
                      ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                      : "border-[var(--border-hover)] bg-[var(--bg-l1)] hover:border-[var(--accent-border)]",
                    (!runtimeReady || uploading) && "opacity-55 pointer-events-none",
                  )}
                >
                  <FileVideo className="w-6 h-6 text-[var(--accent)]" />
                  <span className="text-[12.5px] font-medium text-[var(--text-1)]">
                    {selectedFiles.length === 0
                      ? "点击选择或拖入 .evideo 密文"
                      : selectedFiles.length === 1
                        ? selectedFiles[0].name
                        : `已选择 ${selectedFiles.length} 个 .evideo 文件`}
                  </span>
                  <span className="text-[11px] text-[var(--text-3)]">
                    {bridge.isDesktop
                      ? "支持从资源管理器直接拖入，多文件共用同一密码依次入队"
                      : "仅支持 .evideo，大文件将自动显示实时上传进度"}
                  </span>
                  <input
                    ref={fileInputRef}
                    data-testid="video-file-input"
                    type="file"
                    accept=".evideo,video/x-comfy-encrypted,application/octet-stream"
                    multiple
                    disabled={!runtimeReady || uploading}
                    onChange={(e) => applyPickedFiles(Array.from(e.target.files ?? []))}
                    className="sr-only"
                  />
                </label>

                {selectedFiles.length > 0 && (
                  <div className="rounded-[6px] bg-[var(--bg-l1)] border border-[var(--border-subtle)] px-2.5 py-2 flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[11px] text-[var(--text-3)]">
                      <span>待上传列表（{selectedFiles.length}）</span>
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => {
                          setSelectedFiles([]);
                          if (fileInputRef.current) fileInputRef.current.value = "";
                        }}
                        className="text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
                      >
                        清空
                      </button>
                    </div>
                    <div className="max-h-[92px] overflow-y-auto flex flex-col gap-1">
                      {selectedFiles.map((file, idx) => (
                        <div
                          key={`${file.name}-${idx}`}
                          className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--text-2)]"
                        >
                          <span className="truncate">{file.name}</span>
                          <span className="mono-num text-[10.5px] text-[var(--text-3)] shrink-0">
                            {formatFileSize(file.size)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="video-output-name"
                    className="text-[11.5px] text-[var(--text-2)]"
                  >
                    输出文件名（可选，仅单文件生效）
                  </label>
                  <Input
                    id="video-output-name"
                    data-testid="video-output-name-input"
                    value={outputName}
                    onChange={(e) => setOutputName(e.target.value)}
                    placeholder="留空则自动生成 *_restored.mp4"
                    disabled={!runtimeReady || uploading || selectedFiles.length > 1}
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="video-password"
                    className="text-[11.5px] text-[var(--text-2)]"
                  >
                    解密密码
                  </label>
                  <div className="relative flex items-center">
                    <Input
                      ref={passwordInputRef}
                      id="video-password"
                      data-testid="video-password-input"
                      type={showPassword ? "text" : "password"}
                      autoComplete="off"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="输入加密密码（提交后立即清空）"
                      disabled={!runtimeReady || uploading}
                      className="pr-8"
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? "隐藏密码" : "显示密码"}
                      disabled={!runtimeReady || uploading}
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute right-1.5 w-6 h-6 inline-flex items-center justify-center rounded-[5px] text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {/* XHR 实时上传进度条 */}
                {uploadProgress && (
                  <div
                    data-testid="video-upload-progress"
                    className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--accent-border)] p-2.5 flex flex-col gap-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11.5px]">
                      <span className="text-[var(--text-1)] truncate">
                        正在上传 ({uploadProgress.index}/{uploadProgress.total})：{uploadProgress.filename}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="mono-num font-medium text-[var(--accent)]">
                          {uploadProgress.percent}%
                        </span>
                        <button
                          type="button"
                          onClick={() => uploadAbortRef.current?.abort()}
                          title="取消上传"
                          className="text-[var(--text-3)] hover:text-[var(--red)] cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="h-[6px] rounded-full bg-[var(--bg-l0)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--accent)] transition-[width] duration-150"
                        style={{ width: `${uploadProgress.percent}%` }}
                      />
                    </div>
                  </div>
                )}

                {formError && (
                  <div
                    role="alert"
                    className="rounded-[7px] bg-[var(--red-soft)] border border-[var(--red-border)] px-3 py-2 text-[11.5px] text-[var(--red)] flex items-center gap-1.5"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span className="break-words">{formError}</span>
                  </div>
                )}

                <Button
                  data-testid="video-submit-btn"
                  type="submit"
                  variant="primary"
                  size="md"
                  disabled={!runtimeReady || uploading}
                  className="w-full"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {uploading ? "正在上传并创建任务..." : "上传并开始解密"}
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* 右侧实时任务队列 */}
          <Card data-testid="video-jobs-section">
            <CardHeader>
              <CardTitle>
                <FileVideo className="w-4 h-4 text-[var(--accent)]" />
                解密任务队列
                <Badge tone="neutral" className="mono-num">
                  {jobs.length}
                </Badge>
              </CardTitle>
              <div className="flex items-center gap-2">
                {activeJobIdsKey && (
                  <StatusPill tone="sky" pulse>
                    实时轮询中
                  </StatusPill>
                )}
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-2.5">
              {pollWarning && (
                <div className="rounded-[7px] bg-[var(--amber-soft)] border border-[var(--amber-border)] px-3 py-2 text-[11.5px] text-[var(--amber)]">
                  状态轮询暂时断开，正在自动重试连接...
                </div>
              )}

              {stateQuery.isLoading && jobs.length === 0 ? (
                <div className="py-10 flex justify-center">
                  <Spinner label="正在加载解密任务..." />
                </div>
              ) : jobs.length === 0 ? (
                <EmptyState
                  icon={<FileVideo className="w-5 h-5" />}
                  title="还没有视频解密任务"
                  description="选择或拖入 .evideo 密文并输入密码后，将在此实时跟踪解密进度。"
                  action={
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={!runtimeReady}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      选择 .evideo 文件
                    </Button>
                  }
                />
              ) : (
                <div className="flex flex-col gap-2.5">
                  {jobs.map((job) => {
                    const percent = Math.max(
                      0,
                      Math.min(100, Math.round((job.progress || 0) * 100)),
                    );
                    const downloadUrl = buildVideoDecryptDownloadUrl(apiBaseUrl, job.id);
                    const errorTitle =
                      VIDEO_DECRYPT_ERROR_LABELS[job.error_code] || "任务失败";

                    return (
                      <article
                        key={job.id}
                        data-testid={`video-job-${job.id}`}
                        className="rounded-[9px] bg-[var(--bg-l1)] border border-[var(--border)] p-3 flex flex-col gap-2"
                      >
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <StatusPill
                                tone={getJobTone(job.status)}
                                pulse={job.status === "running" || job.status === "uploading"}
                              >
                                {job.status_label || job.status}
                              </StatusPill>
                              <h3 className="text-[13px] font-medium text-[var(--text-1)] m-0 truncate">
                                {job.source_name}
                              </h3>
                            </div>
                            <div className="text-[11.5px] text-[var(--text-2)] mt-1 truncate">
                              输出：<span className="mono-num">{job.output_name}</span>
                            </div>
                            <div className="text-[11px] text-[var(--text-3)] mono-num mt-0.5">
                              {job.input_size > 0 ? `${formatFileSize(job.input_size)} · ` : ""}
                              创建于 {job.created_at || "-"}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {(job.status === "failed" || job.status === "interrupted") && (
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => handleRetryPrefill(job)}
                              >
                                <RotateCcw className="w-3 h-3" />
                                重新解密
                              </Button>
                            )}
                            {job.can_download && (
                              <a
                                data-testid={`video-job-download-${job.id}`}
                                href={downloadUrl}
                                download={job.output_name}
                                className="h-[24px] px-2 rounded-[5px] text-[11px] font-medium inline-flex items-center gap-1 bg-[var(--accent)] text-[#0E0C16] hover:bg-[var(--accent-hover)] transition-colors no-underline"
                              >
                                <Download className="w-3 h-3" />
                                下载 MP4
                              </a>
                            )}
                            {job.can_delete && (
                              <Button
                                data-testid={`video-job-delete-${job.id}`}
                                variant="danger"
                                size="xs"
                                onClick={() => setDeleteTarget(job)}
                              >
                                <Trash2 className="w-3 h-3" />
                                {job.status === "queued" ? "取消排队" : "删除"}
                              </Button>
                            )}
                          </div>
                        </div>

                        {job.status === "running" && (
                          <div className="flex flex-col gap-1">
                            <div className="flex items-center justify-between text-[11px] text-[var(--text-2)]">
                              <span className="truncate">
                                {job.progress_message || "正在解密并整理 MP4 索引..."}
                              </span>
                              <span className="mono-num font-medium text-[var(--sky)]">
                                {percent}%
                              </span>
                            </div>
                            <div className="h-[5px] rounded-full bg-[var(--bg-l0)] overflow-hidden">
                              <div
                                className="h-full bg-[var(--sky)] transition-[width] duration-200"
                                style={{ width: `${percent}%` }}
                              />
                            </div>
                          </div>
                        )}

                        {job.status === "succeeded" && (
                          <div className="flex items-center gap-1.5 text-[11px] text-[var(--green)]">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>解密与 MP4 播放索引整理已完成，可直接下载播放。</span>
                          </div>
                        )}

                        {job.error_message && (
                          <div className="rounded-[7px] bg-[var(--red-soft)] border border-[var(--red-border)] px-2.5 py-2 text-[11.5px] text-[var(--red)] flex flex-col gap-0.5">
                            <strong className="font-medium">{errorTitle}</strong>
                            <span className="text-[var(--text-2)]">{job.error_message}</span>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* 删除 / 取消排队确认框 */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle>
              {deleteTarget?.status === "queued" ? "确认取消排队" : "确认删除解密任务"}
            </DialogTitle>
            <DialogDescription>
              {deleteTarget?.status === "queued"
                ? `确认将「${deleteTarget?.source_name}」从解密队列中移除？`
                : `确认删除任务「${deleteTarget?.source_name}」？对应的解密输出文件将一并从磁盘清理。`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
            >
              取消
            </Button>
            <Button
              data-testid="video-delete-confirm-btn"
              variant="danger"
              size="sm"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? "处理中..." : deleteTarget?.status === "queued" ? "确认取消" : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
