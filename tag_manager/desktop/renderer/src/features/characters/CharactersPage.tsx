import * as React from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Copy,
  Layers,
  Plus,
  Search,
  Shirt,
  Sparkles,
  Trash2,
  UserSquare2,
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
  Spinner,
  Textarea,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { copyTextToClipboard } from "../../platform/clipboard";
import { useShell } from "../../shell/ShellContext";
import {
  createCharacter,
  createCharacterOutfit,
  deleteCharacter,
  deleteCharacterOutfit,
  fetchCharactersPage,
  updateCharacter,
  type CharacterCard,
  type CharacterOutfit,
} from "./api";

const CHAR_PAGE_LIMIT = 60;

interface CharacterDrawerState {
  mode: "create" | "edit";
  id?: number;
  name: string;
  lora: string;
  lora_weight: string;
  trigger_words: string;
  appearance: string;
  notes: string;
  outfits: CharacterOutfit[];
}

function emptyDrawer(): CharacterDrawerState {
  return {
    mode: "create",
    name: "",
    lora: "",
    lora_weight: "1.0",
    trigger_words: "",
    appearance: "",
    notes: "",
    outfits: [],
  };
}

function characterToPrompt(card: CharacterCard): string {
  const parts: string[] = [];
  if (card.lora) {
    parts.push(`<lora:${card.lora}:${Number(card.lora_weight || 1)}>`);
  }
  if (card.trigger_words) parts.push(card.trigger_words);
  if (card.appearance) parts.push(card.appearance);
  return parts.join(", ");
}

/**
 * 原生角色卡管理页（/characters）：
 * 顶部搜索与新增角色 + 高密度角色网格 + 右侧 Drawer 编辑与多套服装管理。
 */
export function CharactersPage() {
  const { apiBaseUrl } = useShell();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [searchInput, setSearchInput] = React.useState("");
  const [debouncedQ, setDebouncedQ] = React.useState("");
  const [offset, setOffset] = React.useState(0);
  const [cards, setCards] = React.useState<CharacterCard[]>([]);

  const [drawer, setDrawer] = React.useState<CharacterDrawerState | null>(null);
  const [saving, setSaving] = React.useState(false);

  // 服装新增表单状态
  const [outfitName, setOutfitName] = React.useState("");
  const [outfitTags, setOutfitTags] = React.useState("");
  const [outfitNotes, setOutfitNotes] = React.useState("");
  const [addingOutfit, setAddingOutfit] = React.useState(false);
  const [deletingOutfitId, setDeletingOutfitId] = React.useState<number | null>(
    null,
  );

  // 删除角色二次确认
  const [deleteTarget, setDeleteTarget] = React.useState<{
    id: number;
    name: string;
  } | null>(null);
  const [deletingChar, setDeletingChar] = React.useState(false);

  React.useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(searchInput.trim()), 180);
    return () => clearTimeout(timer);
  }, [searchInput]);

  React.useEffect(() => {
    setOffset(0);
  }, [debouncedQ]);

  const charactersQuery = useQuery({
    queryKey: ["characters-page", apiBaseUrl, debouncedQ, offset],
    queryFn: () =>
      fetchCharactersPage(apiBaseUrl, {
        q: debouncedQ,
        offset,
        limit: CHAR_PAGE_LIMIT,
      }),
    retry: 0,
  });

  React.useEffect(() => {
    if (!charactersQuery.data) return;
    if (offset === 0) {
      setCards(charactersQuery.data.rows);
    } else {
      setCards((prev) => {
        const seen = new Set(prev.map((c) => c.id));
        const extra = charactersQuery.data.rows.filter((c) => !seen.has(c.id));
        return [...prev, ...extra];
      });
    }
  }, [charactersQuery.data, offset]);

  const invalidateAll = React.useCallback(() => {
    setOffset(0);
    void queryClient.invalidateQueries({ queryKey: ["characters-page"] });
    void queryClient.invalidateQueries({ queryKey: ["workshop-bootstrap"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  }, [queryClient]);

  const openEditDrawer = (card: CharacterCard) => {
    setOutfitName("");
    setOutfitTags("");
    setOutfitNotes("");
    setDrawer({
      mode: "edit",
      id: card.id,
      name: card.name,
      lora: card.lora || "",
      lora_weight: String(
        Number.isFinite(Number(card.lora_weight)) ? card.lora_weight : 1,
      ),
      trigger_words: card.trigger_words || "",
      appearance: card.appearance || "",
      notes: card.notes || "",
      outfits: card.outfits || [],
    });
  };

  const handleCopy = async (text: string, label: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!text.trim()) return;
    const ok = await copyTextToClipboard(text);
    showToast(ok ? `已复制${label}` : "复制失败", ok ? "success" : "error");
  };

  const handleSaveDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!drawer) return;
    const name = drawer.name.trim();
    if (!name) {
      showToast("角色名称不能为空", "warning");
      return;
    }
    const weightNum = Number(drawer.lora_weight);
    const payload = {
      name,
      lora: drawer.lora.trim(),
      lora_weight: Number.isFinite(weightNum) ? weightNum : 1,
      trigger_words: drawer.trigger_words.trim(),
      appearance: drawer.appearance.trim(),
      notes: drawer.notes.trim(),
    };
    setSaving(true);
    try {
      if (drawer.mode === "create") {
        const created = await createCharacter(apiBaseUrl, payload);
        showToast(`已新增角色「${name}」`, "success");
        setDrawer(null);
        if (created.id) {
          setCards((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
        }
      } else if (drawer.id != null) {
        const updated = await updateCharacter(apiBaseUrl, drawer.id, payload);
        showToast(`已保存角色「${name}」`, "success");
        setCards((prev) =>
          prev.map((c) =>
            c.id === drawer.id
              ? { ...c, ...payload, ...updated, outfits: c.outfits }
              : c,
          ),
        );
        setDrawer(null);
      }
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "保存角色失败"), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleAddOutfit = async () => {
    if (!drawer || drawer.mode !== "edit" || drawer.id == null) return;
    const name = outfitName.trim();
    if (!name) {
      showToast("请输入服装名称", "warning");
      return;
    }
    setAddingOutfit(true);
    try {
      const created = await createCharacterOutfit(apiBaseUrl, drawer.id, {
        name,
        tags: outfitTags.trim(),
        notes: outfitNotes.trim(),
      });
      setDrawer((prev) =>
        prev
          ? {
              ...prev,
              outfits: created.outfits,
            }
          : null,
      );
      setCards((prev) =>
        prev.map((c) =>
          c.id === drawer.id
            ? {
                ...c,
                outfits: created.outfits,
              }
            : c,
        ),
      );
      setOutfitName("");
      setOutfitTags("");
      setOutfitNotes("");
      showToast(`已添加服装「${name}」`, "success");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "添加服装失败"), "error");
    } finally {
      setAddingOutfit(false);
    }
  };

  const handleDeleteOutfit = async (outfit: CharacterOutfit) => {
    if (!drawer || drawer.id == null) return;
    setDeletingOutfitId(outfit.id);
    try {
      await deleteCharacterOutfit(apiBaseUrl, drawer.id, outfit.id);
      setDrawer((prev) =>
        prev
          ? { ...prev, outfits: prev.outfits.filter((o) => o.id !== outfit.id) }
          : null,
      );
      setCards((prev) =>
        prev.map((c) =>
          c.id === drawer.id
            ? { ...c, outfits: c.outfits.filter((o) => o.id !== outfit.id) }
            : c,
        ),
      );
      showToast(`已删除服装「${outfit.name}」`, "info");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "删除服装失败"), "error");
    } finally {
      setDeletingOutfitId(null);
    }
  };

  const handleConfirmDeleteChar = async () => {
    if (!deleteTarget) return;
    setDeletingChar(true);
    try {
      await deleteCharacter(apiBaseUrl, deleteTarget.id);
      setCards((prev) => prev.filter((c) => c.id !== deleteTarget.id));
      if (drawer?.id === deleteTarget.id) {
        setDrawer(null);
      }
      setDeleteTarget(null);
      showToast(`已删除角色「${deleteTarget.name}」`, "info");
      invalidateAll();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "删除角色失败"), "error");
    } finally {
      setDeletingChar(false);
    }
  };

  const hasMore = Boolean(charactersQuery.data?.has_more);
  const nextOffset = charactersQuery.data?.next_offset ?? cards.length;

  return (
    <div
      data-testid="characters-page"
      className="flex-1 min-h-0 flex flex-col bg-[var(--bg-l0)] overflow-hidden"
    >
      {/* 顶部工具栏 */}
      <header className="px-5 py-3 border-b border-[var(--border)] bg-[var(--bg-l1)] flex items-center justify-between flex-wrap gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <UserSquare2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <h1 className="text-[14px] font-semibold text-[var(--text-1)] m-0">
            角色卡
          </h1>
          <Badge tone="neutral" className="mono-num">
            {cards.length} 个角色
          </Badge>
        </div>

        <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
          <div className="relative w-full sm:w-[260px]">
            <Search className="w-3.5 h-3.5 text-[var(--text-3)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              data-testid="characters-search-input"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜索角色名 / LoRA / 触发词 / 外貌..."
              className="pl-8"
            />
          </div>
          <Button
            data-testid="characters-add-btn"
            variant="primary"
            size="md"
            onClick={() => setDrawer(emptyDrawer())}
          >
            <Plus className="w-3.5 h-3.5" />
            新增角色
          </Button>
        </div>
      </header>

      {/* 主体角色卡网格 */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
        {charactersQuery.isLoading && cards.length === 0 ? (
          <div className="py-16 flex justify-center">
            <Spinner label="加载角色卡中..." />
          </div>
        ) : charactersQuery.isError && cards.length === 0 ? (
          <EmptyState
            icon={<UserSquare2 className="w-4 h-4" />}
            title="角色卡加载失败"
            description={extractApiErrorMessage(charactersQuery.error, "请检查后端连接")}
            action={
              <Button
                variant="default"
                size="sm"
                onClick={() => void charactersQuery.refetch()}
              >
                重新加载
              </Button>
            }
          />
        ) : cards.length === 0 ? (
          <EmptyState
            icon={<UserSquare2 className="w-4 h-4" />}
            title={debouncedQ ? "未找到匹配的角色卡" : "暂无角色卡"}
            description={
              debouncedQ
                ? "请尝试更换关键词，或清空搜索条件查看全部角色。"
                : "点击右上角「新增角色」记录 LoRA、触发词与多套服装组合。"
            }
            action={
              !debouncedQ && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => setDrawer(emptyDrawer())}
                >
                  <Plus className="w-3.5 h-3.5" />
                  新增首个角色
                </Button>
              )
            }
          />
        ) : (
          <div className="max-w-[1440px] mx-auto flex flex-col gap-4">
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {cards.map((card) => (
                <Card
                  key={card.id}
                  interactive
                  data-testid={`character-card-${card.id}`}
                  onClick={() => openEditDrawer(card)}
                  className="flex flex-col gap-2.5 p-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-[13.5px] font-semibold text-[var(--text-1)] m-0 truncate">
                        {card.name}
                      </h3>
                      {card.notes && (
                        <p className="text-[11px] text-[var(--text-3)] m-0 mt-0.5 line-clamp-1">
                          {card.notes}
                        </p>
                      )}
                    </div>
                    <Badge
                      tone={card.outfits.length > 0 ? "accent" : "neutral"}
                      className="mono-num shrink-0"
                    >
                      <Shirt className="w-3 h-3" />
                      {card.outfits.length} 套服装
                    </Badge>
                  </div>

                  {/* LoRA & 权重 */}
                  {card.lora && (
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[7px] bg-[var(--bg-l1)] border border-[var(--border-subtle)]">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Layers className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                        <span className="font-mono text-[11.5px] text-[var(--text-1)] truncate">
                          {card.lora}
                        </span>
                        <Badge tone="neutral" className="mono-num text-[10px] py-0">
                          {Number(card.lora_weight ?? 1).toFixed(2)}
                        </Badge>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        title="复制 LoRA 标签"
                        aria-label={`复制 ${card.name} 的 LoRA`}
                        onClick={(e) =>
                          void handleCopy(
                            `<lora:${card.lora}:${Number(card.lora_weight ?? 1)}>`,
                            "LoRA 标签",
                            e,
                          )
                        }
                      >
                        <Copy className="w-3 h-3" />
                      </Button>
                    </div>
                  )}

                  {/* 触发词一键复制 */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-[10.5px] text-[var(--text-3)] mb-0.5">
                        触发词
                      </div>
                      <div className="font-mono text-[11.5px] text-[var(--text-2)] line-clamp-2 break-all">
                        {card.trigger_words || (
                          <span className="font-sans text-[var(--text-3)]">
                            未填写触发词
                          </span>
                        )}
                      </div>
                    </div>
                    {card.trigger_words && (
                      <Button
                        data-testid={`character-copy-trigger-${card.id}`}
                        variant="default"
                        size="xs"
                        onClick={(e) =>
                          void handleCopy(card.trigger_words, "触发词", e)
                        }
                      >
                        <Copy className="w-3 h-3" />
                        复制
                      </Button>
                    )}
                  </div>

                  {/* 外观预览 */}
                  {card.appearance && (
                    <div className="text-[11px] text-[var(--text-3)] line-clamp-2 font-mono bg-[var(--bg-l0)]/60 rounded-[6px] px-2 py-1.5 border border-[var(--border-subtle)]">
                      {card.appearance}
                    </div>
                  )}

                  {/* 底部快捷动作 */}
                  <div className="mt-auto pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
                    <span className="text-[10.5px] text-[var(--text-3)]">
                      点击卡片管理设定与服装
                    </span>
                    <Button
                      variant="subtle"
                      size="xs"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate("/workshop", {
                          state: {
                            positive: characterToPrompt(card),
                            title: card.name,
                            mode: "append",
                          },
                        });
                      }}
                    >
                      <Sparkles className="w-3 h-3" />
                      带入工坊
                    </Button>
                  </div>
                </Card>
              ))}
            </div>

            {hasMore && (
              <div className="flex justify-center pt-1">
                <Button
                  variant="default"
                  size="sm"
                  disabled={charactersQuery.isFetching}
                  onClick={() => setOffset(nextOffset)}
                >
                  {charactersQuery.isFetching ? "加载中..." : "加载更多角色"}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 右侧角色编辑与服装管理 Drawer */}
      <Drawer
        open={Boolean(drawer)}
        onClose={() => setDrawer(null)}
        width={460}
        title={
          drawer?.mode === "create"
            ? "新增角色卡"
            : `编辑角色 · ${drawer?.name || ""}`
        }
        footer={
          drawer && (
            <div className="w-full flex items-center justify-between gap-2">
              {drawer.mode === "edit" && drawer.id != null ? (
                <Button
                  data-testid="character-drawer-delete-btn"
                  variant="danger"
                  size="sm"
                  onClick={() =>
                    setDeleteTarget({ id: drawer.id!, name: drawer.name })
                  }
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  删除角色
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
                  data-testid="character-drawer-save-btn"
                  variant="primary"
                  size="sm"
                  disabled={saving}
                  onClick={(e) => void handleSaveDrawer(e)}
                >
                  {saving ? "保存中..." : "保存角色"}
                </Button>
              </div>
            </div>
          )
        }
      >
        {drawer && (
          <div
            data-testid="character-detail-drawer"
            className="flex flex-col gap-4"
          >
            {/* 角色基础设定 */}
            <form
              onSubmit={(e) => void handleSaveDrawer(e)}
              className="flex flex-col gap-3"
            >
              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] text-[var(--text-2)]">
                  角色名称 *
                </label>
                <Input
                  data-testid="character-name-input"
                  required
                  value={drawer.name}
                  onChange={(e) =>
                    setDrawer({ ...drawer, name: e.target.value })
                  }
                  placeholder="输入角色名"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2 flex flex-col gap-1">
                  <label className="text-[11.5px] text-[var(--text-2)]">
                    关联 LoRA 名称
                  </label>
                  <Input
                    data-testid="character-lora-input"
                    value={drawer.lora}
                    onChange={(e) =>
                      setDrawer({ ...drawer, lora: e.target.value })
                    }
                    placeholder="不含 .safetensors 后缀"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[11.5px] text-[var(--text-2)]">
                    LoRA 权重
                  </label>
                  <Input
                    data-testid="character-weight-input"
                    type="number"
                    step="0.05"
                    value={drawer.lora_weight}
                    onChange={(e) =>
                      setDrawer({ ...drawer, lora_weight: e.target.value })
                    }
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] text-[var(--text-2)]">
                  触发词（逗号分隔）
                </label>
                <Input
                  data-testid="character-triggers-input"
                  value={drawer.trigger_words}
                  onChange={(e) =>
                    setDrawer({ ...drawer, trigger_words: e.target.value })
                  }
                  placeholder="例如：nocturne_girl, silver_crown"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] text-[var(--text-2)]">
                  外观特征 Tag
                </label>
                <Textarea
                  data-testid="character-appearance-input"
                  rows={3}
                  value={drawer.appearance}
                  onChange={(e) =>
                    setDrawer({ ...drawer, appearance: e.target.value })
                  }
                  placeholder="long silver hair, purple eyes, pointed ears..."
                  className="font-mono text-[11.5px]"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] text-[var(--text-2)]">
                  备注
                </label>
                <Input
                  data-testid="character-notes-input"
                  value={drawer.notes}
                  onChange={(e) =>
                    setDrawer({ ...drawer, notes: e.target.value })
                  }
                  placeholder="适用底模或画风说明"
                />
              </div>
            </form>

            {/* 多套服装管理（编辑态可见） */}
            {drawer.mode === "edit" && drawer.id != null && (
              <div className="pt-3 border-t border-[var(--border)] flex flex-col gap-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] font-semibold text-[var(--text-1)] flex items-center gap-1.5">
                    <Shirt className="w-3.5 h-3.5 text-[var(--accent)]" />
                    多套服装预设 ({drawer.outfits.length})
                  </span>
                </div>

                {drawer.outfits.length === 0 ? (
                  <div className="text-[11.5px] text-[var(--text-3)] px-3 py-2.5 rounded-[8px] border border-dashed border-[var(--border)] bg-[var(--bg-l1)]">
                    暂无服装预设，可在下方添加多套服饰标签。
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {drawer.outfits.map((outfit) => (
                      <div
                        key={outfit.id}
                        data-testid={`character-outfit-row-${outfit.id}`}
                        className="rounded-[8px] bg-[var(--bg-l2)] border border-[var(--border)] p-2.5 flex flex-col gap-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12px] font-semibold text-[var(--text-1)] truncate">
                            {outfit.name}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <Button
                              variant="default"
                              size="xs"
                              onClick={() =>
                                void handleCopy(outfit.tags, `服装「${outfit.name}」标签`)
                              }
                            >
                              <Copy className="w-3 h-3" />
                              复制标签
                            </Button>
                            <Button
                              data-testid={`character-delete-outfit-${outfit.id}`}
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`删除服装 ${outfit.name}`}
                              disabled={deletingOutfitId === outfit.id}
                              onClick={() => void handleDeleteOutfit(outfit)}
                            >
                              <Trash2 className="w-3 h-3 text-[var(--red)]" />
                            </Button>
                          </div>
                        </div>
                        {outfit.tags && (
                          <div className="font-mono text-[11px] text-[var(--text-2)] break-all">
                            {outfit.tags}
                          </div>
                        )}
                        {outfit.notes && (
                          <div className="text-[10.5px] text-[var(--text-3)]">
                            {outfit.notes}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* 新增服装行内表单 */}
                <div className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border)] p-2.5 flex flex-col gap-2">
                  <div className="text-[11.5px] font-medium text-[var(--text-2)]">
                    添加新服装
                  </div>
                  <Input
                    data-testid="outfit-name-input"
                    value={outfitName}
                    onChange={(e) => setOutfitName(e.target.value)}
                    placeholder="服装名称（如：月夜礼服 / 日常学院装）"
                  />
                  <Textarea
                    data-testid="outfit-tags-input"
                    rows={2}
                    value={outfitTags}
                    onChange={(e) => setOutfitTags(e.target.value)}
                    placeholder="服装提示词 Tag（逗号分隔）"
                    className="font-mono text-[11.5px] min-h-[58px]"
                  />
                  <div className="flex items-center gap-2">
                    <Input
                      value={outfitNotes}
                      onChange={(e) => setOutfitNotes(e.target.value)}
                      placeholder="备注（可选）"
                      className="flex-1"
                    />
                    <Button
                      data-testid="outfit-add-submit-btn"
                      variant="subtle"
                      size="sm"
                      disabled={addingOutfit}
                      onClick={() => void handleAddOutfit()}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {addingOutfit ? "添加中..." : "添加服装"}
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </Drawer>

      {/* 删除角色二次确认弹窗 */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle>确认删除角色卡</DialogTitle>
            <DialogDescription>
              将永久删除角色「{deleteTarget?.name}」及其关联的全部服装预设，此操作不可撤销。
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
              data-testid="character-confirm-delete-btn"
              variant="danger"
              size="sm"
              disabled={deletingChar}
              onClick={() => void handleConfirmDeleteChar()}
            >
              {deletingChar ? "删除中..." : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
