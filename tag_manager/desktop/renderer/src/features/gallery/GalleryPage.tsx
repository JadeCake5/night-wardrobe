import * as React from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  Check,
  ChevronRight,
  Copy,
  Folder,
  FolderInput,
  FolderPlus,
  Image as ImageIcon,
  RefreshCw,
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
  EmptyState,
  Input,
  Select,
  Spinner,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { copyTextToClipboard } from "../../platform/clipboard";
import { useShell } from "../../shell/ShellContext";
import {
  createGalleryFolder,
  deleteGalleryFolder,
  deleteGalleryImages,
  exportGalleryZip,
  fetchGalleryImageDetail,
  fetchGalleryPage,
  moveGalleryFolder,
  moveGalleryImages,
  resolveGalleryImageUrl,
  scanGallery,
  uploadGalleryImages,
  type GalleryFolder,
  type GalleryImageItem,
} from "./api";

const GALLERY_PAGE_LIMIT = 60;

/**
 * 原生图库页面（/gallery）：
 * 文件夹面包屑与子文件夹管理 + 搜索 + 扫描 + 多文件上传 + 批量勾选移动/删除 + 响应式暗色懒加载网格 + 大图预览与元数据解析。
 */
export function GalleryPage() {
  const { apiBaseUrl } = useShell();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [folder, setFolder] = React.useState("");
  const [searchInput, setSearchInput] = React.useState("");
  const [debouncedQ, setDebouncedQ] = React.useState("");
  const [offset, setOffset] = React.useState(0);
  const [images, setImages] = React.useState<GalleryImageItem[]>([]);
  const [selectedIds, setSelectedIds] = React.useState<Set<number>>(new Set());

  // 操作中状态
  const [scanning, setScanning] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [exporting, setExporting] = React.useState(false);
  const uploadInputRef = React.useRef<HTMLInputElement | null>(null);

  // 弹窗状态
  const [newFolderOpen, setNewFolderOpen] = React.useState(false);
  const [newFolderName, setNewFolderName] = React.useState("");
  const [creatingFolder, setCreatingFolder] = React.useState(false);

  const [moveImagesOpen, setMoveImagesOpen] = React.useState(false);
  const [moveTargetFolder, setMoveTargetFolder] = React.useState("");
  const [movingImages, setMovingImages] = React.useState(false);

  const [deleteImagesOpen, setDeleteImagesOpen] = React.useState(false);
  const [deletingImages, setDeletingImages] = React.useState(false);

  const [folderMoveTarget, setFolderMoveTarget] = React.useState<string | null>(
    null,
  );
  const [folderMoveDest, setFolderMoveDest] = React.useState("");
  const [movingFolder, setMovingFolder] = React.useState(false);

  const [folderDeleteTarget, setFolderDeleteTarget] =
    React.useState<GalleryFolder | null>(null);
  const [folderDeleteRecursive, setFolderDeleteRecursive] = React.useState(false);
  const [deletingFolder, setDeletingFolder] = React.useState(false);

  // Lightbox 大图与元数据详情
  const [activeImage, setActiveImage] = React.useState<GalleryImageItem | null>(
    null,
  );
  const [showRawMeta, setShowRawMeta] = React.useState(false);

  React.useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(searchInput.trim()), 180);
    return () => clearTimeout(timer);
  }, [searchInput]);

  React.useEffect(() => {
    setOffset(0);
    setSelectedIds(new Set());
  }, [folder, debouncedQ]);

  const galleryQuery = useQuery({
    queryKey: ["gallery-page", apiBaseUrl, folder, debouncedQ, offset],
    queryFn: () =>
      fetchGalleryPage(apiBaseUrl, {
        folder,
        q: debouncedQ,
        offset,
        limit: GALLERY_PAGE_LIMIT,
      }),
    retry: 0,
  });

  React.useEffect(() => {
    if (!galleryQuery.data) return;
    if (offset === 0) {
      setImages(galleryQuery.data.rows);
    } else {
      setImages((prev) => {
        const seen = new Set(prev.map((img) => img.id));
        const extra = galleryQuery.data.rows.filter((img) => !seen.has(img.id));
        return [...prev, ...extra];
      });
    }
  }, [galleryQuery.data, offset]);

  const imageDetailQuery = useQuery({
    queryKey: ["gallery-image-detail", apiBaseUrl, activeImage?.id],
    queryFn: () => fetchGalleryImageDetail(apiBaseUrl, activeImage!.id),
    enabled: Boolean(activeImage?.id),
    retry: 0,
  });

  const folders = galleryQuery.data?.folders ?? [];
  const breadcrumbs = galleryQuery.data?.breadcrumbs ?? [
    { name: "图库", folder: "" },
  ];
  const folderOptions = galleryQuery.data?.folder_options ?? [
    { path: "", label: "根目录", depth: 0 },
  ];
  const hasMore = Boolean(galleryQuery.data?.has_more);
  const nextOffset = galleryQuery.data?.next_offset ?? images.length;

  const invalidateAll = React.useCallback(() => {
    setOffset(0);
    void queryClient.invalidateQueries({ queryKey: ["gallery-page"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  }, [queryClient]);

  const toggleSelect = (id: number, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleScan = async () => {
    setScanning(true);
    try {
      await scanGallery(apiBaseUrl, folder);
      showToast("本地图库扫描完成", "success");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "扫描图库失败"), "error");
    } finally {
      setScanning(false);
    }
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    setUploading(true);
    try {
      await uploadGalleryImages(apiBaseUrl, folder, files);
      showToast(`已上传 ${files.length} 张图片`, "success");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "上传图片失败"), "error");
    } finally {
      setUploading(false);
      if (uploadInputRef.current) uploadInputRef.current.value = "";
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await exportGalleryZip(apiBaseUrl);
      showToast("图库 ZIP 导出已开始", "success");
    } catch (err) {
      showToast(extractApiErrorMessage(err, "导出图库失败"), "error");
    } finally {
      setExporting(false);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newFolderName.trim();
    if (!name) return;
    setCreatingFolder(true);
    try {
      await createGalleryFolder(apiBaseUrl, folder, name);
      setNewFolderOpen(false);
      setNewFolderName("");
      showToast(`已创建文件夹「${name}」`, "success");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "创建文件夹失败"), "error");
    } finally {
      setCreatingFolder(false);
    }
  };

  const handleMoveFolder = async () => {
    if (!folderMoveTarget) return;
    setMovingFolder(true);
    try {
      await moveGalleryFolder(apiBaseUrl, folderMoveTarget, folderMoveDest);
      if (folder === folderMoveTarget) {
        const leaf = folderMoveTarget.split("/").pop() || "";
        setFolder(folderMoveDest ? `${folderMoveDest}/${leaf}` : leaf);
      }
      setFolderMoveTarget(null);
      showToast("文件夹已移动", "success");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "移动文件夹失败"), "error");
    } finally {
      setMovingFolder(false);
    }
  };

  const handleDeleteFolder = async () => {
    if (!folderDeleteTarget) return;
    setDeletingFolder(true);
    try {
      await deleteGalleryFolder(
        apiBaseUrl,
        folderDeleteTarget.path,
        folderDeleteRecursive,
      );
      if (folder === folderDeleteTarget.path) {
        const parent = folderDeleteTarget.path.includes("/")
          ? folderDeleteTarget.path.slice(0, folderDeleteTarget.path.lastIndexOf("/"))
          : "";
        setFolder(parent);
      }
      setFolderDeleteTarget(null);
      setFolderDeleteRecursive(false);
      showToast(`已删除文件夹「${folderDeleteTarget.name}」`, "info");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "删除文件夹失败"), "error");
    } finally {
      setDeletingFolder(false);
    }
  };

  const handleMoveSelectedImages = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setMovingImages(true);
    try {
      await moveGalleryImages(apiBaseUrl, ids, moveTargetFolder);
      setMoveImagesOpen(false);
      setSelectedIds(new Set());
      showToast(`已移动 ${ids.length} 张图片`, "success");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "移动图片失败"), "error");
    } finally {
      setMovingImages(false);
    }
  };

  const handleDeleteSelectedImages = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setDeletingImages(true);
    try {
      await deleteGalleryImages(apiBaseUrl, ids);
      setDeleteImagesOpen(false);
      setSelectedIds(new Set());
      if (activeImage && ids.includes(activeImage.id)) {
        setActiveImage(null);
      }
      showToast(`已删除 ${ids.length} 张图片`, "info");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "删除图片失败"), "error");
    } finally {
      setDeletingImages(false);
    }
  };

  const handleCopy = async (text: string, label: string) => {
    if (!text.trim()) {
      showToast(`${label}为空`, "warning");
      return;
    }
    const ok = await copyTextToClipboard(text);
    showToast(ok ? `已复制${label}` : "复制失败", ok ? "success" : "error");
  };

  const activeDetail = imageDetailQuery.data;
  const resolvedPositive =
    activeDetail?.positive ?? activeImage?.positive_prompt ?? "";
  const resolvedNegative =
    activeDetail?.negative ?? activeImage?.negative_prompt ?? "";
  const resolvedCheckpoint =
    activeDetail?.checkpoint ?? activeImage?.checkpoint ?? "";
  const resolvedLoras = activeDetail?.loras ?? activeImage?.loras ?? "";
  const resolvedParams =
    activeDetail?.parameters ?? activeImage?.parameters ?? "";

  return (
    <div
      data-testid="gallery-page"
      className="flex-1 min-h-0 flex flex-col bg-[var(--bg-l0)] overflow-hidden"
    >
      {/* 顶部面包屑与操作条 */}
      <header className="px-5 py-3 border-b border-[var(--border)] bg-[var(--bg-l1)] flex flex-col gap-2.5 shrink-0">
        <div className="flex items-center justify-between flex-wrap gap-3">
          {/* 面包屑导航 */}
          <nav
            aria-label="图库文件夹路径"
            className="flex items-center gap-1 flex-wrap min-w-0"
          >
            <ImageIcon className="w-4 h-4 text-[var(--accent)] mr-1 shrink-0" />
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <React.Fragment key={`${crumb.folder}-${idx}`}>
                  {idx > 0 && (
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--text-3)] shrink-0" />
                  )}
                  <button
                    type="button"
                    data-testid={`gallery-crumb-${crumb.folder || "root"}`}
                    onClick={() => setFolder(crumb.folder)}
                    className={cn(
                      "px-1.5 py-0.5 rounded-[5px] text-[13px] transition-colors cursor-pointer",
                      isLast
                        ? "font-semibold text-[var(--text-1)]"
                        : "text-[var(--text-2)] hover:text-[var(--text-1)] hover:bg-[var(--bg-l2)]",
                    )}
                  >
                    {crumb.name}
                  </button>
                </React.Fragment>
              );
            })}
            <Badge tone="neutral" className="mono-num ml-1.5">
              {images.length} 张
            </Badge>
          </nav>

          {/* 右侧操作按钮 */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <div className="relative w-[200px] sm:w-[240px]">
              <Search className="w-3.5 h-3.5 text-[var(--text-3)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input
                data-testid="gallery-search-input"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="搜索标题 / 提示词 / LoRA..."
                className="pl-8"
              />
            </div>

            <Button
              data-testid="gallery-new-folder-btn"
              variant="default"
              size="sm"
              onClick={() => {
                setNewFolderName("");
                setNewFolderOpen(true);
              }}
            >
              <FolderPlus className="w-3.5 h-3.5" />
              新建目录
            </Button>

            <input
              ref={uploadInputRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
              multiple
              className="hidden"
              onChange={(e) => void handleUploadFiles(e.target.files)}
            />
            <Button
              data-testid="gallery-upload-btn"
              variant="primary"
              size="sm"
              disabled={uploading}
              onClick={() => uploadInputRef.current?.click()}
            >
              <Upload className="w-3.5 h-3.5" />
              {uploading ? "上传中..." : "上传图片"}
            </Button>

            <Button
              data-testid="gallery-scan-btn"
              variant="default"
              size="sm"
              disabled={scanning}
              onClick={() => void handleScan()}
            >
              <RefreshCw
                className={cn("w-3.5 h-3.5", scanning && "animate-spin")}
              />
              扫描图库
            </Button>

            <Button
              variant="ghost"
              size="sm"
              disabled={exporting}
              onClick={() => void handleExport()}
            >
              <Archive className="w-3.5 h-3.5" />
              导出 ZIP
            </Button>
          </div>
        </div>

        {/* 批量选择工具栏 */}
        {selectedIds.size > 0 && (
          <div
            data-testid="gallery-batch-bar"
            className="px-3 py-1.5 rounded-[8px] bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-between flex-wrap gap-2"
          >
            <span className="text-[12px] text-[var(--text-1)]">
              已勾选{" "}
              <strong className="mono-num text-[var(--accent)]">
                {selectedIds.size}
              </strong>{" "}
              张图片
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                variant="default"
                size="xs"
                onClick={() =>
                  setSelectedIds(new Set(images.map((img) => img.id)))
                }
              >
                全选本页
              </Button>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setSelectedIds(new Set())}
              >
                取消勾选
              </Button>
              <Button
                data-testid="gallery-batch-move-btn"
                variant="default"
                size="xs"
                onClick={() => {
                  setMoveTargetFolder(folder);
                  setMoveImagesOpen(true);
                }}
              >
                <FolderInput className="w-3 h-3" />
                移动到...
              </Button>
              <Button
                data-testid="gallery-batch-delete-btn"
                variant="danger"
                size="xs"
                onClick={() => setDeleteImagesOpen(true)}
              >
                <Trash2 className="w-3 h-3" />
                批量删除
              </Button>
            </div>
          </div>
        )}
      </header>

      {/* 主内容区 */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
        {galleryQuery.isLoading && images.length === 0 ? (
          <div className="py-16 flex justify-center">
            <Spinner label="加载图库素材中..." />
          </div>
        ) : galleryQuery.isError && images.length === 0 ? (
          <EmptyState
            icon={<ImageIcon className="w-4 h-4" />}
            title="图库加载失败"
            description={extractApiErrorMessage(galleryQuery.error, "请检查后端连接")}
            action={
              <Button
                variant="default"
                size="sm"
                onClick={() => void galleryQuery.refetch()}
              >
                重试
              </Button>
            }
          />
        ) : folders.length === 0 && images.length === 0 ? (
          <EmptyState
            icon={<ImageIcon className="w-4 h-4" />}
            title={debouncedQ ? "未搜索到匹配的图片" : "当前目录暂无图片"}
            description="可直接点击右上角「上传图片」，或将成图放入本地 gallery 目录后点击「扫描图库」。"
            action={
              <Button
                variant="primary"
                size="sm"
                onClick={() => void handleScan()}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                扫描本地图库
              </Button>
            }
          />
        ) : (
          <div className="max-w-[1600px] mx-auto flex flex-col gap-4">
            {/* 子文件夹卡片行 */}
            {folders.length > 0 && !debouncedQ && (
              <section aria-label="子文件夹">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6 gap-2.5">
                  {folders.map((f) => (
                    <div
                      key={f.path}
                      data-testid={`gallery-folder-${f.path}`}
                      onClick={() => setFolder(f.path)}
                      className="group rounded-[9px] bg-[var(--bg-l2)] border border-[var(--border)] hover:border-[var(--border-hover)] hover:bg-[var(--bg-l2-hover)] p-2.5 flex items-center gap-2.5 transition-colors cursor-pointer"
                    >
                      <div className="w-9 h-9 rounded-[7px] bg-[var(--bg-l1)] border border-[var(--border-subtle)] overflow-hidden flex items-center justify-center shrink-0">
                        {f.cover ? (
                          <img
                            src={resolveGalleryImageUrl(apiBaseUrl, f.cover)}
                            alt={f.name}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Folder className="w-4 h-4 text-[var(--accent)]" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[12px] font-medium text-[var(--text-1)] truncate">
                          {f.name}
                        </div>
                        <div className="mono-num text-[10.5px] text-[var(--text-3)]">
                          {f.count} 张
                        </div>
                      </div>
                      <div
                        className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          title="移动文件夹"
                          aria-label={`移动文件夹 ${f.name}`}
                          onClick={() => {
                            setFolderMoveTarget(f.path);
                            setFolderMoveDest("");
                          }}
                        >
                          <FolderInput className="w-3 h-3" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          title="删除文件夹"
                          aria-label={`删除文件夹 ${f.name}`}
                          onClick={() => {
                            setFolderDeleteTarget(f);
                            setFolderDeleteRecursive(false);
                          }}
                        >
                          <Trash2 className="w-3 h-3 text-[var(--red)]" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 响应式暗色缩略图网格 */}
            {images.length > 0 && (
              <section aria-label="图库缩略图">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
                  {images.map((img) => {
                    const checked = selectedIds.has(img.id);
                    const imgUrl = resolveGalleryImageUrl(
                      apiBaseUrl,
                      img.src || img.path,
                    );
                    return (
                      <article
                        key={img.id}
                        data-testid={`gallery-card-${img.id}`}
                        onClick={() => {
                          setShowRawMeta(false);
                          setActiveImage(img);
                        }}
                        className={cn(
                          "group relative rounded-[10px] overflow-hidden bg-[var(--bg-l2)] border transition-colors cursor-pointer flex flex-col",
                          checked
                            ? "border-[var(--accent)] ring-1 ring-[var(--accent)]/40"
                            : "border-[var(--border)] hover:border-[var(--border-hover)]",
                        )}
                      >
                        {/* 勾选框 */}
                        <button
                          type="button"
                          data-testid={`gallery-select-${img.id}`}
                          aria-label={`选择图片 ${img.title}`}
                          onClick={(e) => toggleSelect(img.id, e)}
                          className={cn(
                            "absolute left-2 top-2 z-10 w-5 h-5 rounded-[5px] border flex items-center justify-center transition-all cursor-pointer",
                            checked
                              ? "bg-[var(--accent)] border-[var(--accent)] text-[#0E0C17]"
                              : "bg-[rgba(12,11,16,0.72)] border-[rgba(226,222,245,0.28)] text-transparent group-hover:border-[var(--accent-border)]",
                          )}
                        >
                          <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                        </button>

                        {/* 懒加载缩略图 */}
                        <div className="aspect-[3/4] w-full bg-[var(--bg-l1)] overflow-hidden">
                          <img
                            src={imgUrl}
                            alt={img.title}
                            loading="lazy"
                            className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                          />
                        </div>

                        {/* 底部标题与底模徽章 */}
                        <div className="p-2.5 flex flex-col gap-1">
                          <div className="text-[12px] font-medium text-[var(--text-1)] truncate">
                            {img.title}
                          </div>
                          <div className="flex items-center gap-1 flex-wrap">
                            {img.checkpoint ? (
                              <Badge
                                tone="accent"
                                className="text-[10px] py-0 max-w-full truncate"
                              >
                                {img.checkpoint}
                              </Badge>
                            ) : (
                              <span className="text-[10.5px] text-[var(--text-3)]">
                                未识别底模
                              </span>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            )}

            {hasMore && (
              <div className="flex justify-center pt-1">
                <Button
                  variant="default"
                  size="sm"
                  disabled={galleryQuery.isFetching}
                  onClick={() => setOffset(nextOffset)}
                >
                  {galleryQuery.isFetching ? "加载中..." : "加载更多图片"}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 大图预览 + 右侧元数据详情弹窗 */}
      <Dialog
        open={Boolean(activeImage)}
        onOpenChange={(open) => {
          if (!open) setActiveImage(null);
        }}
      >
        <DialogContent
          data-testid="gallery-lightbox-dialog"
          className="max-w-[1060px] w-[calc(100%-32px)] h-[84vh] p-0"
        >
          {activeImage && (
            <div className="flex flex-col md:flex-row h-full min-h-0 overflow-hidden">
              {/* 左侧大图画布 */}
              <div className="flex-1 min-w-0 min-h-[240px] bg-[var(--bg-stage)] flex items-center justify-center p-4 overflow-hidden">
                <img
                  src={resolveGalleryImageUrl(
                    apiBaseUrl,
                    activeDetail?.src || activeImage.src || activeImage.path,
                  )}
                  alt={activeDetail?.title || activeImage.title}
                  className="max-w-full max-h-full object-contain rounded-[6px]"
                />
              </div>

              {/* 右侧元数据详情面板 */}
              <div className="w-full md:w-[380px] shrink-0 bg-[var(--bg-l2)] border-t md:border-t-0 md:border-l border-[var(--border)] flex flex-col min-h-0">
                <DialogHeader className="pr-10">
                  <DialogTitle className="truncate">
                    {activeDetail?.title || activeImage.title}
                  </DialogTitle>
                  <DialogDescription className="flex items-center gap-1.5 flex-wrap pt-0.5">
                    {activeDetail?.metadataSource && (
                      <Badge tone="sky">{activeDetail.metadataSource}</Badge>
                    )}
                    {resolvedCheckpoint && (
                      <Badge tone="accent">{resolvedCheckpoint}</Badge>
                    )}
                  </DialogDescription>
                </DialogHeader>

                <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-3">
                  {imageDetailQuery.isLoading ? (
                    <div className="py-8 flex justify-center">
                      <Spinner size="sm" label="解析图片元数据..." />
                    </div>
                  ) : (
                    <>
                      {/* 正向提示词 */}
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-semibold text-[var(--text-2)]">
                            正向提示词 (Positive)
                          </span>
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() =>
                              void handleCopy(resolvedPositive, "正向提示词")
                            }
                          >
                            <Copy className="w-3 h-3" />
                            复制
                          </Button>
                        </div>
                        <div
                          data-testid="gallery-detail-positive"
                          className="font-mono text-[11.5px] text-[var(--text-1)] bg-[var(--bg-l0)] border border-[var(--border)] rounded-[7px] p-2.5 max-h-[150px] overflow-y-auto whitespace-pre-wrap break-all"
                        >
                          {resolvedPositive || "未解析到正向提示词"}
                        </div>
                      </div>

                      {/* 负向提示词 */}
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-semibold text-[var(--text-2)]">
                            负向提示词 (Negative)
                          </span>
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() =>
                              void handleCopy(resolvedNegative, "负向提示词")
                            }
                          >
                            <Copy className="w-3 h-3" />
                            复制
                          </Button>
                        </div>
                        <div
                          data-testid="gallery-detail-negative"
                          className="font-mono text-[11.5px] text-[var(--text-2)] bg-[var(--bg-l0)] border border-[var(--border)] rounded-[7px] p-2.5 max-h-[100px] overflow-y-auto whitespace-pre-wrap break-all"
                        >
                          {resolvedNegative || "无负向提示词"}
                        </div>
                      </div>

                      {/* LoRA 与生成参数 */}
                      {resolvedLoras && (
                        <div className="flex flex-col gap-1">
                          <span className="text-[11px] font-semibold text-[var(--text-2)]">
                            LoRA 模型
                          </span>
                          <div className="font-mono text-[11px] text-[var(--accent)] bg-[var(--bg-l1)] border border-[var(--border-subtle)] rounded-[7px] p-2 break-all">
                            {resolvedLoras}
                          </div>
                        </div>
                      )}

                      {resolvedParams && (
                        <div className="flex flex-col gap-1">
                          <span className="text-[11px] font-semibold text-[var(--text-2)]">
                            生成参数
                          </span>
                          <div className="mono-num text-[11px] text-[var(--text-2)] bg-[var(--bg-l1)] border border-[var(--border-subtle)] rounded-[7px] p-2 whitespace-pre-wrap break-all">
                            {resolvedParams}
                          </div>
                        </div>
                      )}

                      {activeDetail?.metadata && (
                        <div className="flex flex-col gap-1">
                          <button
                            type="button"
                            onClick={() => setShowRawMeta((v) => !v)}
                            className="text-left text-[11px] text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
                          >
                            {showRawMeta ? "收起原始 Metadata" : "查看原始 Metadata JSON"}
                          </button>
                          {showRawMeta && (
                            <pre className="m-0 font-mono text-[10.5px] text-[var(--text-3)] bg-[var(--bg-l0)] border border-[var(--border)] rounded-[7px] p-2 max-h-[160px] overflow-auto">
                              {activeDetail.metadata}
                            </pre>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>

                <DialogFooter className="justify-between">
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() =>
                      void handleCopy(
                        resolvedNegative
                          ? `${resolvedPositive}\nNegative prompt: ${resolvedNegative}`
                          : resolvedPositive,
                        "完整提示词",
                      )
                    }
                  >
                    <Copy className="w-3.5 h-3.5" />
                    复制提示词
                  </Button>
                  <Button
                    data-testid="gallery-send-workshop-btn"
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      const title = activeDetail?.title || activeImage.title;
                      setActiveImage(null);
                      navigate("/workshop", {
                        state: {
                          positive: resolvedPositive,
                          negative: resolvedNegative,
                          title,
                          mode: "replace",
                        },
                      });
                    }}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    带入工坊
                  </Button>
                </DialogFooter>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* 新建文件夹弹窗 */}
      <Dialog open={newFolderOpen} onOpenChange={setNewFolderOpen}>
        <DialogContent className="max-w-[400px]">
          <form onSubmit={(e) => void handleCreateFolder(e)}>
            <DialogHeader>
              <DialogTitle>新建图库子文件夹</DialogTitle>
              <DialogDescription>
                将在当前位置「{folder || "根目录"}」下创建新文件夹。
              </DialogDescription>
            </DialogHeader>
            <div className="p-4">
              <Input
                data-testid="gallery-new-folder-input"
                required
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="输入子文件夹名称"
                autoFocus
              />
            </div>
            <DialogFooter>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setNewFolderOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={creatingFolder}
              >
                {creatingFolder ? "创建中..." : "确认创建"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 批量移动图片弹窗 */}
      <Dialog open={moveImagesOpen} onOpenChange={setMoveImagesOpen}>
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle>移动选中的 {selectedIds.size} 张图片</DialogTitle>
            <DialogDescription>选择目标文件夹以整理本地成图。</DialogDescription>
          </DialogHeader>
          <div className="p-4">
            <Select
              value={moveTargetFolder}
              onChange={(e) => setMoveTargetFolder(e.target.value)}
            >
              {folderOptions.map((opt) => (
                <option key={opt.path} value={opt.path}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setMoveImagesOpen(false)}
            >
              取消
            </Button>
            <Button
              data-testid="gallery-confirm-move-images-btn"
              variant="primary"
              size="sm"
              disabled={movingImages}
              onClick={() => void handleMoveSelectedImages()}
            >
              {movingImages ? "移动中..." : "确认移动"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 批量删除图片确认弹窗 */}
      <Dialog open={deleteImagesOpen} onOpenChange={setDeleteImagesOpen}>
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle>确认删除选中的 {selectedIds.size} 张图片</DialogTitle>
            <DialogDescription>
              将同时删除磁盘上的本地图片文件与索引记录，此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setDeleteImagesOpen(false)}
            >
              取消
            </Button>
            <Button
              data-testid="gallery-confirm-delete-images-btn"
              variant="danger"
              size="sm"
              disabled={deletingImages}
              onClick={() => void handleDeleteSelectedImages()}
            >
              {deletingImages ? "删除中..." : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 移动子文件夹弹窗 */}
      <Dialog
        open={Boolean(folderMoveTarget)}
        onOpenChange={(open) => {
          if (!open) setFolderMoveTarget(null);
        }}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle>移动文件夹</DialogTitle>
            <DialogDescription>
              将「{folderMoveTarget}」移动到目标父目录。
            </DialogDescription>
          </DialogHeader>
          <div className="p-4">
            <Select
              value={folderMoveDest}
              onChange={(e) => setFolderMoveDest(e.target.value)}
            >
              {folderOptions
                .filter(
                  (opt) =>
                    opt.path !== folderMoveTarget &&
                    !opt.path.startsWith(`${folderMoveTarget}/`),
                )
                .map((opt) => (
                  <option key={opt.path} value={opt.path}>
                    {opt.label}
                  </option>
                ))}
            </Select>
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setFolderMoveTarget(null)}
            >
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={movingFolder}
              onClick={() => void handleMoveFolder()}
            >
              {movingFolder ? "移动中..." : "确认移动"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除子文件夹弹窗 */}
      <Dialog
        open={Boolean(folderDeleteTarget)}
        onOpenChange={(open) => {
          if (!open) setFolderDeleteTarget(null);
        }}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle>删除文件夹「{folderDeleteTarget?.name}」</DialogTitle>
            <DialogDescription>
              {folderDeleteTarget && !folderDeleteTarget.is_empty
                ? `该目录包含 ${folderDeleteTarget.count} 张图片或子目录，删除非空目录需勾选递归删除。`
                : "确认删除该空文件夹吗？"}
            </DialogDescription>
          </DialogHeader>
          {folderDeleteTarget && !folderDeleteTarget.is_empty && (
            <div className="px-4 py-3">
              <label className="flex items-center gap-2 text-[12px] text-[var(--text-2)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={folderDeleteRecursive}
                  onChange={(e) => setFolderDeleteRecursive(e.target.checked)}
                  className="accent-[var(--red)] cursor-pointer"
                />
                同时永久删除目录内全部图片与子目录（不可撤销）
              </label>
            </div>
          )}
          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setFolderDeleteTarget(null)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={
                deletingFolder ||
                Boolean(
                  folderDeleteTarget &&
                    !folderDeleteTarget.is_empty &&
                    !folderDeleteRecursive,
                )
              }
              onClick={() => void handleDeleteFolder()}
            >
              {deletingFolder ? "删除中..." : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
