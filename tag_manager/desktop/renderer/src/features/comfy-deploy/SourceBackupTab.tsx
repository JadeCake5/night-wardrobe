import * as React from "react";
import CodeMirror from "@uiw/react-codemirror";
import { python } from "@codemirror/lang-python";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView } from "@codemirror/view";
import {
  AlertTriangle,
  CheckCircle2,
  FileCode2,
  FileDiff,
  History,
  RefreshCw,
  RotateCcw,
  Save,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  StatusPill,
  cn,
} from "../../design-system";
import type { ComfyBackupItem, ComfySourceResponse } from "./api";

export interface SourceBackupTabProps {
  sourceResp: ComfySourceResponse | null;
  backups: ComfyBackupItem[];
  loading: boolean;
  conflictMessage: string | null;
  syntaxErrorMessage: string | null;
  onReloadSource: () => void;
  onRefreshBackups: () => void;
  onSaveSource: (source: string) => Promise<void>;
  onDiffBackup: (backupId: string) => Promise<void>;
  onRequestRollback: (backup: ComfyBackupItem) => void;
}

const WARDROBE_CM_THEME = EditorView.theme(
  {
    "&": {
      backgroundColor: "#0C0B10",
      color: "#ECEAF6",
      fontSize: "12px",
      fontFamily:
        'ui-monospace, SFMono-Regular, Consolas, "Cascadia Mono", monospace',
      height: "100%",
    },
    ".cm-scroller": {
      overflow: "auto",
      lineHeight: "1.6",
    },
    ".cm-gutters": {
      backgroundColor: "#111018",
      color: "#6F6B88",
      borderRight: "1px solid rgba(226, 222, 245, 0.08)",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "rgba(159, 133, 247, 0.10)",
      color: "#A6A2BE",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(159, 133, 247, 0.05)",
    },
    "&.cm-focused .cm-cursor": {
      borderLeftColor: "#9F85F7",
    },
    "&.cm-focused .cm-selectionBackground, ::selection": {
      backgroundColor: "rgba(159, 133, 247, 0.24)",
    },
  },
  { dark: true },
);

/**
 * 轻量即时客户端 Python 括号平衡检查（保存时仍由后端 ast.parse 做权威语法校验）
 */
function checkLocalPythonBrackets(code: string): string | null {
  const stack: Array<{ ch: string; line: number }> = [];
  const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  let line = 1;
  let inSingle = false;
  let inDouble = false;
  let inTripleSingle = false;
  let inTripleDouble = false;
  let inComment = false;

  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    const next3 = code.slice(i, i + 3);
    if (ch === "\n") {
      line += 1;
      inComment = false;
      inSingle = false;
      inDouble = false;
      continue;
    }
    if (inComment) continue;
    if (inTripleSingle) {
      if (next3 === "'''") {
        inTripleSingle = false;
        i += 2;
      }
      continue;
    }
    if (inTripleDouble) {
      if (next3 === '"""') {
        inTripleDouble = false;
        i += 2;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "#") {
      inComment = true;
      continue;
    }
    if (next3 === "'''") {
      inTripleSingle = true;
      i += 2;
      continue;
    }
    if (next3 === '"""') {
      inTripleDouble = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      stack.push({ ch, line });
    } else if (ch === ")" || ch === "]" || ch === "}") {
      const top = stack.pop();
      if (!top || top.ch !== pairs[ch]) {
        return `第 ${line} 行存在未匹配的闭合符号「${ch}」`;
      }
    }
  }
  if (inTripleSingle || inTripleDouble) {
    return "存在未闭合的三引号多行字符串";
  }
  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    return `第 ${unclosed.line} 行存在未闭合的「${unclosed.ch}」`;
  }
  return null;
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

export function SourceBackupTab({
  sourceResp,
  backups,
  loading,
  conflictMessage,
  syntaxErrorMessage,
  onReloadSource,
  onRefreshBackups,
  onSaveSource,
  onDiffBackup,
  onRequestRollback,
}: SourceBackupTabProps) {
  // CodeMirror 内部使用 LF；提交时恢复磁盘换行，避免整份脚本产生无意义差异。
  const normalizedSource = (sourceResp?.source ?? "").replace(/\r\n|\r/g, "\n");
  const lineSeparator = sourceResp?.source.includes("\r\n")
    ? "\r\n"
    : sourceResp?.source.includes("\r") ? "\r" : "\n";
  const [code, setCode] = React.useState(normalizedSource);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    setCode(normalizedSource);
  }, [normalizedSource, sourceResp?.file_hash, sourceResp?.script.id]);

  const extensions = React.useMemo(() => [python(), WARDROBE_CM_THEME], []);

  const isDirty = sourceResp ? code !== normalizedSource : false;
  const localSyntaxWarning = React.useMemo(
    () => (code ? checkLocalPythonBrackets(code) : null),
    [code],
  );
  const displaySyntaxError =
    syntaxErrorMessage ||
    (sourceResp && !sourceResp.syntax_ok && !isDirty
      ? sourceResp.syntax_error
      : null) ||
    localSyntaxWarning;

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveSource(code.replace(/\r\n|\r|\n/g, lineSeparator));
    } finally {
      setSaving(false);
    }
  };

  if (loading && !sourceResp) {
    return (
      <div className="flex-1 flex items-center justify-center text-[var(--text-2)] text-[12px]">
        正在加载脚本源码与备份时间轴...
      </div>
    );
  }

  if (!sourceResp) {
    return (
      <div className="p-6">
        <EmptyState
          icon={<FileCode2 className="w-4 h-4" />}
          title="尚未选择部署脚本"
          description="请先在顶栏选择或登记一个 Python 部署脚本。"
        />
      </div>
    );
  }

  return (
    <div
      data-testid="comfy-source-tab"
      className="flex-1 min-h-0 flex flex-col overflow-hidden px-4 py-3.5 gap-3"
    >
      {/* 409 冲突提示 */}
      {conflictMessage && (
        <div
          role="alert"
          data-testid="source-conflict-banner"
          className="shrink-0 rounded-[10px] bg-[var(--amber-soft)] border border-[var(--amber-border)] px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap"
        >
          <div className="flex items-center gap-2 text-[12px] text-[var(--text-1)]">
            <AlertTriangle className="w-4 h-4 text-[var(--amber)] shrink-0" />
            <span>
              <strong>源码并发冲突（HTTP 409）：</strong>
              {conflictMessage}
            </span>
          </div>
          <Button variant="default" size="xs" onClick={onReloadSource}>
            重新加载最新源码
          </Button>
        </div>
      )}

      {/* 语法错误即时提示 */}
      {displaySyntaxError && (
        <div
          role="alert"
          data-testid="source-syntax-error"
          className="shrink-0 rounded-[8px] bg-[var(--red-soft)] border border-[var(--red-border)] px-3 py-2 text-[11.5px] text-[var(--red)] flex items-center gap-2"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{displaySyntaxError}</span>
        </div>
      )}

      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px] gap-3.5 overflow-hidden">
        {/* 左侧 CodeMirror 6 Python 编辑器 */}
        <Card className="p-0 flex flex-col min-h-0 overflow-hidden">
          <div className="px-3 py-2 bg-[var(--bg-l1)] border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <FileCode2 className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span className="mono-num text-[12px] font-medium text-[var(--text-1)] truncate">
                {sourceResp.script.name}
              </span>
              <StatusPill
                dotTone={displaySyntaxError ? "red" : "green"}
                tone={displaySyntaxError ? "red" : "green"}
                className="py-0 text-[10px]"
              >
                {displaySyntaxError ? "语法异常" : "语法正常"}
              </StatusPill>
              {isDirty && (
                <Badge tone="amber" className="py-0 text-[10px]">
                  未保存
                </Badge>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <span className="mono-num text-[10.5px] text-[var(--text-3)] hidden sm:inline">
                SHA: {sourceResp.file_hash.slice(0, 8)} · UTF-8
              </span>
              <Button
                variant="ghost"
                size="xs"
                onClick={onReloadSource}
                title="从磁盘重新读取源码"
              >
                <RefreshCw className="w-3 h-3" />
                刷新磁盘
              </Button>
              <Button
                variant={isDirty ? "primary" : "default"}
                size="xs"
                data-testid="save-source-btn"
                disabled={!isDirty || saving}
                onClick={() => void handleSave()}
              >
                <Save className="w-3 h-3" />
                {saving ? "保存中..." : "保存并自动备份"}
              </Button>
            </div>
          </div>

          <div
            data-testid="source-codemirror-wrap"
            className="flex-1 min-h-[260px] overflow-hidden bg-[var(--bg-l0)]"
          >
            <CodeMirror
              value={code}
              height="100%"
              theme={oneDark}
              extensions={extensions}
              onChange={(val) => setCode(val)}
              basicSetup={{
                lineNumbers: true,
                highlightActiveLineGutter: true,
                foldGutter: true,
                highlightActiveLine: true,
                bracketMatching: true,
                autocompletion: false,
              }}
              className="h-full"
            />
          </div>
        </Card>

        {/* 右侧历史备份时间轴 */}
        <Card className="flex flex-col min-h-0 overflow-hidden">
          <CardHeader className="shrink-0">
            <CardTitle>
              <History className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>历史备份时间轴</span>
              <Badge tone="neutral" className="mono-num">
                {backups.length}
              </Badge>
            </CardTitle>
            <Button variant="ghost" size="xs" onClick={onRefreshBackups}>
              <RefreshCw className="w-3 h-3" />
            </Button>
          </CardHeader>

          <CardContent className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2">
            {backups.length === 0 ? (
              <div className="py-8 text-center text-[11.5px] text-[var(--text-3)]">
                暂无历史备份，每次保存或回滚前均会自动创建快照。
              </div>
            ) : (
              backups.map((b, idx) => (
                <div
                  key={b.backup_id}
                  data-testid={`backup-item-${b.backup_id}`}
                  className={cn(
                    "rounded-[8px] border p-2.5 flex flex-col gap-1.5 transition-colors",
                    idx === 0
                      ? "bg-[var(--bg-l1)] border-[var(--accent-border)]"
                      : "bg-[var(--bg-l1)]/70 border-[var(--border)]",
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      className="mono-num text-[11px] font-medium text-[var(--text-1)] truncate"
                      title={b.backup_id}
                    >
                      {b.backup_id}
                    </span>
                    {idx === 0 && (
                      <Badge tone="accent" className="py-0 text-[9.5px] shrink-0">
                        最新
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center justify-between text-[10.5px] text-[var(--text-3)] mono-num">
                    <span>{b.created_at}</span>
                    <span>
                      {formatBytes(b.size)} · {b.hash.slice(0, 7)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 pt-1">
                    <Button
                      variant="default"
                      size="xs"
                      data-testid={`backup-diff-btn-${idx}`}
                      className="flex-1"
                      onClick={() => void onDiffBackup(b.backup_id)}
                    >
                      <FileDiff className="w-3 h-3" />
                      对比 Diff
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      data-testid={`backup-rollback-btn-${idx}`}
                      className="text-[var(--amber)] hover:text-[var(--amber)]"
                      onClick={() => onRequestRollback(b)}
                    >
                      <RotateCcw className="w-3 h-3" />
                      回滚
                    </Button>
                  </div>
                </div>
              ))
            )}
            <div className="pt-1 text-[10.5px] text-[var(--text-3)] flex items-center gap-1.5">
              <CheckCircle2 className="w-3 h-3 text-[var(--green)] shrink-0" />
              <span>回滚前自动备份当前版本，防止误操作丢失改动</span>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
