import * as React from "react";
import { CheckCircle2, RefreshCw, Sparkles, Zap } from "lucide-react";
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
  Spinner,
  Textarea,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import {
  fetchCopilotModels,
  fetchCopilotSettings,
  saveCopilotSettings,
  testCopilotConnection,
  type CopilotSettings,
} from "./api";

export interface CopilotSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  apiBaseUrl: string;
  initialSettings: CopilotSettings | null;
  onSaved?: (settings: CopilotSettings) => void;
}

export function CopilotSettingsDialog({
  open,
  onOpenChange,
  apiBaseUrl,
  initialSettings,
  onSaved,
}: CopilotSettingsDialogProps) {
  const { showToast } = useToast();
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [loadingModels, setLoadingModels] = React.useState(false);

  const [enabled, setEnabled] = React.useState(true);
  const [baseUrl, setBaseUrl] = React.useState("");
  const [apiKey, setApiKey] = React.useState("");
  const [hasKey, setHasKey] = React.useState(false);
  const [model, setModel] = React.useState("");
  const [timeout, setTimeoutVal] = React.useState("60000");
  const [retries, setRetries] = React.useState("3");
  const [systemPrompt, setSystemPrompt] = React.useState("");
  const [models, setModels] = React.useState<string[]>([]);
  const [statusMsg, setStatusMsg] = React.useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);
  const controllerRef = React.useRef(new AbortController());

  const applySettings = React.useCallback((s: CopilotSettings) => {
    setEnabled(s.enabled);
    setBaseUrl(s.base_url);
    setApiKey("");
    setHasKey(s.has_key);
    setModel(s.model);
    setTimeoutVal(String(s.timeout));
    setRetries(String(s.retries));
    setSystemPrompt(s.default_system_prompt);
  }, []);

  React.useEffect(() => {
    if (!open) {
      setApiKey("");
      return;
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    setSaving(false);
    setTesting(false);
    setLoadingModels(false);
    setStatusMsg(null);
    if (initialSettings) {
      applySettings(initialSettings);
    }
    let active = true;
    setLoading(true);
    fetchCopilotSettings(apiBaseUrl, controller.signal)
      .then((s) => {
        if (active) applySettings(s);
      })
      .catch(() => {
        // 保持已有配置或默认值
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [open, apiBaseUrl, initialSettings, applySettings]);

  const handleSave = async () => {
    const signal = controllerRef.current.signal;
    setSaving(true);
    setStatusMsg(null);
    try {
      const saved = await saveCopilotSettings(apiBaseUrl, {
        enabled,
        base_url: baseUrl.trim(),
        ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
        model: model.trim(),
        default_system_prompt: systemPrompt,
        timeout: Number(timeout) || 60000,
        retries: Math.max(0, Number(retries) || 0),
      }, signal);
      if (signal.aborted) return;
      applySettings(saved);
      onSaved?.(saved);
      setStatusMsg({ tone: "ok", text: "Copilot 设置已保存" });
      showToast("Copilot 模型设置已保存", "success");
    } catch (err) {
      if (signal.aborted) return;
      const msg = extractApiErrorMessage(err, "保存设置失败");
      setStatusMsg({ tone: "err", text: msg });
      showToast(msg, "error");
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  };

  const handleFetchModels = async () => {
    const signal = controllerRef.current.signal;
    setLoadingModels(true);
    setStatusMsg(null);
    try {
      const list = await fetchCopilotModels(apiBaseUrl, signal);
      if (signal.aborted) return;
      setModels(list);
      if (list.length > 0 && !model.trim()) {
        setModel(list[0]);
      }
      setStatusMsg({ tone: "ok", text: `已拉取 ${list.length} 个可用模型` });
    } catch (err) {
      if (signal.aborted) return;
      const msg = extractApiErrorMessage(err, "获取模型列表失败（请先保存 API 地址与密钥）");
      setStatusMsg({ tone: "err", text: msg });
    } finally {
      if (!signal.aborted) setLoadingModels(false);
    }
  };

  const handleTest = async () => {
    const signal = controllerRef.current.signal;
    setTesting(true);
    setStatusMsg(null);
    try {
      const res = await testCopilotConnection(apiBaseUrl, signal);
      if (signal.aborted) return;
      setStatusMsg({ tone: "ok", text: `连接测试成功：${res.result || "OK"}` });
      showToast("Copilot 连接测试成功", "success");
    } catch (err) {
      if (signal.aborted) return;
      const msg = extractApiErrorMessage(err, "连接测试失败");
      setStatusMsg({ tone: "err", text: msg });
    } finally {
      if (!signal.aborted) setTesting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="copilot-settings-dialog"
        className="max-w-[520px]"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-[var(--accent)]" />
            AI Copilot 模型与 API 设置
          </DialogTitle>
          <DialogDescription>
            配置工坊 Copilot 对话所用的 OpenAI 兼容接口，密钥仅保存在本地数据库。
          </DialogDescription>
        </DialogHeader>

        <div className="p-4 overflow-y-auto flex flex-col gap-3">
          {loading ? (
            <div className="py-6 flex justify-center">
              <Spinner label="读取配置中..." />
            </div>
          ) : (
            <>
              <label className="flex items-center justify-between px-3 py-2 rounded-[8px] bg-[var(--bg-l2)] border border-[var(--border)] cursor-pointer">
                <div className="flex flex-col">
                  <span className="text-[12px] font-medium text-[var(--text-1)]">
                    启用工坊 AI Copilot
                  </span>
                  <span className="text-[11px] text-[var(--text-3)]">
                    关闭后将暂停发送对话与诊断请求
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="accent-[var(--accent)] w-4 h-4 cursor-pointer"
                />
              </label>

              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] text-[var(--text-2)]">
                  API Base URL
                </label>
                <Input
                  data-testid="copilot-settings-baseurl"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                />
              </div>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <label className="text-[11.5px] text-[var(--text-2)]">API Key</label>
                  <Badge tone={hasKey ? "green" : "neutral"}>
                    {hasKey ? "已配置密钥（留空保留）" : "未配置"}
                  </Badge>
                </div>
                <Input
                  data-testid="copilot-settings-apikey"
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={hasKey ? "留空则保留当前已保存密钥" : "输入 API Key"}
                />
              </div>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <label className="text-[11.5px] text-[var(--text-2)]">模型名称</label>
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={loadingModels}
                    onClick={() => void handleFetchModels()}
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${loadingModels ? "animate-spin" : ""}`}
                    />
                    拉取模型
                  </Button>
                </div>
                <Input
                  data-testid="copilot-settings-model"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="如 gpt-4o-mini / claude-3-5-sonnet"
                  list="copilot-model-suggestions"
                />
                {models.length > 0 && (
                  <datalist id="copilot-model-suggestions">
                    {models.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                )}
                {models.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-1 max-h-[68px] overflow-y-auto">
                    {models.slice(0, 12).map((m) => (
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
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="flex flex-col gap-1">
                  <label className="text-[11.5px] text-[var(--text-2)]">
                    超时（毫秒）
                  </label>
                  <Input
                    type="number"
                    min={1000}
                    max={600000}
                    step={1000}
                    value={timeout}
                    onChange={(e) => setTimeoutVal(e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[11.5px] text-[var(--text-2)]">
                    重试次数
                  </label>
                  <Input
                    type="number"
                    min={0}
                    max={10}
                    step={1}
                    value={retries}
                    onChange={(e) => setRetries(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] text-[var(--text-2)]">
                  附加系统提示词（可选）
                </label>
                <Textarea
                  rows={3}
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  placeholder="可选，附加到 Copilot 系统提示后"
                />
              </div>

              {statusMsg && (
                <div
                  className={`px-3 py-2 rounded-[7px] text-[11.5px] border flex items-center gap-1.5 ${
                    statusMsg.tone === "ok"
                      ? "bg-[var(--green-soft)] border-[var(--green-border)] text-[var(--green)]"
                      : "bg-[var(--red-soft)] border-[var(--red-border)] text-[var(--red)]"
                  }`}
                >
                  {statusMsg.tone === "ok" && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                  <span className="break-words">{statusMsg.text}</span>
                </div>
              )}
            </>
          )}
        </div>

        <DialogFooter className="justify-between">
          <Button
            variant="default"
            size="sm"
            disabled={testing || loading}
            onClick={() => void handleTest()}
          >
            <Zap className="w-3.5 h-3.5" />
            {testing ? "测试中..." : "测试连接"}
          </Button>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
            >
              关闭
            </Button>
            <Button
              data-testid="copilot-settings-save-btn"
              variant="primary"
              size="sm"
              disabled={saving || loading}
              onClick={() => void handleSave()}
            >
              {saving ? "保存中..." : "保存设置"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
