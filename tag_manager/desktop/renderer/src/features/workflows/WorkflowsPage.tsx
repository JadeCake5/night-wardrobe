import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ChevronRight,
  Download,
  Folder,
  FolderInput,
  FolderPlus,
  LayoutGrid,
  List as ListIcon,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Workflow as WorkflowIcon,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Drawer,
  EmptyState,
  Input,
  Select,
  Spinner,
  Textarea,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { triggerUrlDownload } from "../../platform/clipboard";
import { useShell } from "../../shell/ShellContext";
import {
  createWorkflowFolder,
  deleteWorkflow,
  deleteWorkflowFolder,
  exportWorkflowsZip,
  fetchWorkflows,
  getWorkflowDownloadUrl,
  moveWorkflowFolder,
  patchWorkflow,
  scanWorkflows,
  uploadWorkflowFile,
  type WorkflowFolder,
  type WorkflowRecord,
} from "./api";

interface WorkflowDrawerState {
  id: number;
  title: string;
  category: string;
  notes: string;
  path: string;
  node_count: number;
  checkpoint: string;
  loras: string;
  updated_at: string;
}

/**
 * 原生工作流管理页（/workflows）：
 * 文件夹面包屑与目录管理 + 搜索 + 上传 .json/.png 工作流 + 扫描 + 表格/卡片视图 + 一键下载 + 右侧 Drawer 编辑与删除。
 */
export function WorkflowsPage() {
  const { apiBaseUrl } = useShell();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const [folder, setFolder] = React.useState("");
  const [searchInput, setSearchInput] = React.useState("");
  const [debouncedQ, setDebouncedQ] = React.useState("");
  const [viewMode, setViewMode] = React.useState<"table" | "grid">("table");

  const [scanning, setScanning] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [exporting, setExporting] = React.useState(false);
  const uploadInputRef = React.useRef<HTMLInputElement | null>(null);

  // 右侧编辑 Drawer
  const [drawer, setDrawer] = React.useState<WorkflowDrawerState | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<{
    id: number;
    title: string;
  } | null>(null);
  const [deleting, setDeleting] = React.useState(false);

  // 文件夹管理弹窗
  const [newFolderOpen, setNewFolderOpen] = React.useState(false);
  const [newFolderName, setNewFolderName] = React.useState("");
  const [creatingFolder, setCreatingFolder] = React.useState(false);

  const [folderMoveTarget, setFolderMoveTarget] = React.useState<string | null>(
    null,
  );
  const [folderMoveDest, setFolderMoveDest] = React.useState("");
  const [movingFolder, setMovingFolder] = React.useState(false);

  const [folderDeleteTarget, setFolderDeleteTarget] =
    React.useState<WorkflowFolder | null>(null);
  const [folderDeleteRecursive, setFolderDeleteRecursive] = React.useState(false);
  const [deletingFolder, setDeletingFolder] = React.useState(false);

  React.useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(searchInput.trim()), 180);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const workflowsQuery = useQuery({
    queryKey: ["workflows-list", apiBaseUrl, folder, debouncedQ],
    queryFn: () => fetchWorkflows(apiBaseUrl, { folder, q: debouncedQ }),
    retry: 0,
  });

  const rows = workflowsQuery.data?.rows ?? [];
  const folders = workflowsQuery.data?.folders ?? [];
  const breadcrumbs = workflowsQuery.data?.breadcrumbs ?? [
    { name: "工作流", folder: "" },
  ];
  const folderOptions = workflowsQuery.data?.folder_options ?? [
    { path: "", label: "根目录", depth: 0 },
  ];

  const invalidateAll = React.useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["workflows-list"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  }, [queryClient]);

  const openDrawer = (wf: WorkflowRecord) => {
    setDrawer({
      id: wf.id,
      title: wf.title,
      category: wf.category || "",
      notes: wf.notes || "",
      path: wf.path,
      node_count: wf.node_count,
      checkpoint: wf.checkpoint || "",
      loras: wf.loras || "",
      updated_at: wf.updated_at || "",
    });
  };

  const handleDownload = (wf: { id: number; title: string }, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const url = getWorkflowDownloadUrl(apiBaseUrl, wf.id);
    const filename = wf.title.toLowerCase().endsWith(".json")
      ? wf.title
      : `${wf.title || `workflow_${wf.id}`}.json`;
    triggerUrlDownload(url, filename);
    showToast(`开始下载「${wf.title}」`, "info");
  };

  const handleScan = async () => {
    setScanning(true);
    try {
      await scanWorkflows(apiBaseUrl, folder);
      showToast("本地工作流目录扫描完成", "success");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "扫描工作流失败"), "error");
    } finally {
      setScanning(false);
    }
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    setUploading(true);
    let okCount = 0;
    let lastError = "";
    try {
      for (const file of files) {
        try {
          await uploadWorkflowFile(apiBaseUrl, folder, file);
          okCount += 1;
        } catch (err) {
          lastError = extractApiErrorMessage(err, "上传失败");
        }
      }
      if (okCount > 0) {
        showToast(
          lastError
            ? `已上传 ${okCount} 个工作流（部分失败：${lastError}）`
            : `已上传 ${okCount} 个工作流`,
          lastError ? "warning" : "success",
        );
        invalidateAll();
      } else if (lastError) {
        showToast(lastError, "error");
      }
    } finally {
      setUploading(false);
      if (uploadInputRef.current) uploadInputRef.current.value = "";
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await exportWorkflowsZip(apiBaseUrl);
      showToast("工作流 ZIP 导出已开始", "success");
    } catch (err) {
      showToast(extractApiErrorMessage(err, "导出工作流失败"), "error");
    } finally {
      setExporting(false);
    }
  };

  const handleSaveDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!drawer) return;
    const title = drawer.title.trim();
    if (!title) {
      showToast("工作流标题不能为空", "warning");
      return;
    }
    setSaving(true);
    try {
      await patchWorkflow(apiBaseUrl, drawer.id, {
        title,
        category: drawer.category.trim(),
        notes: drawer.notes.trim(),
      });
      setDrawer(null);
      showToast(`已保存工作流「${title}」`, "success");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "保存工作流失败"), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteWorkflow(apiBaseUrl, deleteTarget.id);
      if (drawer?.id === deleteTarget.id) setDrawer(null);
      setDeleteTarget(null);
      showToast(`已删除工作流「${deleteTarget.title}」`, "info");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "删除工作流失败"), "error");
    } finally {
      setDeleting(false);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newFolderName.trim();
    if (!name) return;
    setCreatingFolder(true);
    try {
      await createWorkflowFolder(apiBaseUrl, folder, name);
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
      await moveWorkflowFolder(apiBaseUrl, folderMoveTarget, folderMoveDest);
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
      await deleteWorkflowFolder(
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

  return (
    <div
      data-testid="workflows-page"
      className="flex-1 min-h-0 flex flex-col bg-[var(--bg-l0)] overflow-hidden"
    >
      {/* 顶部面包屑与工具条 */}
      <header className="px-5 py-3 border-b border-[var(--border)] bg-[var(--bg-l1)] flex items-center justify-between flex-wrap gap-3 shrink-0">
        <nav
          aria-label="工作流文件夹路径"
          className="flex items-center gap-1 flex-wrap min-w-0"
        >
          <WorkflowIcon className="w-4 h-4 text-[var(--accent)] mr-1 shrink-0" />
          {breadcrumbs.map((crumb, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            return (
              <React.Fragment key={`${crumb.folder}-${idx}`}>
                {idx > 0 && (
                  <ChevronRight className="w-3.5 h-3.5 text-[var(--text-3)] shrink-0" />
                )}
                <button
                  type="button"
                  data-testid={`workflows-crumb-${crumb.folder || "root"}`}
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
            {rows.length} 个工作流
          </Badge>
        </nav>

        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="relative w-[200px] sm:w-[240px]">
            <Search className="w-3.5 h-3.5 text-[var(--text-3)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              data-testid="workflows-search-input"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜索标题 / 路径 / 模型 / 备注..."
              className="pl-8"
            />
          </div>

          <div className="flex items-center rounded-[6px] border border-[var(--border)] bg-[var(--bg-l0)] p-0.5">
            <button
              type="button"
              aria-label="表格视图"
              onClick={() => setViewMode("table")}
              className={cn(
                "w-6 h-6 rounded-[4px] inline-flex items-center justify-center cursor-pointer",
                viewMode === "table"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-[var(--text-3)] hover:text-[var(--text-1)]",
              )}
            >
              <ListIcon className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="卡片视图"
              onClick={() => setViewMode("grid")}
              className={cn(
                "w-6 h-6 rounded-[4px] inline-flex items-center justify-center cursor-pointer",
                viewMode === "grid"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-[var(--text-3)] hover:text-[var(--text-1)]",
              )}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
          </div>

          <Button
            data-testid="workflows-new-folder-btn"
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
            data-testid="workflows-upload-input"
            type="file"
            accept=".json,.png,application/json,image/png"
            multiple
            className="hidden"
            onChange={(e) => void handleUploadFiles(e.target.files)}
          />
          <Button
            data-testid="workflows-upload-btn"
            variant="primary"
            size="sm"
            disabled={uploading}
            onClick={() => uploadInputRef.current?.click()}
          >
            <Upload className="w-3.5 h-3.5" />
            {uploading ? "上传中..." : "上传工作流"}
          </Button>

          <Button
            data-testid="workflows-scan-btn"
            variant="default"
            size="sm"
            disabled={scanning}
            onClick={() => void handleScan()}
          >
            <RefreshCw
              className={cn("w-3.5 h-3.5", scanning && "animate-spin")}
            />
            扫描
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
      </header>

      {/* 主内容区 */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
        {workflowsQuery.isLoading ? (
          <div className="py-16 flex justify-center">
            <Spinner label="加载工作流列表中..." />
          </div>
        ) : workflowsQuery.isError ? (
          <EmptyState
            icon={<WorkflowIcon className="w-4 h-4" />}
            title="工作流列表加载失败"
            description={extractApiErrorMessage(workflowsQuery.error, "请检查后端连接")}
            action={
              <Button
                variant="default"
                size="sm"
                onClick={() => void workflowsQuery.refetch()}
              >
                重试
              </Button>
            }
          />
        ) : folders.length === 0 && rows.length === 0 ? (
          <EmptyState
            icon={<WorkflowIcon className="w-4 h-4" />}
            title={debouncedQ ? "未找到匹配的工作流" : "当前目录暂无工作流"}
            description="支持上传 .json 或内嵌工作流的 .png 文件，也可将文件放入本地 workflows 目录后点击「扫描」。"
            action={
              <Button
                variant="primary"
                size="sm"
                onClick={() => uploadInputRef.current?.click()}
              >
                <Upload className="w-3.5 h-3.5" />
                上传工作流
              </Button>
            }
          />
        ) : (
          <div className="max-w-[1440px] mx-auto flex flex-col gap-4">
            {/* 子文件夹行 */}
            {folders.length > 0 && !debouncedQ && (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6 gap-2.5">
                {folders.map((f) => (
                  <div
                    key={f.path}
                    data-testid={`workflows-folder-${f.path}`}
                    onClick={() => setFolder(f.path)}
                    className="group rounded-[9px] bg-[var(--bg-l2)] border border-[var(--border)] hover:border-[var(--border-hover)] hover:bg-[var(--bg-l2-hover)] p-2.5 flex items-center gap-2.5 transition-colors cursor-pointer"
                  >
                    <div className="w-8 h-8 rounded-[7px] bg-[var(--bg-l1)] border border-[var(--border-subtle)] flex items-center justify-center shrink-0">
                      <Folder className="w-4 h-4 text-[var(--accent)]" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px] font-medium text-[var(--text-1)] truncate">
                        {f.name}
                      </div>
                      <div className="mono-num text-[10.5px] text-[var(--text-3)]">
                        {f.count} 个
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
            )}

            {/* 工作流表格 / 卡片视图 */}
            {rows.length > 0 &&
              (viewMode === "table" ? (
                <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-l2)] overflow-x-auto">
                  <table
                    data-testid="workflows-table"
                    className="w-full border-collapse text-left"
                  >
                    <thead>
                      <tr className="border-b border-[var(--border)] bg-[var(--bg-l1)] text-[11px] text-[var(--text-3)]">
                        <th className="py-2 px-3 font-medium">标题</th>
                        <th className="py-2 px-3 font-medium w-[110px]">分类</th>
                        <th className="py-2 px-3 font-medium w-[76px]">节点数</th>
                        <th className="py-2 px-3 font-medium">文件路径</th>
                        <th className="py-2 px-3 font-medium w-[140px]">更新时间</th>
                        <th className="py-2 px-3 font-medium w-[132px] text-right">
                          操作
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((wf) => (
                        <tr
                          key={wf.id}
                          data-testid={`workflow-row-${wf.id}`}
                          onClick={() => openDrawer(wf)}
                          className="border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[var(--bg-l2-hover)] cursor-pointer"
                        >
                          <td className="py-2.5 px-3">
                            <div className="text-[12.5px] font-medium text-[var(--text-1)]">
                              {wf.title}
                            </div>
                            {wf.checkpoint && (
                              <div className="text-[10.5px] text-[var(--text-3)] truncate max-w-[260px]">
                                底模：{wf.checkpoint}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            {wf.category ? (
                              <Badge tone="accent">{wf.category}</Badge>
                            ) : (
                              <span className="text-[11px] text-[var(--text-3)]">
                                未分类
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 mono-num text-[11.5px] text-[var(--text-2)]">
                            {wf.node_count || "—"}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--text-3)] max-w-[300px] truncate">
                            {wf.path}
                          </td>
                          <td className="py-2.5 px-3 mono-num text-[11px] text-[var(--text-3)]">
                            {(wf.updated_at || "").slice(0, 16)}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                data-testid={`workflow-download-${wf.id}`}
                                variant="default"
                                size="xs"
                                onClick={(e) => handleDownload(wf, e)}
                              >
                                <Download className="w-3 h-3" />
                                下载
                              </Button>
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openDrawer(wf);
                                }}
                              >
                                编辑
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                  {rows.map((wf) => (
                    <Card
                      key={wf.id}
                      interactive
                      data-testid={`workflow-card-${wf.id}`}
                      onClick={() => openDrawer(wf)}
                      className="flex flex-col gap-2 p-3.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-[13px] font-semibold text-[var(--text-1)] m-0 truncate">
                          {wf.title}
                        </h3>
                        <Badge tone={wf.category ? "accent" : "neutral"}>
                          {wf.category || "未分类"}
                        </Badge>
                      </div>
                      <div className="font-mono text-[11px] text-[var(--text-3)] truncate">
                        {wf.path}
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Badge tone="neutral" className="mono-num text-[10px] py-0">
                          {wf.node_count} 节点
                        </Badge>
                        {wf.checkpoint && (
                          <Badge
                            tone="neutral"
                            className="text-[10px] py-0 max-w-[180px] truncate"
                          >
                            {wf.checkpoint}
                          </Badge>
                        )}
                      </div>
                      {wf.notes && (
                        <p className="text-[11px] text-[var(--text-3)] m-0 line-clamp-2">
                          {wf.notes}
                        </p>
                      )}
                      <div className="mt-auto pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between">
                        <span className="mono-num text-[10.5px] text-[var(--text-3)]">
                          {(wf.updated_at || "").slice(0, 16)}
                        </span>
                        <Button
                          variant="default"
                          size="xs"
                          onClick={(e) => handleDownload(wf, e)}
                        >
                          <Download className="w-3 h-3" />
                          下载 JSON
                        </Button>
                      </div>
                    </Card>
                  ))}
                </div>
              ))}
          </div>
        )}
      </div>

      {/* 右侧工作流详情编辑 Drawer */}
      <Drawer
        open={Boolean(drawer)}
        onClose={() => setDrawer(null)}
        width={420}
        title={drawer ? `工作流详情 · ${drawer.title}` : "编辑工作流"}
        footer={
          drawer && (
            <div className="w-full flex items-center justify-between gap-2">
              <Button
                data-testid="workflow-drawer-delete-btn"
                variant="danger"
                size="sm"
                onClick={() =>
                  setDeleteTarget({ id: drawer.id, title: drawer.title })
                }
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除工作流
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setDrawer(null)}
                >
                  取消
                </Button>
                <Button
                  data-testid="workflow-drawer-save-btn"
                  variant="primary"
                  size="sm"
                  disabled={saving}
                  onClick={(e) => void handleSaveDrawer(e)}
                >
                  {saving ? "保存中..." : "保存修改"}
                </Button>
              </div>
            </div>
          )
        }
      >
        {drawer && (
          <form
            data-testid="workflow-detail-drawer"
            onSubmit={(e) => void handleSaveDrawer(e)}
            className="flex flex-col gap-3.5"
          >
            {/* 元信息摘要卡片 */}
            <div className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border)] p-3 flex flex-col gap-1.5 text-[11.5px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-3)]">文件路径</span>
                <span className="font-mono text-[var(--text-2)] truncate max-w-[240px]">
                  {drawer.path}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-3)]">节点数量</span>
                <span className="mono-num text-[var(--text-1)]">
                  {drawer.node_count}
                </span>
              </div>
              {drawer.checkpoint && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-3)]">识别底模</span>
                  <span className="font-mono text-[var(--accent)] truncate max-w-[240px]">
                    {drawer.checkpoint}
                  </span>
                </div>
              )}
              {drawer.loras && (
                <div className="flex flex-col gap-0.5 pt-1 border-t border-[var(--border-subtle)]">
                  <span className="text-[var(--text-3)]">关联 LoRA</span>
                  <span className="font-mono text-[11px] text-[var(--text-2)] break-all">
                    {drawer.loras}
                  </span>
                </div>
              )}
              <div className="pt-1.5 flex justify-end">
                <Button
                  variant="subtle"
                  size="xs"
                  onClick={() => handleDownload(drawer)}
                >
                  <Download className="w-3 h-3" />
                  下载工作流文件
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11.5px] text-[var(--text-2)]">
                工作流标题 *
              </label>
              <Input
                data-testid="workflow-title-input"
                required
                value={drawer.title}
                onChange={(e) =>
                  setDrawer({ ...drawer, title: e.target.value })
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11.5px] text-[var(--text-2)]">
                分类标签
              </label>
              <Input
                data-testid="workflow-category-input"
                value={drawer.category}
                onChange={(e) =>
                  setDrawer({ ...drawer, category: e.target.value })
                }
                placeholder="例如：文生图 / 图生图 / 高清修复 / Flux"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11.5px] text-[var(--text-2)]">
                备注说明
              </label>
              <Textarea
                data-testid="workflow-notes-input"
                rows={4}
                value={drawer.notes}
                onChange={(e) =>
                  setDrawer({ ...drawer, notes: e.target.value })
                }
                placeholder="记录所需自定义节点、推荐步数或使用注意事项..."
              />
            </div>
          </form>
        )}
      </Drawer>

      {/* 删除工作流二次确认 */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle>确认删除工作流</DialogTitle>
            <DialogDescription>
              将永久删除工作流「{deleteTarget?.title}」及其磁盘文件，此操作不可撤销。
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
              data-testid="workflow-confirm-delete-btn"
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

      {/* 新建工作流目录弹窗 */}
      <Dialog open={newFolderOpen} onOpenChange={setNewFolderOpen}>
        <DialogContent className="max-w-[400px]">
          <form onSubmit={(e) => void handleCreateFolder(e)}>
            <DialogHeader>
              <DialogTitle>新建工作流目录</DialogTitle>
              <DialogDescription>
                将在当前位置「{folder || "根目录"}」下创建子目录。
              </DialogDescription>
            </DialogHeader>
            <div className="p-4">
              <Input
                required
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="输入目录名称"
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

      {/* 移动子目录弹窗 */}
      <Dialog
        open={Boolean(folderMoveTarget)}
        onOpenChange={(open) => {
          if (!open) setFolderMoveTarget(null);
        }}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle>移动工作流目录</DialogTitle>
            <DialogDescription>
              将「{folderMoveTarget}」移动到目标目录。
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

      {/* 删除子目录弹窗 */}
      <Dialog
        open={Boolean(folderDeleteTarget)}
        onOpenChange={(open) => {
          if (!open) setFolderDeleteTarget(null);
        }}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle>删除目录「{folderDeleteTarget?.name}」</DialogTitle>
            <DialogDescription>
              {folderDeleteTarget && !folderDeleteTarget.is_empty
                ? `该目录包含 ${folderDeleteTarget.count} 个工作流或子目录，删除非空目录需勾选递归删除。`
                : "确认删除该空目录吗？"}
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
                同时永久删除目录内全部工作流文件（不可撤销）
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
