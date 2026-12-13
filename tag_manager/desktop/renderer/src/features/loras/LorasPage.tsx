import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Copy,
  FilePlus2,
  ImagePlus,
  Layers,
  LayoutGrid,
  List as ListIcon,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Drawer,
  EmptyState,
  Input,
  Spinner,
  Textarea,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { readSafetensorsHeaderFromBlob } from "../../platform/bridge";
import { useShell } from "../../shell/ShellContext";
import {
  applyLoraCivitai,
  deleteLoraCard,
  fetchLoras,
  getLoraPreviewUrl,
  parseLoraHeader,
  parseValidTagFrequency,
  patchLoraCard,
  uploadLoraPreview,
  type LoraCard,
} from "./api";

const LORA_PAGE_LIMIT = 60;

interface LoraDrawerDraft {
  id: number;
  name: string;
  filename: string;
  net_dim: string;
  net_algo: string;
  preview_image: string;
  tag_frequency: string;
  base_model: string;
  suggested_weight: string;
  trigger_words: string;
  notes: string;
  civitai_text: string;
}

function readBlobAsText(file: Blob): Promise<string> {
  if (typeof file.text === "function") {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsText(file, "utf-8");
  });
}

function stripLoraMetaStem(filename: string): string {
  return filename
    .replace(/\.civitai\.info$/i, "")
    .replace(/\.preview\.(png|jpe?g|webp)$/i, "")
    .replace(/\.[^.]+$/, "")
    .trim();
}

function GeometricLoraPlaceholder({ label }: { label: string }) {
  return (
    <div
      data-testid="lora-geometric-placeholder"
      className="w-full h-full bg-[#13121C] relative overflow-hidden flex flex-col items-center justify-center gap-1.5 select-none"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 120 80"
        className="w-full h-full absolute inset-0 opacity-35"
        preserveAspectRatio="xMidYMid slice"
      >
        <defs>
          <pattern
            id="lora-geo-grid"
            width="20"
            height="20"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M 20 0 L 0 0 0 20"
              fill="none"
              stroke="rgba(159, 133, 247, 0.22)"
              strokeWidth="0.6"
            />
          </pattern>
        </defs>
        <rect width="120" height="80" fill="url(#lora-geo-grid)" />
        <polygon
          points="60,12 88,40 60,68 32,40"
          fill="rgba(159, 133, 247, 0.08)"
          stroke="rgba(159, 133, 247, 0.35)"
          strokeWidth="1"
        />
        <polygon
          points="60,22 78,40 60,58 42,40"
          fill="none"
          stroke="rgba(226, 222, 245, 0.16)"
          strokeWidth="0.8"
        />
      </svg>
      <Layers className="w-5 h-5 text-[var(--accent)]/80 relative z-10" strokeWidth={1.6} />
      <span className="relative z-10 mono-num text-[10px] tracking-[0.08em] uppercase text-[var(--text-3)]">
        {label || "LoRA"}
      </span>
    </div>
  );
}

/**
 * 原生 LoRA 库页面（/loras）：
 * - Desktop 原生文件框 / Web 浏览器切片均只读 safetensors 文件头，绝不将大权重读入内存
 * - 克制淡紫暗色卡片与列表双视图、空词频自动隐藏、右侧 Drawer 检视编辑与预览图上传
 */
export function LorasPage() {
  const { bridge, apiBaseUrl } = useShell();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const [searchInput, setSearchInput] = React.useState("");
  const [debouncedQ, setDebouncedQ] = React.useState("");
  const [baseModelFilter, setBaseModelFilter] = React.useState("");
  const [viewMode, setViewMode] = React.useState<"grid" | "list">("grid");
  const [offset, setOffset] = React.useState(0);
  const [cards, setCards] = React.useState<LoraCard[]>([]);
  const [importing, setImporting] = React.useState(false);
  const [importHint, setImportHint] = React.useState("");
  const [dragActive, setDragActive] = React.useState(false);

  const [drawer, setDrawer] = React.useState<LoraDrawerDraft | null>(null);
  const [savingDrawer, setSavingDrawer] = React.useState(false);
  const [uploadingPreview, setUploadingPreview] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<{
    id: number;
    name: string;
  } | null>(null);
  const [deleting, setDeleting] = React.useState(false);

  const supplementInputRef = React.useRef<HTMLInputElement | null>(null);
  const drawerPreviewInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQ(searchInput.trim());
    }, 180);
    return () => clearTimeout(timer);
  }, [searchInput]);

  React.useEffect(() => {
    setOffset(0);
  }, [debouncedQ, baseModelFilter]);

  const lorasQuery = useQuery({
    queryKey: ["loras-list", apiBaseUrl, debouncedQ, baseModelFilter, offset],
    queryFn: () =>
      fetchLoras(apiBaseUrl, {
        q: debouncedQ,
        base_model: baseModelFilter,
        offset,
        limit: LORA_PAGE_LIMIT,
      }),
    retry: 0,
  });

  React.useEffect(() => {
    if (!lorasQuery.data) return;
    if (offset === 0) {
      setCards(lorasQuery.data.rows);
    } else {
      setCards((prev) => {
        const seen = new Set(prev.map((c) => c.id));
        const extra = lorasQuery.data.rows.filter((c) => !seen.has(c.id));
        return [...prev, ...extra];
      });
    }
  }, [lorasQuery.data, offset]);

  const invalidateLoras = React.useCallback(() => {
    setOffset(0);
    void queryClient.invalidateQueries({ queryKey: ["loras-list"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  }, [queryClient]);

  const baseModels = lorasQuery.data?.base_models ?? [];
  const totalCount = lorasQuery.data?.total ?? cards.length;
  const hasMore = Boolean(lorasQuery.data?.has_more);
  const nextOffset = lorasQuery.data?.next_offset ?? null;

  const totalAcrossBaseModels = React.useMemo(() => {
    const summed = baseModels.reduce((acc, item) => acc + item.count, 0);
    return summed > 0 ? summed : totalCount;
  }, [baseModels, totalCount]);

  const hasUnknownPill = baseModels.some((b) => b.name === "__unknown__");

  const openDrawerForCard = (card: LoraCard) => {
    setDrawer({
      id: card.id,
      name: card.name,
      filename: card.filename || "",
      net_dim: card.net_dim || "",
      net_algo: card.net_algo || "",
      preview_image: card.preview_image || "",
      tag_frequency: card.tag_frequency || "",
      base_model: card.base_model || "未知",
      suggested_weight: String(
        Number.isFinite(Number(card.suggested_weight))
          ? Number(card.suggested_weight).toFixed(2)
          : "0.80",
      ),
      trigger_words: card.trigger_words || "",
      notes: card.notes || "",
      civitai_text: card.civitai_text || "",
    });
  };

  // 导入 .safetensors（Desktop 走原生对话框只读头，Web 走浏览器切片只读头）
  const handleImportSafetensors = async () => {
    setImporting(true);
    setImportHint("正在读取 .safetensors 文件头...");
    try {
      const headers = await bridge.pickAndReadSafetensorsHeaders(true);
      if (headers.length === 0) return;
      let okCount = 0;
      let failCount = 0;
      for (const item of headers) {
        setImportHint(`解析 ${item.filename}...`);
        try {
          await parseLoraHeader(apiBaseUrl, item);
          okCount += 1;
        } catch (err) {
          failCount += 1;
          showToast(
            `${item.filename}：${extractApiErrorMessage(err, "解析失败")}`,
            "error",
          );
        }
      }
      if (okCount > 0) {
        showToast(
          `成功导入 ${okCount} 个 LoRA 头部元数据${failCount ? `，失败 ${failCount} 个` : ""}`,
          "success",
        );
        invalidateLoras();
      }
    } catch (err) {
      showToast(
        extractApiErrorMessage(err, "读取 .safetensors 文件头失败"),
        "error",
      );
    } finally {
      setImporting(false);
      setImportHint("");
    }
  };

  // 批量补充 .civitai.info / .json 与预览图
  const handleBatchSupplementFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const safetensorsFiles = files.filter((f) =>
      f.name.toLowerCase().endsWith(".safetensors"),
    );
    const civitaiFiles = files.filter((f) =>
      /\.(civitai\.info|json)$/i.test(f.name),
    );
    const imageFiles = files.filter((f) =>
      /\.(png|jpe?g|webp)$/i.test(f.name),
    );

    setImporting(true);
    let parsedCount = 0;
    let civitaiOk = 0;
    let previewOk = 0;
    let skipped = 0;

    try {
      const knownCardsMap = new Map<string, LoraCard>();
      for (const c of cards) {
        knownCardsMap.set(c.name.toLowerCase(), c);
      }

      for (const f of safetensorsFiles) {
        setImportHint(`切片解析 ${f.name}...`);
        try {
          const header = await readSafetensorsHeaderFromBlob(f);
          const res = await parseLoraHeader(apiBaseUrl, header);
          knownCardsMap.set(res.card.name.toLowerCase(), res.card);
          parsedCount += 1;
        } catch (err) {
          showToast(
            `${f.name}：${extractApiErrorMessage(err, "解析失败")}`,
            "error",
          );
        }
      }

      for (const f of civitaiFiles) {
        const name = stripLoraMetaStem(f.name);
        setImportHint(`合并 Civitai 信息：${f.name}...`);
        try {
          const res = await applyLoraCivitai(apiBaseUrl, {
            name,
            civitai_text: await readBlobAsText(f),
          });
          knownCardsMap.set(res.card.name.toLowerCase(), res.card);
          civitaiOk += 1;
        } catch {
          skipped += 1;
        }
      }

      for (const f of imageFiles) {
        const stem = stripLoraMetaStem(f.name).toLowerCase();
        const target = knownCardsMap.get(stem);
        if (!target) {
          skipped += 1;
          continue;
        }
        setImportHint(`上传预览图：${f.name}...`);
        try {
          await uploadLoraPreview(apiBaseUrl, target.id, f);
          previewOk += 1;
        } catch {
          skipped += 1;
        }
      }

      const parts: string[] = [];
      if (parsedCount > 0) parts.push(`解析 ${parsedCount} 个 LoRA`);
      if (civitaiOk > 0) parts.push(`合并 ${civitaiOk} 份 Civitai 信息`);
      if (previewOk > 0) parts.push(`上传 ${previewOk} 张预览图`);
      if (skipped > 0) parts.push(`跳过 ${skipped} 项未匹配`);

      if (parts.length > 0) {
        showToast(parts.join("，"), parsedCount + civitaiOk + previewOk > 0 ? "success" : "warning");
        invalidateLoras();
      }
    } finally {
      setImporting(false);
      setImportHint("");
      if (supplementInputRef.current) {
        supplementInputRef.current.value = "";
      }
    }
  };

  const handleSaveDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!drawer) return;
    const weightNum = Number(drawer.suggested_weight);
    if (!Number.isFinite(weightNum) || weightNum < 0 || weightNum > 3) {
      showToast("建议权重请输入 0.00 ~ 3.00 之间的数字", "warning");
      return;
    }
    setSavingDrawer(true);
    try {
      const updated = await patchLoraCard(apiBaseUrl, drawer.id, {
        suggested_weight: Number(weightNum.toFixed(2)),
        trigger_words: drawer.trigger_words.trim(),
        base_model: drawer.base_model.trim(),
        notes: drawer.notes.trim(),
        civitai_text: drawer.civitai_text.trim(),
      });
      setCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      openDrawerForCard(updated);
      showToast(`已保存 LoRA「${updated.name}」的修改`, "success");
      invalidateLoras();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "保存 LoRA 修改失败"), "error");
    } finally {
      setSavingDrawer(false);
    }
  };

  const handleUploadDrawerPreview = async (file: File | undefined) => {
    if (!file || !drawer) return;
    setUploadingPreview(true);
    try {
      const res = await uploadLoraPreview(apiBaseUrl, drawer.id, file);
      setCards((prev) =>
        prev.map((c) => (c.id === res.card.id ? res.card : c)),
      );
      setDrawer((prev) =>
        prev ? { ...prev, preview_image: res.card.preview_image } : prev,
      );
      showToast("预览图已更新", "success");
      invalidateLoras();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "上传预览图失败"), "error");
    } finally {
      setUploadingPreview(false);
      if (drawerPreviewInputRef.current) {
        drawerPreviewInputRef.current.value = "";
      }
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteLoraCard(apiBaseUrl, deleteTarget.id);
      setCards((prev) => prev.filter((c) => c.id !== deleteTarget.id));
      if (drawer?.id === deleteTarget.id) {
        setDrawer(null);
      }
      showToast(`已删除 LoRA 卡「${deleteTarget.name}」`, "success");
      setDeleteTarget(null);
      invalidateLoras();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "删除 LoRA 卡失败"), "error");
    } finally {
      setDeleting(false);
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    const ok = await bridge.copyText(text);
    showToast(ok ? `已复制${label}` : "复制失败", ok ? "success" : "warning");
  };

  const drawerTagFreq = React.useMemo(
    () => (drawer ? parseValidTagFrequency(drawer.tag_frequency) : []),
    [drawer],
  );

  return (
    <div
      data-testid="loras-page"
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        if (e.dataTransfer.files?.length) {
          void handleBatchSupplementFiles(e.dataTransfer.files);
        }
      }}
      className={cn(
        "flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-l0)] relative",
        dragActive && "ring-2 ring-inset ring-[var(--accent)]",
      )}
    >
      {/* 顶部工具栏 */}
      <header className="shrink-0 px-4 py-2.5 bg-[var(--bg-l1)] border-b border-[var(--border)] flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <Layers className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <h1 className="text-[13.5px] font-semibold text-[var(--text-1)] m-0 whitespace-nowrap">
              LoRA 库
            </h1>
            <Badge tone="neutral" className="mono-num">
              {totalCount} 张
            </Badge>
            <div className="relative w-[220px] sm:w-[260px]">
              <Search className="w-3.5 h-3.5 text-[var(--text-3)] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <Input
                data-testid="loras-search-input"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="搜索 LoRA 名称、触发词或备注..."
                className="pl-8 h-[28px]"
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap shrink-0">
            {/* 网格 / 列表切换 */}
            <div className="inline-flex items-center rounded-[6px] bg-[var(--bg-l0)] border border-[var(--border)] p-0.5">
              <button
                type="button"
                aria-label="网格视图"
                data-testid="loras-view-grid"
                onClick={() => setViewMode("grid")}
                className={cn(
                  "h-[24px] px-2 rounded-[4px] inline-flex items-center gap-1 text-[11px] cursor-pointer",
                  viewMode === "grid"
                    ? "bg-[var(--bg-l2)] text-[var(--text-1)] font-medium"
                    : "text-[var(--text-3)] hover:text-[var(--text-2)]",
                )}
              >
                <LayoutGrid className="w-3 h-3" />
                网格
              </button>
              <button
                type="button"
                aria-label="列表视图"
                data-testid="loras-view-list"
                onClick={() => setViewMode("list")}
                className={cn(
                  "h-[24px] px-2 rounded-[4px] inline-flex items-center gap-1 text-[11px] cursor-pointer",
                  viewMode === "list"
                    ? "bg-[var(--bg-l2)] text-[var(--text-1)] font-medium"
                    : "text-[var(--text-3)] hover:text-[var(--text-2)]",
                )}
              >
                <ListIcon className="w-3 h-3" />
                列表
              </button>
            </div>

            <Button
              variant="default"
              size="sm"
              data-testid="loras-supplement-btn"
              disabled={importing}
              onClick={() => supplementInputRef.current?.click()}
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              批量补充 .civitai.info / 预览图
            </Button>
            <input
              ref={supplementInputRef}
              type="file"
              multiple
              accept=".civitai.info,.json,.png,.jpg,.jpeg,.webp"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) {
                  void handleBatchSupplementFiles(e.target.files);
                }
              }}
            />

            <Button
              variant="primary"
              size="sm"
              data-testid="loras-import-safetensors-btn"
              disabled={importing}
              onClick={() => void handleImportSafetensors()}
            >
              <Upload className="w-3.5 h-3.5" />
              {importing ? "解析中..." : "导入 .safetensors"}
            </Button>
          </div>
        </div>

        {/* 底模筛选胶囊条 */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              data-testid="lora-base-filter-all"
              onClick={() => setBaseModelFilter("")}
              className={cn(
                "h-[24px] px-2.5 rounded-[6px] text-[11px] border cursor-pointer transition-colors mono-num",
                !baseModelFilter
                  ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] font-medium"
                  : "bg-[var(--bg-l2)] border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)]",
              )}
            >
              全部 ({totalAcrossBaseModels})
            </button>
            {baseModels.map((bm) => (
              <button
                key={bm.name}
                type="button"
                data-testid={`lora-base-filter-${bm.name}`}
                onClick={() => setBaseModelFilter(bm.name)}
                className={cn(
                  "h-[24px] px-2.5 rounded-[6px] text-[11px] border cursor-pointer transition-colors mono-num",
                  baseModelFilter === bm.name
                    ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] font-medium"
                    : "bg-[var(--bg-l2)] border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)]",
                )}
              >
                {bm.name === "__unknown__" ? "未知底模" : bm.name}
                {bm.count > 0 ? ` (${bm.count})` : ""}
              </button>
            ))}
            {!hasUnknownPill && (
              <button
                type="button"
                data-testid="lora-base-filter-未知"
                onClick={() => setBaseModelFilter("__unknown__")}
                className={cn(
                  "h-[24px] px-2.5 rounded-[6px] text-[11px] border cursor-pointer transition-colors",
                  baseModelFilter === "__unknown__"
                    ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] font-medium"
                    : "bg-transparent border-[var(--border-subtle)] text-[var(--text-3)] hover:text-[var(--text-2)]",
                )}
              >
                未知底模
              </button>
            )}
          </div>

          {importHint && (
            <span className="text-[11px] text-[var(--accent)] mono-num">
              {importHint}
            </span>
          )}
        </div>
      </header>

      {/* 主内容区 */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        {lorasQuery.isLoading && cards.length === 0 ? (
          <div className="py-14 flex justify-center">
            <Spinner size="md" label="正在加载 LoRA 模型库..." />
          </div>
        ) : lorasQuery.isError ? (
          <EmptyState
            icon={<Layers className="w-4 h-4" />}
            title="加载 LoRA 库失败"
            description={extractApiErrorMessage(
              lorasQuery.error,
              "请确认 FastAPI 后端服务已就绪",
            )}
            action={
              <Button
                variant="default"
                size="xs"
                onClick={() => void lorasQuery.refetch()}
              >
                重试
              </Button>
            }
          />
        ) : cards.length === 0 ? (
          <EmptyState
            icon={<Layers className="w-4 h-4" />}
            title="暂无匹配的 LoRA 模型卡"
            description="点击右上角「导入 .safetensors」或将文件直接拖入窗口（仅只读解析文件头，大权重不占内存不过网）。"
            action={
              <Button
                variant="primary"
                size="xs"
                onClick={() => void handleImportSafetensors()}
              >
                导入 .safetensors
              </Button>
            }
          />
        ) : viewMode === "grid" ? (
          <div
            data-testid="loras-card-grid"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-3"
          >
            {cards.map((card) => {
              const freqEntries = parseValidTagFrequency(card.tag_frequency);
              const previewUrl = getLoraPreviewUrl(apiBaseUrl, card.preview_image);
              const isSelected = drawer?.id === card.id;
              const weightStr = Number.isFinite(Number(card.suggested_weight))
                ? Number(card.suggested_weight).toFixed(2)
                : "0.80";

              return (
                <article
                  key={card.id}
                  data-testid={`lora-card-${card.id}`}
                  onClick={() => openDrawerForCard(card)}
                  className={cn(
                    "rounded-[10px] bg-[var(--bg-l2)] border overflow-hidden flex flex-col cursor-pointer transition-colors hover:border-[var(--border-hover)] hover:bg-[var(--bg-l2-hover)]",
                    isSelected
                      ? "border-[var(--accent-border)]"
                      : "border-[var(--border)]",
                  )}
                >
                  {/* 预览图 / 几何占位 */}
                  <div className="h-[132px] relative bg-[#13121C] border-b border-[var(--border-subtle)] overflow-hidden">
                    {previewUrl ? (
                      <img
                        src={previewUrl}
                        alt={card.name}
                        loading="lazy"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <GeometricLoraPlaceholder
                        label={card.base_model || "LoRA"}
                      />
                    )}
                    <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-1 pointer-events-none">
                      <Badge tone="accent" className="bg-[#111018]/85 backdrop-blur-xs">
                        {card.base_model || "未知"}
                      </Badge>
                      {(card.net_dim || card.net_algo) && (
                        <Badge
                          tone="neutral"
                          className="mono-num text-[10px] bg-[#111018]/85"
                        >
                          {[
                            card.net_dim ? `dim ${card.net_dim}` : "",
                            card.net_algo || "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {/* 卡片信息体 */}
                  <div className="p-3 flex-1 flex flex-col gap-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3
                          className="text-[12.5px] font-semibold text-[var(--text-1)] truncate m-0"
                          title={card.name}
                        >
                          {card.name}
                        </h3>
                        {card.filename && (
                          <div
                            className="mono-num text-[10.5px] text-[var(--text-3)] truncate mt-0.5"
                            title={card.filename}
                          >
                            {card.filename}
                          </div>
                        )}
                      </div>
                      <Badge tone="neutral" className="mono-num text-[10.5px] shrink-0">
                        权重 {weightStr}
                      </Badge>
                    </div>

                    {/* 触发词 */}
                    {card.trigger_words ? (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="rounded-[6px] bg-[var(--bg-l0)] border border-[var(--border-subtle)] px-2 py-1 flex items-center justify-between gap-1.5"
                      >
                        <code
                          className="mono-num text-[11px] text-[var(--text-2)] truncate flex-1"
                          title={card.trigger_words}
                        >
                          {card.trigger_words}
                        </code>
                        <Button
                          variant="ghost"
                          size="xs"
                          data-testid={`lora-copy-trigger-${card.id}`}
                          onClick={() =>
                            void handleCopyText(card.trigger_words, "触发词")
                          }
                          title="一键复制触发词"
                        >
                          <Copy className="w-3 h-3" />
                        </Button>
                      </div>
                    ) : (
                      <div className="text-[11px] text-[var(--text-3)]">
                        未提供触发词
                      </div>
                    )}

                    {/* 仅当 tag_frequency 非空且有效时展示折叠项，绝不渲染空 {} */}
                    {freqEntries.length > 0 && (
                      <details
                        data-testid={`lora-tag-freq-${card.id}`}
                        onClick={(e) => e.stopPropagation()}
                        className="rounded-[6px] bg-[var(--bg-l1)] border border-[var(--border-subtle)] px-2 py-1 text-[11px]"
                      >
                        <summary className="cursor-pointer text-[var(--text-2)] select-none">
                          标签频率 Top ({Math.min(freqEntries.length, 8)})
                        </summary>
                        <div className="mt-1.5 pt-1.5 border-t border-[var(--border-subtle)] flex flex-col gap-0.5 max-h-[110px] overflow-y-auto mono-num text-[10.5px] text-[var(--text-2)]">
                          {freqEntries.slice(0, 8).map(([tag, count]) => (
                            <div
                              key={tag}
                              className="flex items-center justify-between gap-2"
                            >
                              <span className="truncate">{tag}</span>
                              <span className="text-[var(--text-3)] shrink-0">
                                ×{count}
                              </span>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}

                    {card.notes && (
                      <p className="text-[11px] text-[var(--text-3)] m-0 line-clamp-2">
                        {card.notes}
                      </p>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          /* 列表视图 */
          <div
            data-testid="loras-list-table"
            className="overflow-x-auto rounded-[10px] border border-[var(--border)] bg-[var(--bg-l2)]"
          >
            <table className="w-full text-left border-collapse text-[12px]">
              <thead className="bg-[var(--bg-l1)] border-b border-[var(--border)] text-[11px] text-[var(--text-3)]">
                <tr>
                  <th className="py-2 px-3 font-medium">LoRA 名称</th>
                  <th className="py-2 px-2 font-medium w-24">底模</th>
                  <th className="py-2 px-2 font-medium w-24">参数</th>
                  <th className="py-2 px-2 font-medium w-20">权重</th>
                  <th className="py-2 px-2 font-medium">触发词</th>
                  <th className="py-2 px-3 font-medium w-24 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {cards.map((card) => {
                  const weightStr = Number.isFinite(Number(card.suggested_weight))
                    ? Number(card.suggested_weight).toFixed(2)
                    : "0.80";
                  return (
                    <tr
                      key={card.id}
                      onClick={() => openDrawerForCard(card)}
                      className="border-b border-[var(--border-subtle)] last:border-b-0 cursor-pointer hover:bg-[rgba(159,133,247,0.06)]"
                    >
                      <td className="py-2 px-3">
                        <div className="font-medium text-[var(--text-1)] truncate max-w-[240px]">
                          {card.name}
                        </div>
                        <div className="mono-num text-[10.5px] text-[var(--text-3)] truncate max-w-[240px]">
                          {card.filename}
                        </div>
                      </td>
                      <td className="py-2 px-2">
                        <Badge tone="accent" className="py-0 text-[10.5px]">
                          {card.base_model || "未知"}
                        </Badge>
                      </td>
                      <td className="py-2 px-2 mono-num text-[11px] text-[var(--text-2)]">
                        {card.net_dim ? `dim ${card.net_dim}` : "—"}
                      </td>
                      <td className="py-2 px-2 mono-num text-[var(--text-1)]">
                        {weightStr}
                      </td>
                      <td className="py-2 px-2 mono-num text-[11px] text-[var(--text-2)] truncate max-w-[280px]">
                        {card.trigger_words || (
                          <span className="text-[var(--text-3)] font-sans">
                            未提供
                          </span>
                        )}
                      </td>
                      <td
                        className="py-2 px-3 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {card.trigger_words && (
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() =>
                              void handleCopyText(card.trigger_words, "触发词")
                            }
                          >
                            <Copy className="w-3 h-3" />
                            复制
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* 加载更多 */}
        {hasMore && nextOffset != null && (
          <div className="pt-4 flex items-center justify-center gap-3">
            <Button
              variant="default"
              size="sm"
              disabled={lorasQuery.isFetching}
              onClick={() => setOffset(nextOffset)}
            >
              {lorasQuery.isFetching ? "加载中..." : "加载更多"}
            </Button>
            <span className="mono-num text-[11px] text-[var(--text-3)]">
              已加载 {cards.length} / {totalCount}
            </span>
          </div>
        )}
      </div>

      {/* 右侧 LoRA 详情与编辑抽屉 */}
      <Drawer
        open={Boolean(drawer)}
        onClose={() => setDrawer(null)}
        width={430}
        title={drawer ? `LoRA 详情 · ${drawer.name}` : "LoRA 详情"}
        footer={
          drawer && (
            <div className="w-full flex items-center justify-between gap-2">
              <Button
                variant="danger"
                size="sm"
                data-testid="lora-drawer-delete-btn"
                onClick={() =>
                  setDeleteTarget({ id: drawer.id, name: drawer.name })
                }
              >
                <Trash2 className="w-3.5 h-3.5" />
                安全删除
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  variant="default"
                  size="sm"
                  onClick={() => {
                    const weight = drawer.suggested_weight || "0.80";
                    const syntax = `<lora:${drawer.name}:${weight}>${drawer.trigger_words ? `, ${drawer.trigger_words}` : ""}`;
                    void handleCopyText(syntax, "LoRA 提示词语法");
                  }}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  复制语法
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  data-testid="lora-drawer-save-btn"
                  disabled={savingDrawer}
                  onClick={(e) => void handleSaveDrawer(e)}
                >
                  {savingDrawer ? "保存中..." : "保存修改"}
                </Button>
              </div>
            </div>
          )
        }
      >
        {drawer && (
          <form
            data-testid="lora-detail-drawer"
            onSubmit={(e) => void handleSaveDrawer(e)}
            className="flex flex-col gap-3"
          >
            {/* 预览图与上传入口 */}
            <div className="rounded-[8px] overflow-hidden border border-[var(--border)] bg-[#13121C] relative h-[156px]">
              {drawer.preview_image ? (
                <img
                  src={getLoraPreviewUrl(apiBaseUrl, drawer.preview_image)}
                  alt={drawer.name}
                  className="w-full h-full object-cover"
                />
              ) : (
                <GeometricLoraPlaceholder label={drawer.base_model} />
              )}
              <div className="absolute right-2 bottom-2">
                <Button
                  variant="default"
                  size="xs"
                  data-testid="lora-drawer-upload-preview-btn"
                  disabled={uploadingPreview}
                  onClick={() => drawerPreviewInputRef.current?.click()}
                  className="bg-[#111018]/90"
                >
                  <ImagePlus className="w-3 h-3" />
                  {uploadingPreview ? "上传中..." : "上传预览图"}
                </Button>
                <input
                  ref={drawerPreviewInputRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp"
                  className="hidden"
                  onChange={(e) =>
                    void handleUploadDrawerPreview(e.target.files?.[0])
                  }
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-3)] mono-num">
              <span>{drawer.filename || drawer.name}</span>
              {drawer.net_dim && (
                <Badge tone="neutral" className="py-0 text-[10px]">
                  dim {drawer.net_dim}
                </Badge>
              )}
              {drawer.net_algo && (
                <Badge tone="neutral" className="py-0 text-[10px]">
                  {drawer.net_algo}
                </Badge>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1">
                <span className="text-[11.5px] text-[var(--text-2)]">底模架构</span>
                <Input
                  data-testid="lora-drawer-base-input"
                  value={drawer.base_model}
                  onChange={(e) =>
                    setDrawer({ ...drawer, base_model: e.target.value })
                  }
                  placeholder="SDXL / Flux / Pony / 未知"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11.5px] text-[var(--text-2)]">建议权重</span>
                <Input
                  type="number"
                  step="0.05"
                  min="0"
                  max="3"
                  data-testid="lora-drawer-weight-input"
                  value={drawer.suggested_weight}
                  onChange={(e) =>
                    setDrawer({ ...drawer, suggested_weight: e.target.value })
                  }
                  className="mono-num"
                />
              </label>
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <span className="text-[11.5px] text-[var(--text-2)]">
                  触发词（Trigger Words）
                </span>
                {drawer.trigger_words && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() =>
                      void handleCopyText(drawer.trigger_words, "触发词")
                    }
                  >
                    <Copy className="w-3 h-3" />
                    复制
                  </Button>
                )}
              </div>
              <Textarea
                rows={2}
                data-testid="lora-drawer-triggers-input"
                value={drawer.trigger_words}
                onChange={(e) =>
                  setDrawer({ ...drawer, trigger_words: e.target.value })
                }
                placeholder="多个触发词用英文逗号分隔"
                className="mono-num text-[11.5px]"
              />
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">个人备注</span>
              <Textarea
                rows={2}
                data-testid="lora-drawer-notes-input"
                value={drawer.notes}
                onChange={(e) => setDrawer({ ...drawer, notes: e.target.value })}
                placeholder="适配底模、推荐步数或使用心得..."
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">
                Civitai 描述
              </span>
              <Textarea
                rows={3}
                value={drawer.civitai_text}
                onChange={(e) =>
                  setDrawer({ ...drawer, civitai_text: e.target.value })
                }
                placeholder="可导入同名 .civitai.info 自动填充或手动编辑"
              />
            </label>

            {/* 完整词频明细（仅有效词频时展示） */}
            {drawerTagFreq.length > 0 && (
              <div
                data-testid="lora-drawer-tag-freq"
                className="rounded-[8px] bg-[var(--bg-l2)] border border-[var(--border)] p-2.5 flex flex-col gap-1.5"
              >
                <div className="flex items-center justify-between text-[11.5px] font-medium text-[var(--text-1)]">
                  <span>训练标签词频明细</span>
                  <span className="mono-num text-[10.5px] text-[var(--text-3)]">
                    共 {drawerTagFreq.length} 项
                  </span>
                </div>
                <div className="max-h-[150px] overflow-y-auto flex flex-col gap-1 mono-num text-[11px] text-[var(--text-2)]">
                  {drawerTagFreq.map(([tag, count]) => (
                    <div
                      key={tag}
                      className="flex items-center justify-between gap-2 py-0.5 border-b border-[var(--border-subtle)] last:border-b-0"
                    >
                      <span className="truncate">{tag}</span>
                      <span className="text-[var(--text-3)] shrink-0">×{count}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </form>
        )}
      </Drawer>

      {/* 安全删除二次确认弹窗 */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-[var(--red)]">确认删除 LoRA 卡</DialogTitle>
            <DialogDescription>
              将从数据库移除 LoRA 卡「{deleteTarget?.name}」及其缓存预览图，绝不会删除你本机磁盘上的 .safetensors 权重文件。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setDeleteTarget(null)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              size="sm"
              data-testid="lora-confirm-delete-btn"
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
