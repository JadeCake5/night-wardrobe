import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  BookOpen,
  Download,
  Film,
  FolderOpen,
  ImagePlus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Trash2,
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
  Select,
  Spinner,
  StatusPill,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { useShell } from "../../shell/ShellContext";
import {
  DEFAULT_RESIZE_STRATEGIES,
  buildMangaDownloadUrl,
  createMangaComposeJob,
  createMangaDownloadJob,
  deleteMangaJob,
  fetchMangaJob,
  fetchMangaState,
  isMangaJobActive,
  saveMangaConfig,
  type MangaJob,
} from "./api";

function formatSizeMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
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
 * 原生漫画下载与 APNG 合成页面（/manga）：
 * 左侧「漫画下载 / APNG 合成双标签表单 + 任务队列」，右侧「输出目录（桌面端支持原生选目录）、代理、镜像域名与 APNG 默认参数配置」。
 */
export function MangaPage() {
  const { apiBaseUrl, bridge } = useShell();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const [mode, setMode] = React.useState<"download" | "compose">("download");

  // 漫画下载表单
  const [jmid, setJmid] = React.useState("");
  const [format, setFormat] = React.useState<"pdf" | "apng">("pdf");
  const [downloadCover, setDownloadCover] = React.useState<File | null>(null);
  const [dlDurationMs, setDlDurationMs] = React.useState("");
  const [dlCoverDurationMs, setDlCoverDurationMs] = React.useState("");
  const [dlLoop, setDlLoop] = React.useState("");
  const [dlResize, setDlResize] = React.useState("");
  const [dlError, setDlError] = React.useState("");
  const [dlSubmitting, setDlSubmitting] = React.useState(false);
  const [dlUploadPct, setDlUploadPct] = React.useState<number | null>(null);
  const dlCoverInputRef = React.useRef<HTMLInputElement | null>(null);

  // APNG 手动合成表单
  const [composeCover, setComposeCover] = React.useState<File | null>(null);
  const [composeFrames, setComposeFrames] = React.useState<File[]>([]);
  const [cpDurationMs, setCpDurationMs] = React.useState("");
  const [cpCoverDurationMs, setCpCoverDurationMs] = React.useState("");
  const [cpLoop, setCpLoop] = React.useState("");
  const [cpResize, setCpResize] = React.useState("");
  const [cpError, setCpError] = React.useState("");
  const [cpSubmitting, setCpSubmitting] = React.useState(false);
  const [cpUploadPct, setCpUploadPct] = React.useState<number | null>(null);
  const cpCoverInputRef = React.useRef<HTMLInputElement | null>(null);
  const cpFramesInputRef = React.useRef<HTMLInputElement | null>(null);

  // 右侧配置表单
  const [cfgOutputDir, setCfgOutputDir] = React.useState("");
  const [cfgProxy, setCfgProxy] = React.useState("");
  const [cfgDomains, setCfgDomains] = React.useState("");
  const [cfgDurationMs, setCfgDurationMs] = React.useState("500");
  const [cfgCoverDurationMs, setCfgCoverDurationMs] = React.useState("2000");
  const [cfgLoop, setCfgLoop] = React.useState("0");
  const [cfgResize, setCfgResize] = React.useState("pad");
  const [savingConfig, setSavingConfig] = React.useState(false);

  // 任务队列与删除状态
  const [jobsOverride, setJobsOverride] = React.useState<MangaJob[] | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<MangaJob | null>(null);
  const [deleting, setDeleting] = React.useState(false);

  const uploadAbortRef = React.useRef<AbortController | null>(null);

  const stateQuery = useQuery({
    queryKey: ["manga-state", apiBaseUrl],
    queryFn: ({ signal }) => fetchMangaState(apiBaseUrl, signal),
    retry: 0,
  });

  React.useEffect(() => {
    if (!stateQuery.data) return;
    const { config, jobs } = stateQuery.data;
    setJobsOverride(jobs);
    setCfgOutputDir(config.output_dir);
    setCfgProxy(config.proxy);
    setCfgDomains(config.domains.join(" "));
    setCfgDurationMs(String(config.duration_ms));
    setCfgCoverDurationMs(String(config.cover_duration_ms));
    setCfgLoop(String(config.loop));
    setCfgResize(config.resize || "pad");
  }, [stateQuery.data]);

  React.useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
    };
  }, []);

  const config = stateQuery.data?.config;
  const jobs = jobsOverride ?? stateQuery.data?.jobs ?? [];
  const resizeStrategies =
    stateQuery.data?.resize_strategies ?? DEFAULT_RESIZE_STRATEGIES;
  const defaultResizeLabel =
    resizeStrategies.find((s) => s.value === (config?.resize || cfgResize))
      ?.label ?? "居中留白";

  // 活跃任务状态轮询
  const activeJobIdsKey = jobs
    .filter((job) => isMangaJobActive(job.status))
    .map((job) => job.id)
    .join(",");

  React.useEffect(() => {
    if (!activeJobIdsKey) return;
    const activeIds = activeJobIdsKey
      .split(",")
      .map((item) => Number(item))
      .filter((id) => Number.isFinite(id) && id > 0);
    if (activeIds.length === 0) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight: AbortController | null = null;

    const schedule = () => {
      if (cancelled || document.hidden) return;
      timer = setTimeout(() => {
        void pollOnce();
      }, 1000);
    };

    const pollOnce = async () => {
      if (cancelled || document.hidden) return;
      inFlight = new AbortController();
      let finishedAny = false;
      const updates = new Map<number, MangaJob>();

      for (const id of activeIds) {
        if (cancelled) break;
        try {
          const fresh = await fetchMangaJob(apiBaseUrl, id, inFlight.signal);
          updates.set(id, fresh);
          if (!isMangaJobActive(fresh.status)) {
            finishedAny = true;
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") {
            return;
          }
        }
      }

      if (cancelled) return;
      if (updates.size > 0) {
        setJobsOverride((prev) =>
          (prev ?? []).map((job) => updates.get(job.id) ?? job),
        );
      }

      if (finishedAny) {
        void queryClient.invalidateQueries({
          queryKey: ["manga-state", apiBaseUrl],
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
      inFlight?.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [activeJobIdsKey, apiBaseUrl, queryClient]);

  const handleDownloadSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    if (dlSubmitting) return;
    if (!jmid.trim()) {
      setDlError("请输入 JM 车牌号");
      return;
    }
    if (format === "apng" && !downloadCover) {
      setDlError("APNG 格式需要上传一张首图作为动画首帧");
      return;
    }

    setDlError("");
    setDlSubmitting(true);
    setDlUploadPct(0);
    const controller = new AbortController();
    uploadAbortRef.current = controller;

    try {
      const created = await createMangaDownloadJob(apiBaseUrl, {
        jmid: jmid.trim(),
        format,
        cover: downloadCover,
        durationMs: dlDurationMs,
        coverDurationMs: dlCoverDurationMs,
        loop: dlLoop,
        resize: dlResize,
        signal: controller.signal,
        onProgress: (pct) => setDlUploadPct(pct),
      });
      setJobsOverride((prev) => [
        created,
        ...(prev ?? []).filter((j) => j.id !== created.id),
      ]);
      setJmid("");
      setDownloadCover(null);
      if (dlCoverInputRef.current) dlCoverInputRef.current.value = "";
      showToast("已提交漫画下载任务并进入队列", "success");
      void queryClient.invalidateQueries({ queryKey: ["manga-state", apiBaseUrl] });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        const msg = extractApiErrorMessage(err, "提交漫画下载任务失败");
        setDlError(msg);
        showToast(msg, "error");
      }
    } finally {
      uploadAbortRef.current = null;
      setDlSubmitting(false);
      setDlUploadPct(null);
    }
  };

  const handleComposeSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    if (cpSubmitting) return;
    if (!composeCover) {
      setCpError("请先上传首帧封面图片");
      return;
    }
    if (composeFrames.length === 0) {
      setCpError("请至少上传一张帧序列图片");
      return;
    }

    setCpError("");
    setCpSubmitting(true);
    setCpUploadPct(0);
    const controller = new AbortController();
    uploadAbortRef.current = controller;

    try {
      const created = await createMangaComposeJob(apiBaseUrl, {
        cover: composeCover,
        frames: composeFrames,
        durationMs: cpDurationMs,
        coverDurationMs: cpCoverDurationMs,
        loop: cpLoop,
        resize: cpResize,
        signal: controller.signal,
        onProgress: (pct) => setCpUploadPct(pct),
      });
      setJobsOverride((prev) => [
        created,
        ...(prev ?? []).filter((j) => j.id !== created.id),
      ]);
      setComposeCover(null);
      setComposeFrames([]);
      if (cpCoverInputRef.current) cpCoverInputRef.current.value = "";
      if (cpFramesInputRef.current) cpFramesInputRef.current.value = "";
      showToast("已提交 APNG 合成任务并进入队列", "success");
      void queryClient.invalidateQueries({ queryKey: ["manga-state", apiBaseUrl] });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        const msg = extractApiErrorMessage(err, "提交 APNG 合成任务失败");
        setCpError(msg);
        showToast(msg, "error");
      }
    } finally {
      uploadAbortRef.current = null;
      setCpSubmitting(false);
      setCpUploadPct(null);
    }
  };

  const handlePickOutputDir = async () => {
    try {
      const picked = await bridge.pickDirectory({
        title: "选择漫画输出目录",
        defaultPath: cfgOutputDir.trim() || undefined,
      });
      if (picked) {
        setCfgOutputDir(picked);
      }
    } catch (err) {
      showToast(extractApiErrorMessage(err, "打开目录选择器失败"), "error");
    }
  };

  const handleSaveConfig = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingConfig) return;
    setSavingConfig(true);
    try {
      const domainList = cfgDomains
        .split(/[,\s]+/)
        .map((item) => item.trim())
        .filter(Boolean);
      const res = await saveMangaConfig(apiBaseUrl, {
        output_dir: cfgOutputDir.trim(),
        proxy: cfgProxy.trim(),
        domains: domainList,
        duration_ms: Math.max(10, Number(cfgDurationMs) || 500),
        cover_duration_ms: Math.max(10, Number(cfgCoverDurationMs) || 2000),
        loop: Math.max(0, Number(cfgLoop) || 0),
        resize: cfgResize || "pad",
      });
      setCfgOutputDir(res.config.output_dir);
      setCfgProxy(res.config.proxy);
      setCfgDomains(res.config.domains.join(" "));
      setCfgDurationMs(String(res.config.duration_ms));
      setCfgCoverDurationMs(String(res.config.cover_duration_ms));
      setCfgLoop(String(res.config.loop));
      setCfgResize(res.config.resize);
      showToast(res.message, "success");
      void queryClient.invalidateQueries({ queryKey: ["manga-state", apiBaseUrl] });
    } catch (err) {
      showToast(extractApiErrorMessage(err, "保存漫画配置失败"), "error");
    } finally {
      setSavingConfig(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const res = await deleteMangaJob(apiBaseUrl, deleteTarget.id);
      setJobsOverride((prev) =>
        (prev ?? []).filter((job) => job.id !== deleteTarget.id),
      );
      setDeleteTarget(null);
      showToast(res.message, "success");
      void queryClient.invalidateQueries({ queryKey: ["manga-state", apiBaseUrl] });
    } catch (err) {
      showToast(extractApiErrorMessage(err, "删除漫画任务失败"), "error");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      data-testid="manga-page"
      className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg-l0)]"
    >
      <div className="max-w-[1220px] mx-auto p-5 flex flex-col gap-4">
        {/* 顶栏 */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <h1 className="text-[16px] font-semibold text-[var(--text-1)] m-0">
                漫画下载与 APNG 合成
              </h1>
              <Badge tone="neutral">单任务串行队列</Badge>
            </div>
            <p className="text-[12px] text-[var(--text-3)] mt-1 mb-0">
              输入 JM 车牌号批量下载为 PDF / APNG，或将本地封面与帧序列合成为高分辨率 APNG 动画。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {config?.output_dir && bridge.capabilities.revealInFolder && (
              <Button
                variant="default"
                size="xs"
                onClick={() => void bridge.showItemInFolder(config.output_dir)}
                title={config.output_dir}
              >
                <FolderOpen className="w-3.5 h-3.5" />
                打开输出目录
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => void stateQuery.refetch()}
              title="刷新漫画状态与任务队列"
              aria-label="刷新漫画状态与任务队列"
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

        {stateQuery.isError && (
          <div className="rounded-[8px] bg-[var(--red-soft)] border border-[var(--red-border)] px-3.5 py-2.5 text-[12px] text-[var(--red)] flex items-center justify-between gap-2">
            <span>
              读取漫画服务状态失败：{extractApiErrorMessage(stateQuery.error, "请确认本地后端已启动")}
            </span>
            <Button variant="ghost" size="xs" onClick={() => void stateQuery.refetch()}>
              重试
            </Button>
          </div>
        )}

        {/* 左右紧凑双栏：左（任务创建 + 任务队列），右（目录、代理、APNG 默认配置） */}
        <div className="grid grid-cols-1 xl:grid-cols-[1fr_360px] gap-4 items-start">
          {/* 左侧主区 */}
          <div className="flex flex-col gap-4 min-w-0">
            <Card>
              <CardHeader className="py-2.5">
                <div
                  role="tablist"
                  aria-label="漫画工作模式"
                  className="inline-flex items-center p-0.5 rounded-[7px] bg-[var(--bg-l1)] border border-[var(--border)]"
                >
                  <button
                    type="button"
                    role="tab"
                    data-testid="manga-tab-download"
                    aria-selected={mode === "download"}
                    onClick={() => setMode("download")}
                    className={cn(
                      "px-3 py-1 rounded-[5px] text-[12px] font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5",
                      mode === "download"
                        ? "bg-[var(--accent-soft)] text-[var(--text-1)]"
                        : "text-[var(--text-3)] hover:text-[var(--text-2)]",
                    )}
                  >
                    <Download className="w-3.5 h-3.5" />
                    JM 漫画下载
                  </button>
                  <button
                    type="button"
                    role="tab"
                    data-testid="manga-tab-compose"
                    aria-selected={mode === "compose"}
                    onClick={() => setMode("compose")}
                    className={cn(
                      "px-3 py-1 rounded-[5px] text-[12px] font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5",
                      mode === "compose"
                        ? "bg-[var(--accent-soft)] text-[var(--text-1)]"
                        : "text-[var(--text-3)] hover:text-[var(--text-2)]",
                    )}
                  >
                    <Film className="w-3.5 h-3.5" />
                    图片合成 APNG
                  </button>
                </div>
                <span className="text-[11px] text-[var(--text-3)]">
                  输出至 {cfgOutputDir || "默认 manga_downloads/"}
                </span>
              </CardHeader>

              <CardContent>
                {mode === "download" ? (
                  <form
                    data-testid="manga-download-form"
                    onSubmit={(e) => void handleDownloadSubmit(e)}
                    className="flex flex-col gap-3"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor="manga-jmid-input"
                          className="text-[11.5px] text-[var(--text-2)]"
                        >
                          JM 车牌号
                        </label>
                        <Input
                          id="manga-jmid-input"
                          data-testid="manga-jmid-input"
                          value={jmid}
                          onChange={(e) => setJmid(e.target.value)}
                          placeholder="如 422866"
                          disabled={dlSubmitting}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor="manga-format-select"
                          className="text-[11.5px] text-[var(--text-2)]"
                        >
                          输出格式
                        </label>
                        <Select
                          id="manga-format-select"
                          data-testid="manga-format-select"
                          value={format}
                          onChange={(e) =>
                            setFormat(e.target.value === "apng" ? "apng" : "pdf")
                          }
                          disabled={dlSubmitting}
                        >
                          <option value="pdf">PDF 归档</option>
                          <option value="apng">APNG 动画（需首图）</option>
                        </Select>
                      </div>
                    </div>

                    {format === "apng" && (
                      <div className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border)] p-3 flex flex-col gap-2.5">
                        <label className="rounded-[7px] border border-dashed border-[var(--border-hover)] hover:border-[var(--accent-border)] bg-[var(--bg-l0)] px-3 py-2.5 flex items-center gap-2.5 cursor-pointer">
                          <ImagePlus className="w-4 h-4 text-[var(--accent)] shrink-0" />
                          <div className="min-w-0 flex-1">
                            <div className="text-[12px] font-medium text-[var(--text-1)] truncate">
                              {downloadCover ? downloadCover.name : "上传 APNG 首图（必填）"}
                            </div>
                            <div className="text-[11px] text-[var(--text-3)]">
                              将作为动态漫画第一帧显示
                            </div>
                          </div>
                          <input
                            ref={dlCoverInputRef}
                            data-testid="manga-download-cover-input"
                            type="file"
                            accept="image/*"
                            disabled={dlSubmitting}
                            onChange={(e) =>
                              setDownloadCover(e.target.files?.[0] ?? null)
                            }
                            className="sr-only"
                          />
                        </label>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] text-[var(--text-3)]">
                              每帧时长 (ms)
                            </label>
                            <Input
                              type="number"
                              min={10}
                              max={60000}
                              value={dlDurationMs}
                              onChange={(e) => setDlDurationMs(e.target.value)}
                              placeholder={cfgDurationMs}
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] text-[var(--text-3)]">
                              首帧时长 (ms)
                            </label>
                            <Input
                              type="number"
                              min={10}
                              max={60000}
                              value={dlCoverDurationMs}
                              onChange={(e) => setDlCoverDurationMs(e.target.value)}
                              placeholder={cfgCoverDurationMs}
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] text-[var(--text-3)]">
                              循环次数
                            </label>
                            <Input
                              type="number"
                              min={0}
                              max={9999}
                              value={dlLoop}
                              onChange={(e) => setDlLoop(e.target.value)}
                              placeholder="0 = 无限"
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] text-[var(--text-3)]">
                              尺寸策略
                            </label>
                            <Select
                              value={dlResize}
                              onChange={(e) => setDlResize(e.target.value)}
                            >
                              <option value="">默认（{defaultResizeLabel}）</option>
                              {resizeStrategies.map((s) => (
                                <option key={s.value} value={s.value}>
                                  {s.label}
                                </option>
                              ))}
                            </Select>
                          </div>
                        </div>
                      </div>
                    )}

                    {dlUploadPct !== null && (
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center justify-between text-[11px] text-[var(--text-2)]">
                          <span>正在提交下载任务...</span>
                          <span className="mono-num text-[var(--accent)]">
                            {dlUploadPct}%
                          </span>
                        </div>
                        <div className="h-[5px] rounded-full bg-[var(--bg-l1)] overflow-hidden">
                          <div
                            className="h-full bg-[var(--accent)] transition-[width] duration-150"
                            style={{ width: `${dlUploadPct}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {dlError && (
                      <div
                        role="alert"
                        className="rounded-[7px] bg-[var(--red-soft)] border border-[var(--red-border)] px-3 py-2 text-[11.5px] text-[var(--red)] flex items-center gap-1.5"
                      >
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>{dlError}</span>
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-[11px] text-[var(--text-3)]">
                        提交后将在后台串行下载并自动合成产物
                      </span>
                      <Button
                        data-testid="manga-download-submit-btn"
                        type="submit"
                        variant="primary"
                        size="sm"
                        disabled={dlSubmitting}
                      >
                        <Download className="w-3.5 h-3.5" />
                        {dlSubmitting ? "正在提交..." : "开始下载"}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <form
                    data-testid="manga-compose-form"
                    onSubmit={(e) => void handleComposeSubmit(e)}
                    className="flex flex-col gap-3"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="rounded-[8px] border border-dashed border-[var(--border-hover)] hover:border-[var(--accent-border)] bg-[var(--bg-l1)] p-3 flex items-center gap-2.5 cursor-pointer">
                        <ImagePlus className="w-4 h-4 text-[var(--accent)] shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="text-[12px] font-medium text-[var(--text-1)] truncate">
                            {composeCover ? composeCover.name : "上传首帧封面"}
                          </div>
                          <div className="text-[11px] text-[var(--text-3)]">
                            动画第一帧（必填）
                          </div>
                        </div>
                        <input
                          ref={cpCoverInputRef}
                          data-testid="manga-compose-cover-input"
                          type="file"
                          accept="image/*"
                          disabled={cpSubmitting}
                          onChange={(e) =>
                            setComposeCover(e.target.files?.[0] ?? null)
                          }
                          className="sr-only"
                        />
                      </label>

                      <label className="rounded-[8px] border border-dashed border-[var(--border-hover)] hover:border-[var(--accent-border)] bg-[var(--bg-l1)] p-3 flex items-center gap-2.5 cursor-pointer">
                        <Film className="w-4 h-4 text-[var(--accent)] shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="text-[12px] font-medium text-[var(--text-1)] truncate">
                            {composeFrames.length > 0
                              ? `已选择 ${composeFrames.length} 张帧图片`
                              : "上传帧序列图片"}
                          </div>
                          <div className="text-[11px] text-[var(--text-3)]">
                            支持多选，按文件名排序合成
                          </div>
                        </div>
                        <input
                          ref={cpFramesInputRef}
                          data-testid="manga-compose-frames-input"
                          type="file"
                          accept="image/*"
                          multiple
                          disabled={cpSubmitting}
                          onChange={(e) =>
                            setComposeFrames(Array.from(e.target.files ?? []))
                          }
                          className="sr-only"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--text-3)]">
                          每帧时长 (ms)
                        </label>
                        <Input
                          type="number"
                          min={10}
                          max={60000}
                          value={cpDurationMs}
                          onChange={(e) => setCpDurationMs(e.target.value)}
                          placeholder={cfgDurationMs}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--text-3)]">
                          首帧时长 (ms)
                        </label>
                        <Input
                          type="number"
                          min={10}
                          max={60000}
                          value={cpCoverDurationMs}
                          onChange={(e) => setCpCoverDurationMs(e.target.value)}
                          placeholder={cfgCoverDurationMs}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--text-3)]">
                          循环次数
                        </label>
                        <Input
                          type="number"
                          min={0}
                          max={9999}
                          value={cpLoop}
                          onChange={(e) => setCpLoop(e.target.value)}
                          placeholder="0 = 无限"
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--text-3)]">
                          尺寸策略
                        </label>
                        <Select
                          value={cpResize}
                          onChange={(e) => setCpResize(e.target.value)}
                        >
                          <option value="">默认（{defaultResizeLabel}）</option>
                          {resizeStrategies.map((s) => (
                            <option key={s.value} value={s.value}>
                              {s.label}
                            </option>
                          ))}
                        </Select>
                      </div>
                    </div>

                    {cpUploadPct !== null && (
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center justify-between text-[11px] text-[var(--text-2)]">
                          <span>正在上传素材并创建合成任务...</span>
                          <span className="mono-num text-[var(--accent)]">
                            {cpUploadPct}%
                          </span>
                        </div>
                        <div className="h-[5px] rounded-full bg-[var(--bg-l1)] overflow-hidden">
                          <div
                            className="h-full bg-[var(--accent)] transition-[width] duration-150"
                            style={{ width: `${cpUploadPct}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {cpError && (
                      <div
                        role="alert"
                        className="rounded-[7px] bg-[var(--red-soft)] border border-[var(--red-border)] px-3 py-2 text-[11.5px] text-[var(--red)] flex items-center gap-1.5"
                      >
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>{cpError}</span>
                      </div>
                    )}

                    <div className="flex items-center justify-end pt-0.5">
                      <Button
                        data-testid="manga-compose-submit-btn"
                        type="submit"
                        variant="primary"
                        size="sm"
                        disabled={cpSubmitting}
                      >
                        <Film className="w-3.5 h-3.5" />
                        {cpSubmitting ? "正在上传合成..." : "开始合成 APNG"}
                      </Button>
                    </div>
                  </form>
                )}
              </CardContent>
            </Card>

            {/* 任务队列 */}
            <Card data-testid="manga-jobs-section">
              <CardHeader>
                <CardTitle>
                  <BookOpen className="w-4 h-4 text-[var(--accent)]" />
                  漫画任务队列
                  <Badge tone="neutral" className="mono-num">
                    {jobs.length}
                  </Badge>
                </CardTitle>
                {activeJobIdsKey && (
                  <StatusPill tone="sky" pulse>
                    实时跟踪进度
                  </StatusPill>
                )}
              </CardHeader>
              <CardContent className="flex flex-col gap-2.5">
                {stateQuery.isLoading && jobs.length === 0 ? (
                  <div className="py-8 flex justify-center">
                    <Spinner label="正在读取漫画任务..." />
                  </div>
                ) : jobs.length === 0 ? (
                  <EmptyState
                    icon={<BookOpen className="w-5 h-5" />}
                    title="还没有漫画任务"
                    description="在上方提交 JM 漫画下载或本地图片合成后，将在此实时显示进度并提供下载。"
                  />
                ) : (
                  jobs.map((job) => {
                    const downloadUrl = buildMangaDownloadUrl(apiBaseUrl, job.id);
                    return (
                      <article
                        key={job.id}
                        data-testid={`manga-job-${job.id}`}
                        className="rounded-[9px] bg-[var(--bg-l1)] border border-[var(--border)] p-3 flex flex-col gap-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <StatusPill
                                tone={getJobTone(job.status)}
                                pulse={job.status === "running"}
                              >
                                {job.status_label || job.status}
                              </StatusPill>
                              <h3
                                className="text-[13px] font-medium text-[var(--text-1)] m-0 truncate"
                                title={job.title}
                              >
                                {job.title}
                              </h3>
                            </div>
                            <div className="text-[11.5px] text-[var(--text-2)] mt-1 flex items-center gap-1.5 flex-wrap mono-num">
                              <span>{job.kind_label}</span>
                              <span className="text-[var(--text-3)]">·</span>
                              <Badge tone="accent" className="py-0 text-[10.5px]">
                                {job.format_label}
                              </Badge>
                              {job.jmid && (
                                <>
                                  <span className="text-[var(--text-3)]">·</span>
                                  <span>JM{job.jmid}</span>
                                </>
                              )}
                              {job.output_size > 0 && (
                                <>
                                  <span className="text-[var(--text-3)]">·</span>
                                  <span>{formatSizeMb(job.output_size)}</span>
                                </>
                              )}
                            </div>
                            <div className="text-[11px] text-[var(--text-3)] mt-0.5">
                              {job.progress_label || `创建于 ${job.created_at || "-"}`}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {job.can_download && (
                              <a
                                data-testid={`manga-job-download-${job.id}`}
                                href={downloadUrl}
                                download
                                className="h-[24px] px-2 rounded-[5px] text-[11px] font-medium inline-flex items-center gap-1 bg-[var(--accent)] text-[#0E0C16] hover:bg-[var(--accent-hover)] transition-colors no-underline"
                              >
                                <Download className="w-3 h-3" />
                                下载 {job.format_label}
                              </a>
                            )}
                            {job.can_delete && (
                              <Button
                                data-testid={`manga-job-delete-${job.id}`}
                                variant="danger"
                                size="xs"
                                onClick={() => setDeleteTarget(job)}
                              >
                                <Trash2 className="w-3 h-3" />
                                删除
                              </Button>
                            )}
                          </div>
                        </div>

                        {job.error_message && (
                          <div className="rounded-[7px] bg-[var(--red-soft)] border border-[var(--red-border)] px-2.5 py-1.5 text-[11.5px] text-[var(--red)]">
                            {job.error_message}
                          </div>
                        )}
                      </article>
                    );
                  })
                )}
              </CardContent>
            </Card>
          </div>

          {/* 右侧下载目录、代理与 APNG 默认配置 */}
          <Card data-testid="manga-config-card">
            <CardHeader>
              <CardTitle>
                <SlidersHorizontal className="w-4 h-4 text-[var(--accent)]" />
                下载与 APNG 默认配置
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(e) => void handleSaveConfig(e)}
                className="flex flex-col gap-3"
              >
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="manga-cfg-outdir"
                    className="text-[11.5px] text-[var(--text-2)]"
                  >
                    下载输出目录
                  </label>
                  <div className="flex items-center gap-1.5">
                    <Input
                      id="manga-cfg-outdir"
                      data-testid="manga-config-output-dir"
                      value={cfgOutputDir}
                      onChange={(e) => setCfgOutputDir(e.target.value)}
                      placeholder="留空则使用默认 manga_downloads/"
                      className="flex-1 min-w-0"
                    />
                    {bridge.capabilities.nativeFileDialogs && (
                      <Button
                        type="button"
                        data-testid="manga-pick-dir-btn"
                        variant="default"
                        size="sm"
                        onClick={() => void handlePickOutputDir()}
                        title="通过原生目录选择器挑选输出目录"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        浏览
                      </Button>
                    )}
                  </div>
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="manga-cfg-proxy"
                    className="text-[11.5px] text-[var(--text-2)]"
                  >
                    HTTP 代理（可选）
                  </label>
                  <Input
                    id="manga-cfg-proxy"
                    data-testid="manga-config-proxy"
                    value={cfgProxy}
                    onChange={(e) => setCfgProxy(e.target.value)}
                    placeholder="如 http://127.0.0.1:7890"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="manga-cfg-domains"
                    className="text-[11.5px] text-[var(--text-2)]"
                  >
                    镜像域名列表（空格分隔，留空自动解析）
                  </label>
                  <Input
                    id="manga-cfg-domains"
                    value={cfgDomains}
                    onChange={(e) => setCfgDomains(e.target.value)}
                    placeholder="多个域名用空格分隔"
                  />
                </div>

                <div className="pt-1 border-t border-[var(--border-subtle)] grid grid-cols-2 gap-2.5">
                  <div className="flex flex-col gap-1">
                    <label className="text-[11px] text-[var(--text-2)]">
                      默认每帧时长 (ms)
                    </label>
                    <Input
                      type="number"
                      min={10}
                      max={60000}
                      value={cfgDurationMs}
                      onChange={(e) => setCfgDurationMs(e.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="text-[11px] text-[var(--text-2)]">
                      默认首帧时长 (ms)
                    </label>
                    <Input
                      type="number"
                      min={10}
                      max={60000}
                      value={cfgCoverDurationMs}
                      onChange={(e) => setCfgCoverDurationMs(e.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="text-[11px] text-[var(--text-2)]">
                      默认循环次数
                    </label>
                    <Input
                      type="number"
                      min={0}
                      max={9999}
                      value={cfgLoop}
                      onChange={(e) => setCfgLoop(e.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="text-[11px] text-[var(--text-2)]">
                      默认尺寸策略
                    </label>
                    <Select
                      data-testid="manga-config-resize"
                      value={cfgResize}
                      onChange={(e) => setCfgResize(e.target.value)}
                    >
                      {resizeStrategies.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>

                <Button
                  data-testid="manga-config-save-btn"
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={savingConfig}
                  className="w-full mt-1"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingConfig ? "正在保存..." : "保存漫画配置"}
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* 删除确认框 */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <DialogContent className="max-w-[400px]">
          <DialogHeader>
            <DialogTitle>确认删除漫画任务</DialogTitle>
            <DialogDescription>
              确认删除「{deleteTarget?.title}」？该任务及其本地生成的产物文件将被一并清理。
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
              data-testid="manga-delete-confirm-btn"
              variant="danger"
              size="sm"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? "删除中..." : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
