import * as React from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  Edit3,
  Info,
  MessageSquarePlus,
  Send,
  Settings,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import {
  Badge,
  Button,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
  Textarea,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import {
  COPILOT_ACTION_LABELS,
  createCopilotSession,
  deleteCopilotSession,
  getCopilotSessionDetail,
  listCopilotSessions,
  patchCopilotMessage,
  renameCopilotSession,
  requestCopilotSuggestion,
  turnsFromMessages,
  type CopilotAction,
  type CopilotContextSnapshot,
  type CopilotDiagnostic,
  type CopilotSession,
  type CopilotSettings,
  type CopilotTurn,
  type PromptOperation,
} from "./api";
import { CopilotSettingsDialog } from "./CopilotSettingsDialog";

const QUICK_ACTIONS: Array<{ action: CopilotAction; label: string }> = [
  { action: "diagnose", label: "诊断" },
  { action: "reduce_conflicts", label: "减冲突" },
  { action: "dedupe", label: "去重" },
  { action: "improve_pose", label: "姿态" },
  { action: "improve_composition", label: "构图" },
  { action: "enrich_environment", label: "环境" },
  { action: "optimize_negative", label: "负向优化" },
];

export interface CopilotPanelProps {
  apiBaseUrl: string;
  positive: string;
  negative: string;
  recipeContext: Record<string, number>;
  contextSnapshot: CopilotContextSnapshot;
  activeCharacterName?: string;
  initialSettings: CopilotSettings | null;
  onApplyOperations: (operations: PromptOperation[]) => number;
  onHighlightTag?: (tag: string, target: "positive" | "negative") => void;
}

function DiagnosticRow({
  item,
  onClick,
}: {
  item: CopilotDiagnostic;
  onClick?: () => void;
}) {
  const toneClass =
    item.level === "success"
      ? "text-[var(--green)]"
      : item.level === "warning"
        ? "text-[var(--amber)]"
        : item.level === "error"
          ? "text-[var(--red)]"
          : "text-[var(--sky)]";
  const Icon =
    item.level === "success"
      ? CheckCircle2
      : item.level === "warning" || item.level === "error"
        ? AlertCircle
        : Info;

  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left px-2 py-1.5 rounded-[6px] bg-[var(--bg-l1)] border border-[var(--border-subtle)] hover:border-[var(--border-hover)] flex items-start gap-1.5 text-[11.5px] text-[var(--text-2)] transition-colors cursor-pointer"
    >
      <Icon className={cn("w-3.5 h-3.5 shrink-0 mt-0.5", toneClass)} />
      <span className="leading-snug break-words">{item.message}</span>
    </button>
  );
}

export function CopilotPanel({
  apiBaseUrl,
  positive,
  negative,
  recipeContext,
  contextSnapshot,
  activeCharacterName,
  initialSettings,
  onApplyOperations,
  onHighlightTag,
}: CopilotPanelProps) {
  const { showToast } = useToast();

  const [sessions, setSessions] = React.useState<CopilotSession[]>([]);
  const [activeSessionId, setActiveSessionId] = React.useState<string>("");
  const [turns, setTurns] = React.useState<CopilotTurn[]>([]);
  const [loadingSessions, setLoadingSessions] = React.useState(true);
  const [busy, setBusy] = React.useState(false);

  const [ctxOn, setCtxOn] = React.useState({
    positive: true,
    negative: true,
    recipe: true,
  });
  const [input, setInput] = React.useState("");

  const [switcherOpen, setSwitcherOpen] = React.useState(false);
  const [sessionSearch, setSessionSearch] = React.useState("");
  const [renamingId, setRenamingId] = React.useState<string | null>(null);
  const [renameDraft, setRenameDraft] = React.useState("");
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [settings, setSettings] = React.useState<CopilotSettings | null>(
    initialSettings,
  );

  const scrollEndRef = React.useRef<HTMLDivElement | null>(null);
  const activeSessionIdRef = React.useRef("");
  const controllerRef = React.useRef(new AbortController());
  const sessionLoadRef = React.useRef(0);

  React.useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    return () => controller.abort();
  }, [apiBaseUrl]);

  React.useEffect(() => {
    if (initialSettings && !settings) {
      setSettings(initialSettings);
    }
  }, [initialSettings, settings]);

  const setActive = React.useCallback((id: string) => {
    activeSessionIdRef.current = id;
    setActiveSessionId(id);
  }, []);

  const loadSession = React.useCallback(
    async (id: string) => {
      if (!id) return;
      const signal = controllerRef.current.signal;
      const loadId = ++sessionLoadRef.current;
      const detail = await getCopilotSessionDetail(apiBaseUrl, id, signal);
      if (signal.aborted || loadId !== sessionLoadRef.current) return;
      if (detail.session?.id) {
        setSessions((prev) => {
          const rest = prev.filter((s) => s.id !== detail.session.id);
          return [detail.session, ...rest].sort((a, b) =>
            (a.updated_at || "") < (b.updated_at || "") ? 1 : -1,
          );
        });
      }
      setActive(id);
      setTurns(turnsFromMessages(detail.messages));
      setSwitcherOpen(false);
    },
    [apiBaseUrl, setActive],
  );

  // 初始化会话列表
  React.useEffect(() => {
    let mounted = true;
    const signal = controllerRef.current.signal;
    setLoadingSessions(true);
    (async () => {
      try {
        let list = await listCopilotSessions(apiBaseUrl, "", signal);
        if (!mounted) return;
        if (list.length === 0) {
          const created = await createCopilotSession(apiBaseUrl, contextSnapshot, "", signal);
          if (!mounted) return;
          if (created?.id) {
            list = [created];
          }
        }
        setSessions(list);
        if (list[0]?.id) {
          await loadSession(list[0].id);
        }
      } catch {
        // 离线或后端未就绪时仍允许用户界面降级渲染
      } finally {
        if (mounted) setLoadingSessions(false);
      }
    })();
    return () => {
      mounted = false;
    };
    // 仅在 apiBaseUrl 变化时重新初始化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBaseUrl]);

  React.useEffect(() => {
    scrollEndRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" });
  }, [turns.length, busy]);

  const activeSession = React.useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  const filteredSessions = React.useMemo(() => {
    const q = sessionSearch.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) => (s.title || "").toLowerCase().includes(q));
  }, [sessions, sessionSearch]);

  const handleNewSession = async () => {
    const signal = controllerRef.current.signal;
    ++sessionLoadRef.current;
    try {
      const created = await createCopilotSession(apiBaseUrl, contextSnapshot, "", signal);
      if (signal.aborted) return;
      setSessions((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
      setActive(created.id);
      setTurns([]);
      setSwitcherOpen(false);
      setInput("");
      showToast("已创建新 Copilot 会话", "info");
    } catch (err) {
      if (signal.aborted) return;
      showToast(extractApiErrorMessage(err, "新建会话失败"), "error");
    }
  };

  const handleCommitRename = async () => {
    const signal = controllerRef.current.signal;
    if (!renamingId) return;
    const title = renameDraft.trim();
    if (!title) {
      showToast("会话名称不能为空", "warning");
      return;
    }
    try {
      const updated = await renameCopilotSession(apiBaseUrl, renamingId, title, signal);
      if (signal.aborted) return;
      setSessions((prev) =>
        prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s)),
      );
      setRenamingId(null);
      showToast("会话已重命名", "success");
    } catch (err) {
      if (signal.aborted) return;
      showToast(extractApiErrorMessage(err, "重命名失败"), "error");
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    const signal = controllerRef.current.signal;
    try {
      const res = await deleteCopilotSession(apiBaseUrl, sessionId, signal);
      if (signal.aborted) return;
      const remaining = res.sessions.filter((s) => s.id !== sessionId);
      setSessions(remaining);
      setRenamingId(null);
      if (sessionId === activeSessionIdRef.current) {
        if (remaining.length > 0) {
          await loadSession(remaining[0].id);
        } else {
          const created = await createCopilotSession(apiBaseUrl, contextSnapshot, "", signal);
          if (signal.aborted) return;
          setSessions([created]);
          setActive(created.id);
          setTurns([]);
        }
      }
      showToast("会话已删除", "info");
    } catch (err) {
      if (signal.aborted) return;
      showToast(extractApiErrorMessage(err, "删除会话失败"), "error");
    }
  };

  const runAction = async (action: CopilotAction, customInstruction?: string) => {
    const signal = controllerRef.current.signal;
    const enabledContexts = (["positive", "negative", "recipe"] as const).filter(
      (key) => ctxOn[key],
    );
    if (enabledContexts.length === 0) {
      showToast("请至少开启正向、负向或角色/配方中的一项上下文", "warning");
      return;
    }
    if (busy || loadingSessions) return;

    const instruction = (customInstruction ?? "").trim();
    if (action === "freeform" && !instruction) return;

    setBusy(true);
    let sessionId = activeSessionIdRef.current;
    if (!sessionId) {
      try {
        const created = await createCopilotSession(apiBaseUrl, contextSnapshot, "", signal);
        if (signal.aborted) return;
        setSessions((prev) => [created, ...prev]);
        setActive(created.id);
        sessionId = created.id;
      } catch (err) {
        if (signal.aborted) return;
        showToast(extractApiErrorMessage(err, "初始化会话失败"), "error");
        setBusy(false);
        return;
      }
    }

    const token = Date.now();
    const userTurnId = `u-${token}`;
    const pendingTurnId = `a-${token}`;
    const userTurn: CopilotTurn = {
      id: userTurnId,
      role: "user",
      text: instruction || COPILOT_ACTION_LABELS[action],
      action,
      contexts: [...enabledContexts],
    };
    const pendingTurn: CopilotTurn = {
      id: pendingTurnId,
      role: "assistant",
      text: "",
      action,
      status: "pending",
    };

    setBusy(true);
    setTurns((prev) => [...prev, userTurn, pendingTurn]);
    if (action === "freeform") setInput("");

    try {
      const suggestion = await requestCopilotSuggestion(apiBaseUrl, {
        action,
        instruction,
        positive: ctxOn.positive ? positive : "",
        negative: ctxOn.negative ? negative : "",
        recipe: ctxOn.recipe ? recipeContext : {},
        enabledContexts: [...enabledContexts],
        sessionId,
        contextSnapshot,
      }, signal);

      if (signal.aborted || activeSessionIdRef.current !== sessionId) return;

      const resolvedSessionId = suggestion.session_id || sessionId;
      if (resolvedSessionId !== activeSessionIdRef.current) {
        setActive(resolvedSessionId);
      }

      setTurns((prev) =>
        prev.map((turn) => {
          if (turn.id === userTurnId) {
            return { ...turn, id: suggestion.user_message_id || turn.id };
          }
          if (turn.id === pendingTurnId) {
            return {
              ...turn,
              id: suggestion.assistant_message_id || turn.id,
              status: "done",
              text: suggestion.summary,
              suggestion,
              tools: suggestion.tools,
              checked: suggestion.operations.map(() => true),
              applied: false,
              discarded: false,
            };
          }
          return turn;
        }),
      );

      // 静默同步最新会话标题与更新时间
      listCopilotSessions(apiBaseUrl, "", signal)
        .then((list) => {
          if (!signal.aborted && list.length > 0) setSessions(list);
        })
        .catch(() => {});
    } catch (err) {
      if (signal.aborted) return;
      const errMsg = extractApiErrorMessage(err, "Copilot 请求失败");
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id === pendingTurnId
            ? {
                ...turn,
                role: "error",
                status: "done",
                text: errMsg,
              }
            : turn,
        ),
      );
      showToast(errMsg, "error");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };

  const handleToggleOperation = (turnId: string, opIndex: number) => {
    const turn = turns.find((item) => item.id === turnId);
    if (!turn?.suggestion) return;
    const base = turn.checked ?? turn.suggestion.operations.map(() => true);
    const nextChecked = base.map((v, i) => (i === opIndex ? !v : v));
    setTurns((prev) =>
      prev.map((turn) => {
        if (turn.id !== turnId || !turn.suggestion) return turn;
        return { ...turn, checked: nextChecked };
      }),
    );
    if (activeSessionId && nextChecked && !turnId.startsWith("a-")) {
      void patchCopilotMessage(apiBaseUrl, activeSessionId, turnId, {
        checked: nextChecked,
      }, controllerRef.current.signal).catch(() => {});
    }
  };

  const handleApplyTurn = (turn: CopilotTurn, mode: "checked" | "all") => {
    if (!turn.suggestion || turn.suggestion.operations.length === 0) return;
    const ops =
      mode === "all"
        ? turn.suggestion.operations
        : turn.suggestion.operations.filter(
            (_, i) => (turn.checked ? turn.checked[i] !== false : true),
          );
    if (ops.length === 0) {
      showToast("请先勾选至少一条要应用的修改", "warning");
      return;
    }
    const appliedCount = onApplyOperations(ops);
    const nextChecked =
      mode === "all"
        ? turn.suggestion.operations.map(() => true)
        : turn.checked ?? turn.suggestion.operations.map(() => true);

    setTurns((prev) =>
      prev.map((t) =>
        t.id === turn.id
          ? { ...t, applied: true, discarded: false, checked: nextChecked }
          : t,
      ),
    );
    if (activeSessionId && !turn.id.startsWith("a-")) {
      void patchCopilotMessage(apiBaseUrl, activeSessionId, turn.id, {
        applied: true,
        discarded: false,
        checked: nextChecked,
      }, controllerRef.current.signal).catch(() => {});
    }
    showToast(
      appliedCount > 0
        ? `已将 ${appliedCount} 项建议应用到工坊编辑框`
        : "建议词条已存在于当前提示词中",
      appliedCount > 0 ? "success" : "info",
    );
  };

  const handleDiscardTurn = (turn: CopilotTurn) => {
    setTurns((prev) =>
      prev.map((t) =>
        t.id === turn.id ? { ...t, discarded: true, applied: false } : t,
      ),
    );
    if (activeSessionId && !turn.id.startsWith("a-")) {
      void patchCopilotMessage(apiBaseUrl, activeSessionId, turn.id, {
        discarded: true,
        applied: false,
      }, controllerRef.current.signal).catch(() => {});
    }
  };

  return (
    <aside
      data-testid="workshop-copilot-panel"
      className="w-[360px] xl:w-[390px] shrink-0 h-full bg-[var(--bg-l1)] border-l border-[var(--border)] flex flex-col min-h-0 overflow-hidden"
    >
      {/* 顶栏：会话切换 / 新建 / 设置 */}
      <div className="h-[40px] px-3 border-b border-[var(--border)] flex items-center justify-between gap-1.5 shrink-0">
        <Popover open={switcherOpen} onOpenChange={setSwitcherOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-testid="copilot-session-switcher-btn"
              className="flex-1 min-w-0 h-[28px] px-2 rounded-[6px] bg-[var(--bg-l2)] border border-[var(--border)] hover:border-[var(--border-hover)] flex items-center justify-between gap-1.5 text-[12px] text-[var(--text-1)] cursor-pointer"
            >
              <span className="flex items-center gap-1.5 min-w-0">
                <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="truncate font-medium">
                  {activeSession?.title || "AI Copilot 会话"}
                </span>
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--text-3)] shrink-0" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-[310px] p-2.5 flex flex-col gap-2">
            <div className="flex items-center gap-1.5">
              <Input
                value={sessionSearch}
                onChange={(e) => setSessionSearch(e.target.value)}
                placeholder="筛选历史会话..."
                className="h-[26px] text-[11.5px]"
              />
              <Button
                variant="subtle"
                size="xs"
                onClick={() => void handleNewSession()}
              >
                新建
              </Button>
            </div>
            <div className="max-h-[260px] overflow-y-auto flex flex-col gap-1">
              {filteredSessions.length === 0 ? (
                <div className="py-4 text-center text-[11.5px] text-[var(--text-3)]">
                  暂无匹配会话
                </div>
              ) : (
                filteredSessions.map((session) => {
                  const isActive = session.id === activeSessionId;
                  const isRenaming = renamingId === session.id;
                  return (
                    <div
                      key={session.id}
                      className={cn(
                        "rounded-[6px] px-2 py-1.5 flex items-center gap-1.5 border transition-colors",
                        isActive
                          ? "bg-[var(--accent-soft)] border-[var(--accent-border)]"
                          : "bg-transparent border-transparent hover:bg-[var(--bg-l2)]",
                      )}
                    >
                      {isRenaming ? (
                        <div className="flex-1 flex items-center gap-1">
                          <Input
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") void handleCommitRename();
                              if (e.key === "Escape") setRenamingId(null);
                            }}
                            className="h-[24px] text-[11.5px] px-1.5"
                            autoFocus
                          />
                          <Button
                            variant="primary"
                            size="icon-sm"
                            aria-label="确认重命名"
                            onClick={() => void handleCommitRename()}
                          >
                            <Check className="w-3 h-3" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="取消重命名"
                            onClick={() => setRenamingId(null)}
                          >
                            <X className="w-3 h-3" />
                          </Button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => void loadSession(session.id)}
                            className="flex-1 min-w-0 text-left cursor-pointer"
                          >
                            <div className="text-[12px] text-[var(--text-1)] truncate">
                              {session.title || "未命名会话"}
                            </div>
                            <div className="mono-num text-[10px] text-[var(--text-3)]">
                              {(session.updated_at || "").slice(0, 16)}
                            </div>
                          </button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="重命名会话"
                            onClick={() => {
                              setRenamingId(session.id);
                              setRenameDraft(session.title || "");
                            }}
                          >
                            <Edit3 className="w-3 h-3" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="删除会话"
                            onClick={() => void handleDeleteSession(session.id)}
                          >
                            <Trash2 className="w-3 h-3 text-[var(--red)]" />
                          </Button>
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </PopoverContent>
        </Popover>

        <Button
          data-testid="copilot-new-session-btn"
          variant="ghost"
          size="icon"
          title="新建会话"
          aria-label="新建会话"
          onClick={() => void handleNewSession()}
        >
          <MessageSquarePlus className="w-3.5 h-3.5" />
        </Button>

        <Button
          data-testid="copilot-settings-btn"
          variant="ghost"
          size="icon"
          title="Copilot 模型与 API 设置"
          aria-label="Copilot 模型与 API 设置"
          onClick={() => setSettingsOpen(true)}
        >
          <Settings className="w-3.5 h-3.5" />
        </Button>
      </div>

      {/* 上下文携带控制条 */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-l0)]/50 flex flex-wrap items-center gap-1.5 shrink-0">
        <span className="text-[10.5px] text-[var(--text-3)] mr-0.5">携带上下文</span>
        {(
          [
            ["positive", "正向"],
            ["negative", "负向"],
            ["recipe", activeCharacterName ? `角色:${activeCharacterName}` : "角色/配方"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() =>
              setCtxOn((prev) => ({ ...prev, [key]: !prev[key] }))
            }
            className={cn(
              "px-2 py-0.5 rounded-[5px] text-[10.5px] border transition-colors cursor-pointer truncate max-w-[125px]",
              ctxOn[key]
                ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                : "bg-[var(--bg-l2)] border-[var(--border)] text-[var(--text-3)]",
            )}
          >
            {label}
          </button>
        ))}
        {settings?.model && (
          <Badge tone="neutral" className="ml-auto text-[10px] py-0 max-w-[110px] truncate">
            {settings.model}
          </Badge>
        )}
      </div>

      {/* 快捷诊断/润色指令胶囊 */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] flex flex-wrap gap-1 shrink-0">
        {QUICK_ACTIONS.map((item) => (
          <button
            key={item.action}
            type="button"
            disabled={busy}
            data-testid={`copilot-quick-${item.action}`}
            onClick={() => void runAction(item.action)}
            className="px-2 py-1 rounded-[6px] text-[11px] bg-[var(--bg-l2)] border border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)] hover:border-[var(--accent-border)] hover:bg-[var(--accent-soft)]/50 transition-colors cursor-pointer disabled:opacity-45"
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* 对话消息流 */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 flex flex-col gap-3">
        {loadingSessions ? (
          <div className="py-10 flex justify-center">
            <Spinner label="加载会话中..." />
          </div>
        ) : turns.length === 0 ? (
          <div className="my-auto py-8 px-3 text-center flex flex-col items-center gap-2">
            <div className="w-9 h-9 rounded-[9px] bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-center text-[var(--accent)]">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="text-[12.5px] font-medium text-[var(--text-1)]">
              原生融合提示词 Copilot
            </div>
            <p className="text-[11.5px] text-[var(--text-3)] m-0 leading-relaxed max-w-[260px]">
              实时携带当前工坊正负向与角色上下文，点击上方快捷操作或直接输入润色需求，建议 Diff 可一键应用回编辑框。
            </p>
          </div>
        ) : (
          turns.map((turn) => {
            if (turn.role === "user") {
              return (
                <div key={turn.id} className="flex justify-end">
                  <div className="max-w-[88%] rounded-[9px] px-3 py-2 bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[12px] text-[var(--text-1)] whitespace-pre-wrap break-words">
                    {turn.text}
                  </div>
                </div>
              );
            }

            if (turn.role === "error") {
              return (
                <div
                  key={turn.id}
                  className="rounded-[9px] px-3 py-2 bg-[var(--red-soft)] border border-[var(--red-border)] text-[12px] text-[var(--red)] flex items-start gap-2"
                >
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span className="break-words">{turn.text}</span>
                </div>
              );
            }

            if (turn.status === "pending") {
              return (
                <div
                  key={turn.id}
                  className="rounded-[9px] px-3 py-2.5 bg-[var(--bg-l2)] border border-[var(--border)] flex items-center gap-2"
                >
                  <Spinner size="sm" label="Copilot 正在分析与生成建议..." />
                </div>
              );
            }

            const suggestion = turn.suggestion;
            const ops = suggestion?.operations ?? [];
            const diags = suggestion?.diagnostics ?? [];
            const tools = turn.tools ?? suggestion?.tools ?? [];
            const settled = Boolean(turn.applied || turn.discarded);

            return (
              <div
                key={turn.id}
                data-testid={`copilot-assistant-turn-${turn.id}`}
                className="rounded-[10px] p-3 bg-[var(--bg-l2)] border border-[var(--border)] flex flex-col gap-2.5"
              >
                {tools.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {tools.map((tool, i) => (
                      <Badge key={`${tool.name}-${i}`} tone="neutral" className="text-[10px]">
                        <Wrench className="w-2.5 h-2.5" />
                        {tool.summary || tool.name}
                      </Badge>
                    ))}
                  </div>
                )}

                {turn.text && (
                  <div className="text-[12px] text-[var(--text-1)] leading-relaxed whitespace-pre-wrap break-words">
                    {turn.text}
                  </div>
                )}

                {diags.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <div className="text-[10.5px] font-medium text-[var(--text-3)]">
                      诊断结果
                    </div>
                    {diags.map((d) => (
                      <DiagnosticRow
                        key={d.id}
                        item={d}
                        onClick={() => {
                          if (d.relatedTag && onHighlightTag) {
                            onHighlightTag(d.relatedTag, d.target || "positive");
                          }
                        }}
                      />
                    ))}
                  </div>
                )}

                {ops.length > 0 && (
                  <div
                    data-testid="copilot-diff-card"
                    className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border)] p-2.5 flex flex-col gap-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[var(--text-2)]">
                        建议修改 ({ops.length})
                      </span>
                      {turn.applied && <Badge tone="green">已应用</Badge>}
                      {turn.discarded && <Badge tone="neutral">已放弃</Badge>}
                    </div>

                    <div className="flex flex-col gap-1">
                      {ops.map((op, idx) => {
                        const checked = turn.checked
                          ? turn.checked[idx] !== false
                          : true;
                        const sign =
                          op.kind === "add"
                            ? "+"
                            : op.kind === "remove"
                              ? "−"
                              : "~";
                        const signColor =
                          op.kind === "add"
                            ? "text-[var(--green)]"
                            : op.kind === "remove"
                              ? "text-[var(--red)]"
                              : "text-[var(--accent)]";
                        return (
                          <label
                            key={idx}
                            className="flex items-start gap-1.5 text-[11.5px] px-1.5 py-1 rounded-[5px] hover:bg-[var(--bg-l2)] cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={settled}
                              onChange={() => handleToggleOperation(turn.id, idx)}
                              className="mt-0.5 accent-[var(--accent)] shrink-0 cursor-pointer"
                            />
                            <span className={cn("font-mono font-bold w-3 shrink-0", signColor)}>
                              {sign}
                            </span>
                            <div className="min-w-0 flex-1 leading-snug">
                              <span className="mono-num text-[10px] px-1 py-0.2 rounded bg-[var(--bg-l2)] text-[var(--text-3)] mr-1">
                                {op.target === "negative" ? "负向" : "正向"}
                              </span>
                              <span
                                className={cn(
                                  "font-mono text-[var(--text-1)] break-all",
                                  op.kind === "remove" && "line-through text-[var(--text-3)]",
                                )}
                              >
                                {op.kind === "replace" ? op.from : op.tag}
                              </span>
                              {op.kind === "replace" && (
                                <span className="font-mono text-[var(--accent)] break-all">
                                  {" → "}
                                  {op.to}
                                </span>
                              )}
                              {op.reason && (
                                <div className="text-[10.5px] text-[var(--text-3)] mt-0.5">
                                  {op.reason}
                                </div>
                              )}
                            </div>
                          </label>
                        );
                      })}
                    </div>

                    {!settled && (
                      <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => handleDiscardTurn(turn)}
                        >
                          放弃
                        </Button>
                        <Button
                          variant="default"
                          size="xs"
                          data-testid="copilot-apply-checked-btn"
                          onClick={() => handleApplyTurn(turn, "checked")}
                        >
                          应用选中
                        </Button>
                        <Button
                          variant="primary"
                          size="xs"
                          data-testid="copilot-apply-all-btn"
                          onClick={() => handleApplyTurn(turn, "all")}
                        >
                          应用全部
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={scrollEndRef} />
      </div>

      {/* 底部输入框 */}
      <div className="p-3 border-t border-[var(--border)] bg-[var(--bg-l1)] shrink-0">
        <div className="flex flex-col gap-2">
          <Textarea
            data-testid="copilot-chat-input"
            rows={2}
            value={input}
            disabled={busy}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void runAction("freeform", input);
              }
            }}
            placeholder="输入润色/构图/风格建议（Enter 发送，Shift+Enter 换行）..."
            className="min-h-[56px] max-h-[120px] resize-none text-[12px]"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10.5px] text-[var(--text-3)]">
              {settings?.enabled === false
                ? "Copilot 当前已禁用（点右上角开启）"
                : "建议修改支持逐条勾选写回"}
            </span>
            <Button
              data-testid="copilot-send-btn"
              variant="primary"
              size="sm"
              disabled={busy || !input.trim()}
              onClick={() => void runAction("freeform", input)}
            >
              <Send className="w-3 h-3" />
              发送
            </Button>
          </div>
        </div>
      </div>

      <CopilotSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        apiBaseUrl={apiBaseUrl}
        initialSettings={settings}
        onSaved={setSettings}
      />
    </aside>
  );
}
