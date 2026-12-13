import * as React from "react";
import { FolderSearch, Plus, Trash2 } from "lucide-react";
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
  Spinner,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { useShell } from "../../shell/ShellContext";
import {
  createComfyScript,
  fetchComfyCandidates,
  patchComfyScriptMeta,
  registerComfyScript,
  type ComfyCandidateScript,
  type ComfyScriptSummary,
} from "./api";
import { DeployUrlHelpButton } from "./DeployUrlHelpButton";

/* ================= 1. 发现上级目录脚本弹窗 ================= */
export function DiscoverScriptsDialog({
  open,
  onOpenChange,
  onRegistered,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRegistered: (script: ComfyScriptSummary) => void;
}) {
  const { apiBaseUrl } = useShell();
  const { showToast } = useToast();
  const [loading, setLoading] = React.useState(false);
  const [candidates, setCandidates] = React.useState<ComfyCandidateScript[]>([]);
  const [busyPath, setBusyPath] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setLoading(true);
    void fetchComfyCandidates(apiBaseUrl)
      .then(setCandidates)
      .catch((err) => {
        showToast(extractApiErrorMessage(err, "扫描候选脚本失败"), "error");
      })
      .finally(() => setLoading(false));
  }, [open, apiBaseUrl, showToast]);

  const handleRegister = async (c: ComfyCandidateScript) => {
    setBusyPath(c.file_path);
    try {
      const script = await registerComfyScript(apiBaseUrl, {
        file_path: c.file_path,
        name: c.suggested_name,
      });
      showToast(`已登记脚本：${script.name}`, "success");
      setCandidates((prev) =>
        prev.map((item) =>
          item.file_path === c.file_path
            ? { ...item, registered: true, script_id: script.id }
            : item,
        ),
      );
      onRegistered(script);
    } catch (err) {
      showToast(extractApiErrorMessage(err, "登记脚本失败"), "error");
    } finally {
      setBusyPath(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[660px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderSearch className="w-4 h-4 text-[var(--accent)]" />
            <span>发现上级目录候选脚本</span>
          </DialogTitle>
          <DialogDescription>
            只读扫描上级目录含 modal.App 或 modal.Volume 的 Python 部署脚本，不会修改原文件。
          </DialogDescription>
        </DialogHeader>

        <div className="p-4 max-h-[55vh] overflow-y-auto flex flex-col gap-2">
          {loading ? (
            <div className="py-8 flex justify-center">
              <Spinner size="sm" label="正在扫描上级目录..." />
            </div>
          ) : candidates.length === 0 ? (
            <div className="py-8 text-center text-[12px] text-[var(--text-3)]">
              未在上级目录发现符合条件的 ComfyUI Modal 部署脚本。
            </div>
          ) : (
            candidates.map((c) => (
              <div
                key={c.file_path}
                className="rounded-[8px] bg-[var(--bg-l2)] border border-[var(--border)] px-3 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="min-w-0 flex flex-col gap-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="mono-num text-[12.5px] font-semibold text-[var(--text-1)]">
                      {c.filename}
                    </span>
                    {c.gpu_type && (
                      <Badge tone="sky" className="py-0 text-[10px] mono-num">
                        {c.gpu_type}
                      </Badge>
                    )}
                    {c.app_name && (
                      <Badge tone="neutral" className="py-0 text-[10px] mono-num">
                        {c.app_name}
                      </Badge>
                    )}
                  </div>
                  <div className="mono-num text-[11px] text-[var(--text-3)] truncate">
                    {c.file_path}
                  </div>
                </div>
                <Button
                  variant={c.registered ? "ghost" : "primary"}
                  size="xs"
                  disabled={c.registered || busyPath === c.file_path}
                  onClick={() => void handleRegister(c)}
                >
                  {c.registered
                    ? "已登记"
                    : busyPath === c.file_path
                      ? "登记中..."
                      : "一键登记"}
                </Button>
              </div>
            ))
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ================= 2. 登记已有脚本弹窗 ================= */
export function RegisterScriptDialog({
  open,
  onOpenChange,
  onRegistered,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRegistered: (script: ComfyScriptSummary) => void;
}) {
  const { bridge, apiBaseUrl } = useShell();
  const { showToast } = useToast();
  const [filePath, setFilePath] = React.useState("");
  const [name, setName] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (open) {
      setErrorMsg(null);
    }
  }, [open]);

  const handleBrowsePy = async () => {
    const picked = await bridge.pickFile({
      title: "选择已有 ComfyApp 部署脚本 (.py)",
      filters: [{ name: "Python 部署脚本", extensions: ["py"] }],
      multiSelections: false,
    });
    if (picked[0]) {
      setFilePath(picked[0]);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const script = await registerComfyScript(apiBaseUrl, {
        file_path: filePath.trim(),
        name: name.trim(),
        notes: notes.trim(),
      });
      showToast(`已登记脚本：${script.name}`, "success");
      setFilePath("");
      setName("");
      setNotes("");
      onRegistered(script);
      onOpenChange(false);
    } catch (err) {
      setErrorMsg(extractApiErrorMessage(err, "登记脚本失败"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={(e) => void handleSubmit(e)}>
          <DialogHeader>
            <DialogTitle>登记已有部署脚本</DialogTitle>
            <DialogDescription>
              仅在本地台账登记文件路径，不会移动或强行改写原脚本文件。
            </DialogDescription>
          </DialogHeader>

          <div className="p-4 flex flex-col gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">
                本地 .py 脚本绝对路径
              </span>
              <div className="flex items-center gap-2">
                <Input
                  required
                  value={filePath}
                  onChange={(e) => setFilePath(e.target.value)}
                  placeholder="例如 D:\path\to\comfyapp.py"
                  className="mono-num flex-1"
                />
                {bridge.capabilities.nativeFileDialogs && (
                  <Button
                    variant="default"
                    size="sm"
                    data-testid="register-pick-py-btn"
                    onClick={() => void handleBrowsePy()}
                  >
                    选择 .py
                  </Button>
                )}
              </div>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">
                显示名称（可选，留空自动读取 App 名或文件名）
              </span>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如 主力生产脚本"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">备注（可选）</span>
              <Input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="用途说明"
              />
            </label>

            {errorMsg && (
              <div role="alert" className="text-[11.5px] text-[var(--red)]">
                {errorMsg}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={submitting}>
              {submitting ? "登记中..." : "确认登记"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ================= 3. 从脱敏公开模板新建弹窗 ================= */
export function CreateScriptDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (script: ComfyScriptSummary) => void;
}) {
  const { apiBaseUrl } = useShell();
  const { showToast } = useToast();
  const [name, setName] = React.useState("");
  const [filename, setFilename] = React.useState("");
  const [appName, setAppName] = React.useState("my-comfyui-app");
  const [volumeName, setVolumeName] = React.useState("my-comfyui-model-cache");
  const [gpuType, setGpuType] = React.useState("L4");
  const [scaledown, setScaledown] = React.useState("300");
  const [timeout, setTimeoutVal] = React.useState("3600");
  const [notes, setNotes] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const script = await createComfyScript(apiBaseUrl, {
        name: name.trim(),
        filename: filename.trim(),
        app_name: appName.trim(),
        volume_name: volumeName.trim(),
        gpu_type: gpuType,
        timeout_seconds: Number(timeout) || 3600,
        scaledown_window_seconds: Number(scaledown) || 300,
        notes: notes.trim(),
      });
      showToast(`已从公开模板新建脚本：${script.name}`, "success");
      onCreated(script);
      onOpenChange(false);
    } catch (err) {
      setErrorMsg(extractApiErrorMessage(err, "新建脚本失败"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[600px]">
        <form onSubmit={(e) => void handleSubmit(e)}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Plus className="w-4 h-4 text-[var(--accent)]" />
              <span>从脱敏公开模板新建</span>
            </DialogTitle>
            <DialogDescription>
              新建脚本保存在受更新保护的本地 comfy_deploy/scripts/ 目录，不含任何私仓地址或密钥。
            </DialogDescription>
          </DialogHeader>

          <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">显示名称</span>
              <Input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="我的 ComfyUI 部署"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">文件名 (.py)</span>
              <Input
                value={filename}
                onChange={(e) => setFilename(e.target.value)}
                placeholder="my_comfyapp.py"
                className="mono-num"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">Modal App 名称</span>
              <Input
                required
                value={appName}
                onChange={(e) => setAppName(e.target.value)}
                className="mono-num"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">模型缓存 Volume 名</span>
              <Input
                required
                value={volumeName}
                onChange={(e) => setVolumeName(e.target.value)}
                className="mono-num"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">默认 GPU 型号</span>
              <Select value={gpuType} onChange={(e) => setGpuType(e.target.value)}>
                {["T4", "L4", "A10G", "L40S", "A100-40GB", "A100-80GB", "H100", "H200", "B200"].map(
                  (g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ),
                )}
              </Select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">保活窗口 (秒)</span>
              <Input
                type="number"
                min={10}
                max={7200}
                value={scaledown}
                onChange={(e) => setScaledown(e.target.value)}
                className="mono-num"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">容器超时 (秒)</span>
              <Input
                type="number"
                min={60}
                max={86400}
                value={timeout}
                onChange={(e) => setTimeoutVal(e.target.value)}
                className="mono-num"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">备注（可选）</span>
              <Input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="用途说明"
              />
            </label>
            {errorMsg && (
              <div role="alert" className="sm:col-span-2 text-[11.5px] text-[var(--red)]">
                {errorMsg}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={submitting}>
              {submitting ? "创建中..." : "创建并登记"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ================= 4. 脚本台账信息与移除弹窗 ================= */
export function ScriptMetaDialog({
  open,
  onOpenChange,
  script,
  onUpdated,
  onRequestRemove,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  script: ComfyScriptSummary | null;
  onUpdated: (script: ComfyScriptSummary) => void;
  onRequestRemove: (script: ComfyScriptSummary) => void;
}) {
  const { apiBaseUrl } = useShell();
  const { showToast } = useToast();
  const [name, setName] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (open && script) {
      setName(script.name || "");
      setUrl(script.last_deploy_url || "");
      setNotes(script.notes || "");
      setErrorMsg(null);
    }
  }, [open, script]);

  if (!script) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSaving(true);
    try {
      const updated = await patchComfyScriptMeta(apiBaseUrl, script.id, {
        name: name.trim(),
        last_deploy_url: url.trim(),
        notes: notes.trim(),
      });
      showToast("脚本台账信息已更新", "success");
      onUpdated(updated);
      onOpenChange(false);
    } catch (err) {
      setErrorMsg(extractApiErrorMessage(err, "更新脚本信息失败"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={(e) => void handleSubmit(e)}>
          <DialogHeader>
            <DialogTitle>脚本台账信息</DialogTitle>
            <DialogDescription className="mono-num truncate">
              {script.file_path}
            </DialogDescription>
          </DialogHeader>

          <div className="p-4 flex flex-col gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">显示名称</span>
              <Input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>

            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-1.5">
                <span className="text-[11.5px] text-[var(--text-2)]">
                  最近部署访问地址（用于预热）
                </span>
                <DeployUrlHelpButton testId="meta-dialog-url-help-btn" />
              </div>
              <Input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://<workspace>--<app>-comfyui-ui.modal.run"
                className={cn("mono-num transition-[filter]", url.trim() && "blur-sm focus:blur-none")}
              />
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">备注</span>
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>

            {errorMsg && (
              <div role="alert" className="text-[11.5px] text-[var(--red)]">
                {errorMsg}
              </div>
            )}
          </div>

          <DialogFooter className="justify-between">
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                onOpenChange(false);
                onRequestRemove(script);
              }}
            >
              <Trash2 className="w-3.5 h-3.5" />
              仅从台账移除
            </Button>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={saving}>
                {saving ? "保存中..." : "保存信息"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ================= 5. 通用危险操作二次确认弹窗 ================= */
export function DangerConfirmDialog({
  open,
  onOpenChange,
  title,
  message,
  previewText,
  confirmLabel = "确认执行",
  busy = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  message: string;
  previewText?: string;
  confirmLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="comfy-confirm-dialog" className="max-w-[460px]">
        <DialogHeader>
          <DialogTitle className="text-[var(--red)]">{title}</DialogTitle>
          <DialogDescription>{message}</DialogDescription>
        </DialogHeader>
        {previewText && (
          <div className="px-4 py-3">
            <div className="rounded-[6px] bg-[var(--bg-l1)] border border-[var(--border)] px-3 py-2 mono-num text-[11.5px] text-[var(--text-1)] break-all">
              {previewText}
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            variant="danger"
            size="sm"
            data-testid="comfy-confirm-ok-btn"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? "执行中..." : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
