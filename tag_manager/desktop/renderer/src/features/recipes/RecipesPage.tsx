import * as React from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Copy,
  FlaskConical,
  LayoutGrid,
  List as ListIcon,
  Plus,
  Search,
  Sparkles,
  Trash2,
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
import { copyTextToClipboard } from "../../platform/clipboard";
import { useShell } from "../../shell/ShellContext";
import {
  createRecipe,
  DEFAULT_RECIPE_TYPES,
  deleteRecipe,
  fetchRecipesList,
  getRecipeTypeLabel,
  updateRecipe,
  type RecipeRecord,
  type RecipeTypeOption,
} from "./api";

interface RecipeDrawerState {
  mode: "create" | "edit";
  id?: number;
  name: string;
  type: string;
  positive_prompt: string;
  negative_prompt: string;
  params_json: string;
  notes: string;
}

function emptyDrawer(defaultType: string): RecipeDrawerState {
  return {
    mode: "create",
    name: "",
    type: defaultType || "scene",
    positive_prompt: "",
    negative_prompt: "",
    params_json: "",
    notes: "",
  };
}

/**
 * 原生配方库页面（/recipes）：
 * 顶部类型筛选胶囊 + 搜索 + 新增配方 + 卡片/列表视图 + 一键复制到/带入提示词工坊 + 右侧 Drawer 编辑删除。
 */
export function RecipesPage() {
  const { apiBaseUrl } = useShell();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [selectedType, setSelectedType] = React.useState("");
  const [searchInput, setSearchInput] = React.useState("");
  const [debouncedQ, setDebouncedQ] = React.useState("");
  const [viewMode, setViewMode] = React.useState<"grid" | "list">("grid");

  const [drawer, setDrawer] = React.useState<RecipeDrawerState | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<{
    id: number;
    name: string;
  } | null>(null);
  const [deleting, setDeleting] = React.useState(false);

  React.useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(searchInput.trim()), 180);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const recipesQuery = useQuery({
    queryKey: ["recipes-list", apiBaseUrl, selectedType, debouncedQ],
    queryFn: () =>
      fetchRecipesList(apiBaseUrl, { type: selectedType, q: debouncedQ }),
    retry: 0,
  });

  const rows = recipesQuery.data?.rows ?? [];
  const countMap = recipesQuery.data?.count_map ?? {};

  // 类型筛选胶囊：若后端返回自定义 recipe_types 则融合展示，默认包含「画风/场景/质量/人物/其他」
  const typeOptions: RecipeTypeOption[] = React.useMemo(() => {
    const backendTypes = recipesQuery.data?.recipe_types ?? [];
    if (backendTypes.length > 0) {
      return backendTypes;
    }
    const merged = [...DEFAULT_RECIPE_TYPES];
    const seen = new Set(merged.map((t) => t.value));
    for (const extraType of [...Object.keys(countMap), ...rows.map((r) => r.type)]) {
      if (extraType && !seen.has(extraType)) {
        seen.add(extraType);
        merged.push({ value: extraType, label: getRecipeTypeLabel(extraType) });
      }
    }
    return merged;
  }, [recipesQuery.data?.recipe_types, countMap, rows]);

  const invalidateAll = React.useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["recipes-list"] });
    void queryClient.invalidateQueries({ queryKey: ["workshop-bootstrap"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  }, [queryClient]);

  const openEditDrawer = (recipe: RecipeRecord) => {
    setDrawer({
      mode: "edit",
      id: recipe.id,
      name: recipe.name,
      type: recipe.type || "scene",
      positive_prompt: recipe.positive_prompt || "",
      negative_prompt: recipe.negative_prompt || "",
      params_json: recipe.params_json || "",
      notes: recipe.notes || "",
    });
  };

  const handleCopyPrompt = async (
    recipe: RecipeRecord,
    e?: React.MouseEvent,
  ) => {
    e?.stopPropagation();
    const combined = recipe.negative_prompt.trim()
      ? `${recipe.positive_prompt.trim()}\nNegative prompt: ${recipe.negative_prompt.trim()}`
      : recipe.positive_prompt.trim();
    if (!combined) {
      showToast("该配方暂无可复制的提示词内容", "warning");
      return;
    }
    const ok = await copyTextToClipboard(combined);
    showToast(ok ? `已复制配方「${recipe.name}」` : "复制失败", ok ? "success" : "error");
  };

  const handleSendToWorkshop = (recipe: RecipeRecord, e?: React.MouseEvent) => {
    e?.stopPropagation();
    navigate("/workshop", {
      state: {
        positive: recipe.positive_prompt || "",
        negative: recipe.negative_prompt || "",
        title: recipe.name,
        mode: "replace",
      },
    });
  };

  const handleSaveDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!drawer) return;
    const name = drawer.name.trim();
    if (!name) {
      showToast("配方名称不能为空", "warning");
      return;
    }
    const payload = {
      name,
      type: drawer.type || "scene",
      positive_prompt: drawer.positive_prompt.trim(),
      negative_prompt: drawer.negative_prompt.trim(),
      params_json: drawer.params_json.trim(),
      notes: drawer.notes.trim(),
    };
    setSaving(true);
    try {
      if (drawer.mode === "create") {
        await createRecipe(apiBaseUrl, payload);
        showToast(`已新增配方「${name}」`, "success");
      } else if (drawer.id != null) {
        await updateRecipe(apiBaseUrl, drawer.id, payload);
        showToast(`已保存配方「${name}」`, "success");
      }
      setDrawer(null);
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "保存配方失败"), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteRecipe(apiBaseUrl, deleteTarget.id);
      if (drawer?.id === deleteTarget.id) setDrawer(null);
      setDeleteTarget(null);
      showToast(`已删除配方「${deleteTarget.name}」`, "info");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "删除配方失败"), "error");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      data-testid="recipes-page"
      className="flex-1 min-h-0 flex flex-col bg-[var(--bg-l0)] overflow-hidden"
    >
      {/* 顶部工具与类型筛选条 */}
      <header className="px-5 py-3 border-b border-[var(--border)] bg-[var(--bg-l1)] flex flex-col gap-2.5 shrink-0">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-2.5">
            <FlaskConical className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <h1 className="text-[14px] font-semibold text-[var(--text-1)] m-0">
              配方库
            </h1>
            <Badge tone="neutral" className="mono-num">
              {rows.length} 条配方
            </Badge>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative w-[220px] sm:w-[260px]">
              <Search className="w-3.5 h-3.5 text-[var(--text-3)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input
                data-testid="recipes-search-input"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="搜索配方名 / 正负提示词 / 备注..."
                className="pl-8"
              />
            </div>

            <div className="flex items-center rounded-[6px] border border-[var(--border)] bg-[var(--bg-l0)] p-0.5">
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
              <button
                type="button"
                aria-label="列表视图"
                onClick={() => setViewMode("list")}
                className={cn(
                  "w-6 h-6 rounded-[4px] inline-flex items-center justify-center cursor-pointer",
                  viewMode === "list"
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "text-[var(--text-3)] hover:text-[var(--text-1)]",
                )}
              >
                <ListIcon className="w-3.5 h-3.5" />
              </button>
            </div>

            <Button
              data-testid="recipes-add-btn"
              variant="primary"
              size="md"
              onClick={() =>
                setDrawer(emptyDrawer(selectedType || typeOptions[0]?.value || "scene"))
              }
            >
              <Plus className="w-3.5 h-3.5" />
              新增配方
            </Button>
          </div>
        </div>

        {/* 类型筛选胶囊 */}
        <div
          data-testid="recipes-type-pills"
          className="flex items-center gap-1.5 flex-wrap"
        >
          <button
            type="button"
            data-testid="recipe-filter-all"
            onClick={() => setSelectedType("")}
            className={cn(
              "px-2.5 py-1 rounded-[6px] text-[11.5px] font-medium border transition-colors cursor-pointer",
              selectedType === ""
                ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                : "bg-[var(--bg-l2)] border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)]",
            )}
          >
            全部
          </button>
          {typeOptions.map((opt) => {
            const active = selectedType === opt.value;
            const count = countMap[opt.value];
            return (
              <button
                key={opt.value}
                type="button"
                data-testid={`recipe-filter-${opt.value}`}
                onClick={() => setSelectedType(opt.value)}
                className={cn(
                  "px-2.5 py-1 rounded-[6px] text-[11.5px] font-medium border transition-colors cursor-pointer inline-flex items-center gap-1",
                  active
                    ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                    : "bg-[var(--bg-l2)] border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)]",
                )}
              >
                <span>{opt.label}</span>
                {typeof count === "number" && (
                  <span className="mono-num text-[10.5px] opacity-75">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </header>

      {/* 内容展示区 */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
        {recipesQuery.isLoading ? (
          <div className="py-16 flex justify-center">
            <Spinner label="加载配方库中..." />
          </div>
        ) : recipesQuery.isError ? (
          <EmptyState
            icon={<FlaskConical className="w-4 h-4" />}
            title="配方库加载失败"
            description={extractApiErrorMessage(recipesQuery.error, "请检查后端连接")}
            action={
              <Button
                variant="default"
                size="sm"
                onClick={() => void recipesQuery.refetch()}
              >
                重试
              </Button>
            }
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<FlaskConical className="w-4 h-4" />}
            title="当前条件下暂无配方"
            description="点击「新增配方」手动创建，或在「提示词工坊」中一键保存。"
            action={
              <Button
                variant="primary"
                size="sm"
                onClick={() => setDrawer(emptyDrawer(selectedType || "scene"))}
              >
                <Plus className="w-3.5 h-3.5" />
                新增配方
              </Button>
            }
          />
        ) : viewMode === "grid" ? (
          <div className="max-w-[1440px] mx-auto grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {rows.map((recipe) => (
              <Card
                key={recipe.id}
                interactive
                data-testid={`recipe-card-${recipe.id}`}
                onClick={() => openEditDrawer(recipe)}
                className="flex flex-col gap-2.5 p-3.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-[var(--text-1)] m-0 truncate">
                    {recipe.name}
                  </h3>
                  <Badge tone="accent" className="shrink-0">
                    {getRecipeTypeLabel(recipe.type)}
                  </Badge>
                </div>

                {recipe.positive_prompt && (
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[10px] uppercase tracking-wider text-[var(--text-3)]">
                      Positive
                    </span>
                    <div className="font-mono text-[11px] text-[var(--text-2)] bg-[var(--bg-l1)] border border-[var(--border-subtle)] rounded-[6px] px-2.5 py-1.5 line-clamp-3 break-all">
                      {recipe.positive_prompt}
                    </div>
                  </div>
                )}

                {recipe.negative_prompt && (
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[10px] uppercase tracking-wider text-[var(--text-3)]">
                      Negative
                    </span>
                    <div className="font-mono text-[11px] text-[var(--text-3)] bg-[var(--bg-l0)]/70 border border-[var(--border-subtle)] rounded-[6px] px-2.5 py-1.5 line-clamp-2 break-all">
                      {recipe.negative_prompt}
                    </div>
                  </div>
                )}

                {recipe.notes && (
                  <p className="text-[11px] text-[var(--text-3)] m-0 line-clamp-1">
                    {recipe.notes}
                  </p>
                )}

                <div className="mt-auto pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
                  <span className="mono-num text-[10.5px] text-[var(--text-3)]">
                    {(recipe.updated_at || "").slice(0, 16)}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="default"
                      size="xs"
                      onClick={(e) => void handleCopyPrompt(recipe, e)}
                    >
                      <Copy className="w-3 h-3" />
                      复制
                    </Button>
                    <Button
                      data-testid={`recipe-send-workshop-${recipe.id}`}
                      variant="subtle"
                      size="xs"
                      onClick={(e) => handleSendToWorkshop(recipe, e)}
                    >
                      <Sparkles className="w-3 h-3" />
                      发送到工坊
                    </Button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        ) : (
          <div className="max-w-[1440px] mx-auto rounded-[10px] border border-[var(--border)] bg-[var(--bg-l2)] overflow-hidden">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--bg-l1)] text-[11px] text-[var(--text-3)]">
                  <th className="py-2 px-3 font-medium">配方名称</th>
                  <th className="py-2 px-3 font-medium w-[92px]">类型</th>
                  <th className="py-2 px-3 font-medium">正向 / 负向预览</th>
                  <th className="py-2 px-3 font-medium w-[190px] text-right">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((recipe) => (
                  <tr
                    key={recipe.id}
                    data-testid={`recipe-row-${recipe.id}`}
                    onClick={() => openEditDrawer(recipe)}
                    className="border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[var(--bg-l2-hover)] cursor-pointer"
                  >
                    <td className="py-2.5 px-3 align-top">
                      <div className="text-[12.5px] font-medium text-[var(--text-1)]">
                        {recipe.name}
                      </div>
                      {recipe.notes && (
                        <div className="text-[11px] text-[var(--text-3)] truncate max-w-[220px]">
                          {recipe.notes}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 align-top">
                      <Badge tone="accent">
                        {getRecipeTypeLabel(recipe.type)}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-3 align-top max-w-[480px]">
                      <div className="font-mono text-[11px] text-[var(--text-2)] truncate">
                        {recipe.positive_prompt || "—"}
                      </div>
                      {recipe.negative_prompt && (
                        <div className="font-mono text-[10.5px] text-[var(--text-3)] truncate mt-0.5">
                          Neg: {recipe.negative_prompt}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 align-top text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <Button
                          variant="default"
                          size="xs"
                          onClick={(e) => void handleCopyPrompt(recipe, e)}
                        >
                          <Copy className="w-3 h-3" />
                          复制
                        </Button>
                        <Button
                          variant="subtle"
                          size="xs"
                          onClick={(e) => handleSendToWorkshop(recipe, e)}
                        >
                          <Sparkles className="w-3 h-3" />
                          工坊
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 右侧配方新建/编辑 Drawer */}
      <Drawer
        open={Boolean(drawer)}
        onClose={() => setDrawer(null)}
        width={460}
        title={
          drawer?.mode === "create"
            ? "新增提示词配方"
            : `编辑配方 · ${drawer?.name || ""}`
        }
        footer={
          drawer && (
            <div className="w-full flex items-center justify-between gap-2">
              {drawer.mode === "edit" && drawer.id != null ? (
                <Button
                  data-testid="recipe-drawer-delete-btn"
                  variant="danger"
                  size="sm"
                  onClick={() =>
                    setDeleteTarget({ id: drawer.id!, name: drawer.name })
                  }
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  删除配方
                </Button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setDrawer(null)}
                >
                  取消
                </Button>
                <Button
                  data-testid="recipe-drawer-save-btn"
                  variant="primary"
                  size="sm"
                  disabled={saving}
                  onClick={(e) => void handleSaveDrawer(e)}
                >
                  {saving ? "保存中..." : "保存配方"}
                </Button>
              </div>
            </div>
          )
        }
      >
        {drawer && (
          <form
            data-testid="recipe-detail-drawer"
            onSubmit={(e) => void handleSaveDrawer(e)}
            className="flex flex-col gap-3"
          >
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2 flex flex-col gap-1">
                <label className="text-[11.5px] text-[var(--text-2)]">
                  配方名称 *
                </label>
                <Input
                  data-testid="recipe-name-input"
                  required
                  value={drawer.name}
                  onChange={(e) =>
                    setDrawer({ ...drawer, name: e.target.value })
                  }
                  placeholder="例如：月光哥特画风"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] text-[var(--text-2)]">
                  类型
                </label>
                <Select
                  data-testid="recipe-type-select"
                  value={drawer.type}
                  onChange={(e) =>
                    setDrawer({ ...drawer, type: e.target.value })
                  }
                >
                  {typeOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                  {!typeOptions.some((o) => o.value === drawer.type) && (
                    <option value={drawer.type}>
                      {getRecipeTypeLabel(drawer.type)}
                    </option>
                  )}
                </Select>
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11.5px] text-[var(--text-2)]">
                正向提示词 (Positive)
              </label>
              <Textarea
                data-testid="recipe-positive-input"
                rows={5}
                value={drawer.positive_prompt}
                onChange={(e) =>
                  setDrawer({ ...drawer, positive_prompt: e.target.value })
                }
                placeholder="masterpiece, best quality, ..."
                className="font-mono text-[11.5px]"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11.5px] text-[var(--text-2)]">
                负向提示词 (Negative)
              </label>
              <Textarea
                data-testid="recipe-negative-input"
                rows={3}
                value={drawer.negative_prompt}
                onChange={(e) =>
                  setDrawer({ ...drawer, negative_prompt: e.target.value })
                }
                placeholder="lowres, bad anatomy, ..."
                className="font-mono text-[11.5px]"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11.5px] text-[var(--text-2)]">
                采样参数 JSON（可选）
              </label>
              <Textarea
                rows={2}
                value={drawer.params_json}
                onChange={(e) =>
                  setDrawer({ ...drawer, params_json: e.target.value })
                }
                placeholder='{"sampler": "Euler a", "steps": 28, "cfg": 7}'
                className="font-mono text-[11.5px] min-h-[56px]"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11.5px] text-[var(--text-2)]">
                备注
              </label>
              <Input
                data-testid="recipe-notes-input"
                value={drawer.notes}
                onChange={(e) =>
                  setDrawer({ ...drawer, notes: e.target.value })
                }
                placeholder="适用模型、光照风格或其他说明"
              />
            </div>
          </form>
        )}
      </Drawer>

      {/* 删除二次确认弹窗 */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle>确认删除配方</DialogTitle>
            <DialogDescription>
              将永久删除配方「{deleteTarget?.name}」，此操作不可撤销。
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
              data-testid="recipe-confirm-delete-btn"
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
