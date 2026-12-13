import * as React from "react";
import {
  ArrowUpRight,
  ChevronRight,
  Copy,
  Eye,
  PanelRightOpen,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Badge, Button, Input, Textarea, cn } from "../../design-system";
import type { TagLookupInfo } from "./api";
import {
  DRAWER_DEFAULT_WIDTH,
  DRAWER_MAX_WIDTH,
  DRAWER_MIN_WIDTH,
  clampDrawerWidth,
  formatSelectedTags,
  reorderTagsList,
} from "./tagSelectionUtils";

export interface SelectedTagsWorkbenchProps {
  selectedText: string;
  selectedTags: string[];
  onChangeSelectedText: (nextText: string) => void;
  onAppendKeyword: (keyword: string) => void;
  onOpenAddTagWithKeyword: (keyword: string) => void;
  onCopySelected: () => void;
  onSendToWorkshop: () => void;
  onClearSelected: () => void;
  onNormalizeSelected: () => void;
  onRemoveTag: (tag: string) => void;
  collapsed: boolean;
  onToggleCollapsed: (nextCollapsed: boolean) => void;
  width: number;
  onChangeWidth: (nextWidth: number) => void;
  previewMode: boolean;
  onTogglePreviewMode: (enabled: boolean) => void;
  tagLookup: Record<string, TagLookupInfo>;
}

/**
 * 右侧可拖拽调宽、可收起的「已选 Tag 工作台」抽屉：
 * 100% 保留原版 tag-drawer 的选词、手输追加、规范化、中文预览与收起浮钮交互，
 * 同时无缝融入克制淡紫夜之主暗色设计系统。
 */
export function SelectedTagsWorkbench({
  selectedText,
  selectedTags,
  onChangeSelectedText,
  onAppendKeyword,
  onOpenAddTagWithKeyword,
  onCopySelected,
  onSendToWorkshop,
  onClearSelected,
  onNormalizeSelected,
  onRemoveTag,
  collapsed,
  onToggleCollapsed,
  width,
  onChangeWidth,
  previewMode,
  onTogglePreviewMode,
  tagLookup,
}: SelectedTagsWorkbenchProps) {
  const [keywordInput, setKeywordInput] = React.useState("");
  const [resizing, setResizing] = React.useState(false);
  const [dragIndex, setDragIndex] = React.useState<number | null>(null);
  const dragStateRef = React.useRef<{ startX: number; startWidth: number } | null>(
    null,
  );

  // 左边缘拖拽调宽（260px ~ 520px）
  React.useEffect(() => {
    if (!resizing) return;
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const handleMouseMove = (event: MouseEvent) => {
      const state = dragStateRef.current;
      if (!state) return;
      const delta = state.startX - event.clientX;
      onChangeWidth(clampDrawerWidth(state.startWidth + delta));
    };

    const handleMouseUp = () => {
      dragStateRef.current = null;
      setResizing(false);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [resizing, onChangeWidth]);

  const handleResizeStart = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragStateRef.current = { startX: event.clientX, startWidth: width };
    setResizing(true);
  };

  const handleKeywordKeyDown = (
    event: React.KeyboardEvent<HTMLInputElement>,
  ) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const val = keywordInput.trim();
    if (!val) return;
    onAppendKeyword(val);
    setKeywordInput("");
  };

  const handleOpenAddFromKeyword = () => {
    const val = keywordInput.trim();
    onOpenAddTagWithKeyword(val);
  };

  const handleDropChip = (targetIndex: number) => {
    if (dragIndex === null || dragIndex === targetIndex) {
      setDragIndex(null);
      return;
    }
    const reordered = reorderTagsList(selectedTags, dragIndex, targetIndex);
    onChangeSelectedText(formatSelectedTags(reordered));
    setDragIndex(null);
  };

  const hasContent = selectedTags.length > 0 || Boolean(selectedText.trim());

  if (collapsed) {
    return (
      <button
        type="button"
        data-testid="workbench-fab"
        onClick={() => onToggleCollapsed(false)}
        title="展开已选 Tag 工作台"
        className="absolute right-5 bottom-5 z-20 inline-flex items-center gap-2 h-[36px] px-3.5 rounded-full bg-[var(--bg-l3)] border border-[var(--accent-border)] text-[var(--text-1)] hover:bg-[var(--bg-l2-hover)] hover:border-[var(--accent)] shadow-[var(--shadow-float)] transition-colors cursor-pointer"
      >
        <PanelRightOpen className="w-3.5 h-3.5 text-[var(--accent)]" />
        <span className="text-[12px] font-medium">已选</span>
        <span
          data-testid="workbench-fab-count"
          className="mono-num inline-flex items-center justify-center min-w-[20px] h-[20px] px-1.5 rounded-full bg-[var(--accent)] text-[#0E0C17] text-[11px] font-semibold"
        >
          {selectedTags.length}
        </span>
      </button>
    );
  }

  return (
    <aside
      aria-label="已选 Tag 工作台"
      data-testid="tag-workbench-drawer"
      style={{
        width: `${clampDrawerWidth(width)}px`,
        minWidth: `${DRAWER_MIN_WIDTH}px`,
        maxWidth: `${DRAWER_MAX_WIDTH}px`,
      }}
      className="relative shrink-0 h-full bg-[var(--bg-l1)] border-l border-[var(--border)] flex flex-col overflow-hidden"
    >
      {/* 左边缘拖拽调宽手柄 */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="拖拽调整已选 Tag 工作台宽度"
        data-testid="workbench-resizer"
        title="拖动调整宽度（双击还原默认宽度）"
        onMouseDown={handleResizeStart}
        onDoubleClick={() => onChangeWidth(DRAWER_DEFAULT_WIDTH)}
        className={cn(
          "absolute left-0 top-0 bottom-0 w-[6px] -translate-x-[2px] cursor-col-resize z-20 transition-colors",
          resizing
            ? "bg-[var(--accent)]/60"
            : "hover:bg-[var(--accent)]/35",
        )}
      />

      {/* 顶部标题与收起入口 */}
      <div className="px-3.5 pt-2.5 pb-2 border-b border-[var(--border)] flex flex-col gap-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[12.5px] font-semibold text-[var(--text-1)] whitespace-nowrap">
              已选 Tag
            </span>
            <Badge
              tone={selectedTags.length > 0 ? "accent" : "neutral"}
              data-testid="workbench-count-badge"
              className="mono-num px-1.5 py-0 text-[11px]"
            >
              {selectedTags.length}
            </Badge>
          </div>
          <Button
            variant="ghost"
            size="xs"
            data-testid="workbench-collapse-btn"
            onClick={() => onToggleCollapsed(true)}
            title="收起工作台到右下角悬浮按钮"
            className="text-[var(--text-3)] hover:text-[var(--text-1)]"
          >
            收起
            <ChevronRight className="w-3 h-3" />
          </Button>
        </div>

        {/* 主操作条：复制 / 带入工坊 / 清空 */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <Button
            variant="default"
            size="xs"
            data-testid="workbench-copy-btn"
            disabled={!hasContent}
            onClick={onCopySelected}
            title="一键复制逗号分隔的英文 Tag 串"
          >
            <Copy className="w-3 h-3" />
            复制
          </Button>
          <Button
            variant="subtle"
            size="xs"
            data-testid="workbench-send-workshop-btn"
            disabled={!hasContent}
            onClick={onSendToWorkshop}
            title="将当前已选 Tag 带入提示词工坊正向框"
            className="flex-1 min-w-[92px]"
          >
            <span>带入工坊</span>
            <ArrowUpRight className="w-3 h-3" />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            data-testid="workbench-clear-btn"
            disabled={!hasContent}
            onClick={onClearSelected}
            title="清空已选 Tag"
            className="text-[var(--text-3)] hover:text-[var(--red)] hover:bg-[var(--red-soft)]"
          >
            <Trash2 className="w-3 h-3" />
            清空
          </Button>
        </div>
      </div>

      {/* 工作台主体：快捷输入 + 规范化/预览开关 + 双向文本框 + 中文预览胶囊列表 */}
      <div className="flex-1 min-h-0 p-3 flex flex-col gap-2.5 overflow-hidden">
        {/* 手动输入新关键词 + 新增 Tag */}
        <div className="flex items-center gap-1.5 shrink-0">
          <Input
            id="newKeyword"
            data-testid="workbench-keyword-input"
            value={keywordInput}
            onChange={(e) => setKeywordInput(e.target.value)}
            onKeyDown={handleKeywordKeyDown}
            placeholder="手动输入新关键词，回车加入..."
            className="flex-1 min-w-0 h-[28px] text-[12px] mono-num"
          />
          <Button
            variant="default"
            size="sm"
            data-testid="workbench-add-tag-btn"
            onClick={handleOpenAddFromKeyword}
            title="打开新增 Tag 抽屉（自动带入左侧关键词）"
            className="h-[28px] px-2 text-[11.5px]"
          >
            <Plus className="w-3 h-3" />
            新增 Tag
          </Button>
        </div>

        {/* 规范化 + Tag 预览开关 */}
        <div className="flex items-center justify-between gap-2 shrink-0">
          <Button
            variant="default"
            size="xs"
            data-testid="workbench-normalize-btn"
            disabled={!hasContent}
            onClick={onNormalizeSelected}
            title="自动整理空格、中文逗号、换行与重复项为规范的 , 分隔列表"
          >
            <Sparkles className="w-3 h-3 text-[var(--accent)]" />
            规范化
          </Button>

          <label
            data-testid="workbench-preview-toggle-label"
            title="开启后在文本框下方展示中文与英文对照卡片"
            className={cn(
              "inline-flex items-center gap-1.5 h-[24px] px-2.5 rounded-[6px] border text-[11.5px] font-medium select-none cursor-pointer transition-colors",
              previewMode
                ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                : "bg-[var(--bg-l2)] border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)] hover:border-[var(--border-hover)]",
            )}
          >
            <input
              type="checkbox"
              data-testid="workbench-preview-toggle"
              checked={previewMode}
              onChange={(e) => onTogglePreviewMode(e.target.checked)}
              className="sr-only"
            />
            <Eye className="w-3 h-3" />
            <span>Tag 预览</span>
          </label>
        </div>

        {/* 双向同步已选文本框 */}
        <Textarea
          id="selectedTags"
          data-testid="workbench-selected-textarea"
          value={selectedText}
          onChange={(e) => onChangeSelectedText(e.target.value)}
          placeholder="点击左侧 Tag 卡片即可加入/移除，也可直接在此编辑（逗号分隔）..."
          className={cn(
            "font-mono text-[12px] leading-relaxed bg-[var(--bg-l0)] border-[var(--border)] focus:border-[var(--accent)] resize-none",
            previewMode
              ? "h-[132px] min-h-[96px] shrink-0"
              : "flex-1 min-h-[160px]",
          )}
        />

        {/* Tag 预览区（位于文本框下方，带中文释义与 × 一键移除） */}
        {previewMode && (
          <div
            data-testid="workbench-preview-list"
            className="flex-1 min-h-[110px] rounded-[8px] border border-[var(--border)] bg-[var(--bg-l0)] flex flex-col overflow-hidden"
          >
            <div className="px-2.5 py-1.5 border-b border-[var(--border-subtle)] flex items-center justify-between text-[10.5px] text-[var(--text-3)] shrink-0">
              <span>中文释义预览（点击 × 移除，可拖拽排序）</span>
              <span className="mono-num">{selectedTags.length}</span>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto p-2">
              {selectedTags.length === 0 ? (
                <div className="h-full flex items-center justify-center text-[11.5px] text-[var(--text-3)] py-4 text-center">
                  点击左侧 Tag 卡片或手输词条后，此处将展示中英对照卡片。
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5 content-start">
                  {selectedTags.map((tag, index) => {
                    const info = tagLookup[tag];
                    const isLoading = info === undefined;
                    const isMissing = Boolean(info?.missing || (info && !info.zh));
                    const zhLabel = isLoading
                      ? "查询中..."
                      : info.zh
                        ? info.zh
                        : info.missing
                          ? "未收录"
                          : "无中文释义";

                    return (
                      <div
                        key={`${tag}-${index}`}
                        draggable
                        data-testid={`preview-chip-${tag}`}
                        onDragStart={(e) => {
                          setDragIndex(index);
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", String(index));
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          handleDropChip(index);
                        }}
                        onDragEnd={() => setDragIndex(null)}
                        title={
                          info?.category
                            ? `${tag} · ${zhLabel}（${[info.category, info.subcategory].filter(Boolean).join(" / ")}）`
                            : `${tag} · ${zhLabel}`
                        }
                        className={cn(
                          "group max-w-full inline-flex items-center gap-1.5 pl-2 pr-1 py-1 rounded-[7px] border transition-colors cursor-grab active:cursor-grabbing",
                          isMissing
                            ? "bg-[var(--bg-l1)] border-dashed border-[var(--border-hover)]"
                            : "bg-[var(--bg-l2)] border-[var(--border)] hover:border-[var(--accent-border)]",
                          dragIndex === index && "opacity-50",
                        )}
                      >
                        <div className="min-w-0 flex flex-col leading-tight">
                          <span
                            className={cn(
                              "text-[11.5px] font-medium truncate max-w-[160px]",
                              isMissing || isLoading
                                ? "text-[var(--text-3)]"
                                : "text-[var(--text-1)]",
                            )}
                          >
                            {zhLabel}
                          </span>
                          <span className="font-mono text-[10px] text-[var(--text-2)] truncate max-w-[160px]">
                            {tag}
                          </span>
                        </div>
                        <button
                          type="button"
                          aria-label={`移除 ${tag}`}
                          data-testid={`preview-remove-${tag}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveTag(tag);
                          }}
                          className="w-5 h-5 rounded-[4px] inline-flex items-center justify-center text-[var(--text-3)] hover:text-[var(--red)] hover:bg-[var(--red-soft)] transition-colors cursor-pointer shrink-0"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
