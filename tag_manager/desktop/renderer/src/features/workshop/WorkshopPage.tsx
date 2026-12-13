import * as React from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookMarked,
  Copy,
  Eraser,
  FlaskConical,
  Languages,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Search,
  Sparkles,
  Tag as TagIcon,
  UserSquare2,
  Wand2,
  X,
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
  Textarea,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { copyTextToClipboard } from "../../platform/clipboard";
import { useShell } from "../../shell/ShellContext";
import {
  appendPromptSegment,
  applyPromptOperations,
  extractRawTagKey,
  fetchWorkshopBootstrap,
  fetchWorkshopTagsPage,
  formatAndDedupePrompt,
  lookupWorkshopTags,
  optimizePromptWithLlm,
  removePromptSegment,
  saveWorkshopRecipe,
  splitPromptSegments,
  type CopilotContextSnapshot,
  type PromptOperation,
  type TagLookupEntry,
  type WorkshopCharacter,
  type WorkshopNavigationState,
  type WorkshopRecipe,
  type WorkshopTag,
} from "./api";
import { CopilotPanel } from "./CopilotPanel";

type AssetTab = "characters" | "recipes" | "tags";

export const WORKSHOP_DRAFT_STORAGE_KEY = "wardrobe_workshop_draft_v1";

interface WorkshopDraftPayload {
  positive: string;
  negative: string;
}

function loadWorkshopDraft(): WorkshopDraftPayload {
  try {
    const raw = window.localStorage.getItem(WORKSHOP_DRAFT_STORAGE_KEY);
    if (!raw) return { positive: "", negative: "" };
    const parsed = JSON.parse(raw) as Partial<WorkshopDraftPayload>;
    return {
      positive: typeof parsed.positive === "string" ? parsed.positive : "",
      negative: typeof parsed.negative === "string" ? parsed.negative : "",
    };
  } catch {
    return { positive: "", negative: "" };
  }
}

function saveWorkshopDraft(positive: string, negative: string): void {
  try {
    if (!positive && !negative) {
      window.localStorage.removeItem(WORKSHOP_DRAFT_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(
      WORKSHOP_DRAFT_STORAGE_KEY,
      JSON.stringify({ positive, negative }),
    );
  } catch {
    // 忽略隐私模式或本地存储配额异常
  }
}

function clearWorkshopDraft(): void {
  try {
    window.localStorage.removeItem(WORKSHOP_DRAFT_STORAGE_KEY);
  } catch {
    // 忽略本地存储异常
  }
}

const SAVE_RECIPE_TYPES = [
  { value: "scene", label: "场景" },
  { value: "artist_mix", label: "画风 / 画师串" },
  { value: "quality", label: "质量" },
  { value: "character", label: "人物" },
  { value: "negative", label: "负面模板" },
  { value: "other", label: "其他" },
];

const RECIPE_TYPE_LABELS: Record<string, string> = {
  artist_mix: "画风",
  style: "画风",
  scene: "场景",
  quality: "质量",
  character: "人物",
  negative: "负向",
  params: "参数",
  other: "其他",
};

/**
 * 原生提示词工坊 + 融合 AI Copilot（/workshop）：
 * 三栏桌面创作台（可折叠左资产快选栏 + 中 Prompt 编辑器与中文对照 + 可折叠右原生 Copilot 栏）。
 */
export function WorkshopPage() {
  const { apiBaseUrl } = useShell();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();

  // 布局折叠状态
  const [leftOpen, setLeftOpen] = React.useState(true);
  const [rightOpen, setRightOpen] = React.useState(true);
  const [assetTab, setAssetTab] = React.useState<AssetTab>("characters");

  // 中栏 Prompt 编辑器状态（启动时自动恢复未清空草稿）
  const initialDraft = React.useMemo(() => loadWorkshopDraft(), []);
  const [positive, setPositive] = React.useState(initialDraft.positive);
  const [negative, setNegative] = React.useState(initialDraft.negative);
  const [optimizing, setOptimizing] = React.useState(false);

  const draftRef = React.useRef<WorkshopDraftPayload>({ positive, negative });
  draftRef.current = { positive, negative };
  const skipFirstDraftPersistRef = React.useRef(true);

  // 防抖持久化正向/负向草稿，切页再返回自动恢复
  React.useEffect(() => {
    if (skipFirstDraftPersistRef.current) {
      skipFirstDraftPersistRef.current = false;
      return;
    }
    const timer = setTimeout(() => {
      saveWorkshopDraft(positive, negative);
    }, 250);
    return () => clearTimeout(timer);
  }, [positive, negative]);

  // 组件卸载前同步落盘最新草稿，防止刚编辑完立即切页丢失
  React.useEffect(() => {
    return () => {
      saveWorkshopDraft(draftRef.current.positive, draftRef.current.negative);
    };
  }, []);

  // 当前已选上下文追踪（用于传给 Copilot）
  const [activeCharacter, setActiveCharacter] =
    React.useState<WorkshopCharacter | null>(null);
  const [activeOutfitName, setActiveOutfitName] = React.useState("");
  const [activeRecipeIds, setActiveRecipeIds] = React.useState<
    Record<string, number>
  >({});
  const [activeArtistName, setActiveArtistName] = React.useState("");
  const [activeSceneName, setActiveSceneName] = React.useState("");

  // 左栏筛选状态
  const [charSearch, setCharSearch] = React.useState("");
  const [recipeSearch, setRecipeSearch] = React.useState("");
  const [tagSearch, setTagSearch] = React.useState("");
  const [debouncedTagQ, setDebouncedTagQ] = React.useState("");
  const [tagCategory, setTagCategory] = React.useState("");
  const [tagOffset, setTagOffset] = React.useState(0);
  const [extraTags, setExtraTags] = React.useState<WorkshopTag[]>([]);
  const [loadingMoreTags, setLoadingMoreTags] = React.useState(false);
  const [tagsHasMore, setTagsHasMore] = React.useState(false);
  const [tagsNextOffset, setTagsNextOffset] = React.useState(0);

  // 中文词条实时对照缓存
  const [lookupMap, setLookupMap] = React.useState<Record<string, TagLookupEntry>>({});
  const queriedTagsRef = React.useRef<Set<string>>(new Set());

  // 保存为新配方弹窗
  const [saveDialogOpen, setSaveDialogOpen] = React.useState(false);
  const [recipeName, setRecipeName] = React.useState("");
  const [recipeType, setRecipeType] = React.useState("scene");
  const [recipeNotes, setRecipeNotes] = React.useState("");
  const [savingRecipe, setSavingRecipe] = React.useState(false);

  // 接收来自配方库 / 图库的跳转带入（route state 或 URL query）
  const consumedNavKeyRef = React.useRef<string>("");
  React.useEffect(() => {
    const state = (location.state ?? null) as WorkshopNavigationState | null;
    const sp = new URLSearchParams(location.search);
    const queryPos = sp.get("positive") || "";
    const queryNeg = sp.get("negative") || "";
    const hasState = Boolean(state && (state.positive || state.negative));
    const hasQuery = Boolean(queryPos || queryNeg);
    if (!hasState && !hasQuery) return;

    const navKey = `${location.key}|${location.search}`;
    if (consumedNavKeyRef.current === navKey) return;
    consumedNavKeyRef.current = navKey;

    const incomingPos = (state?.positive ?? queryPos).trim();
    const incomingNeg = (state?.negative ?? queryNeg).trim();
    const mode = state?.mode ?? "replace";

    if (incomingPos || mode === "replace") {
      setPositive((prev) =>
        mode === "append" ? appendPromptSegment(prev, incomingPos) : incomingPos,
      );
    }
    if (incomingNeg || mode === "replace") {
      setNegative((prev) =>
        mode === "append" ? appendPromptSegment(prev, incomingNeg) : incomingNeg,
      );
    }
    showToast(
      state?.title
        ? `已将「${state.title}」带入提示词工坊`
        : "已将提示词带入工坊编辑框",
      "success",
    );
    if (hasState) {
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location.key, location.pathname, location.search, location.state, navigate, showToast]);

  // 初始化工坊数据（优先 /api/workshop/bootstrap，自动优雅回退）
  const bootstrapQuery = useQuery({
    queryKey: ["workshop-bootstrap", apiBaseUrl],
    queryFn: () => fetchWorkshopBootstrap(apiBaseUrl),
    retry: 0,
    staleTime: 30_000,
  });

  // Tag 搜索防抖
  React.useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedTagQ(tagSearch.trim());
    }, 180);
    return () => clearTimeout(timer);
  }, [tagSearch]);

  // Tag 分页查询（当切换搜索/分类时查询 /api/tags/page）
  const isTagFiltered = Boolean(debouncedTagQ || tagCategory);
  const tagsPageQuery = useQuery({
    queryKey: ["workshop-tags-page", apiBaseUrl, debouncedTagQ, tagCategory],
    queryFn: () =>
      fetchWorkshopTagsPage(apiBaseUrl, {
        q: debouncedTagQ,
        category: tagCategory,
        offset: 0,
        limit: 60,
      }),
    enabled: assetTab === "tags" && (isTagFiltered || (bootstrapQuery.data?.initialTags.length ?? 0) === 0),
    retry: 0,
  });

  React.useEffect(() => {
    setTagOffset(0);
    setExtraTags([]);
  }, [debouncedTagQ, tagCategory]);

  React.useEffect(() => {
    if ((isTagFiltered || !bootstrapQuery.data?.initialTags.length) && tagsPageQuery.data) {
      setTagsHasMore(tagsPageQuery.data.has_more);
      setTagsNextOffset(tagsPageQuery.data.next_offset);
    } else if (!isTagFiltered && bootstrapQuery.data) {
      setTagsHasMore(bootstrapQuery.data.initialTagsHasMore);
      setTagsNextOffset(bootstrapQuery.data.initialTagsNextOffset);
    }
  }, [isTagFiltered, tagsPageQuery.data, bootstrapQuery.data]);

  const displayedTags = React.useMemo(() => {
    const base = isTagFiltered
      ? tagsPageQuery.data?.rows ?? []
      : (bootstrapQuery.data?.initialTags.length ?? 0) > 0
        ? bootstrapQuery.data!.initialTags
        : tagsPageQuery.data?.rows ?? [];
    if (extraTags.length === 0) return base;
    const seen = new Set(base.map((t) => t.id));
    return [...base, ...extraTags.filter((t) => !seen.has(t.id))];
  }, [isTagFiltered, tagsPageQuery.data, bootstrapQuery.data, extraTags]);

  const handleLoadMoreTags = async () => {
    if (loadingMoreTags || !tagsHasMore) return;
    setLoadingMoreTags(true);
    try {
      const next = await fetchWorkshopTagsPage(apiBaseUrl, {
        q: debouncedTagQ,
        category: tagCategory,
        offset: tagsNextOffset || tagOffset + 60,
        limit: 60,
      });
      setExtraTags((prev) => [...prev, ...next.rows]);
      setTagOffset(next.next_offset);
      setTagsNextOffset(next.next_offset);
      setTagsHasMore(next.has_more);
    } catch (err) {
      showToast(extractApiErrorMessage(err, "加载更多词条失败"), "error");
    } finally {
      setLoadingMoreTags(false);
    }
  };

  // 正向词条列表与中文实时对照查询
  const positiveSegments = React.useMemo(
    () => splitPromptSegments(positive),
    [positive],
  );
  const negativeSegments = React.useMemo(
    () => splitPromptSegments(negative),
    [negative],
  );

  React.useEffect(() => {
    const rawKeys = positiveSegments
      .map(extractRawTagKey)
      .filter((key) => Boolean(key) && !queriedTagsRef.current.has(key));
    if (rawKeys.length === 0) return;

    const controller = new AbortController();
    const timer = setTimeout(() => {
      const batch = Array.from(new Set(rawKeys)).slice(0, 80);
      lookupWorkshopTags(apiBaseUrl, batch, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          batch.forEach((k) => queriedTagsRef.current.add(k));
          if (Object.keys(res).length > 0) {
            setLookupMap((prev) => ({ ...prev, ...res }));
          }
        })
        .catch(() => {
          // 查找失败时允许下次重试
        });
    }, 240);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [positiveSegments, apiBaseUrl]);

  // 左栏过滤后的角色与配方
  const characters = bootstrapQuery.data?.characters ?? [];
  const recipes = bootstrapQuery.data?.recipes ?? [];
  const categories = bootstrapQuery.data?.categories ?? [];

  const filteredCharacters = React.useMemo(() => {
    const q = charSearch.trim().toLowerCase();
    if (!q) return characters;
    return characters.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.lora.toLowerCase().includes(q) ||
        c.trigger_words.toLowerCase().includes(q) ||
        c.outfits.some((o) => o.name.toLowerCase().includes(q)),
    );
  }, [characters, charSearch]);

  const filteredRecipes = React.useMemo(() => {
    const q = recipeSearch.trim().toLowerCase();
    if (!q) return recipes;
    return recipes.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.positive_prompt.toLowerCase().includes(q) ||
        (r.notes || "").toLowerCase().includes(q),
    );
  }, [recipes, recipeSearch]);

  // 资产插入动作
  const handleInsertCharacter = (char: WorkshopCharacter) => {
    const chunks: string[] = [];
    if (char.lora) {
      const weight = Number.isFinite(char.lora_weight) ? char.lora_weight : 1;
      chunks.push(`<lora:${char.lora}:${weight}>`);
    }
    if (char.trigger_words) chunks.push(char.trigger_words);
    if (char.appearance) chunks.push(char.appearance);
    if (chunks.length > 0) {
      setPositive((prev) => appendPromptSegment(prev, chunks.join(", ")));
    }
    setActiveCharacter(char);
    setActiveRecipeIds((prev) => ({ ...prev, character: char.id }));
    showToast(`已插入角色「${char.name}」词条`, "success");
  };

  const handleInsertOutfit = (
    char: WorkshopCharacter,
    outfitName: string,
    outfitTags: string,
    outfitId: number,
  ) => {
    if (!outfitTags.trim()) {
      showToast("该服装暂未配置标签", "warning");
      return;
    }
    setPositive((prev) => appendPromptSegment(prev, outfitTags));
    setActiveCharacter(char);
    setActiveOutfitName(outfitName);
    setActiveRecipeIds((prev) => ({
      ...prev,
      character: char.id,
      outfit: outfitId,
    }));
    showToast(`已插入服装「${outfitName}」`, "success");
  };

  const handleInsertRecipe = (recipe: WorkshopRecipe, includeNegative: boolean) => {
    if (recipe.positive_prompt) {
      setPositive((prev) => appendPromptSegment(prev, recipe.positive_prompt));
    }
    if (includeNegative && recipe.negative_prompt) {
      setNegative((prev) => appendPromptSegment(prev, recipe.negative_prompt));
    }
    setActiveRecipeIds((prev) => ({ ...prev, [recipe.type || "scene"]: recipe.id }));
    if (recipe.type === "artist_mix" || recipe.type === "style") {
      setActiveArtistName(recipe.name);
    } else if (recipe.type === "scene") {
      setActiveSceneName(recipe.name);
    }
    showToast(`已插入配方「${recipe.name}」`, "success");
  };

  const handleInsertTag = (tag: WorkshopTag) => {
    setPositive((prev) => appendPromptSegment(prev, tag.tag));
    if (tag.zh) {
      setLookupMap((prev) => ({
        ...prev,
        [tag.tag]: {
          tag: tag.tag,
          zh: tag.zh,
          category: tag.category,
          subcategory: tag.subcategory,
        },
      }));
      queriedTagsRef.current.add(tag.tag);
    }
  };

  // 中栏编辑工具动作
  const handleDedupe = (target: "positive" | "negative") => {
    const raw = target === "positive" ? positive : negative;
    const res = formatAndDedupePrompt(raw);
    if (target === "positive") setPositive(res.text);
    else setNegative(res.text);
    showToast(
      res.removedCount > 0
        ? `已格式化并去除 ${res.removedCount} 条重复词条`
        : `已格式化整理（共 ${res.count} 条）`,
      "info",
    );
  };

  const handleOptimizeWithLlm = async () => {
    if (!positive.trim()) {
      showToast("请先输入正向提示词再执行 AI 润色", "warning");
      return;
    }
    setOptimizing(true);
    try {
      const optimized = await optimizePromptWithLlm(apiBaseUrl, positive);
      if (optimized.trim()) {
        setPositive(optimized.trim());
        showToast("AI 润色完成，已更新正向提示词", "success");
      } else {
        showToast("LLM 返回结果为空", "warning");
      }
    } catch (err) {
      showToast(extractApiErrorMessage(err, "AI 润色失败"), "error");
    } finally {
      setOptimizing(false);
    }
  };

  const handleCopy = async (text: string, label: string) => {
    if (!text.trim()) {
      showToast(`${label}为空`, "warning");
      return;
    }
    const ok = await copyTextToClipboard(text);
    showToast(ok ? `已复制${label}` : "复制失败，请手动复制", ok ? "success" : "error");
  };

  const handleSaveAsRecipe = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = recipeName.trim();
    if (!name) {
      showToast("请输入配方名称", "warning");
      return;
    }
    setSavingRecipe(true);
    try {
      await saveWorkshopRecipe(apiBaseUrl, {
        name,
        type: recipeType,
        positive_prompt: positive.trim(),
        negative_prompt: negative.trim(),
        notes: recipeNotes.trim(),
      });
      setSaveDialogOpen(false);
      setRecipeName("");
      setRecipeNotes("");
      void queryClient.invalidateQueries({ queryKey: ["workshop-bootstrap"] });
      void queryClient.invalidateQueries({ queryKey: ["recipes-list"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      showToast(`已保存为配方「${name}」`, "success");
    } catch (err) {
      showToast(extractApiErrorMessage(err, "保存配方失败"), "error");
    } finally {
      setSavingRecipe(false);
    }
  };

  const handleApplyCopilotOperations = React.useCallback(
    (operations: PromptOperation[]): number => {
      const posOps = operations.filter((op) => (op.target || "positive") === "positive");
      const negOps = operations.filter((op) => op.target === "negative");
      const posResult = applyPromptOperations(positive, posOps);
      const negResult = applyPromptOperations(negative, negOps);
      setPositive(posResult.text);
      setNegative(negResult.text);
      return posResult.appliedCount + negResult.appliedCount;
    },
    [positive, negative],
  );

  const contextSnapshot: CopilotContextSnapshot = React.useMemo(
    () => ({
      character: activeCharacter?.name ?? "",
      outfit: activeOutfitName,
      artist: activeArtistName,
      scene: activeSceneName,
      negative_template: "",
      positive_preview: positive.slice(0, 120),
      negative_preview: negative.slice(0, 120),
    }),
    [activeCharacter, activeOutfitName, activeArtistName, activeSceneName, positive, negative],
  );

  return (
    <div
      data-testid="workshop-page"
      className="flex-1 min-h-0 flex flex-col bg-[var(--bg-l0)] overflow-hidden"
    >
      {/* 顶部精简工作台栏 */}
      <header className="h-[44px] px-4 border-b border-[var(--border)] bg-[var(--bg-l1)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Button
            data-testid="workshop-toggle-left"
            variant="ghost"
            size="icon"
            title={leftOpen ? "折叠资产快选栏" : "展开资产快选栏"}
            aria-label={leftOpen ? "折叠资产快选栏" : "展开资产快选栏"}
            onClick={() => setLeftOpen((v) => !v)}
          >
            {leftOpen ? (
              <PanelLeftClose className="w-4 h-4" />
            ) : (
              <PanelLeftOpen className="w-4 h-4" />
            )}
          </Button>
          <Sparkles className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <h1 className="text-[13.5px] font-semibold text-[var(--text-1)] m-0 truncate">
            提示词工坊
          </h1>
          <Badge tone="neutral" className="mono-num">
            {positiveSegments.length} 正向 · {negativeSegments.length} 负向
          </Badge>
          {activeCharacter && (
            <Badge tone="accent" className="hidden sm:inline-flex">
              当前角色：{activeCharacter.name}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            data-testid="workshop-clear-btn"
            variant="ghost"
            size="sm"
            onClick={() => {
              setPositive("");
              setNegative("");
              draftRef.current = { positive: "", negative: "" };
              clearWorkshopDraft();
              setActiveCharacter(null);
              setActiveOutfitName("");
              showToast("已清空编辑框", "info");
            }}
          >
            <Eraser className="w-3.5 h-3.5" />
            清空
          </Button>
          <Button
            data-testid="workshop-save-recipe-open-btn"
            variant="primary"
            size="sm"
            onClick={() => {
              setRecipeName(activeCharacter ? `${activeCharacter.name} 配方` : "");
              setSaveDialogOpen(true);
            }}
          >
            <BookMarked className="w-3.5 h-3.5" />
            保存为配方
          </Button>
          <Button
            data-testid="workshop-toggle-right"
            variant={rightOpen ? "subtle" : "default"}
            size="sm"
            title={rightOpen ? "折叠 AI Copilot" : "展开 AI Copilot"}
            onClick={() => setRightOpen((v) => !v)}
          >
            {rightOpen ? (
              <PanelRightClose className="w-3.5 h-3.5" />
            ) : (
              <PanelRightOpen className="w-3.5 h-3.5" />
            )}
            Copilot
          </Button>
        </div>
      </header>

      {/* 三栏主体区域 */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* 左栏：资产快选 */}
        {leftOpen && (
          <aside
            data-testid="workshop-asset-sidebar"
            className="w-[300px] shrink-0 h-full bg-[var(--bg-explorer)] border-r border-[var(--border)] flex flex-col min-h-0 overflow-hidden"
          >
            {/* 资产分类切换 */}
            <div className="p-2 border-b border-[var(--border)] grid grid-cols-3 gap-1 shrink-0">
              {(
                [
                  ["characters", "角色卡", UserSquare2],
                  ["recipes", "配方", FlaskConical],
                  ["tags", "Tag 库", TagIcon],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  data-testid={`workshop-tab-${id}`}
                  onClick={() => setAssetTab(id)}
                  className={cn(
                    "h-[28px] rounded-[6px] text-[11.5px] font-medium flex items-center justify-center gap-1 border transition-colors cursor-pointer",
                    assetTab === id
                      ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                      : "bg-transparent border-transparent text-[var(--text-2)] hover:bg-[var(--bg-l2)] hover:text-[var(--text-1)]",
                  )}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              ))}
            </div>

            {/* 角色卡列表 */}
            {assetTab === "characters" && (
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                <div className="p-2 border-b border-[var(--border-subtle)] shrink-0">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[var(--text-3)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <Input
                      value={charSearch}
                      onChange={(e) => setCharSearch(e.target.value)}
                      placeholder="筛选角色 / 服装 / LoRA..."
                      className="pl-8 h-[28px] text-[11.5px]"
                    />
                  </div>
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto p-2 flex flex-col gap-2">
                  {bootstrapQuery.isLoading ? (
                    <div className="py-8 flex justify-center">
                      <Spinner size="sm" label="加载角色中..." />
                    </div>
                  ) : filteredCharacters.length === 0 ? (
                    <EmptyState
                      title="暂无匹配角色卡"
                      description="前往「角色卡」页添加后即可在此一键插入。"
                      className="py-6"
                    />
                  ) : (
                    filteredCharacters.map((char) => (
                      <div
                        key={char.id}
                        data-testid={`workshop-char-item-${char.id}`}
                        className="rounded-[8px] bg-[var(--bg-l2)] border border-[var(--border)] p-2.5 flex flex-col gap-1.5"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-[12px] font-semibold text-[var(--text-1)] truncate">
                            {char.name}
                          </span>
                          <Button
                            data-testid={`workshop-insert-char-${char.id}`}
                            variant="subtle"
                            size="xs"
                            onClick={() => handleInsertCharacter(char)}
                          >
                            <Plus className="w-3 h-3" />
                            插入
                          </Button>
                        </div>
                        {char.lora && (
                          <div className="mono-num text-[10.5px] text-[var(--text-3)] truncate">
                            LoRA: {char.lora} ({char.lora_weight})
                          </div>
                        )}
                        {char.trigger_words && (
                          <div className="text-[11px] text-[var(--text-2)] line-clamp-1">
                            {char.trigger_words}
                          </div>
                        )}
                        {char.outfits.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-1 border-t border-[var(--border-subtle)]">
                            {char.outfits.map((outfit) => (
                              <button
                                key={outfit.id}
                                type="button"
                                data-testid={`workshop-insert-outfit-${outfit.id}`}
                                onClick={() =>
                                  handleInsertOutfit(
                                    char,
                                    outfit.name,
                                    outfit.tags,
                                    outfit.id,
                                  )
                                }
                                title={outfit.tags || outfit.name}
                                className="px-2 py-0.5 rounded-[5px] text-[10.5px] bg-[var(--bg-l1)] border border-[var(--border)] text-[var(--text-2)] hover:text-[var(--accent)] hover:border-[var(--accent-border)] transition-colors cursor-pointer"
                              >
                                + {outfit.name}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* 配方列表 */}
            {assetTab === "recipes" && (
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                <div className="p-2 border-b border-[var(--border-subtle)] shrink-0">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[var(--text-3)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <Input
                      value={recipeSearch}
                      onChange={(e) => setRecipeSearch(e.target.value)}
                      placeholder="筛选配方名或关键词..."
                      className="pl-8 h-[28px] text-[11.5px]"
                    />
                  </div>
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto p-2 flex flex-col gap-2">
                  {filteredRecipes.length === 0 ? (
                    <EmptyState
                      title="暂无可用配方"
                      description="在工坊保存配方或前往配方库新建。"
                      className="py-6"
                    />
                  ) : (
                    filteredRecipes.map((recipe) => (
                      <div
                        key={recipe.id}
                        data-testid={`workshop-recipe-item-${recipe.id}`}
                        className="rounded-[8px] bg-[var(--bg-l2)] border border-[var(--border)] p-2.5 flex flex-col gap-1.5"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-[12px] font-medium text-[var(--text-1)] truncate">
                            {recipe.name}
                          </span>
                          <Badge tone="neutral" className="text-[10px] py-0">
                            {RECIPE_TYPE_LABELS[recipe.type] || recipe.type}
                          </Badge>
                        </div>
                        {recipe.positive_prompt && (
                          <div className="font-mono text-[10.5px] text-[var(--text-3)] line-clamp-2 break-all">
                            {recipe.positive_prompt}
                          </div>
                        )}
                        <div className="flex items-center justify-end gap-1 pt-1">
                          <Button
                            variant="default"
                            size="xs"
                            onClick={() => handleInsertRecipe(recipe, false)}
                          >
                            插入正向
                          </Button>
                          <Button
                            variant="subtle"
                            size="xs"
                            data-testid={`workshop-apply-recipe-${recipe.id}`}
                            onClick={() => handleInsertRecipe(recipe, true)}
                          >
                            插入正负
                          </Button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* 分类 Tag 点选 */}
            {assetTab === "tags" && (
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                <div className="p-2 border-b border-[var(--border-subtle)] flex flex-col gap-1.5 shrink-0">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[var(--text-3)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <Input
                      data-testid="workshop-tag-search"
                      value={tagSearch}
                      onChange={(e) => setTagSearch(e.target.value)}
                      placeholder="搜索英文或中文 Tag..."
                      className="pl-8 h-[28px] text-[11.5px]"
                    />
                  </div>
                  {categories.length > 0 && (
                    <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                      <button
                        type="button"
                        onClick={() => setTagCategory("")}
                        className={cn(
                          "px-2 py-0.5 rounded-[5px] text-[10.5px] whitespace-nowrap border cursor-pointer",
                          !tagCategory
                            ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                            : "bg-[var(--bg-l2)] border-[var(--border)] text-[var(--text-3)]",
                        )}
                      >
                        全部
                      </button>
                      {categories.map((c) => (
                        <button
                          key={c.category}
                          type="button"
                          onClick={() => setTagCategory(c.category)}
                          className={cn(
                            "px-2 py-0.5 rounded-[5px] text-[10.5px] whitespace-nowrap border cursor-pointer",
                            tagCategory === c.category
                              ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                              : "bg-[var(--bg-l2)] border-[var(--border)] text-[var(--text-3)]",
                          )}
                        >
                          {c.category}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto p-2">
                  {tagsPageQuery.isLoading ? (
                    <div className="py-8 flex justify-center">
                      <Spinner size="sm" label="加载词条..." />
                    </div>
                  ) : displayedTags.length === 0 ? (
                    <EmptyState title="暂无匹配 Tag" className="py-6" />
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {displayedTags.map((tag) => (
                        <button
                          key={tag.id || tag.tag}
                          type="button"
                          data-testid={`workshop-tag-chip-${tag.tag}`}
                          onClick={() => handleInsertTag(tag)}
                          title={`${tag.tag}${tag.zh ? ` · ${tag.zh}` : ""}`}
                          className="px-2 py-1 rounded-[6px] bg-[var(--bg-l2)] border border-[var(--border)] hover:border-[var(--accent-border)] hover:bg-[var(--accent-soft)]/50 text-left transition-colors cursor-pointer max-w-full"
                        >
                          <div className="font-mono text-[11px] text-[var(--text-1)] truncate">
                            {tag.tag}
                          </div>
                          {tag.zh && (
                            <div className="text-[10px] text-[var(--text-3)] truncate">
                              {tag.zh}
                            </div>
                          )}
                        </button>
                      ))}
                      {tagsHasMore && (
                        <div className="w-full pt-2 flex justify-center">
                          <Button
                            variant="default"
                            size="xs"
                            disabled={loadingMoreTags}
                            onClick={() => void handleLoadMoreTags()}
                          >
                            {loadingMoreTags ? "加载中..." : "加载更多 Tag"}
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </aside>
        )}

        {/* 中栏：Prompt 编辑器与实时中文对照 */}
        <section
          data-testid="workshop-editor-column"
          className="flex-1 min-w-0 h-full overflow-y-auto px-4 py-3.5 flex flex-col gap-3.5"
        >
          {/* 正向提示词编辑卡 */}
          <div className="rounded-[10px] bg-[var(--bg-l2)] border border-[var(--border)] p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[12.5px] font-semibold text-[var(--text-1)]">
                  正向提示词 (Positive)
                </span>
                <span className="mono-num text-[11px] text-[var(--text-3)]">
                  {positiveSegments.length} tags · {positive.length} chars
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <Button
                  data-testid="workshop-dedupe-positive-btn"
                  variant="default"
                  size="xs"
                  onClick={() => handleDedupe("positive")}
                >
                  去重格式化
                </Button>
                <Button
                  data-testid="workshop-llm-optimize-btn"
                  variant="subtle"
                  size="xs"
                  disabled={optimizing}
                  onClick={() => void handleOptimizeWithLlm()}
                >
                  <Wand2 className="w-3 h-3" />
                  {optimizing ? "润色中..." : "AI 润色"}
                </Button>
                <Button
                  data-testid="workshop-copy-positive-btn"
                  variant="default"
                  size="xs"
                  onClick={() => void handleCopy(positive, "正向提示词")}
                >
                  <Copy className="w-3 h-3" />
                  复制正向
                </Button>
              </div>
            </div>

            <Textarea
              data-testid="workshop-positive-input"
              rows={7}
              value={positive}
              onChange={(e) => setPositive(e.target.value)}
              placeholder="点击左侧角色/配方/Tag 快速插入，或直接输入英文逗号分隔的提示词..."
              className="font-mono text-[12px] min-h-[156px] leading-[1.6]"
            />
          </div>

          {/* 实时词条中文对照预览 */}
          <div
            data-testid="workshop-zh-preview"
            className="rounded-[10px] bg-[var(--bg-l1)] border border-[var(--border)] p-3 flex flex-col gap-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[var(--text-2)] flex items-center gap-1.5">
                <Languages className="w-3.5 h-3.5 text-[var(--accent)]" />
                实时词条中文对照预览
              </span>
              <span className="text-[11px] text-[var(--text-3)]">
                点击词条右侧 × 可快速移除
              </span>
            </div>
            {positiveSegments.length === 0 ? (
              <div className="text-[11.5px] text-[var(--text-3)] py-1">
                在上方输入或插入提示词后，自动通过本地词库匹配中文释义。
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5 max-h-[140px] overflow-y-auto">
                {positiveSegments.map((seg, idx) => {
                  const rawKey = extractRawTagKey(seg);
                  const entry = rawKey ? lookupMap[rawKey] : undefined;
                  const isLora = seg.startsWith("<lora:");
                  return (
                    <span
                      key={`${seg}-${idx}`}
                      className={cn(
                        "inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[6px] border text-[11px]",
                        isLora
                          ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                          : "bg-[var(--bg-l2)] border-[var(--border)] text-[var(--text-1)]",
                      )}
                    >
                      <span className="font-mono">{seg}</span>
                      {entry?.zh && (
                        <span className="text-[10.5px] text-[var(--text-3)] border-l border-[var(--border)] pl-1.5">
                          {entry.zh}
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label={`移除 ${seg}`}
                        onClick={() =>
                          setPositive((prev) => removePromptSegment(prev, seg))
                        }
                        className="text-[var(--text-3)] hover:text-[var(--red)] cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </div>

          {/* 负向提示词编辑卡 */}
          <div className="rounded-[10px] bg-[var(--bg-l2)] border border-[var(--border)] p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[12.5px] font-semibold text-[var(--text-1)]">
                  负向提示词 (Negative)
                </span>
                <span className="mono-num text-[11px] text-[var(--text-3)]">
                  {negativeSegments.length} tags · {negative.length} chars
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="default"
                  size="xs"
                  onClick={() => handleDedupe("negative")}
                >
                  去重格式化
                </Button>
                <Button
                  variant="default"
                  size="xs"
                  onClick={() => void handleCopy(negative, "负向提示词")}
                >
                  <Copy className="w-3 h-3" />
                  复制负向
                </Button>
                <Button
                  data-testid="workshop-copy-both-btn"
                  variant="subtle"
                  size="xs"
                  onClick={() =>
                    void handleCopy(
                      negative.trim()
                        ? `${positive.trim()}\nNegative prompt: ${negative.trim()}`
                        : positive.trim(),
                      "正负向提示词",
                    )
                  }
                >
                  <Copy className="w-3 h-3" />
                  复制正负向
                </Button>
              </div>
            </div>

            <Textarea
              data-testid="workshop-negative-input"
              rows={4}
              value={negative}
              onChange={(e) => setNegative(e.target.value)}
              placeholder="输入负向提示词（如 lowres, bad anatomy, bad hands...）"
              className="font-mono text-[12px] min-h-[104px] leading-[1.6]"
            />
          </div>
        </section>

        {/* 右栏：原生融合 AI Copilot */}
        {rightOpen && (
          <CopilotPanel
            apiBaseUrl={apiBaseUrl}
            positive={positive}
            negative={negative}
            recipeContext={activeRecipeIds}
            contextSnapshot={contextSnapshot}
            activeCharacterName={activeCharacter?.name}
            initialSettings={bootstrapQuery.data?.copilotSettings ?? null}
            onApplyOperations={handleApplyCopilotOperations}
            onHighlightTag={(tag) => {
              void handleCopy(tag, `词条 ${tag}`);
            }}
          />
        )}
      </div>

      {/* 保存为新配方弹窗 */}
      <Dialog open={saveDialogOpen} onOpenChange={setSaveDialogOpen}>
        <DialogContent data-testid="workshop-save-recipe-dialog">
          <form onSubmit={(e) => void handleSaveAsRecipe(e)}>
            <DialogHeader>
              <DialogTitle>保存当前提示词为新配方</DialogTitle>
              <DialogDescription>
                将中栏的正负向提示词沉淀到配方库，便于后续复用与检索。
              </DialogDescription>
            </DialogHeader>
            <div className="p-4 flex flex-col gap-3">
              <div className="grid grid-cols-3 gap-2.5">
                <div className="col-span-2 flex flex-col gap-1">
                  <label className="text-[11.5px] text-[var(--text-2)]">
                    配方名称 *
                  </label>
                  <Input
                    data-testid="workshop-recipe-name-input"
                    required
                    value={recipeName}
                    onChange={(e) => setRecipeName(e.target.value)}
                    placeholder="例如：月下圣殿 · 礼服概念"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[11.5px] text-[var(--text-2)]">
                    配方类型
                  </label>
                  <Select
                    value={recipeType}
                    onChange={(e) => setRecipeType(e.target.value)}
                  >
                    {SAVE_RECIPE_TYPES.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] text-[var(--text-2)]">
                  备注（可选）
                </label>
                <Input
                  value={recipeNotes}
                  onChange={(e) => setRecipeNotes(e.target.value)}
                  placeholder="记录适用底模、采样器或风格说明"
                />
              </div>
              <div className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border)] p-2.5 text-[11px] text-[var(--text-3)]">
                将保存当前正向（{positiveSegments.length} 条）与负向（
                {negativeSegments.length} 条）提示词。
              </div>
            </div>
            <DialogFooter>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSaveDialogOpen(false)}
              >
                取消
              </Button>
              <Button
                data-testid="workshop-recipe-save-submit"
                type="submit"
                variant="primary"
                size="sm"
                disabled={savingRecipe}
              >
                {savingRecipe ? "保存中..." : "确认保存"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
