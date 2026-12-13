import * as React from "react";
import { Columns2, Copy, FileDiff, List } from "lucide-react";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  cn,
  useToast,
} from "../../design-system";
import { useShell } from "../../shell/ShellContext";
import type { ComfyDiffPayload } from "./api";

export interface DiffModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  diffData: ComfyDiffPayload | null;
  confirmLabel?: string;
  confirmDanger?: boolean;
  confirming?: boolean;
  onConfirm?: () => void;
}

interface SplitRow {
  leftNum: number | null;
  leftText: string;
  leftKind: "ctx" | "del" | "empty" | "hunk";
  rightNum: number | null;
  rightText: string;
  rightKind: "ctx" | "add" | "empty" | "hunk";
}

function parseUnifiedToSplit(diffText: string): SplitRow[] {
  const rawLines = diffText.split("\n");
  const rows: SplitRow[] = [];
  let leftLn = 0;
  let rightLn = 0;
  let pendingDels: Array<{ num: number; text: string }> = [];
  let pendingAdds: Array<{ num: number; text: string }> = [];

  const flushPending = () => {
    const len = Math.max(pendingDels.length, pendingAdds.length);
    for (let i = 0; i < len; i++) {
      const d = pendingDels[i];
      const a = pendingAdds[i];
      rows.push({
        leftNum: d ? d.num : null,
        leftText: d ? d.text : "",
        leftKind: d ? "del" : "empty",
        rightNum: a ? a.num : null,
        rightText: a ? a.text : "",
        rightKind: a ? "add" : "empty",
      });
    }
    pendingDels = [];
    pendingAdds = [];
  };

  for (const line of rawLines) {
    if (line.startsWith("---") || line.startsWith("+++")) {
      continue;
    }
    if (line.startsWith("@@")) {
      flushPending();
      const match = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (match) {
        leftLn = Number(match[1]);
        rightLn = Number(match[2]);
      }
      rows.push({
        leftNum: null,
        leftText: line,
        leftKind: "hunk",
        rightNum: null,
        rightText: line,
        rightKind: "hunk",
      });
      continue;
    }
    if (line.startsWith("-")) {
      pendingDels.push({ num: leftLn++, text: line.slice(1) });
      continue;
    }
    if (line.startsWith("+")) {
      pendingAdds.push({ num: rightLn++, text: line.slice(1) });
      continue;
    }
    flushPending();
    if (line.startsWith(" ") || line === "") {
      const content = line.startsWith(" ") ? line.slice(1) : "";
      rows.push({
        leftNum: leftLn > 0 ? leftLn++ : null,
        leftText: content,
        leftKind: "ctx",
        rightNum: rightLn > 0 ? rightLn++ : null,
        rightText: content,
        rightKind: "ctx",
      });
    }
  }
  flushPending();
  return rows;
}

export function DiffModal({
  open,
  onOpenChange,
  title,
  subtitle,
  diffData,
  confirmLabel,
  confirmDanger = false,
  confirming = false,
  onConfirm,
}: DiffModalProps) {
  const { bridge } = useShell();
  const { showToast } = useToast();
  const [viewMode, setViewMode] = React.useState<"split" | "unified">("split");

  const diffText = diffData?.diff ?? "";
  const unifiedLines = React.useMemo(
    () => (diffText ? diffText.split("\n") : []),
    [diffText],
  );
  const splitRows = React.useMemo(
    () => (diffText ? parseUnifiedToSplit(diffText) : []),
    [diffText],
  );

  const handleCopy = async () => {
    if (!diffText) return;
    const ok = await bridge.copyText(diffText);
    showToast(ok ? "已复制 Diff 差异文本" : "复制失败", ok ? "success" : "warning");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="comfy-diff-modal"
        className="max-w-[920px] w-[calc(100%-32px)]"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileDiff className="w-4 h-4 text-[var(--accent)]" />
            <span>{title}</span>
          </DialogTitle>
          <DialogDescription>
            {subtitle || "基于 AST 精确原地改写对比，保留原文件注释与换行风格"}
          </DialogDescription>
        </DialogHeader>

        <div className="px-4 py-2.5 border-b border-[var(--border)] bg-[var(--bg-l1)] flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Badge tone="green" className="mono-num">
              +{diffData?.added_lines ?? 0} 新增
            </Badge>
            <Badge tone="red" className="mono-num">
              -{diffData?.removed_lines ?? 0} 删除
            </Badge>
            {diffData && !diffData.has_changes && (
              <span className="text-[11.5px] text-[var(--text-3)]">
                与当前磁盘内容一致，无实质变更
              </span>
            )}
          </div>

          <div className="inline-flex items-center rounded-[6px] bg-[var(--bg-l0)] border border-[var(--border)] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("split")}
              className={cn(
                "h-[22px] px-2 rounded-[4px] text-[11px] inline-flex items-center gap-1 cursor-pointer",
                viewMode === "split"
                  ? "bg-[var(--bg-l2)] text-[var(--text-1)] font-medium"
                  : "text-[var(--text-3)] hover:text-[var(--text-2)]",
              )}
            >
              <Columns2 className="w-3 h-3" />
              分屏对比
            </button>
            <button
              type="button"
              onClick={() => setViewMode("unified")}
              className={cn(
                "h-[22px] px-2 rounded-[4px] text-[11px] inline-flex items-center gap-1 cursor-pointer",
                viewMode === "unified"
                  ? "bg-[var(--bg-l2)] text-[var(--text-1)] font-medium"
                  : "text-[var(--text-3)] hover:text-[var(--text-2)]",
              )}
            >
              <List className="w-3 h-3" />
              统一视图
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-[240px] max-h-[56vh] overflow-auto bg-[var(--bg-l0)] font-mono text-[11.5px] leading-[1.6]">
          {!diffText ? (
            <div className="py-12 text-center text-[var(--text-3)] font-sans text-[12px]">
              当前无代码差异
            </div>
          ) : viewMode === "split" ? (
            <div className="min-w-[680px]">
              {splitRows.map((row, idx) =>
                row.leftKind === "hunk" ? (
                  <div
                    key={idx}
                    className="px-3 py-1 bg-[var(--sky-soft)] text-[var(--sky)] border-y border-[var(--border-subtle)]"
                  >
                    {row.leftText}
                  </div>
                ) : (
                  <div
                    key={idx}
                    className="grid grid-cols-2 border-b border-[rgba(226,222,245,0.03)]"
                  >
                    <div
                      className={cn(
                        "flex items-start px-2 py-0.5 border-r border-[var(--border)] whitespace-pre-wrap break-all",
                        row.leftKind === "del" && "bg-[rgba(248,113,113,0.12)] text-[#FCA5A5]",
                        row.leftKind === "empty" && "bg-[rgba(17,16,24,0.6)]",
                        row.leftKind === "ctx" && "text-[var(--text-2)]",
                      )}
                    >
                      <span className="w-9 text-right pr-2 text-[var(--text-3)] select-none shrink-0">
                        {row.leftNum ?? ""}
                      </span>
                      <span className="w-4 select-none shrink-0 text-[var(--red)]">
                        {row.leftKind === "del" ? "-" : ""}
                      </span>
                      <span className="flex-1">{row.leftText}</span>
                    </div>
                    <div
                      className={cn(
                        "flex items-start px-2 py-0.5 whitespace-pre-wrap break-all",
                        row.rightKind === "add" && "bg-[rgba(74,222,128,0.11)] text-[#86EFAC]",
                        row.rightKind === "empty" && "bg-[rgba(17,16,24,0.6)]",
                        row.rightKind === "ctx" && "text-[var(--text-2)]",
                      )}
                    >
                      <span className="w-9 text-right pr-2 text-[var(--text-3)] select-none shrink-0">
                        {row.rightNum ?? ""}
                      </span>
                      <span className="w-4 select-none shrink-0 text-[var(--green)]">
                        {row.rightKind === "add" ? "+" : ""}
                      </span>
                      <span className="flex-1">{row.rightText}</span>
                    </div>
                  </div>
                ),
              )}
            </div>
          ) : (
            <div className="py-2">
              {unifiedLines.map((line, idx) => {
                const isAdd = line.startsWith("+") && !line.startsWith("+++");
                const isDel = line.startsWith("-") && !line.startsWith("---");
                const isHunk = line.startsWith("@@");
                const isMeta = line.startsWith("+++") || line.startsWith("---");
                return (
                  <div
                    key={idx}
                    className={cn(
                      "px-3 py-0.5 whitespace-pre-wrap break-all",
                      isAdd && "bg-[rgba(74,222,128,0.11)] text-[#86EFAC]",
                      isDel && "bg-[rgba(248,113,113,0.12)] text-[#FCA5A5]",
                      isHunk && "bg-[var(--sky-soft)] text-[var(--sky)]",
                      isMeta && "text-[var(--accent)] font-semibold",
                      !isAdd && !isDel && !isHunk && !isMeta && "text-[var(--text-2)]",
                    )}
                  >
                    {line}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="default" size="sm" onClick={() => void handleCopy()} disabled={!diffText}>
            <Copy className="w-3.5 h-3.5" />
            复制 Diff
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          {onConfirm && confirmLabel && (
            <Button
              variant={confirmDanger ? "danger" : "primary"}
              size="sm"
              disabled={confirming}
              onClick={onConfirm}
            >
              {confirming ? "执行中..." : confirmLabel}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
