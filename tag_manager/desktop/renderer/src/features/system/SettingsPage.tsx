import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Eye,
  EyeOff,
  MessageSquare,
  RefreshCw,
  Save,
  Send,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Spinner,
  Textarea,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { useShell } from "../../shell/ShellContext";
import {
  fetchLlmModelSuggestions,
  fetchLlmSettings,
  saveLlmSettings,
  sendLlmTestChat,
} from "./api";

interface TestChatRecord {
  id: string;
  prompt: string;
  reply?: string;
  error?: string;
  latencyMs: number;
}

/**
 * 原生 LLM 设置与连通性测试页（/settings）：
 * 对接 GET /api/llm/settings、PUT /api/llm/settings、POST /api/llm/chat，
 * 支持接口地址、留空保留密钥、模型名、默认系统提示词与 Copilot 开关，以及下方极简快速测试对话。
 */
export function SettingsPage() {
  const { apiBaseUrl } = useShell();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const [copilotEnabled, setCopilotEnabled] = React.useState(true);
  const [baseUrl, setBaseUrl] = React.useState("");
  const [apiKey, setApiKey] = React.useState("");
  const [showApiKey, setShowApiKey] = React.useState(false);
  const [hasKey, setHasKey] = React.useState(false);
  const [model, setModel] = React.useState("");
  const [systemPrompt, setSystemPrompt] = React.useState("");

  const [saving, setSaving] = React.useState(false);
  const [saveFeedback, setSaveFeedback] = React.useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);

  const [modelOptions, setModelOptions] = React.useState<string[]>([]);
  const [loadingModels, setLoadingModels] = React.useState(false);

  // 下方快速测试对话
  const [testMessage, setTestMessage] = React.useState("");
  const [sendingTest, setSendingTest] = React.useState(false);
  const [chatHistory, setChatHistory] = React.useState<TestChatRecord[]>([]);
  const chatAbortRef = React.useRef<AbortController | null>(null);

  const settingsQuery = useQuery({
    queryKey: ["llm-settings", apiBaseUrl],
    queryFn: ({ signal }) => fetchLlmSettings(apiBaseUrl, signal),
    retry: 0,
  });

  React.useEffect(() => {
    if (!settingsQuery.data) return;
    const s = settingsQuery.data;
    setCopilotEnabled(s.copilot_enabled);
    setBaseUrl(s.base_url);
    setApiKey("");
    setHasKey(s.has_key);
    setModel(s.model);
    setSystemPrompt(s.default_system_prompt);
  }, [settingsQuery.data]);

  React.useEffect(() => {
    return () => {
      chatAbortRef.current?.abort();
      chatAbortRef.current = null;
    };
  }, []);

  const handleSave = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setSaveFeedback(null);
    try {
      const res = await saveLlmSettings(apiBaseUrl, {
        base_url: baseUrl.trim(),
        ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
        model: model.trim(),
        default_system_prompt: systemPrompt,
        copilot_enabled: copilotEnabled,
      });
      setCopilotEnabled(res.settings.copilot_enabled);
      setBaseUrl(res.settings.base_url);
      setApiKey("");
      setShowApiKey(false);
      setHasKey(res.settings.has_key);
      setModel(res.settings.model);
      setSystemPrompt(res.settings.default_system_prompt);
      setSaveFeedback({ tone: "ok", text: res.message });
      showToast(res.message, "success");
      void queryClient.invalidateQueries({ queryKey: ["llm-settings"] });
      void queryClient.invalidateQueries({ queryKey: ["gacha-settings"] });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "保存 LLM 设置失败");
      setSaveFeedback({ tone: "err", text: msg });
      showToast(msg, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleFetchModels = async () => {
    if (loadingModels) return;
    setLoadingModels(true);
    try {
      const list = await fetchLlmModelSuggestions(apiBaseUrl);
      setModelOptions(list);
      if (list.length > 0 && !model.trim()) {
        setModel(list[0]);
      }
      showToast(
        list.length > 0
          ? `已拉取 ${list.length} 个可用模型`
          : "接口返回模型列表为空",
        list.length > 0 ? "success" : "warning",
      );
    } catch (err) {
      showToast(
        extractApiErrorMessage(err, "拉取模型失败，请先保存有效的接口地址与密钥"),
        "error",
      );
    } finally {
      setLoadingModels(false);
    }
  };

  const handleSendTest = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = testMessage.trim();
    if (!text || sendingTest) return;

    setSendingTest(true);
    const controller = new AbortController();
    chatAbortRef.current = controller;
    const started = performance.now();

    try {
      const res = await sendLlmTestChat(
        apiBaseUrl,
        text,
        systemPrompt,
        controller.signal,
      );
      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      setChatHistory((prev) => [
        ...prev.slice(-11),
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          prompt: text,
          reply: res.reply || "（模型返回内容为空）",
          latencyMs,
        },
      ]);
      setTestMessage("");
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        const latencyMs = Math.max(1, Math.round(performance.now() - started));
        const msg = extractApiErrorMessage(err, "测试对话请求失败");
        setChatHistory((prev) => [
          ...prev.slice(-11),
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            prompt: text,
            error: msg,
            latencyMs,
          },
        ]);
        showToast(msg, "error");
      }
    } finally {
      chatAbortRef.current = null;
      setSendingTest(false);
    }
  };

  return (
    <div
      data-testid="settings-page"
      className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg-l0)]"
    >
      <div className="max-w-[960px] mx-auto p-5 flex flex-col gap-4">
        {/* 顶栏 */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div>
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-[var(--accent)]" />
              <h1 className="text-[16px] font-semibold text-[var(--text-1)] m-0">
                LLM 服务设置
              </h1>
              <Badge tone={hasKey && baseUrl && model ? "green" : "neutral"}>
                {hasKey && baseUrl && model ? "已配置可用" : "待完善配置"}
              </Badge>
            </div>
            <p className="text-[12px] text-[var(--text-3)] mt-1 mb-0">
              配置全局 OpenAI 兼容接口（服务于提示词优化、抽卡工坊与系统测试）；密钥仅保存在本地 SQLite 数据库。
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void settingsQuery.refetch()}
          >
            <RefreshCw
              className={cn(
                "w-3.5 h-3.5",
                settingsQuery.isFetching && "animate-spin",
              )}
            />
            重新加载
          </Button>
        </div>

        {/* 主配置表单 */}
        <Card>
          <CardHeader>
            <CardTitle>
              <Sparkles className="w-4 h-4 text-[var(--accent)]" />
              OpenAI 兼容接口配置
            </CardTitle>
            <Badge tone={copilotEnabled ? "accent" : "neutral"}>
              {copilotEnabled ? "Copilot 已启用" : "Copilot 已关闭"}
            </Badge>
          </CardHeader>
          <CardContent>
            {settingsQuery.isLoading ? (
              <div className="py-8 flex justify-center">
                <Spinner label="正在读取本地 LLM 设置..." />
              </div>
            ) : (
              <form
                data-testid="llm-settings-form"
                onSubmit={(e) => void handleSave(e)}
                className="flex flex-col gap-3.5"
              >
                {settingsQuery.isError && (
                  <div className="rounded-[7px] bg-[var(--red-soft)] border border-[var(--red-border)] px-3 py-2 text-[11.5px] text-[var(--red)] flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      读取设置失败：{extractApiErrorMessage(settingsQuery.error, "请确认本地后端已启动")}
                    </span>
                  </div>
                )}

                <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border)] cursor-pointer">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[12.5px] font-medium text-[var(--text-1)]">
                      启用 AI Copilot 助手功能
                    </span>
                    <span className="text-[11px] text-[var(--text-3)]">
                      关闭后工坊 Copilot 将暂停主动润色与辅助分类请求
                    </span>
                  </div>
                  <input
                    data-testid="llm-copilot-toggle"
                    type="checkbox"
                    checked={copilotEnabled}
                    onChange={(e) => setCopilotEnabled(e.target.checked)}
                    className="accent-[var(--accent)] w-4 h-4 cursor-pointer shrink-0"
                  />
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor="llm-base-url"
                      className="text-[11.5px] text-[var(--text-2)]"
                    >
                      接口地址（Base URL）
                    </label>
                    <Input
                      id="llm-base-url"
                      data-testid="llm-base-url-input"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder="例如 https://api.openai.com/v1 或 http://127.0.0.1:11434/v1"
                      autoComplete="off"
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="llm-api-key"
                        className="text-[11.5px] text-[var(--text-2)]"
                      >
                        API Key
                      </label>
                      <Badge tone={hasKey ? "green" : "neutral"} className="py-0 text-[10.5px]">
                        {hasKey ? "已保存密钥（留空保留）" : "未配置"}
                      </Badge>
                    </div>
                    <div className="relative flex items-center">
                      <Input
                        id="llm-api-key"
                        data-testid="llm-api-key-input"
                        type={showApiKey ? "text" : "password"}
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={
                          hasKey
                            ? "留空则保留当前已保存密钥"
                            : "输入服务商 API Key"
                        }
                        autoComplete="new-password"
                        className="pr-8"
                      />
                      <button
                        type="button"
                        aria-label={showApiKey ? "隐藏密钥" : "显示密钥"}
                        onClick={() => setShowApiKey((prev) => !prev)}
                        className="absolute right-1.5 w-6 h-6 inline-flex items-center justify-center rounded-[5px] text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
                      >
                        {showApiKey ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="llm-model-input"
                      className="text-[11.5px] text-[var(--text-2)]"
                    >
                      默认模型名称
                    </label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={loadingModels}
                      onClick={() => void handleFetchModels()}
                    >
                      <RefreshCw
                        className={cn(
                          "w-3 h-3",
                          loadingModels && "animate-spin",
                        )}
                      />
                      拉取可用模型
                    </Button>
                  </div>
                  <Input
                    id="llm-model-input"
                    data-testid="llm-model-input"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="例如 gpt-4o-mini / deepseek-chat / qwen2.5"
                    list="llm-model-suggestions"
                    autoComplete="off"
                  />
                  {modelOptions.length > 0 && (
                    <>
                      <datalist id="llm-model-suggestions">
                        {modelOptions.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                      <div className="flex flex-wrap gap-1 mt-1 max-h-[68px] overflow-y-auto">
                        {modelOptions.slice(0, 12).map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setModel(m)}
                            className="px-2 py-0.5 rounded-[5px] text-[10.5px] bg-[var(--bg-l1)] border border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)] hover:border-[var(--accent-border)] cursor-pointer"
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="llm-system-prompt"
                    className="text-[11.5px] text-[var(--text-2)]"
                  >
                    默认系统提示词（System Prompt，可选）
                  </label>
                  <Textarea
                    id="llm-system-prompt"
                    data-testid="llm-system-prompt-input"
                    rows={4}
                    value={systemPrompt}
                    onChange={(e) => setSystemPrompt(e.target.value)}
                    placeholder="可选，作为全局对话与提示词优化的默认角色设定"
                  />
                </div>

                {saveFeedback && (
                  <div
                    className={cn(
                      "rounded-[7px] px-3 py-2 text-[11.5px] border flex items-center gap-1.5",
                      saveFeedback.tone === "ok"
                        ? "bg-[var(--green-soft)] border-[var(--green-border)] text-[var(--green)]"
                        : "bg-[var(--red-soft)] border-[var(--red-border)] text-[var(--red)]",
                    )}
                  >
                    {saveFeedback.tone === "ok" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>{saveFeedback.text}</span>
                  </div>
                )}

                <div className="flex items-center justify-end pt-0.5">
                  <Button
                    data-testid="llm-save-btn"
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={saving}
                  >
                    <Save className="w-3.5 h-3.5" />
                    {saving ? "保存中..." : "保存 LLM 设置"}
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>

        {/* 极简快速测试对话面板 */}
        <Card data-testid="llm-chat-test-panel">
          <CardHeader>
            <CardTitle>
              <MessageSquare className="w-4 h-4 text-[var(--accent)]" />
              快速测试对话
            </CardTitle>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() =>
                  setTestMessage("你好，请用一句话确认当前大模型接口连接正常。")
                }
              >
                填入测试句
              </Button>
              {chatHistory.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setChatHistory([])}
                >
                  <Trash2 className="w-3 h-3" />
                  清空
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border-subtle)] p-3 min-h-[110px] max-h-[260px] overflow-y-auto flex flex-col gap-2.5">
              {chatHistory.length === 0 ? (
                <div className="flex-1 flex items-center justify-center text-[11.5px] text-[var(--text-3)] py-5">
                  保存上方接口配置后，在此发送一条简短消息即可验证模型连通性与响应速度。
                </div>
              ) : (
                chatHistory.map((item) => (
                  <div key={item.id} className="flex flex-col gap-1.5">
                    <div className="self-end max-w-[85%] rounded-[8px] bg-[var(--accent-soft)] border border-[var(--accent-border)] px-3 py-1.5 text-[12px] text-[var(--text-1)] whitespace-pre-wrap break-words">
                      {item.prompt}
                    </div>
                    {item.error ? (
                      <div className="self-start max-w-[90%] rounded-[8px] bg-[var(--red-soft)] border border-[var(--red-border)] px-3 py-1.5 text-[12px] text-[var(--red)] whitespace-pre-wrap break-words">
                        请求失败：{item.error}
                      </div>
                    ) : (
                      <div className="self-start max-w-[90%] rounded-[8px] bg-[var(--bg-l2)] border border-[var(--border)] px-3 py-2 text-[12px] text-[var(--text-1)] flex flex-col gap-1">
                        <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-3)]">
                          <span className="inline-flex items-center gap-1 text-[var(--accent)]">
                            <Bot className="w-3 h-3" />
                            {model || "LLM 响应"}
                          </span>
                          <span className="mono-num">{item.latencyMs} ms</span>
                        </div>
                        <div className="whitespace-pre-wrap break-words leading-relaxed">
                          {item.reply}
                        </div>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={(e) => void handleSendTest(e)}
              className="flex items-center gap-2"
            >
              <Input
                data-testid="llm-chat-input"
                value={testMessage}
                onChange={(e) => setTestMessage(e.target.value)}
                placeholder="输入一条测试消息验证 LLM 连通性..."
                disabled={sendingTest}
                className="flex-1"
              />
              <Button
                data-testid="llm-chat-send-btn"
                type="submit"
                variant="primary"
                size="sm"
                disabled={sendingTest || !testMessage.trim()}
              >
                <Send className="w-3.5 h-3.5" />
                {sendingTest ? "请求中..." : "发送测试"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
