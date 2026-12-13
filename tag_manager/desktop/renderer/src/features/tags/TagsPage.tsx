import * as React from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownUp,
  BookOpen,
  Check,
  CheckSquare,
  ChevronDown,
  Copy,
  Download,
  FolderPlus,
  FolderTree,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Square,
  Star,
  Tag as TagIcon,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Drawer,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  Input,
  Select,
  Spinner,
  Textarea,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { useShell } from "../../shell/ShellContext";
import {
  bulkDeleteTags,
  clearSubcategory,
  createCategory,
  createTag,
  deleteCategory,
  deleteTag,
  exportTagLibrary,
  fetchTagOverview,
  fetchTags,
  importMagicBook,
  importTagLibrary,
  lookupTags,
  patchTag,
  type CategoryRecord,
  type TagLibraryExportPayload,
  type TagLookupInfo,
  type TagRecord,
} from "./api";
import { CategoryManagerDialog } from "./CategoryManagerDialog";
import { SelectedTagsWorkbench } from "./SelectedTagsWorkbench";
import {
  DRAWER_DEFAULT_WIDTH,
  STORAGE_KEY_DENSITY,
  STORAGE_KEY_DRAWER_COLLAPSED,
  STORAGE_KEY_DRAWER_WIDTH,
  STORAGE_KEY_PREVIEW_MODE,
  STORAGE_KEY_SELECTED_TAGS,
  appendTagsToText,
  clampDrawerWidth,
  normalizeSelectedTagsText,
  readStorageString,
  removeTagFromText,
  splitSelectedTags,
  toggleTagInText,
  writeStorageString,
  type TagDensity,
} from "./tagSelectionUtils";

const PAGE_LIMIT = 80;

interface TagFormState {
  mode: "create" | "edit";
  id?: number;
  tag: string;
  zh: string;
  category: string;
  subcategory: string;
  rating: number;
  source: string;
  notes: string;
}

type PendingTaxonomyDelete =
  | { kind: "category"; category: CategoryRecord }
  | { kind: "subcategory"; category: string; name: string };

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

function downloadJsonFile(filename: string, data: unknown): void {
  const text = JSON.stringify(data, null, 2);
  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/**
 * 原生 Tag 库页面（/tags）：
 * 完整保留原版 Tag 库「横向两级分类胶囊 + 瓷砖卡片点击加入 + 右侧可调宽可收起已选工作台」核心体验，
 * 融入新版克制淡紫夜之主暗色设计系统（#0C0B10 / #111018 / #171622 / #1F1D2C + #9F85F7 细描边）。
 */
export function TagsPage() {
  const { bridge, apiBaseUrl } = useShell();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  // 筛选、密度与模式状态
  const [searchInput, setSearchInput] = React.useState("");
  const [debouncedQ, setDebouncedQ] = React.useState("");
  const [selectedCategory, setSelectedCategory] = React.useState("");
  const [selectedSubcategory, setSelectedSubcategory] = React.useState("");
  const [minRating, setMinRating] = React.useState<number | null>(null);
  const [sortBy, setSortBy] = React.useState<
    "rating" | "tag" | "updated_at" | "created_at"
  >("rating");
  const [sortOrder, setSortOrder] = React.useState<"asc" | "desc">("desc");
  const [offset, setOffset] = React.useState(0);
  const [accumulatedItems, setAccumulatedItems] = React.useState<TagRecord[]>([]);

  // 「Tag 修改」开关（默认关闭，日常浏览点选零干扰）
  const [editMode, setEditMode] = React.useState(false);

  // 密度切换（舒适 / 紧凑，持久化到 localStorage）
  const [density, setDensity] = React.useState<TagDensity>(() =>
    readStorageString(STORAGE_KEY_DENSITY, "comfort") === "compact"
      ? "compact"
      : "comfort",
  );

  // 已选 Tag 工作台状态（全部持久化到 localStorage）
  const [selectedText, setSelectedText] = React.useState<string>(() =>
    readStorageString(STORAGE_KEY_SELECTED_TAGS, ""),
  );
  const [drawerCollapsed, setDrawerCollapsed] = React.useState<boolean>(
    () => readStorageString(STORAGE_KEY_DRAWER_COLLAPSED, "0") === "1",
  );
  const [drawerWidth, setDrawerWidth] = React.useState<number>(() => {
    const raw = Number.parseInt(
      readStorageString(STORAGE_KEY_DRAWER_WIDTH, String(DRAWER_DEFAULT_WIDTH)),
      10,
    );
    return clampDrawerWidth(raw);
  });
  const [previewMode, setPreviewMode] = React.useState<boolean>(
    () => readStorageString(STORAGE_KEY_PREVIEW_MODE, "0") === "1",
  );

  // 中英释义本地缓存（已加载词条即时命中 + /api/tags/lookup 自动补全手输词）
  const [tagLookup, setTagLookup] = React.useState<Record<string, TagLookupInfo>>(
    {},
  );
  const queriedLookupRef = React.useRef<Set<string>>(new Set());

  // 批量删除与抽屉/弹窗状态
  const [selectedIds, setSelectedIds] = React.useState<Set<number>>(new Set());
  const [drawer, setDrawer] = React.useState<TagFormState | null>(null);
  const [savingDrawer, setSavingDrawer] = React.useState(false);
  const [catManagerOpen, setCatManagerOpen] = React.useState(false);
  const [quickAddCatOpen, setQuickAddCatOpen] = React.useState(false);
  const [quickCatName, setQuickCatName] = React.useState("");
  const [quickCatKind, setQuickCatKind] = React.useState<"tag" | "group" | "both">(
    "tag",
  );
  const [quickCatNotes, setQuickCatNotes] = React.useState("");
  const [savingQuickCat, setSavingQuickCat] = React.useState(false);
  const [pendingTaxonomyDelete, setPendingTaxonomyDelete] =
    React.useState<PendingTaxonomyDelete | null>(null);
  const [busyTaxonomyDelete, setBusyTaxonomyDelete] = React.useState(false);
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = React.useState(false);
  const [busyBulk, setBusyBulk] = React.useState(false);
  const [importingMagic, setImportingMagic] = React.useState(false);

  const importFileInputRef = React.useRef<HTMLInputElement | null>(null);
  const gridScrollRef = React.useRef<HTMLDivElement | null>(null);
  const loadMoreSentinelRef = React.useRef<HTMLDivElement | null>(null);

  // 已选词条派生集合（实时与 textarea 双向同步）
  const selectedTags = React.useMemo(
    () => splitSelectedTags(selectedText),
    [selectedText],
  );
  const selectedTagSet = React.useMemo(
    () => new Set(selectedTags),
    [selectedTags],
  );

  // 持久化本地偏好与已选词条
  React.useEffect(() => {
    writeStorageString(STORAGE_KEY_SELECTED_TAGS, selectedText);
  }, [selectedText]);

  React.useEffect(() => {
    writeStorageString(STORAGE_KEY_DENSITY, density);
  }, [density]);

  React.useEffect(() => {
    writeStorageString(STORAGE_KEY_DRAWER_COLLAPSED, drawerCollapsed ? "1" : "0");
  }, [drawerCollapsed]);

  React.useEffect(() => {
    writeStorageString(STORAGE_KEY_DRAWER_WIDTH, String(drawerWidth));
  }, [drawerWidth]);

  React.useEffect(() => {
    writeStorageString(STORAGE_KEY_PREVIEW_MODE, previewMode ? "1" : "0");
  }, [previewMode]);

  // 搜索防抖
  React.useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQ(searchInput.trim());
    }, 180);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // 筛选条件改变时回到第一页并清空批量勾选
  React.useEffect(() => {
    setOffset(0);
    setSelectedIds(new Set());
  }, [debouncedQ, selectedCategory, selectedSubcategory, minRating, sortBy, sortOrder]);

  // 关闭修改模式时清空批量勾选
  React.useEffect(() => {
    if (!editMode && selectedIds.size > 0) {
      setSelectedIds(new Set());
    }
  }, [editMode, selectedIds.size]);

  const overviewQuery = useQuery({
    queryKey: ["tags-overview", apiBaseUrl],
    queryFn: () => fetchTagOverview(apiBaseUrl),
    retry: 0,
  });

  const tagsQuery = useQuery({
    queryKey: [
      "tags-list",
      apiBaseUrl,
      debouncedQ,
      selectedCategory,
      selectedSubcategory,
      minRating,
      sortBy,
      sortOrder,
      offset,
    ],
    queryFn: () =>
      fetchTags(apiBaseUrl, {
        q: debouncedQ,
        category: selectedCategory,
        subcategory: selectedSubcategory,
        min_rating: minRating,
        offset,
        limit: PAGE_LIMIT,
        sort_by: sortBy,
        order: sortOrder,
      }),
    retry: 0,
  });

  // 同步分页列表：offset=0 时覆盖，offset>0 时增量追加，同时灌入中英释义缓存
  React.useEffect(() => {
    if (!tagsQuery.data) return;
    const rows = tagsQuery.data.items;
    if (offset === 0) {
      setAccumulatedItems(rows);
    } else {
      setAccumulatedItems((prev) => {
        const seen = new Set(prev.map((it) => it.id));
        const extra = rows.filter((it) => !seen.has(it.id));
        return [...prev, ...extra];
      });
    }
    if (rows.length > 0) {
      setTagLookup((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const row of rows) {
          const existing = next[row.tag];
          if (
            !existing ||
            existing.missing ||
            existing.zh !== row.zh ||
            existing.category !== row.category ||
            existing.subcategory !== row.subcategory
          ) {
            next[row.tag] = {
              tag: row.tag,
              zh: row.zh || "",
              category: row.category || "",
              subcategory: row.subcategory || "",
            };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, [tagsQuery.data, offset]);

  // 开启「Tag 预览」时，自动调用 /api/tags/lookup 按每批 150 词分批补全未加载词条的中文含义
  React.useEffect(() => {
    if (!previewMode || selectedTags.length === 0) return;
    const missing = Array.from(
      new Set(
        selectedTags.filter(
          (tag) => !tagLookup[tag] && !queriedLookupRef.current.has(tag),
        ),
      ),
    );
    if (missing.length === 0) return;

    const LOOKUP_BATCH_SIZE = 150;
    const batch = missing.slice(0, LOOKUP_BATCH_SIZE);
    const controller = new AbortController();
    let settled = false;
    batch.forEach((tag) => queriedLookupRef.current.add(tag));

    void lookupTags(apiBaseUrl, batch, controller.signal)
      .then((found) => {
        if (controller.signal.aborted) return;
        settled = true;
        setTagLookup((prev) => {
          const next = { ...prev };
          for (const tag of batch) {
            if (found[tag]) {
              next[tag] = found[tag];
            } else {
              next[tag] = {
                tag,
                zh: "",
                category: "",
                subcategory: "",
                missing: true,
              };
            }
          }
          return next;
        });
      })
      .catch(() => {
        if (!settled) {
          batch.forEach((tag) => queriedLookupRef.current.delete(tag));
        }
      });

    return () => {
      controller.abort();
      // 请求被中断且尚未完成时立即释放待查标记，防止词条永久停留在「查询中...」
      if (!settled) {
        batch.forEach((tag) => queriedLookupRef.current.delete(tag));
      }
    };
  }, [previewMode, selectedTags, tagLookup, apiBaseUrl]);

  const invalidateAllTagQueries = React.useCallback(() => {
    setOffset(0);
    void queryClient.invalidateQueries({ queryKey: ["tags-overview"] });
    void queryClient.invalidateQueries({ queryKey: ["tags-list"] });
  }, [queryClient]);

  const categories = overviewQuery.data?.categories ?? [];
  // 一级分类胶囊优先展示 Tag 分类（以及已有 Tag 的分类），保持与原版一致
  const tagCategories = React.useMemo(
    () => categories.filter((c) => c.kind !== "group" || c.tag_count > 0),
    [categories],
  );

  // 当前可见的二级分类列表：选中一级分类时展示其下二级分类，选全部时汇总展示全部二级分类
  const visibleSubcategories = React.useMemo(() => {
    if (selectedCategory) {
      const activeCat = tagCategories.find((c) => c.name === selectedCategory);
      return activeCat?.subcategories ?? [];
    }
    return tagCategories.flatMap((c) => c.subcategories ?? []);
  }, [tagCategories, selectedCategory]);

  const filteredTotal = tagsQuery.data?.total ?? accumulatedItems.length;
  const overviewTotal = overviewQuery.data?.tag_count ?? filteredTotal;
  const hasMore = Boolean(tagsQuery.data?.has_more);
  const nextOffset = tagsQuery.data?.next_offset ?? null;

  // 底部滚动自动加载更多（IntersectionObserver 哨兵，保留按钮兜底）
  React.useEffect(() => {
    if (!hasMore || nextOffset == null || tagsQuery.isFetching) return;
    if (typeof IntersectionObserver === "undefined") return;
    const sentinel = loadMoreSentinelRef.current;
    const root = gridScrollRef.current;
    if (!sentinel || !root) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setOffset(nextOffset);
        }
      },
      { root, rootMargin: "320px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, nextOffset, tagsQuery.isFetching]);

  // ─── 卡片点选与工作台动作 ────────────────────────────────────────────────────

  const handleToggleTagTile = React.useCallback((tag: string) => {
    setSelectedText((prev) => toggleTagInText(prev, tag).nextText);
  }, []);

  const handleAppendKeyword = React.useCallback(
    (keyword: string) => {
      const res = appendTagsToText(selectedText, keyword);
      setSelectedText(res.nextText);
      if (res.addedCount > 0) {
        showToast(`已加入 ${res.addedCount} 个关键词`, "success");
      } else {
        showToast("该关键词已在已选列表中", "info");
      }
    },
    [selectedText, showToast],
  );

  const handleCopySelected = React.useCallback(async () => {
    const clean = selectedTags.join(", ");
    if (!clean) {
      showToast("当前暂无已选 Tag", "warning");
      return;
    }
    const ok = await bridge.copyText(clean);
    showToast(
      ok ? `已复制 ${selectedTags.length} 个 Tag` : "复制失败",
      ok ? "success" : "warning",
    );
  }, [bridge, selectedTags, showToast]);

  const handleSendToWorkshop = React.useCallback(() => {
    const clean = selectedTags.join(", ");
    if (!clean) {
      showToast("请先点选至少一个 Tag", "warning");
      return;
    }
    navigate("/workshop", {
      state: {
        positive: clean,
        title: `Tag 库已选 ${selectedTags.length} 项`,
        mode: "append",
      },
    });
  }, [navigate, selectedTags, showToast]);

  const handleClearSelected = React.useCallback(() => {
    setSelectedText("");
    showToast("已清空已选 Tag", "info");
  }, [showToast]);

  const handleNormalizeSelected = React.useCallback(() => {
    const res = normalizeSelectedTagsText(selectedText);
    setSelectedText(res.nextText);
    const dedupeHint =
      res.removedDuplicates > 0 ? `，去重 ${res.removedDuplicates} 项` : "";
    showToast(`已规范化为 ${res.count} 条 Tag${dedupeHint}`, "success");
  }, [selectedText, showToast]);

  const handleRemovePreviewTag = React.useCallback((tag: string) => {
    setSelectedText((prev) => removeTagFromText(prev, tag));
  }, []);

  // ─── 修改模式：批量选择、编辑抽屉与分类管理 ──────────────────────────────────

  const allSelectedOnPage =
    accumulatedItems.length > 0 &&
    accumulatedItems.every((item) => selectedIds.has(item.id));

  const toggleSelectAll = () => {
    if (allSelectedOnPage) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(accumulatedItems.map((it) => it.id)));
    }
  };

  const toggleSelectOne = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openCreateDrawer = (prefillTag = "") => {
    setDrawer({
      mode: "create",
      tag: prefillTag.trim(),
      zh: "",
      category: selectedCategory,
      subcategory: selectedSubcategory,
      rating: 0,
      source: "desktop-ui",
      notes: "",
    });
  };

  const openEditDrawer = (item: TagRecord) => {
    setDrawer({
      mode: "edit",
      id: item.id,
      tag: item.tag,
      zh: item.zh,
      category: item.category,
      subcategory: item.subcategory,
      rating: item.rating,
      source: item.source,
      notes: item.notes,
    });
  };

  const handleSaveDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!drawer) return;
    const cleanTag = drawer.tag.trim();
    if (!cleanTag) {
      showToast("英文 Tag 不能为空", "warning");
      return;
    }
    setSavingDrawer(true);
    try {
      if (drawer.mode === "create") {
        const created = await createTag(apiBaseUrl, {
          tag: cleanTag,
          zh: drawer.zh.trim(),
          category: drawer.category.trim(),
          subcategory: drawer.subcategory.trim(),
          rating: Number(drawer.rating) || 0,
          source: drawer.source.trim() || "desktop-ui",
          notes: drawer.notes.trim(),
        });
        queriedLookupRef.current.delete(created.tag);
        setTagLookup((prev) => ({
          ...prev,
          [created.tag]: {
            tag: created.tag,
            zh: created.zh || "",
            category: created.category || "",
            subcategory: created.subcategory || "",
          },
        }));
        showToast(`已新增 Tag「${cleanTag}」`, "success");
      } else if (drawer.id != null) {
        const updated = await patchTag(apiBaseUrl, drawer.id, {
          tag: cleanTag,
          zh: drawer.zh.trim(),
          category: drawer.category.trim(),
          subcategory: drawer.subcategory.trim(),
          rating: Number(drawer.rating) || 0,
          source: drawer.source.trim(),
          notes: drawer.notes.trim(),
        });
        queriedLookupRef.current.delete(updated.tag);
        setTagLookup((prev) => ({
          ...prev,
          [updated.tag]: {
            tag: updated.tag,
            zh: updated.zh || "",
            category: updated.category || "",
            subcategory: updated.subcategory || "",
          },
        }));
        showToast(`已更新 Tag「${cleanTag}」`, "success");
      }
      setDrawer(null);
      invalidateAllTagQueries();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "保存 Tag 失败"), "error");
    } finally {
      setSavingDrawer(false);
    }
  };

  const handleDeleteFromDrawer = async () => {
    if (!drawer?.id) return;
    setSavingDrawer(true);
    try {
      await deleteTag(apiBaseUrl, drawer.id);
      showToast(`已删除 Tag「${drawer.tag}」`, "success");
      setDrawer(null);
      invalidateAllTagQueries();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "删除 Tag 失败"), "error");
    } finally {
      setSavingDrawer(false);
    }
  };

  const handleBulkDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBusyBulk(true);
    try {
      const res = await bulkDeleteTags(apiBaseUrl, ids);
      showToast(`已批量删除 ${res.deleted} 条 Tag`, "success");
      setSelectedIds(new Set());
      setBulkDeleteConfirmOpen(false);
      invalidateAllTagQueries();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "批量删除失败"), "error");
    } finally {
      setBusyBulk(false);
    }
  };

  const handleQuickCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = quickCatName.trim();
    if (!name) {
      showToast("分类名称不能为空", "warning");
      return;
    }
    setSavingQuickCat(true);
    try {
      await createCategory(apiBaseUrl, {
        name,
        kind: quickCatKind,
        notes: quickCatNotes.trim(),
      });
      setQuickCatName("");
      setQuickCatNotes("");
      setQuickAddCatOpen(false);
      showToast(`已新增分类「${name}」`, "success");
      invalidateAllTagQueries();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "新增分类失败"), "error");
    } finally {
      setSavingQuickCat(false);
    }
  };

  const handleConfirmTaxonomyDelete = async () => {
    if (!pendingTaxonomyDelete) return;
    setBusyTaxonomyDelete(true);
    try {
      if (pendingTaxonomyDelete.kind === "category") {
        const target = pendingTaxonomyDelete.category;
        const res = await deleteCategory(apiBaseUrl, target.id, true);
        if (selectedCategory === target.name) {
          setSelectedCategory("");
          setSelectedSubcategory("");
        }
        showToast(
          `已删除分类「${target.name}」${res.detached_tags ? `（已解绑 ${res.detached_tags} 条词条）` : ""}`,
          "success",
        );
      } else {
        const { category, name } = pendingTaxonomyDelete;
        const res = await clearSubcategory(apiBaseUrl, { category, name });
        if (selectedSubcategory === name) {
          setSelectedSubcategory("");
        }
        showToast(
          `已清空二级分类「${name}」（影响 ${res.affected_tags} 条词条）`,
          "success",
        );
      }
      setPendingTaxonomyDelete(null);
      invalidateAllTagQueries();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "删除分类失败"), "error");
    } finally {
      setBusyTaxonomyDelete(false);
    }
  };

  // ─── 导入导出 / 魔导书 ────────────────────────────────────────────────────────

  const handleExportJson = async () => {
    try {
      const data = await exportTagLibrary(apiBaseUrl);
      const stamp = new Date().toISOString().slice(0, 10);
      downloadJsonFile(`tag-library-${stamp}.json`, data);
      showToast(`已导出 ${data.tags.length} 条 Tag JSON`, "success");
    } catch (err) {
      showToast(extractApiErrorMessage(err, "导出 Tag 库失败"), "error");
    }
  };

  const handleImportJsonFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await readBlobAsText(file);
      const parsed = JSON.parse(text) as Partial<TagLibraryExportPayload>;
      const cats = Array.isArray(parsed.categories) ? parsed.categories : [];
      const tags = Array.isArray(parsed.tags) ? parsed.tags : [];
      if (cats.length === 0 && tags.length === 0) {
        showToast("JSON 中未包含有效的 categories 或 tags 数据", "warning");
        return;
      }
      const res = await importTagLibrary(apiBaseUrl, {
        categories: cats,
        tags,
      });
      showToast(
        `导入完成：新增 ${res.tags_created} 条、更新 ${res.tags_updated} 条、分类 ${res.categories_upserted} 个`,
        "success",
      );
      invalidateAllTagQueries();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "导入 Tag JSON 失败"), "error");
    } finally {
      if (importFileInputRef.current) {
        importFileInputRef.current.value = "";
      }
    }
  };

  const handleImportMagicBook = async () => {
    setImportingMagic(true);
    try {
      const res = await importMagicBook(apiBaseUrl);
      const msg =
        typeof res.message === "string" && res.message
          ? res.message
          : "魔导书导入完成";
      showToast(msg, "success");
      invalidateAllTagQueries();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "导入魔导书失败"), "error");
    } finally {
      setImportingMagic(false);
    }
  };

  const handleCopySingleTag = async (tagText: string) => {
    const ok = await bridge.copyText(tagText);
    showToast(
      ok ? `已复制「${tagText}」` : "复制失败",
      ok ? "success" : "warning",
    );
  };

  const activeCategorySubOptions = React.useMemo(() => {
    if (!drawer?.category) return [];
    const match = categories.find((c) => c.name === drawer.category);
    return match?.subcategories ?? [];
  }, [categories, drawer?.category]);

  return (
    <div
      data-testid="tags-page"
      data-density={density}
      data-edit-mode={editMode ? "true" : "false"}
      className="flex-1 min-h-0 flex flex-col overflow-hidden relative bg-[var(--bg-l0)]"
    >
      {/* 隐藏的导入 JSON 文件选择器（挂在顶层，避免受下拉菜单关闭销毁影响） */}
      <input
        ref={importFileInputRef}
        type="file"
        accept=".json,application/json"
        data-testid="tags-import-file-input"
        className="hidden"
        onChange={(e) => void handleImportJsonFile(e.target.files?.[0])}
      />

      {/* 1. 顶部紧凑控制栏 */}
      <header className="h-[46px] shrink-0 px-4 bg-[var(--bg-l1)] border-b border-[var(--border)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <TagIcon className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <h1 className="text-[13.5px] font-semibold text-[var(--text-1)] m-0 whitespace-nowrap">
            Tag 库
          </h1>
          <span
            data-testid="tags-count-summary"
            className="mono-num text-[11.5px] text-[var(--text-3)] truncate"
          >
            已加载 {accumulatedItems.length} / 当前筛选 {filteredTotal}，总计{" "}
            {overviewTotal}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* 「Tag 修改」开关（默认关闭） */}
          <label
            data-testid="tags-edit-mode-label"
            title="开启后显示卡片编辑入口、多选框批量删除与分类 × 清理按钮"
            className={cn(
              "inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-[6px] border text-[11.5px] font-medium select-none cursor-pointer transition-colors",
              editMode
                ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                : "bg-[var(--bg-l2)] border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)] hover:border-[var(--border-hover)]",
            )}
          >
            <input
              type="checkbox"
              data-testid="tags-edit-mode-toggle"
              checked={editMode}
              onChange={(e) => setEditMode(e.target.checked)}
              className="sr-only"
            />
            <span
              className={cn(
                "w-2 h-2 rounded-full transition-colors",
                editMode ? "bg-[var(--accent)]" : "bg-[var(--text-3)]/60",
              )}
            />
            <span>Tag 修改</span>
          </label>

          {/* 密度切换：舒适 / 紧凑 */}
          <div
            role="group"
            aria-label="卡片显示密度"
            className="inline-flex items-center h-[26px] rounded-[6px] bg-[var(--bg-l0)] border border-[var(--border)] p-0.5 gap-0.5"
          >
            <span className="text-[10.5px] text-[var(--text-3)] px-1.5 select-none hidden sm:inline">
              密度
            </span>
            <button
              type="button"
              data-testid="tags-density-comfort"
              aria-pressed={density === "comfort"}
              onClick={() => setDensity("comfort")}
              className={cn(
                "h-[20px] px-2 rounded-[4px] text-[11px] font-medium transition-colors cursor-pointer",
                density === "comfort"
                  ? "bg-[var(--bg-l3)] text-[var(--accent)] border border-[var(--accent-border)]"
                  : "text-[var(--text-3)] hover:text-[var(--text-1)] border border-transparent",
              )}
            >
              舒适
            </button>
            <button
              type="button"
              data-testid="tags-density-compact"
              aria-pressed={density === "compact"}
              onClick={() => setDensity("compact")}
              className={cn(
                "h-[20px] px-2 rounded-[4px] text-[11px] font-medium transition-colors cursor-pointer",
                density === "compact"
                  ? "bg-[var(--bg-l3)] text-[var(--accent)] border border-[var(--accent-border)]"
                  : "text-[var(--text-3)] hover:text-[var(--text-1)] border border-transparent",
              )}
            >
              紧凑
            </button>
          </div>

          {/* 精简维护下拉菜单 */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="default"
                size="sm"
                data-testid="tags-maintenance-menu-btn"
              >
                <MoreHorizontal className="w-3.5 h-3.5" />
                <span>维护</span>
                <ChevronDown className="w-3 h-3 text-[var(--text-3)]" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              data-testid="tags-maintenance-menu-content"
            >
              <DropdownMenuItem
                data-testid="tags-menu-add-tag"
                onSelect={() => openCreateDrawer("")}
              >
                <Plus className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>新增 Tag</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                data-testid="tags-menu-manage-cats"
                onSelect={() => setCatManagerOpen(true)}
              >
                <FolderTree className="w-3.5 h-3.5 text-[var(--text-2)]" />
                <span>管理分类/二级分类</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-testid="tags-menu-import-magic"
                disabled={importingMagic}
                onSelect={() => void handleImportMagicBook()}
              >
                <BookOpen className="w-3.5 h-3.5 text-[var(--text-2)]" />
                <span>{importingMagic ? "魔导书导入中..." : "导入魔导书"}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                data-testid="tags-menu-export-json"
                onSelect={() => void handleExportJson()}
              >
                <Download className="w-3.5 h-3.5 text-[var(--text-2)]" />
                <span>导出 JSON</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                data-testid="tags-menu-import-json"
                onSelect={() => importFileInputRef.current?.click()}
              >
                <Upload className="w-3.5 h-3.5 text-[var(--text-2)]" />
                <span>导入 JSON</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {/* 主工作区：左侧筛选胶囊 + Tag 瓷砖网格 | 右侧贴边可调宽已选工作台 */}
      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        <section className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          {/* 顶部筛选停靠区：搜索栏 + 一级分类胶囊条 + 二级分类胶囊条 */}
          <div className="shrink-0 px-3.5 py-2.5 bg-[var(--bg-l1)]/65 border-b border-[var(--border)] flex flex-col gap-2">
            {/* 搜索与轻量筛选行 */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap flex-1 min-w-[220px]">
                <div className="relative flex-1 min-w-[200px] max-w-[360px]">
                  <Search className="w-3.5 h-3.5 text-[var(--text-3)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    data-testid="tags-search-input"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="搜索 tag / 中文 / 备注..."
                    className="pl-8 pr-7 h-[28px] text-[12px]"
                  />
                  {searchInput && (
                    <button
                      type="button"
                      aria-label="清除搜索"
                      data-testid="tags-search-clear-btn"
                      onClick={() => setSearchInput("")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full inline-flex items-center justify-center text-[var(--text-3)] hover:text-[var(--text-1)] hover:bg-[rgba(226,222,245,0.08)] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <Select
                  aria-label="最低评分筛选"
                  data-testid="tags-min-rating-select"
                  value={minRating != null ? String(minRating) : ""}
                  onChange={(e) =>
                    setMinRating(e.target.value ? Number(e.target.value) : null)
                  }
                  className="w-[104px] h-[28px] text-[11.5px]"
                >
                  <option value="">全部评分</option>
                  <option value="1">评分 ≥ 1</option>
                  <option value="3">评分 ≥ 3</option>
                  <option value="4">评分 ≥ 4</option>
                  <option value="5">仅 5 星</option>
                </Select>

                <Select
                  aria-label="排序字段"
                  data-testid="tags-sort-by-select"
                  value={sortBy}
                  onChange={(e) =>
                    setSortBy(
                      e.target.value as
                        | "rating"
                        | "tag"
                        | "updated_at"
                        | "created_at",
                    )
                  }
                  className="w-[108px] h-[28px] text-[11.5px]"
                >
                  <option value="rating">按评分</option>
                  <option value="tag">按英文名</option>
                  <option value="updated_at">按更新</option>
                  <option value="created_at">按创建</option>
                </Select>

                <Button
                  variant="default"
                  size="sm"
                  data-testid="tags-sort-order-btn"
                  onClick={() =>
                    setSortOrder((prev) => (prev === "desc" ? "asc" : "desc"))
                  }
                  title="切换升降序"
                  className="h-[28px] px-2 text-[11.5px]"
                >
                  <ArrowDownUp className="w-3 h-3" />
                  {sortOrder === "desc" ? "降序" : "升序"}
                </Button>
              </div>

              {/* 仅在「Tag 修改」模式下露出批量管理操作 */}
              {editMode && (
                <div
                  data-testid="tags-edit-mode-bar"
                  className="flex items-center gap-1.5 shrink-0"
                >
                  <Button
                    variant="default"
                    size="sm"
                    data-testid="tags-select-all-btn"
                    onClick={toggleSelectAll}
                    disabled={accumulatedItems.length === 0}
                    className="h-[28px] text-[11.5px]"
                  >
                    {allSelectedOnPage ? (
                      <CheckSquare className="w-3.5 h-3.5 text-[var(--accent)]" />
                    ) : (
                      <Square className="w-3.5 h-3.5 text-[var(--text-3)]" />
                    )}
                    <span>{allSelectedOnPage ? "取消全选" : "全选当前"}</span>
                  </Button>
                  {selectedIds.size > 0 && (
                    <Button
                      variant="danger"
                      size="sm"
                      data-testid="tags-bulk-delete-btn"
                      onClick={() => setBulkDeleteConfirmOpen(true)}
                      className="h-[28px] text-[11.5px]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      批量删除 ({selectedIds.size})
                    </Button>
                  )}
                </div>
              )}
            </div>

            {/* 一级分类横向 Tab 胶囊条 */}
            <nav
              aria-label="一级分类"
              data-testid="tags-category-bar"
              className="flex flex-wrap items-center gap-1.5 max-h-[78px] overflow-y-auto px-2 py-1.5 rounded-[8px] bg-[var(--bg-l0)]/75 border border-[var(--border-subtle)]"
            >
              <button
                type="button"
                data-testid="cat-tab-all"
                onClick={() => {
                  setSelectedCategory("");
                  setSelectedSubcategory("");
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-[6px] text-[11.5px] font-medium border transition-colors cursor-pointer whitespace-nowrap",
                  !selectedCategory
                    ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                    : "bg-[var(--bg-l2)] border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)] hover:border-[var(--border-hover)]",
                )}
              >
                <span>全部</span>
                <span className="mono-num text-[10.5px] opacity-75">
                  {overviewTotal}
                </span>
              </button>

              {tagCategories.map((cat) => {
                const active = selectedCategory === cat.name;
                return (
                  <span
                    key={cat.id}
                    className={cn(
                      "inline-flex items-center h-[26px] rounded-[6px] border transition-colors overflow-hidden",
                      active
                        ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                        : "bg-[var(--bg-l2)] border-[var(--border)] text-[var(--text-2)] hover:border-[var(--border-hover)] hover:text-[var(--text-1)]",
                    )}
                  >
                    <button
                      type="button"
                      data-testid={`cat-tab-${cat.name}`}
                      onClick={() => {
                        setSelectedCategory(cat.name);
                        setSelectedSubcategory("");
                      }}
                      className="inline-flex items-center gap-1.5 h-full px-2.5 text-[11.5px] font-medium cursor-pointer whitespace-nowrap bg-transparent border-0 text-current"
                    >
                      <span>{cat.name}</span>
                      <span className="mono-num text-[10.5px] opacity-75">
                        {cat.tag_count}
                      </span>
                    </button>
                    {editMode && (
                      <button
                        type="button"
                        aria-label={`删除分类 ${cat.name}`}
                        data-testid={`cat-delete-${cat.name}`}
                        onClick={() =>
                          setPendingTaxonomyDelete({
                            kind: "category",
                            category: cat,
                          })
                        }
                        title={`删除分类「${cat.name}」`}
                        className="h-full px-1.5 border-l border-[var(--border)] inline-flex items-center justify-center text-[var(--text-3)] hover:text-[var(--red)] hover:bg-[var(--red-soft)] transition-colors cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </span>
                );
              })}

              <button
                type="button"
                data-testid="tags-quick-add-cat-btn"
                onClick={() => setQuickAddCatOpen(true)}
                className="inline-flex items-center gap-1 h-[26px] px-2.5 rounded-[6px] text-[11.5px] font-medium border border-dashed border-[var(--border-hover)] bg-[var(--bg-l1)] text-[var(--text-2)] hover:text-[var(--accent)] hover:border-[var(--accent-border)] transition-colors cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3 h-3" />
                <span>新增分类</span>
              </button>
            </nav>

            {/* 二级分类横向 Tab 胶囊条 */}
            <nav
              aria-label="二级分类"
              data-testid="tags-subcategory-bar"
              className="flex flex-wrap items-center gap-1.5 max-h-[64px] overflow-y-auto px-2 py-1 rounded-[8px] bg-[var(--bg-l0)]/55 border border-[var(--border-subtle)]"
            >
              <button
                type="button"
                data-testid="subcat-tab-all"
                onClick={() => setSelectedSubcategory("")}
                className={cn(
                  "inline-flex items-center gap-1 h-[22px] px-2 rounded-[5px] text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap",
                  !selectedSubcategory
                    ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                    : "bg-[var(--bg-l2)]/80 border-[var(--border)] text-[var(--text-3)] hover:text-[var(--text-1)] hover:border-[var(--border-hover)]",
                )}
              >
                <span>全部</span>
              </button>

              {visibleSubcategories.map((sub) => {
                const active =
                  selectedSubcategory === sub.name &&
                  (!selectedCategory || selectedCategory === sub.category);
                return (
                  <span
                    key={`${sub.category}::${sub.name}`}
                    title={`${sub.category} · ${sub.name}`}
                    className={cn(
                      "inline-flex items-center h-[22px] rounded-[5px] border transition-colors overflow-hidden",
                      active
                        ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                        : "bg-[var(--bg-l2)]/80 border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)] hover:border-[var(--border-hover)]",
                    )}
                  >
                    <button
                      type="button"
                      data-testid={`subcat-tab-${sub.category}-${sub.name}`}
                      onClick={() => {
                        setSelectedCategory(sub.category);
                        setSelectedSubcategory(sub.name);
                      }}
                      className="inline-flex items-center gap-1 h-full px-2 text-[11px] font-medium cursor-pointer whitespace-nowrap bg-transparent border-0 text-current"
                    >
                      <span>{sub.name}</span>
                      <span className="mono-num text-[10px] opacity-70">
                        {sub.count}
                      </span>
                    </button>
                    {editMode && (
                      <button
                        type="button"
                        aria-label={`清空二级分类 ${sub.name}`}
                        data-testid={`subcat-delete-${sub.category}-${sub.name}`}
                        onClick={() =>
                          setPendingTaxonomyDelete({
                            kind: "subcategory",
                            category: sub.category,
                            name: sub.name,
                          })
                        }
                        title={`清空二级分类「${sub.category} / ${sub.name}」归属`}
                        className="h-full px-1 border-l border-[var(--border)] inline-flex items-center justify-center text-[var(--text-3)] hover:text-[var(--red)] hover:bg-[var(--red-soft)] transition-colors cursor-pointer"
                      >
                        <X className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </span>
                );
              })}

              {visibleSubcategories.length === 0 && (
                <span className="text-[11px] text-[var(--text-3)] px-1">
                  当前分类暂无二级分类
                </span>
              )}
            </nav>
          </div>

          {/* 2. 核心主区：Tag 瓷砖卡片网格 */}
          <div
            ref={gridScrollRef}
            className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3"
          >
            {tagsQuery.isLoading && accumulatedItems.length === 0 ? (
              <div className="py-16 flex justify-center">
                <Spinner size="md" label="正在加载 Tag 词条库..." />
              </div>
            ) : tagsQuery.isError ? (
              <div className="p-6">
                <EmptyState
                  icon={<TagIcon className="w-4 h-4" />}
                  title="加载 Tag 列表失败"
                  description={extractApiErrorMessage(
                    tagsQuery.error,
                    "请检查后端 /api/v1/tags 服务状态",
                  )}
                  action={
                    <Button
                      variant="default"
                      size="xs"
                      onClick={() => void tagsQuery.refetch()}
                    >
                      重新加载
                    </Button>
                  }
                />
              </div>
            ) : accumulatedItems.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<TagIcon className="w-4 h-4" />}
                  title="暂无匹配的 Tag 词条"
                  description="可调整搜索词或切换分类胶囊，也可通过右上角「维护」菜单新增 Tag 或导入魔导书。"
                  action={
                    <Button
                      variant="primary"
                      size="xs"
                      onClick={() => openCreateDrawer(searchInput)}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      新增 Tag
                    </Button>
                  }
                />
              </div>
            ) : (
              <div
                data-testid="tags-tile-grid"
                className={cn(
                  "grid",
                  density === "compact"
                    ? "grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-1.5"
                    : "grid-cols-[repeat(auto-fill,minmax(148px,1fr))] gap-2",
                )}
              >
                {accumulatedItems.map((item) => {
                  const isSelected = selectedTagSet.has(item.tag);
                  const isCheckedForDelete = selectedIds.has(item.id);
                  const categoryMeta =
                    [item.category, item.subcategory].filter(Boolean).join(" · ") ||
                    "未分类";
                  const tooltipText = [
                    item.zh ? `${item.zh} (${item.tag})` : item.tag,
                    categoryMeta,
                    item.notes,
                  ]
                    .filter(Boolean)
                    .join("\n");

                  return (
                    <article
                      key={item.id}
                      data-testid={`tag-tile-${item.id}`}
                      data-selected={isSelected ? "true" : "false"}
                      data-checked={isCheckedForDelete ? "true" : "false"}
                      title={tooltipText}
                      className={cn(
                        "group relative flex flex-col overflow-hidden border transition-colors",
                        density === "compact" ? "rounded-[7px]" : "rounded-[9px]",
                        (editMode ? isCheckedForDelete : isSelected)
                          ? "bg-[rgba(159,133,247,0.11)] border-[var(--accent)]"
                          : isSelected
                            ? "bg-[rgba(159,133,247,0.06)] border-[var(--accent-border)]"
                            : "bg-[var(--bg-l2)] border-[var(--border)] hover:bg-[var(--bg-l2-hover)] hover:border-[var(--border-hover)]",
                      )}
                    >
                      {/* 仅在「Tag 修改」模式下露出左上角批量勾选框 */}
                      {editMode && (
                        <label
                          onClick={(e) => e.stopPropagation()}
                          className="absolute left-1.5 top-1.5 z-10 inline-flex items-center justify-center w-5 h-5 rounded-[4px] bg-[var(--bg-l0)]/85 border border-[var(--border-hover)] cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            aria-label={`选择 ${item.tag}`}
                            data-testid={`tag-checkbox-${item.id}`}
                            checked={isCheckedForDelete}
                            onChange={() => toggleSelectOne(item.id)}
                            className="accent-[var(--accent)] cursor-pointer w-3 h-3"
                          />
                        </label>
                      )}

                      {/* 已选右上角轻勾标识 */}
                      {isSelected && (
                        <span
                          aria-hidden="true"
                          data-testid={`tag-tile-selected-badge-${item.id}`}
                          className={cn(
                            "pointer-events-none absolute right-1.5 top-1.5 z-10 inline-flex items-center justify-center rounded-full bg-[var(--accent)] text-[#0E0C17]",
                            density === "compact" ? "w-3.5 h-3.5" : "w-4 h-4",
                          )}
                        >
                          <Check
                            className={
                              density === "compact"
                                ? "w-2.5 h-2.5 stroke-[2.8]"
                                : "w-2.5 h-2.5 stroke-[3]"
                            }
                          />
                        </span>
                      )}

                      {/* 卡片主点击区：常规模式加入/移出已选工作台；Tag 修改模式下改为切换批量多选复选框 */}
                      <button
                        type="button"
                        data-testid={`tag-tile-btn-${item.id}`}
                        aria-pressed={editMode ? isCheckedForDelete : isSelected}
                        onClick={() => {
                          if (editMode) {
                            toggleSelectOne(item.id);
                          } else {
                            handleToggleTagTile(item.tag);
                          }
                        }}
                        className={cn(
                          "flex-1 w-full text-left flex flex-col justify-between bg-transparent border-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent)]",
                          density === "compact"
                            ? "px-2 py-1.5 gap-0.5 min-h-[56px]"
                            : "px-2.5 py-2 gap-1 min-h-[72px]",
                        )}
                      >
                        <div className="min-w-0 flex flex-col gap-0.5">
                          <span
                            className={cn(
                              "block font-semibold truncate text-[var(--text-1)] leading-snug",
                              density === "compact"
                                ? "text-[12px]"
                                : "text-[13px]",
                              editMode && "pl-5",
                              isSelected && "pr-4",
                            )}
                          >
                            {item.zh || item.tag}
                          </span>
                          <span
                            className={cn(
                              "block font-mono truncate leading-snug",
                              density === "compact"
                                ? "text-[10.5px]"
                                : "text-[11.5px]",
                              isSelected
                                ? "text-[var(--accent-hover)]"
                                : "text-[var(--text-2)]",
                            )}
                          >
                            {item.tag}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-1.5 pt-0.5 min-w-0">
                          <span
                            className={cn(
                              "truncate text-[var(--text-3)]",
                              density === "compact"
                                ? "text-[9.5px]"
                                : "text-[10.5px]",
                            )}
                          >
                            {categoryMeta}
                          </span>
                          {item.rating > 0 && (
                            <span
                              title={`评分 ${item.rating} / 5`}
                              className={cn(
                                "inline-flex items-center gap-0.5 shrink-0 text-[var(--amber)]/90 mono-num",
                                density === "compact"
                                  ? "text-[9.5px]"
                                  : "text-[10.5px]",
                              )}
                            >
                              <Star className="w-2.5 h-2.5 fill-current" />
                              <span>{item.rating}</span>
                            </span>
                          )}
                        </div>
                      </button>

                      {/* 仅在「Tag 修改」模式下露出卡片底部「编辑」按钮 */}
                      {editMode && (
                        <button
                          type="button"
                          data-testid={`tag-edit-btn-${item.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditDrawer(item);
                          }}
                          className="w-full h-[24px] px-2 border-t border-[var(--border-subtle)] bg-[var(--bg-l3)] text-[11px] font-medium text-[var(--text-2)] hover:text-[var(--accent)] hover:bg-[var(--accent-soft)] inline-flex items-center justify-center gap-1 transition-colors cursor-pointer"
                        >
                          <Pencil className="w-2.5 h-2.5" />
                          <span>编辑</span>
                        </button>
                      )}
                    </article>
                  );
                })}
              </div>
            )}

            {/* 底部无限滚动哨兵 + 一键加载更多 */}
            {hasMore && nextOffset != null && (
              <div
                ref={loadMoreSentinelRef}
                className="py-4 mt-2 flex items-center justify-center gap-3 border-t border-[var(--border-subtle)]"
              >
                <Button
                  variant="default"
                  size="sm"
                  data-testid="tags-load-more-btn"
                  disabled={tagsQuery.isFetching}
                  onClick={() => setOffset(nextOffset)}
                >
                  {tagsQuery.isFetching ? "加载中..." : "加载更多"}
                </Button>
                <span className="mono-num text-[11px] text-[var(--text-3)]">
                  已加载 {accumulatedItems.length} / 当前筛选 {filteredTotal}
                </span>
              </div>
            )}
          </div>
        </section>

        {/* 3. 右侧可拖拽调宽、可收起的「已选 Tag 工作台」抽屉 */}
        <SelectedTagsWorkbench
          selectedText={selectedText}
          selectedTags={selectedTags}
          onChangeSelectedText={setSelectedText}
          onAppendKeyword={handleAppendKeyword}
          onOpenAddTagWithKeyword={(kw) => openCreateDrawer(kw)}
          onCopySelected={() => void handleCopySelected()}
          onSendToWorkshop={handleSendToWorkshop}
          onClearSelected={handleClearSelected}
          onNormalizeSelected={handleNormalizeSelected}
          onRemoveTag={handleRemovePreviewTag}
          collapsed={drawerCollapsed}
          onToggleCollapsed={setDrawerCollapsed}
          width={drawerWidth}
          onChangeWidth={setDrawerWidth}
          previewMode={previewMode}
          onTogglePreviewMode={setPreviewMode}
          tagLookup={tagLookup}
        />
      </div>

      {/* 右侧 Tag 检视 / 编辑 / 新增抽屉 */}
      <Drawer
        open={Boolean(drawer)}
        onClose={() => setDrawer(null)}
        width={400}
        title={drawer?.mode === "create" ? "新增 Tag 词条" : "Tag 词条检视与编辑"}
        footer={
          drawer && (
            <div className="w-full flex items-center justify-between gap-2">
              {drawer.mode === "edit" ? (
                <Button
                  variant="danger"
                  size="sm"
                  data-testid="tag-drawer-delete-btn"
                  disabled={savingDrawer}
                  onClick={() => void handleDeleteFromDrawer()}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  删除
                </Button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                {drawer.mode === "edit" && (
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => void handleCopySingleTag(drawer.tag)}
                  >
                    <Copy className="w-3.5 h-3.5" />
                    复制
                  </Button>
                )}
                <Button
                  variant="primary"
                  size="sm"
                  data-testid="tag-drawer-save-btn"
                  disabled={savingDrawer}
                  onClick={(e) => void handleSaveDrawer(e)}
                >
                  {savingDrawer ? "保存中..." : "保存"}
                </Button>
              </div>
            </div>
          )
        }
      >
        {drawer && (
          <form
            data-testid="tag-editor-drawer"
            onSubmit={(e) => void handleSaveDrawer(e)}
            className="flex flex-col gap-3"
          >
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">英文 Tag</span>
              <Input
                required
                data-testid="tag-drawer-en-input"
                value={drawer.tag}
                onChange={(e) => setDrawer({ ...drawer, tag: e.target.value })}
                placeholder="例如 masterpiece"
                className="mono-num"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">中文释义</span>
              <Input
                data-testid="tag-drawer-zh-input"
                value={drawer.zh}
                onChange={(e) => setDrawer({ ...drawer, zh: e.target.value })}
                placeholder="例如 杰作"
              />
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1">
                <span className="text-[11.5px] text-[var(--text-2)]">一级分类</span>
                <Input
                  list="tag-category-datalist"
                  value={drawer.category}
                  onChange={(e) =>
                    setDrawer({ ...drawer, category: e.target.value })
                  }
                  placeholder="选择或输入分类"
                />
                <datalist id="tag-category-datalist">
                  {categories.map((c) => (
                    <option key={c.id} value={c.name} />
                  ))}
                </datalist>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11.5px] text-[var(--text-2)]">二级分类</span>
                <Input
                  list="tag-subcategory-datalist"
                  value={drawer.subcategory}
                  onChange={(e) =>
                    setDrawer({ ...drawer, subcategory: e.target.value })
                  }
                  placeholder="可选二级分类"
                />
                <datalist id="tag-subcategory-datalist">
                  {activeCategorySubOptions.map((sub) => (
                    <option key={sub.name} value={sub.name} />
                  ))}
                </datalist>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1">
                <span className="text-[11.5px] text-[var(--text-2)]">
                  评分（0 – 5）
                </span>
                <Select
                  data-testid="tag-drawer-rating-select"
                  value={String(drawer.rating)}
                  onChange={(e) =>
                    setDrawer({ ...drawer, rating: Number(e.target.value) })
                  }
                >
                  {[0, 1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={String(n)}>
                      {n === 0 ? "0（未评分）" : `${n} 星`}
                    </option>
                  ))}
                </Select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11.5px] text-[var(--text-2)]">来源</span>
                <Input
                  value={drawer.source}
                  onChange={(e) =>
                    setDrawer({ ...drawer, source: e.target.value })
                  }
                  placeholder="desktop-ui"
                />
              </label>
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">备注 / 用法</span>
              <Textarea
                rows={4}
                data-testid="tag-drawer-notes-input"
                value={drawer.notes}
                onChange={(e) => setDrawer({ ...drawer, notes: e.target.value })}
                placeholder="记录权重建议、搭配词条或注意事项..."
              />
            </label>
          </form>
        )}
      </Drawer>

      {/* 快速新增一级分类弹窗（对应分类胶囊条末尾「+ 新增分类」） */}
      <Dialog open={quickAddCatOpen} onOpenChange={setQuickAddCatOpen}>
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FolderPlus className="w-4 h-4 text-[var(--accent)]" />
              <span>新增一级分类</span>
            </DialogTitle>
            <DialogDescription>
              创建新的一级分类后将立即出现在顶部分类胶囊栏中。
            </DialogDescription>
          </DialogHeader>
          <form
            data-testid="quick-add-category-form"
            onSubmit={(e) => void handleQuickCreateCategory(e)}
            className="p-4 flex flex-col gap-3"
          >
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">分类名称</span>
              <Input
                required
                data-testid="quick-cat-name-input"
                value={quickCatName}
                onChange={(e) => setQuickCatName(e.target.value)}
                placeholder="例如：7.画风 / 我的常用"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">分类用途</span>
              <Select
                value={quickCatKind}
                onChange={(e) =>
                  setQuickCatKind(e.target.value as "tag" | "group" | "both")
                }
              >
                <option value="tag">Tag 分类</option>
                <option value="group">组合分类</option>
                <option value="both">两者共用</option>
              </Select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">
                分类备注（可选）
              </span>
              <Input
                value={quickCatNotes}
                onChange={(e) => setQuickCatNotes(e.target.value)}
                placeholder="这个分类用来放什么"
              />
            </label>
            <DialogFooter className="px-0 pb-0 pt-2 border-t-0 bg-transparent">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setQuickAddCatOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                data-testid="quick-cat-submit-btn"
                disabled={savingQuickCat}
              >
                {savingQuickCat ? "创建中..." : "新增分类"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 完整分类 / 二级分类管理弹窗 */}
      <CategoryManagerDialog
        open={catManagerOpen}
        onOpenChange={setCatManagerOpen}
        categories={categories}
        onMutated={invalidateAllTagQueries}
      />

      {/* 删除分类 / 清空二级分类确认弹窗 */}
      <Dialog
        open={Boolean(pendingTaxonomyDelete)}
        onOpenChange={(open) => {
          if (!open) setPendingTaxonomyDelete(null);
        }}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-[var(--red)]">
              {pendingTaxonomyDelete?.kind === "category"
                ? "确认删除一级分类"
                : "确认清空二级分类"}
            </DialogTitle>
            <DialogDescription>
              {pendingTaxonomyDelete?.kind === "category"
                ? `确定删除分类「${pendingTaxonomyDelete.category.name}」？该分类下的 Tag 不会被删除，仅解除分类归属。`
                : pendingTaxonomyDelete
                  ? `确定清空二级分类「${pendingTaxonomyDelete.category} / ${pendingTaxonomyDelete.name}」？相关 Tag 不会被删除，仅清空二级分类字段。`
                  : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setPendingTaxonomyDelete(null)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              size="sm"
              data-testid="tags-confirm-taxonomy-delete-btn"
              disabled={busyTaxonomyDelete}
              onClick={() => void handleConfirmTaxonomyDelete()}
            >
              {busyTaxonomyDelete ? "处理中..." : "确认执行"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 批量删除 Tag 确认弹窗 */}
      <Dialog
        open={bulkDeleteConfirmOpen}
        onOpenChange={setBulkDeleteConfirmOpen}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-[var(--red)]">确认批量删除 Tag</DialogTitle>
            <DialogDescription>
              即将永久删除已勾选的 {selectedIds.size} 条 Tag 词条记录，此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setBulkDeleteConfirmOpen(false)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              size="sm"
              data-testid="tags-confirm-bulk-delete-btn"
              disabled={busyBulk}
              onClick={() => void handleBulkDelete()}
            >
              {busyBulk ? "删除中..." : `确认删除 (${selectedIds.size})`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
