import * as React from "react";
import { FolderTree, Pencil, Plus, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { useShell } from "../../shell/ShellContext";
import {
  clearSubcategory,
  createCategory,
  deleteCategory,
  patchCategory,
  renameSubcategory,
  type CategoryRecord,
} from "./api";

export interface CategoryManagerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  categories: CategoryRecord[];
  onMutated: () => void;
}

export function CategoryManagerDialog({
  open,
  onOpenChange,
  categories,
  onMutated,
}: CategoryManagerDialogProps) {
  const { apiBaseUrl } = useShell();
  const { showToast } = useToast();

  const [tab, setTab] = React.useState<"categories" | "subcategories">(
    "categories",
  );
  const [newName, setNewName] = React.useState("");
  const [newKind, setNewKind] = React.useState<"tag" | "group" | "both">("tag");
  const [newNotes, setNewNotes] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  // 编辑一级分类行
  const [editingCatId, setEditingCatId] = React.useState<number | null>(null);
  const [editingCatName, setEditingCatName] = React.useState("");

  // 重命名二级分类行
  const [renamingSubKey, setRenamingSubKey] = React.useState<string | null>(null);
  const [renamingSubValue, setRenamingSubValue] = React.useState("");

  const allSubcategories = React.useMemo(
    () =>
      categories.flatMap((c) =>
        (c.subcategories || []).map((sub) => ({
          ...sub,
          key: `${c.name}::${sub.name}`,
        })),
      ),
    [categories],
  );

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusy(true);
    try {
      await createCategory(apiBaseUrl, {
        name: newName.trim(),
        kind: newKind,
        notes: newNotes.trim(),
      });
      setNewName("");
      setNewNotes("");
      showToast("已新建一级分类", "success");
      onMutated();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "新建分类失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCategoryRename = async (catId: number) => {
    if (!editingCatName.trim()) return;
    setBusy(true);
    try {
      await patchCategory(apiBaseUrl, catId, { name: editingCatName.trim() });
      setEditingCatId(null);
      showToast("已更新分类名称", "success");
      onMutated();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "重命名分类失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCategory = async (cat: CategoryRecord) => {
    setBusy(true);
    try {
      const res = await deleteCategory(apiBaseUrl, cat.id, true);
      showToast(
        `已删除分类「${cat.name}」${res.detached_tags ? `（已解绑 ${res.detached_tags} 个词条）` : ""}`,
        "success",
      );
      onMutated();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "删除分类失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleRenameSub = async (category: string, oldName: string) => {
    const next = renamingSubValue.trim();
    if (!next || next === oldName) {
      setRenamingSubKey(null);
      return;
    }
    setBusy(true);
    try {
      const res = await renameSubcategory(apiBaseUrl, {
        category,
        name: oldName,
        new_name: next,
      });
      setRenamingSubKey(null);
      showToast(
        `已重命名二级分类为「${next}」（影响 ${res.affected_tags} 条）`,
        "success",
      );
      onMutated();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "重命名二级分类失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleClearSub = async (category: string, name: string) => {
    setBusy(true);
    try {
      const res = await clearSubcategory(apiBaseUrl, { category, name });
      showToast(
        `已清空二级分类「${name}」归属（影响 ${res.affected_tags} 条）`,
        "success",
      );
      onMutated();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "清空二级分类失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="category-manager-dialog"
        className="max-w-[660px]"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderTree className="w-4 h-4 text-[var(--accent)]" />
            <span>管理分类与二级分类</span>
          </DialogTitle>
          <DialogDescription>
            管理一级分类增删改名，或批量重命名、清空派生二级分类归属。
          </DialogDescription>
        </DialogHeader>

        <div className="px-4 pt-3 flex items-center gap-1 border-b border-[var(--border)]">
          <button
            type="button"
            onClick={() => setTab("categories")}
            className={cn(
              "px-3 py-1.5 text-[12px] border-b-2 -mb-px cursor-pointer transition-colors",
              tab === "categories"
                ? "border-[var(--accent)] text-[var(--text-1)] font-medium"
                : "border-transparent text-[var(--text-3)] hover:text-[var(--text-2)]",
            )}
          >
            一级分类 ({categories.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("subcategories")}
            className={cn(
              "px-3 py-1.5 text-[12px] border-b-2 -mb-px cursor-pointer transition-colors",
              tab === "subcategories"
                ? "border-[var(--accent)] text-[var(--text-1)] font-medium"
                : "border-transparent text-[var(--text-3)] hover:text-[var(--text-2)]",
            )}
          >
            二级分类 ({allSubcategories.length})
          </button>
        </div>

        <div className="p-4 max-h-[54vh] overflow-y-auto flex flex-col gap-3">
          {tab === "categories" ? (
            <>
              <form
                onSubmit={(e) => void handleCreateCategory(e)}
                className="flex flex-wrap items-center gap-2 rounded-[8px] bg-[var(--bg-l2)] border border-[var(--border)] p-2.5"
              >
                <Input
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="新分类名称（如 7.画风）"
                  className="flex-1 min-w-[160px]"
                />
                <Select
                  value={newKind}
                  onChange={(e) =>
                    setNewKind(e.target.value as "tag" | "group" | "both")
                  }
                  className="w-[100px]"
                >
                  <option value="tag">Tag 分类</option>
                  <option value="group">组合分类</option>
                  <option value="both">两者共用</option>
                </Select>
                <Input
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  placeholder="备注（可选）"
                  className="w-[140px]"
                />
                <Button type="submit" variant="primary" size="sm" disabled={busy}>
                  <Plus className="w-3.5 h-3.5" />
                  新增
                </Button>
              </form>

              <div className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-[8px] border border-[var(--border)] bg-[var(--bg-l1)]">
                {categories.length === 0 ? (
                  <div className="py-6 text-center text-[12px] text-[var(--text-3)]">
                    暂无一级分类
                  </div>
                ) : (
                  categories.map((cat) => {
                    const editing = editingCatId === cat.id;
                    return (
                      <div
                        key={cat.id}
                        className="px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                      >
                        {editing ? (
                          <div className="flex items-center gap-1.5 flex-1">
                            <Input
                              value={editingCatName}
                              onChange={(e) => setEditingCatName(e.target.value)}
                              className="h-[26px] flex-1"
                            />
                            <Button
                              variant="primary"
                              size="xs"
                              disabled={busy}
                              onClick={() => void handleSaveCategoryRename(cat.id)}
                            >
                              保存
                            </Button>
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => setEditingCatId(null)}
                            >
                              取消
                            </Button>
                          </div>
                        ) : (
                          <>
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-medium text-[var(--text-1)] truncate">
                                {cat.name}
                              </span>
                              <Badge tone="neutral" className="py-0 text-[10px] mono-num">
                                {cat.tag_count} 条
                              </Badge>
                              <Badge tone="neutral" className="py-0 text-[10px]">
                                {cat.kind}
                              </Badge>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => {
                                  setEditingCatId(cat.id);
                                  setEditingCatName(cat.name);
                                }}
                              >
                                <Pencil className="w-3 h-3" />
                                改名
                              </Button>
                              <Button
                                variant="ghost"
                                size="xs"
                                disabled={busy}
                                className="text-[var(--red)] hover:text-[var(--red)]"
                                onClick={() => void handleDeleteCategory(cat)}
                              >
                                <Trash2 className="w-3 h-3" />
                                删除
                              </Button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-[8px] border border-[var(--border)] bg-[var(--bg-l1)]">
              {allSubcategories.length === 0 ? (
                <div className="py-6 text-center text-[12px] text-[var(--text-3)]">
                  暂无已使用的二级分类
                </div>
              ) : (
                allSubcategories.map((sub) => {
                  const renaming = renamingSubKey === sub.key;
                  return (
                    <div
                      key={sub.key}
                      className="px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                    >
                      {renaming ? (
                        <div className="flex items-center gap-1.5 flex-1">
                          <span className="text-[11px] text-[var(--text-3)] shrink-0">
                            {sub.category} /
                          </span>
                          <Input
                            value={renamingSubValue}
                            onChange={(e) => setRenamingSubValue(e.target.value)}
                            className="h-[26px] flex-1"
                          />
                          <Button
                            variant="primary"
                            size="xs"
                            disabled={busy}
                            onClick={() =>
                              void handleRenameSub(sub.category, sub.name)
                            }
                          >
                            确定
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => setRenamingSubKey(null)}
                          >
                            取消
                          </Button>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center gap-2 min-w-0">
                            <Badge tone="neutral" className="py-0 text-[10px]">
                              {sub.category}
                            </Badge>
                            <span className="text-[var(--text-1)] font-medium truncate">
                              {sub.name}
                            </span>
                            <span className="mono-num text-[11px] text-[var(--text-3)]">
                              ({sub.count})
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => {
                                setRenamingSubKey(sub.key);
                                setRenamingSubValue(sub.name);
                              }}
                            >
                              <Pencil className="w-3 h-3" />
                              重命名
                            </Button>
                            <Button
                              variant="ghost"
                              size="xs"
                              disabled={busy}
                              className="text-[var(--amber)] hover:text-[var(--amber)]"
                              onClick={() =>
                                void handleClearSub(sub.category, sub.name)
                              }
                            >
                              清空归属
                            </Button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            完成
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
