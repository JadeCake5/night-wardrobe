import * as React from "react";
import {
  ArrowUp,
  Check,
  File,
  Folder,
  FolderOpen,
  HardDrive,
  RefreshCw,
  Save,
  Settings2,
  Trash2,
  Upload,
  UserCheck,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Select,
  Spinner,
  StatusPill,
  cn,
  useToast,
} from "../../design-system";
import { extractApiErrorMessage } from "../../platform/api";
import { useShell } from "../../shell/ShellContext";
import {
  activateComfyProfile,
  fetchComfyVolumeFiles,
  putComfyVolumeLocalPath,
  saveComfyConfig,
  uploadComfyVolumeFileWithProgress,
  type ComfyDeployConfig,
  type ComfyEnvInfo,
  type ComfyJobSummary,
  type ComfyProfileItem,
  type ComfyVolumeFileItem,
  type ComfyVolumeSummary,
} from "./api";

export interface VolumeEnvTabProps {
  scriptId: number | null;
  defaultVolumeName: string;
  envInfo: ComfyEnvInfo | null;
  config: ComfyDeployConfig | null;
  volumes: ComfyVolumeSummary[];
  profiles: ComfyProfileItem[];
  currentProfile: string;
  onRefreshVolumes: () => void;
  onRefreshEnv: () => void;
  onRefreshProfiles: () => void;
  onConfigSaved: (cfg: ComfyDeployConfig) => void;
  onJobCreated: (job: ComfyJobSummary) => void;
  onRequestDeleteVolumePath: (
    volumeName: string,
    file: ComfyVolumeFileItem,
  ) => void;
}

function parentRemotePath(current: string): string {
  const parts = current.split("/").filter(Boolean);
  if (parts.length <= 1) return "/";
  return "/" + parts.slice(0, -1).join("/");
}

export function VolumeEnvTab({
  scriptId,
  defaultVolumeName,
  envInfo,
  config,
  volumes,
  profiles,
  currentProfile,
  onRefreshVolumes,
  onRefreshEnv,
  onRefreshProfiles,
  onConfigSaved,
  onJobCreated,
  onRequestDeleteVolumePath,
}: VolumeEnvTabProps) {
  const { bridge, apiBaseUrl } = useShell();
  const { showToast } = useToast();

  // Volume 浏览状态
  const [selectedVolume, setSelectedVolume] = React.useState(defaultVolumeName);
  const [customVolume, setCustomVolume] = React.useState("");
  const [remotePath, setRemotePath] = React.useState("/");
  const [files, setFiles] = React.useState<ComfyVolumeFileItem[]>([]);
  const [browsing, setBrowsing] = React.useState(false);
  const [browseError, setBrowseError] = React.useState<string | null>(null);
  const browseControllerRef = React.useRef<AbortController | null>(null);

  // volume put（本机路径直传）
  const [localPath, setLocalPath] = React.useState("");
  const [putRemotePath, setPutRemotePath] = React.useState("/");
  const [putForce, setPutForce] = React.useState(true);
  const [putting, setPutting] = React.useState(false);

  // 浏览器上传（带真实进度）
  const [uploadFile, setUploadFile] = React.useState<File | null>(null);
  const [uploadRemotePath, setUploadRemotePath] = React.useState("/");
  const [uploadForce, setUploadForce] = React.useState(true);
  const [uploadProgress, setUploadProgress] = React.useState<number | null>(null);
  const uploadControllerRef = React.useRef<AbortController | null>(null);
  const progressTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => () => {
    uploadControllerRef.current?.abort();
    if (progressTimerRef.current) clearTimeout(progressTimerRef.current);
  }, []);

  // 环境配置表单
  const [cfgModalBin, setCfgModalBin] = React.useState("");
  const [cfgProxy, setCfgProxy] = React.useState("");
  const [cfgTimeout, setCfgTimeout] = React.useState("60");
  const [cfgRetries, setCfgRetries] = React.useState("6");
  const [cfgBackups, setCfgBackups] = React.useState("30");
  const [savingCfg, setSavingCfg] = React.useState(false);
  const [activatingProfile, setActivatingProfile] = React.useState<string | null>(
    null,
  );

  React.useEffect(() => {
    if (defaultVolumeName && !selectedVolume) {
      setSelectedVolume(defaultVolumeName);
    }
  }, [defaultVolumeName, selectedVolume]);

  React.useEffect(() => {
    if (!selectedVolume && volumes.length > 0) {
      setSelectedVolume(volumes[0].name);
    }
  }, [volumes, selectedVolume]);

  React.useEffect(() => {
    const source = config ?? envInfo?.config;
    if (!source) return;
    setCfgModalBin(source.modal_bin || "");
    setCfgProxy(source.proxy || "");
    setCfgTimeout(String(source.warmup_timeout_sec ?? 60));
    setCfgRetries(String(source.warmup_retries ?? 6));
    setCfgBackups(String(source.max_backups_per_script ?? 30));
  }, [config, envInfo?.config]);

  const activeVolume = (customVolume.trim() || selectedVolume || defaultVolumeName).trim();

  React.useEffect(() => {
    setFiles([]);
    setRemotePath("/");
    setBrowseError(null);
    setBrowsing(false);
    return () => browseControllerRef.current?.abort();
  }, [activeVolume]);

  const handleBrowse = React.useCallback(
    async (targetVol = activeVolume, targetPath = remotePath) => {
      if (!targetVol) {
        showToast("请先选择或输入 Modal Volume 名称", "warning");
        return;
      }
      setBrowsing(true);
      setBrowseError(null);
      browseControllerRef.current?.abort();
      const controller = new AbortController();
      browseControllerRef.current = controller;
      try {
        const list = await fetchComfyVolumeFiles(
          apiBaseUrl,
          targetVol,
          targetPath || "/",
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setRemotePath(targetPath || "/");
        setFiles(list);
      } catch (err) {
        if (controller.signal.aborted) return;
        const msg = extractApiErrorMessage(err, "加载 Volume 目录失败");
        setBrowseError(msg);
        showToast(msg, "error");
      } finally {
        if (!controller.signal.aborted) setBrowsing(false);
      }
    },
    [activeVolume, apiBaseUrl, remotePath, showToast],
  );

  const breadcrumbs = React.useMemo(() => {
    const parts = (remotePath || "/").split("/").filter(Boolean);
    const result = [{ label: "/", path: "/" }];
    parts.forEach((part, idx) => {
      result.push({
        label: part,
        path: "/" + parts.slice(0, idx + 1).join("/"),
      });
    });
    return result;
  }, [remotePath]);

  const handlePickLocalFile = async () => {
    const picked = await bridge.pickFile({
      title: "选择上传到 Volume 的本地文件",
      multiSelections: false,
    });
    if (picked[0]) {
      setLocalPath(picked[0]);
    }
  };

  const handlePickLocalDir = async () => {
    const picked = await bridge.pickDirectory({
      title: "选择上传到 Volume 的本地目录",
    });
    if (picked) {
      setLocalPath(picked);
    }
  };

  const handleVolumePut = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeVolume) {
      showToast("请先指定目标 Volume 名称", "warning");
      return;
    }
    if (!localPath.trim()) {
      showToast("请填写或选择本机文件/目录路径", "warning");
      return;
    }
    setPutting(true);
    try {
      const job = await putComfyVolumeLocalPath(apiBaseUrl, activeVolume, {
        local_path: localPath.trim(),
        remote_path: putRemotePath.trim() || "/",
        force: putForce,
        script_id: scriptId,
      });
      onJobCreated(job);
      showToast(`已创建 volume put 上传作业 #${job.id}`, "success");
    } catch (err) {
      showToast(extractApiErrorMessage(err, "创建 volume put 作业失败"), "error");
    } finally {
      setPutting(false);
    }
  };

  const handleWebUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeVolume) {
      showToast("请先指定目标 Volume 名称", "warning");
      return;
    }
    if (!uploadFile) {
      showToast("请先选择待上传文件", "warning");
      return;
    }
    setUploadProgress(0);
    uploadControllerRef.current?.abort();
    if (progressTimerRef.current) clearTimeout(progressTimerRef.current);
    const controller = new AbortController();
    uploadControllerRef.current = controller;
    try {
      const job = await uploadComfyVolumeFileWithProgress(apiBaseUrl, activeVolume, {
        file: uploadFile,
        remotePath: uploadRemotePath.trim() || "/",
        force: uploadForce,
        scriptId,
        onProgress: (pct) => setUploadProgress(pct),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      onJobCreated(job);
      setUploadFile(null);
      showToast(`文件已送达中转并创建上传作业 #${job.id}`, "success");
    } catch (err) {
      if (controller.signal.aborted) return;
      showToast(extractApiErrorMessage(err, "浏览器上传失败"), "error");
    } finally {
      if (!controller.signal.aborted) {
        progressTimerRef.current = setTimeout(() => setUploadProgress(null), 1200);
      }
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCfg(true);
    try {
      const saved = await saveComfyConfig(apiBaseUrl, {
        modal_bin: cfgModalBin.trim(),
        proxy: cfgProxy.trim(),
        warmup_timeout_sec: Number(cfgTimeout),
        warmup_retries: Number(cfgRetries),
        max_backups_per_script: Number(cfgBackups),
      });
      onConfigSaved(saved);
      showToast("本地代理与 Modal CLI 配置已保存", "success");
    } catch (err) {
      showToast(extractApiErrorMessage(err, "保存配置失败"), "error");
    } finally {
      setSavingCfg(false);
    }
  };

  const handleActivateProfile = async (profileName: string) => {
    setActivatingProfile(profileName);
    try {
      const res = await activateComfyProfile(apiBaseUrl, profileName);
      browseControllerRef.current?.abort();
      setFiles([]);
      setRemotePath("/");
      setBrowsing(false);
      showToast(res.message || `已切换至 Profile：${profileName}`, "success");
      onRefreshProfiles();
      onRefreshEnv();
      onRefreshVolumes();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "切换 Profile 失败"), "error");
    } finally {
      setActivatingProfile(null);
    }
  };

  return (
    <div
      data-testid="comfy-volume-tab"
      className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 flex flex-col gap-3.5"
    >
      {/* 1. Volume 文件管理器 */}
      <Card>
        <CardHeader>
          <CardTitle>
            <HardDrive className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>Modal Volume 模型缓存文件管理器</span>
          </CardTitle>
          <Button variant="ghost" size="xs" onClick={onRefreshVolumes}>
            <RefreshCw className="w-3 h-3" />
            刷新 Volume 列表
          </Button>
        </CardHeader>

        <CardContent className="flex flex-col gap-3">
          {/* Volume 切换与路径控制 */}
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="选择 Modal Volume"
              value={selectedVolume}
              onChange={(e) => {
                setSelectedVolume(e.target.value);
                setCustomVolume("");
              }}
              className="w-[210px] mono-num"
            >
              {volumes.length === 0 && defaultVolumeName && (
                <option value={defaultVolumeName}>{defaultVolumeName}</option>
              )}
              {volumes.length === 0 && !defaultVolumeName && (
                <option value="">暂无已加载 Volume</option>
              )}
              {volumes.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name}
                </option>
              ))}
            </Select>

            <Input
              value={customVolume}
              onChange={(e) => setCustomVolume(e.target.value)}
              placeholder="或手动输入 Volume 名"
              className="w-[180px] mono-num"
            />

            <Input
              value={remotePath}
              onChange={(e) => setRemotePath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleBrowse(activeVolume, remotePath);
                }
              }}
              placeholder="远端路径（如 /models）"
              className="flex-1 min-w-[180px] mono-num"
            />

            <Button
              variant="default"
              size="sm"
              disabled={remotePath === "/" || browsing}
              onClick={() => void handleBrowse(activeVolume, parentRemotePath(remotePath))}
            >
              <ArrowUp className="w-3.5 h-3.5" />
              上一级
            </Button>
            <Button
              variant="subtle"
              size="sm"
              data-testid="volume-browse-btn"
              disabled={!activeVolume || browsing}
              onClick={() => void handleBrowse(activeVolume, remotePath)}
            >
              {browsing ? "加载中..." : "加载目录"}
            </Button>
          </div>

          {/* 路径面包屑 */}
          <div className="flex items-center gap-1 flex-wrap text-[11.5px] px-2.5 py-1.5 rounded-[6px] bg-[var(--bg-l1)] border border-[var(--border-subtle)]">
            <span className="text-[var(--text-3)] mr-1">当前路径：</span>
            {breadcrumbs.map((crumb, idx) => (
              <React.Fragment key={crumb.path}>
                {idx > 0 && <span className="text-[var(--text-3)]">/</span>}
                <button
                  type="button"
                  onClick={() => void handleBrowse(activeVolume, crumb.path)}
                  className={cn(
                    "px-1.5 py-0.5 rounded-[4px] mono-num cursor-pointer transition-colors",
                    idx === breadcrumbs.length - 1
                      ? "bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                      : "text-[var(--text-2)] hover:text-[var(--text-1)] hover:bg-[rgba(226,222,245,0.05)]",
                  )}
                >
                  {crumb.label}
                </button>
              </React.Fragment>
            ))}
          </div>

          {browseError && (
            <div className="text-[11.5px] text-[var(--red)] bg-[var(--red-soft)] border border-[var(--red-border)] rounded-[6px] px-3 py-2">
              {browseError}
            </div>
          )}

          {/* 文件表 */}
          <div className="overflow-x-auto rounded-[8px] border border-[var(--border)] bg-[var(--bg-l1)]">
            <table className="w-full text-left border-collapse text-[11.5px]">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--text-3)] text-[11px] bg-[var(--bg-l2)]/60">
                  <th className="py-2 px-2.5 font-medium">名称</th>
                  <th className="py-2 px-2.5 font-medium w-20">类型</th>
                  <th className="py-2 px-2.5 font-medium w-24">大小</th>
                  <th className="py-2 px-2.5 font-medium w-40">修改时间</th>
                  <th className="py-2 px-2.5 font-medium w-20 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {browsing ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center">
                      <Spinner size="sm" label="正在列出远端目录..." />
                    </td>
                  </tr>
                ) : files.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-[var(--text-3)]">
                      选择 Volume 并点击「加载目录」浏览云端文件
                    </td>
                  </tr>
                ) : (
                  files.map((item) => (
                    <tr
                      key={item.path}
                      className="border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[rgba(226,222,245,0.03)]"
                    >
                      <td className="py-2 px-2.5">
                        {item.type === "dir" ? (
                          <button
                            type="button"
                            onClick={() => void handleBrowse(activeVolume, item.path)}
                            className="inline-flex items-center gap-2 text-[var(--accent)] hover:underline mono-num cursor-pointer"
                          >
                            <Folder className="w-3.5 h-3.5 shrink-0" />
                            <span>{item.filename}</span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-2 text-[var(--text-1)] mono-num">
                            <File className="w-3.5 h-3.5 text-[var(--text-3)] shrink-0" />
                            <span>{item.filename}</span>
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-2.5 text-[var(--text-2)]">
                        {item.type === "dir" ? "目录" : "文件"}
                      </td>
                      <td className="py-2 px-2.5 mono-num text-[var(--text-2)]">
                        {item.size || "—"}
                      </td>
                      <td className="py-2 px-2.5 mono-num text-[var(--text-3)]">
                        {item.modified_at || "—"}
                      </td>
                      <td className="py-2 px-2.5 text-right">
                        <Button
                          variant="ghost"
                          size="xs"
                          className="text-[var(--red)] hover:text-[var(--red)]"
                          onClick={() =>
                            onRequestDeleteVolumePath(activeVolume, item)
                          }
                        >
                          <Trash2 className="w-3 h-3" />
                          删除
                        </Button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* 双模式上传：本机路径直传 + 浏览器上传 */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
            <form
              onSubmit={(e) => void handleVolumePut(e)}
              className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border)] p-3 flex flex-col gap-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-[var(--text-1)]">
                  本机路径直传（volume put · 推荐大文件）
                </span>
                {bridge.capabilities.nativeFileDialogs && (
                  <div className="flex items-center gap-1">
                    <Button
                      variant="default"
                      size="xs"
                      data-testid="volume-pick-file-btn"
                      onClick={() => void handlePickLocalFile()}
                    >
                      选文件
                    </Button>
                    <Button
                      variant="default"
                      size="xs"
                      data-testid="volume-pick-dir-btn"
                      onClick={() => void handlePickLocalDir()}
                    >
                      <FolderOpen className="w-3 h-3" />
                      选目录
                    </Button>
                  </div>
                )}
              </div>

              <Input
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                placeholder="输入本机文件或目录绝对路径（例如 D:\models\example.safetensors）"
                className="mono-num text-[11.5px]"
              />
              <Input
                value={putRemotePath}
                onChange={(e) => setPutRemotePath(e.target.value)}
                placeholder="远端目标路径（默认 /）"
                className="mono-num text-[11.5px]"
              />
              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-2)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={putForce}
                    onChange={(e) => setPutForce(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>覆盖已有（--force）</span>
                </label>
                <Button
                  type="submit"
                  variant="default"
                  size="xs"
                  disabled={putting || !activeVolume}
                >
                  <Upload className="w-3 h-3" />
                  {putting ? "提交中..." : "执行 volume put"}
                </Button>
              </div>
            </form>

            <form
              onSubmit={(e) => void handleWebUpload(e)}
              className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border)] p-3 flex flex-col gap-2.5"
            >
              <div className="text-[12px] font-semibold text-[var(--text-1)]">
                浏览器文件上传（实时进度条 · 适合中小文件）
              </div>
              <input
                type="file"
                aria-label="选择浏览器上传文件"
                onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                className="text-[11.5px] text-[var(--text-2)] file:mr-2 file:py-1 file:px-2.5 file:rounded-[5px] file:border file:border-[var(--border)] file:bg-[var(--bg-l2)] file:text-[var(--text-1)] file:text-[11px] file:cursor-pointer"
              />
              <Input
                value={uploadRemotePath}
                onChange={(e) => setUploadRemotePath(e.target.value)}
                placeholder="远端目标路径（默认 /）"
                className="mono-num text-[11.5px]"
              />

              {uploadProgress !== null && (
                <div className="flex items-center gap-2">
                  <div className="flex-1 h-1.5 rounded-full bg-[var(--bg-l0)] border border-[var(--border-subtle)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--accent)] transition-all duration-150"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                  <span className="mono-num text-[11px] text-[var(--accent)] w-9 text-right">
                    {uploadProgress}%
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-2)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={uploadForce}
                    onChange={(e) => setUploadForce(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>覆盖已有（--force）</span>
                </label>
                <Button
                  type="submit"
                  variant="subtle"
                  size="xs"
                  disabled={!uploadFile || !activeVolume || uploadProgress !== null}
                >
                  <Upload className="w-3 h-3" />
                  上传到 Volume
                </Button>
              </div>
            </form>
          </div>
        </CardContent>
      </Card>

      {/* 2. 本地代理 / Modal CLI / 预热参数配置 + Profile 切换 */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] gap-3.5">
        <Card>
          <form onSubmit={(e) => void handleSaveConfig(e)}>
            <CardHeader>
              <CardTitle>
                <Settings2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>本地代理、Modal CLI 与预热参数</span>
              </CardTitle>
              <div className="flex items-center gap-1.5">
                <Button variant="ghost" size="xs" onClick={onRefreshEnv}>
                  <RefreshCw className="w-3 h-3" />
                  重检环境
                </Button>
                <Button
                  type="submit"
                  variant="default"
                  size="xs"
                  disabled={savingCfg}
                >
                  <Save className="w-3 h-3" />
                  {savingCfg ? "保存中..." : "保存配置"}
                </Button>
              </div>
            </CardHeader>

            <CardContent className="flex flex-col gap-3">
              {envInfo && (
                <div className="rounded-[8px] bg-[var(--bg-l1)] border border-[var(--border-subtle)] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                  <StatusPill
                    dotTone={envInfo.available ? "green" : "amber"}
                    tone={envInfo.available ? "green" : "amber"}
                  >
                    {envInfo.message ||
                      (envInfo.available ? "Modal CLI 就绪" : "Modal CLI 未就绪")}
                  </StatusPill>
                  {envInfo.modal_bin_resolved && (
                    <span
                      className="mono-num text-[10.5px] text-[var(--text-3)] truncate max-w-[300px]"
                      title={envInfo.modal_bin_resolved}
                    >
                      {envInfo.modal_bin_resolved}
                    </span>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-[var(--text-2)]">
                    Modal CLI 路径（留空自动探测）
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Input
                      value={cfgModalBin}
                      onChange={(e) => setCfgModalBin(e.target.value)}
                      placeholder="留空按 PATH / python -m modal 探测"
                      className="mono-num flex-1"
                    />
                    {bridge.capabilities.nativeFileDialogs && (
                      <Button
                        variant="default"
                        size="sm"
                        onClick={async () => {
                          const picked = await bridge.pickFile({
                            title: "选择 Modal CLI 可执行文件",
                            multiSelections: false,
                          });
                          if (picked[0]) setCfgModalBin(picked[0]);
                        }}
                      >
                        浏览
                      </Button>
                    )}
                  </div>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-[var(--text-2)]">
                    HTTP / HTTPS 代理（留空直连）
                  </span>
                  <Input
                    value={cfgProxy}
                    onChange={(e) => setCfgProxy(e.target.value)}
                    placeholder="例如 http://127.0.0.1:10809"
                    className="mono-num"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-[var(--text-2)]">
                    预热单次超时（秒，5–300）
                  </span>
                  <Input
                    type="number"
                    min={5}
                    max={300}
                    value={cfgTimeout}
                    onChange={(e) => setCfgTimeout(e.target.value)}
                    className="mono-num"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-[var(--text-2)]">
                    预热最大重试次数（1–30）
                  </span>
                  <Input
                    type="number"
                    min={1}
                    max={30}
                    value={cfgRetries}
                    onChange={(e) => setCfgRetries(e.target.value)}
                    className="mono-num"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-[var(--text-2)]">
                    单脚本最大备份数（1–200）
                  </span>
                  <Input
                    type="number"
                    min={1}
                    max={200}
                    value={cfgBackups}
                    onChange={(e) => setCfgBackups(e.target.value)}
                    className="mono-num"
                  />
                </label>
              </div>
            </CardContent>
          </form>
        </Card>

        {/* Modal Profile 一键切换 */}
        <Card>
          <CardHeader>
            <CardTitle>
              <UserCheck className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>Modal Profile 切换</span>
            </CardTitle>
            <Button variant="ghost" size="xs" onClick={onRefreshProfiles}>
              <RefreshCw className="w-3 h-3" />
              刷新
            </Button>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {profiles.length === 0 ? (
              <div className="py-6 text-center text-[11.5px] text-[var(--text-3)]">
                暂无已检测到的 Modal Profile（请先确认本机已登录 modal setup）
              </div>
            ) : (
              profiles.map((p) => {
                const isActive = p.active || p.name === currentProfile;
                return (
                  <div
                    key={p.name}
                    className={cn(
                      "rounded-[8px] border px-3 py-2 flex items-center justify-between gap-2",
                      isActive
                        ? "bg-[var(--accent-soft)] border-[var(--accent-border)]"
                        : "bg-[var(--bg-l1)] border-[var(--border)]",
                    )}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="mono-num text-[12px] font-semibold text-[var(--text-1)] truncate">
                          {p.name}
                        </span>
                        {isActive && (
                          <Badge tone="green" className="py-0 text-[10px]">
                            当前激活
                          </Badge>
                        )}
                      </div>
                      {p.workspace && (
                        <div className="text-[11px] text-[var(--text-3)] mono-num truncate">
                          Workspace: {p.workspace}
                        </div>
                      )}
                    </div>
                    <Button
                      variant={isActive ? "ghost" : "default"}
                      size="xs"
                      disabled={isActive || activatingProfile !== null}
                      onClick={() => void handleActivateProfile(p.name)}
                    >
                      {isActive ? (
                        <>
                          <Check className="w-3 h-3 text-[var(--green)]" />
                          已激活
                        </>
                      ) : activatingProfile === p.name ? (
                        "切换中..."
                      ) : (
                        "切换"
                      )}
                    </Button>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
