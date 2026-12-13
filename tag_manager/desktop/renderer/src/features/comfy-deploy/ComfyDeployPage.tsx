import * as React from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  Code2,
  Cpu,
  Download,
  FilePlus2,
  FolderSearch,
  HardDrive,
  Info,
  MoreHorizontal,
  Play,
  PlusCircle,
  RefreshCw,
  RotateCw,
  Square,
  Terminal,
} from "lucide-react";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Select,
  Spinner,
  StatusPill,
  cn,
  useToast,
} from "../../design-system";
import {
  ApiError,
  cancelComfyJob,
  extractApiErrorMessage,
} from "../../platform/api";
import { useShell } from "../../shell/ShellContext";
import {
  deleteComfyScript,
  fetchComfyApps,
  fetchComfyBilling,
  getGpuPricing,
  saveComfyConfig,
  type BillingCycle,
  fetchComfyBackupDiff,
  fetchComfyBackups,
  fetchComfyConfig,
  fetchComfyEnv,
  fetchComfyJobsScoped,
  fetchComfyProfiles,
  fetchComfyScriptParsed,
  fetchComfyScriptSource,
  fetchComfyVolumes,
  patchComfyScriptMeta,
  previewComfyVisualDiff,
  removeComfyVolumePath,
  rollbackComfyBackup,
  saveComfyScriptSource,
  saveComfyVisual,
  triggerComfyScriptJob,
  type ComfyBackupItem,
  type ComfyDeployConfig,
  type ComfyDiffPayload,
  type ComfyJobSummary,
  type ComfyScriptSummary,
  type ComfyVolumeFileItem,
  type VisualUpdateDraft,
} from "./api";
import { CockpitTab } from "./CockpitTab";
import { useContainerCosts } from "./billing";
import { DiffModal } from "./DiffModal";
import {
  CreateScriptDialog,
  DangerConfirmDialog,
  DiscoverScriptsDialog,
  RegisterScriptDialog,
  ScriptMetaDialog,
} from "./ScriptModals";
import { VisualConfigTab } from "./VisualConfigTab";
import { VolumeEnvTab } from "./VolumeEnvTab";

// 按需懒加载 CodeMirror 6 源码与备份子视图，减小主包首屏体积
const LazySourceBackupTab = React.lazy(() =>
  import("./SourceBackupTab").then((m) => ({ default: m.SourceBackupTab })),
);

type ComfySubtab = "cockpit" | "visual" | "source" | "volume";

interface ConfirmActionState {
  title: string;
  message: string;
  previewText?: string;
  confirmLabel: string;
  run: () => Promise<void>;
}

/**
 * 原生 ComfyApp 部署驾驶舱（/comfy-deploy）：
 * 融入方案 B 双轨 IDE 工作台，极简 48px 顶栏 + 4 清晰子视图 + 右侧 Drawer 模型编辑 + CodeMirror 6 + 底部 TerminalDock SSE 联动。
 */
export function ComfyDeployPage() {
  const {
    apiBaseUrl,
    comfyScripts,
    activeContainers,
    subscribeJobStream,
    refreshComfyData,
  } = useShell();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const [activeSubtab, setActiveSubtab] = React.useState<ComfySubtab>("cockpit");
  const [jobsScope, setJobsScope] = React.useState<"current" | "all">("current");
  const [forceDownloadChecked, setForceDownloadChecked] = React.useState(false);
  const [billingCycle, setBillingCycle] = React.useState<BillingCycle>("this month");

  // 弹窗状态
  const [discoverOpen, setDiscoverOpen] = React.useState(false);
  const [registerOpen, setRegisterOpen] = React.useState(false);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [metaOpen, setMetaOpen] = React.useState(false);
  const [confirmState, setConfirmState] = React.useState<ConfirmActionState | null>(
    null,
  );
  const [confirmBusy, setConfirmBusy] = React.useState(false);

  // Diff 弹窗状态
  const [diffModal, setDiffModal] = React.useState<{
    open: boolean;
    title: string;
    subtitle?: string;
    data: ComfyDiffPayload | null;
    confirmLabel?: string;
    confirmDanger?: boolean;
    onConfirm?: () => Promise<void>;
  }>({
    open: false,
    title: "",
    data: null,
  });
  const [diffConfirming, setDiffConfirming] = React.useState(false);

  // 409 冲突与源码语法错误状态
  const [visualConflict, setVisualConflict] = React.useState<string | null>(null);
  const [sourceConflict, setSourceConflict] = React.useState<string | null>(null);
  const [sourceSyntaxError, setSourceSyntaxError] = React.useState<string | null>(
    null,
  );
  const [localConfig, setLocalConfig] = React.useState<ComfyDeployConfig | null>(
    null,
  );

  // 双向同步 ?script=<id> 与左侧 ContextSidebar
  const scriptParamRaw = searchParams.get("script");
  const parsedParamId = scriptParamRaw ? Number(scriptParamRaw) : NaN;

  const selectedScript = React.useMemo<ComfyScriptSummary | null>(() => {
    if (comfyScripts.length === 0) return null;
    if (Number.isFinite(parsedParamId)) {
      const matched = comfyScripts.find((s) => s.id === parsedParamId);
      if (matched) return matched;
    }
    return comfyScripts[0];
  }, [comfyScripts, parsedParamId]);

  const selectedScriptId = selectedScript?.id ?? null;

  const handleSelectScript = React.useCallback(
    (scriptId: number) => {
      setVisualConflict(null);
      setSourceConflict(null);
      setSourceSyntaxError(null);
      setSearchParams({ script: String(scriptId) }, { replace: true });
    },
    [setSearchParams],
  );

  // 查询当前脚本 AST 解析结果
  const parsedQuery = useQuery({
    queryKey: ["comfy-script-parsed", apiBaseUrl, selectedScriptId],
    queryFn: () => fetchComfyScriptParsed(apiBaseUrl, selectedScriptId!),
    enabled: selectedScriptId != null,
    retry: 0,
  });

  // 查询当前脚本源码（切换到源码视图时加载）
  const sourceQuery = useQuery({
    queryKey: ["comfy-script-source", apiBaseUrl, selectedScriptId],
    queryFn: () => fetchComfyScriptSource(apiBaseUrl, selectedScriptId!),
    enabled: selectedScriptId != null && activeSubtab === "source",
    retry: 0,
  });

  // 查询当前脚本备份列表
  const backupsQuery = useQuery({
    queryKey: ["comfy-script-backups", apiBaseUrl, selectedScriptId],
    queryFn: () => fetchComfyBackups(apiBaseUrl, selectedScriptId!),
    enabled:
      selectedScriptId != null &&
      (activeSubtab === "source" || activeSubtab === "visual"),
    retry: 0,
  });

  // 作业历史（支持按当前脚本 / 全部切换，前缀与 refreshComfyData 的 ["comfy-jobs"] 对齐）
  const jobsQuery = useQuery({
    queryKey: [
      "comfy-jobs",
      "scoped",
      apiBaseUrl,
      jobsScope === "current" ? selectedScriptId : null,
    ],
    queryFn: () =>
      fetchComfyJobsScoped(
        apiBaseUrl,
        jobsScope === "current" ? selectedScriptId : null,
        40,
      ),
    // 当前脚本模式下等待脚本台账就绪再拉取，避免首次先拉全部作业再闪断重建行节点
    enabled: jobsScope === "all" || selectedScriptId != null,
    retry: 0,
  });

  // 云端 Modal 应用列表
  const appsQuery = useQuery({
    queryKey: ["comfy-apps", apiBaseUrl],
    queryFn: () => fetchComfyApps(apiBaseUrl),
    retry: 0,
  });

  // 本地 Modal 环境与配置
  const envQuery = useQuery({
    queryKey: ["comfy-env", apiBaseUrl],
    queryFn: () => fetchComfyEnv(apiBaseUrl),
    enabled: activeSubtab === "volume" || activeSubtab === "cockpit",
    staleTime: 60_000,
    retry: 0,
  });

  const configQuery = useQuery({
    queryKey: ["comfy-config", apiBaseUrl],
    queryFn: () => fetchComfyConfig(apiBaseUrl),
    enabled: activeSubtab === "volume" || activeSubtab === "cockpit",
    retry: 0,
  });

  const billingQuery = useQuery({
    queryKey: ["comfy-billing", apiBaseUrl, billingCycle],
    queryFn: () => fetchComfyBilling(apiBaseUrl, billingCycle),
    enabled: activeSubtab === "cockpit",
    staleTime: 60_000,
    retry: 0,
  });

  const handleSaveCreditLimit = async (limit: number) => {
    const config = await saveComfyConfig(apiBaseUrl, { monthly_credit_limit_usd: limit });
    setLocalConfig(config);
    queryClient.setQueryData(["comfy-config", apiBaseUrl], config);
    await queryClient.invalidateQueries({ queryKey: ["comfy-billing", apiBaseUrl] });
  };

  const volumesQuery = useQuery({
    queryKey: ["comfy-volumes", apiBaseUrl],
    queryFn: () => fetchComfyVolumes(apiBaseUrl),
    enabled: activeSubtab === "volume",
    retry: 0,
  });

  const profilesQuery = useQuery({
    queryKey: ["comfy-profiles", apiBaseUrl],
    queryFn: () => fetchComfyProfiles(apiBaseUrl),
    enabled: activeSubtab === "volume",
    retry: 0,
  });

  const handleJobStarted = React.useCallback(
    (job: ComfyJobSummary) => {
      // 处于驾驶舱子页签时已有页内实时终端，不强行撑开底部 TerminalDock 避免上下双终端刷屏
      subscribeJobStream(job, { openDock: activeSubtab !== "cockpit" });
      void jobsQuery.refetch();
      refreshComfyData();
    },
    [activeSubtab, jobsQuery, refreshComfyData, subscribeJobStream],
  );

  const handleTriggerAction = React.useCallback(
    async (
      action: "deploy" | "deploy_force" | "run_download" | "stop" | "warmup",
      extra?: { force_download?: boolean; url?: string },
    ) => {
      if (selectedScriptId == null) {
        showToast("请先选择或登记部署脚本", "warning");
        return;
      }
      try {
        const job = await triggerComfyScriptJob(apiBaseUrl, selectedScriptId, {
          action,
          force_download: extra?.force_download,
          url: extra?.url,
        });
        handleJobStarted(job);
        showToast(`已启动「${job.action_label || action}」作业 #${job.id}`, "info");
      } catch (err) {
        showToast(extractApiErrorMessage(err, "启动作业失败"), "error");
      }
    },
    [apiBaseUrl, handleJobStarted, selectedScriptId, showToast],
  );

  const handleRequestStopBilling = () => {
    if (!selectedScript) return;
    const targetApp =
      parsedQuery.data?.parsed.scalars.app_name ||
      selectedScript.app_name ||
      selectedScript.name;
    setConfirmState({
      title: "确认停止云端计费",
      message:
        "将执行 modal app stop 停止该 Modal 应用的全部运行容器并终止计费。正在执行的出图队列会被中断。",
      previewText: `modal app stop -y ${targetApp}`,
      confirmLabel: "确认停止计费",
      run: async () => {
        await handleTriggerAction("stop");
      },
    });
  };

  const handleSaveDeployUrl = async (url: string) => {
    if (!selectedScript) return;
    try {
      await patchComfyScriptMeta(apiBaseUrl, selectedScript.id, {
        last_deploy_url: url,
      });
      refreshComfyData();
      showToast("部署访问地址已保存", "success");
    } catch (err) {
      showToast(extractApiErrorMessage(err, "保存访问地址失败"), "error");
    }
  };

  const handleCancelJob = async (jobId: number) => {
    try {
      await cancelComfyJob(jobId, apiBaseUrl);
      showToast(`已发送取消作业 #${jobId} 信号`, "warning");
      void jobsQuery.refetch();
      refreshComfyData();
    } catch (err) {
      showToast(extractApiErrorMessage(err, "取消作业失败"), "error");
    }
  };

  const handleReloadAllForScript = React.useCallback(() => {
    setVisualConflict(null);
    setSourceConflict(null);
    setSourceSyntaxError(null);
    void parsedQuery.refetch();
    void sourceQuery.refetch();
    void backupsQuery.refetch();
    refreshComfyData();
  }, [backupsQuery, parsedQuery, refreshComfyData, sourceQuery]);

  const handleSaveVisual = React.useCallback(
    async (draft: VisualUpdateDraft) => {
      if (selectedScriptId == null || !parsedQuery.data) return;
      setVisualConflict(null);
      try {
        const res = await saveComfyVisual(
          apiBaseUrl,
          selectedScriptId,
          draft,
          parsedQuery.data.file_hash,
          parsedQuery.data.file_mtime,
        );
        showToast(res.message || "配置已保存并自动备份", "success");
        await queryClient.invalidateQueries({
          queryKey: ["comfy-script-parsed", apiBaseUrl, selectedScriptId],
        });
        await queryClient.invalidateQueries({
          queryKey: ["comfy-script-source", apiBaseUrl, selectedScriptId],
        });
        await queryClient.invalidateQueries({
          queryKey: ["comfy-script-backups", apiBaseUrl, selectedScriptId],
        });
        refreshComfyData();
      } catch (err) {
        const msg = extractApiErrorMessage(err, "保存配置失败");
        if (err instanceof ApiError && (err.status === 409 || err.code === "conflict")) {
          setVisualConflict(msg);
        }
        showToast(msg, "error");
      }
    },
    [apiBaseUrl, parsedQuery.data, queryClient, refreshComfyData, selectedScriptId, showToast],
  );

  const handlePreviewVisualDiff = async (draft: VisualUpdateDraft) => {
    if (selectedScriptId == null) return;
    try {
      const diffData = await previewComfyVisualDiff(
        apiBaseUrl,
        selectedScriptId,
        draft,
      );
      setDiffModal({
        open: true,
        title: `变更差异预览 · ${selectedScript?.name ?? ""}`,
        subtitle: "确认变更后将自动备份原脚本并原子写回磁盘",
        data: diffData,
        confirmLabel: diffData.has_changes ? "确认保存并自动备份" : undefined,
        onConfirm: diffData.has_changes
          ? async () => {
              await handleSaveVisual(draft);
              setDiffModal((prev) => ({ ...prev, open: false }));
            }
          : undefined,
      });
    } catch (err) {
      showToast(extractApiErrorMessage(err, "生成 Diff 预览失败"), "error");
    }
  };

  const handleSaveSource = async (nextSource: string) => {
    if (selectedScriptId == null || !sourceQuery.data) return;
    setSourceConflict(null);
    setSourceSyntaxError(null);
    try {
      const res = await saveComfyScriptSource(
        apiBaseUrl,
        selectedScriptId,
        nextSource,
        sourceQuery.data.file_hash,
        sourceQuery.data.file_mtime,
      );
      showToast(res.message || "源码已保存并自动备份", "success");
      await queryClient.invalidateQueries({
        queryKey: ["comfy-script-source", apiBaseUrl, selectedScriptId],
      });
      await queryClient.invalidateQueries({
        queryKey: ["comfy-script-parsed", apiBaseUrl, selectedScriptId],
      });
      await queryClient.invalidateQueries({
        queryKey: ["comfy-script-backups", apiBaseUrl, selectedScriptId],
      });
      refreshComfyData();
    } catch (err) {
      const msg = extractApiErrorMessage(err, "保存源码失败");
      if (err instanceof ApiError && (err.status === 409 || err.code === "conflict")) {
        setSourceConflict(msg);
      } else if (err instanceof ApiError && err.code === "syntax_error") {
        setSourceSyntaxError(msg);
      }
      showToast(msg, "error");
    }
  };

  const executeRollback = React.useCallback(
    async (backupId: string) => {
      if (selectedScriptId == null) return;
      try {
        const res = await rollbackComfyBackup(
          apiBaseUrl,
          selectedScriptId,
          backupId,
          sourceQuery.data?.file_hash || parsedQuery.data?.file_hash || "",
          sourceQuery.data?.file_mtime ?? parsedQuery.data?.file_mtime,
        );
        showToast(res.message || `已回滚至备份 ${backupId}`, "success");
        handleReloadAllForScript();
      } catch (err) {
        const msg = extractApiErrorMessage(err, "回滚备份失败");
        if (err instanceof ApiError && err.status === 409) {
          setSourceConflict(msg);
        }
        showToast(msg, "error");
      }
    },
    [
      apiBaseUrl,
      handleReloadAllForScript,
      parsedQuery.data?.file_hash,
      parsedQuery.data?.file_mtime,
      selectedScriptId,
      showToast,
      sourceQuery.data?.file_hash,
      sourceQuery.data?.file_mtime,
    ],
  );

  const handleDiffBackup = async (backupId: string) => {
    if (selectedScriptId == null) return;
    try {
      const diffData = await fetchComfyBackupDiff(
        apiBaseUrl,
        selectedScriptId,
        backupId,
      );
      setDiffModal({
        open: true,
        title: `备份差异对比 · ${backupId}`,
        subtitle: "左/减号为当前磁盘版本，右/加号为目标历史备份内容",
        data: diffData,
        confirmLabel: "回滚到此备份",
        confirmDanger: true,
        onConfirm: async () => {
          await executeRollback(backupId);
          setDiffModal((prev) => ({ ...prev, open: false }));
        },
      });
    } catch (err) {
      showToast(extractApiErrorMessage(err, "加载备份对比失败"), "error");
    }
  };

  const handleRequestRollback = (backup: ComfyBackupItem) => {
    setConfirmState({
      title: "确认回滚历史备份",
      message:
        "回滚前系统会自动将当前脚本另存为一份新备份，确保可随时撤销。",
      previewText: `目标备份：${backup.backup_id}（${backup.created_at}）`,
      confirmLabel: "确认回滚",
      run: async () => {
        await executeRollback(backup.backup_id);
      },
    });
  };

  const handleRequestRemoveScript = (script: ComfyScriptSummary) => {
    setConfirmState({
      title: "确认从台账移除脚本",
      message: "仅移除本地台账登记记录，绝不会删除磁盘上的原始 .py 脚本文件。",
      previewText: `${script.name}（${script.file_path}）`,
      confirmLabel: "确认移除",
      run: async () => {
        try {
          const res = await deleteComfyScript(apiBaseUrl, script.id);
          showToast(res.message || "已从台账移除该脚本", "success");
          setSearchParams({}, { replace: true });
          refreshComfyData();
        } catch (err) {
          showToast(extractApiErrorMessage(err, "移除脚本失败"), "error");
        }
      },
    });
  };

  const handleRequestDeleteVolumePath = (
    volumeName: string,
    file: ComfyVolumeFileItem,
  ) => {
    const isDir = file.type === "dir";
    setConfirmState({
      title: isDir ? "确认递归删除 Volume 目录" : "确认删除 Volume 文件",
      message: isDir
        ? "此操作会递归删除云端 Volume 中的整个目录及内部文件，不可恢复。"
        : "此操作会从云端 Modal Volume 永久删除该文件，不可恢复。",
      previewText: `modal volume rm ${isDir ? "-r " : ""}${volumeName} ${file.path}`,
      confirmLabel: "确认删除",
      run: async () => {
        try {
          const job = await removeComfyVolumePath(apiBaseUrl, volumeName, {
            remote_path: file.path,
            recursive: isDir,
            script_id: selectedScriptId,
          });
          handleJobStarted(job);
          showToast(`已创建 Volume 删除作业 #${job.id}`, "warning");
        } catch (err) {
          showToast(extractApiErrorMessage(err, "删除 Volume 文件失败"), "error");
        }
      },
    });
  };

  const parsed = parsedQuery.data?.parsed ?? null;
  const currentAppName = (
    parsed?.scalars.app_name ||
    selectedScript?.app_name ||
    ""
  ).trim();
  const displayAppName = currentAppName || "未识别 App";
  const displayGpu = parsed?.scalars.gpu_type || selectedScript?.gpu_type || "—";
  const displayPricing = getGpuPricing(displayGpu);
  const containerCosts = useContainerCosts(activeContainers, comfyScripts, selectedScript, parsed?.scalars.gpu_type, appsQuery.data ?? []);
  const displayArch =
    displayGpu !== "—" && parsed?.gpu_arch_map?.[displayGpu]
      ? parsed.gpu_arch_map[displayGpu]
      : displayPricing?.architecture || "";
  const isScriptBusy = Boolean(
    selectedScript?.is_busy || selectedScript?.active_job_id,
  );
  const { currentScriptContainers, otherScriptContainers } = React.useMemo(() => {
    if (!currentAppName) {
      return {
        currentScriptContainers: [] as typeof activeContainers,
        otherScriptContainers: activeContainers,
      };
    }
    const current: typeof activeContainers = [];
    const others: typeof activeContainers = [];
    for (const container of activeContainers) {
      if ((container.app_name || "").trim() === currentAppName) {
        current.push(container);
      } else {
        others.push(container);
      }
    }
    return {
      currentScriptContainers: current,
      otherScriptContainers: others,
    };
  }, [activeContainers, currentAppName]);
  const otherBillingAppsLabel = React.useMemo(
    () =>
      Array.from(
        new Set(
          otherScriptContainers
            .map((c) => c.app_name || c.app_id)
            .filter(Boolean),
        ),
      ).join("、"),
    [otherScriptContainers],
  );
  const modelsCount = parsed?.total_models ?? 0;
  const backupsCount =
    backupsQuery.data?.length ?? parsedQuery.data?.backups_count ?? 0;

  return (
    <div
      data-testid="comfy-deploy-page"
      className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-l0)]"
    >
      {/* 1. 极简 48px 顶栏 */}
      <header className="h-[48px] shrink-0 px-4 bg-[var(--bg-l1)] border-b border-[var(--border)] flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <Select
            aria-label="选择部署脚本"
            data-testid="comfy-script-select"
            value={selectedScriptId != null ? String(selectedScriptId) : ""}
            onChange={(e) => {
              const id = Number(e.target.value);
              if (Number.isFinite(id)) handleSelectScript(id);
            }}
            className="w-[210px] mono-num font-medium h-[30px]"
          >
            {comfyScripts.length === 0 ? (
              <option value="">暂无已登记脚本</option>
            ) : (
              comfyScripts.map((sc) => (
                <option key={sc.id} value={String(sc.id)}>
                  {sc.name}
                  {sc.gpu_type ? ` (${sc.gpu_type})` : ""}
                </option>
              ))
            )}
          </Select>

          {selectedScript && (
            <div className="hidden md:flex items-center gap-1.5 min-w-0">
              <Badge tone="neutral" className="mono-num truncate max-w-[180px]">
                {displayAppName}
              </Badge>
              <Badge tone="sky" className="mono-num shrink-0">
                <Cpu className="w-3 h-3" />
                {displayGpu}
                {displayArch ? ` · ${displayArch}` : ""}
                {displayPricing ? ` · ${displayPricing.memory_gb}GB · ~$${(displayPricing.usd_per_second * 3600).toFixed(2)}/h` : ""}
              </Badge>
              <StatusPill
                data-testid="comfy-current-script-status"
                dotTone={
                  isScriptBusy
                    ? "sky"
                    : currentScriptContainers.length > 0
                      ? "amber"
                      : "muted"
                }
                tone={
                  isScriptBusy
                    ? "sky"
                    : currentScriptContainers.length > 0
                      ? "amber"
                      : "neutral"
                }
                pulse={isScriptBusy || currentScriptContainers.length > 0}
              >
                {isScriptBusy
                  ? `执行中 #${selectedScript.active_job_id ?? ""}`
                  : currentScriptContainers.length > 0
                    ? `${currentScriptContainers.length} 容器活跃`
                    : "空闲"}
              </StatusPill>
              {otherScriptContainers.length > 0 && (
                <StatusPill
                  data-testid="comfy-other-billing-pill"
                  dotTone="amber"
                  tone="amber"
                  pulse
                  title={
                    otherBillingAppsLabel
                      ? `其他仍在计费的云端应用：${otherBillingAppsLabel}`
                      : "存在其他脚本的云端容器仍在计费"
                  }
                >
                  其他脚本 {otherScriptContainers.length} 容器计费中
                </StatusPill>
              )}
            </div>
          )}
        </div>

        {/* 右侧：唯一主色部署按钮 + 附加菜单 / 唯一红色停止计费 / 更多操作 */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="inline-flex items-center">
            <Button
              variant="primary"
              size="md"
              data-testid="comfy-deploy-primary-btn"
              title="常规部署：复用云端镜像缓存快速发布应用，日常改参数或启动直接点此按钮"
              disabled={!selectedScript || isScriptBusy}
              onClick={() => void handleTriggerAction("deploy")}
              className="rounded-r-none border-r border-[#0E0C17]/20"
            >
              <Play className="w-3.5 h-3.5" />
              部署
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="primary"
                  size="md"
                  disabled={!selectedScript}
                  aria-label="更多部署方式"
                  data-testid="comfy-deploy-split-menu"
                  className="px-1.5 rounded-l-none"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-[320px]">
                <DropdownMenuLabel>扩展部署与预下载</DropdownMenuLabel>
                <DropdownMenuItem
                  disabled={isScriptBusy}
                  onSelect={() => void handleTriggerAction("deploy_force")}
                  className="items-start py-2"
                >
                  <RotateCw className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--amber)]" />
                  <span className="min-w-0 space-y-1">
                    <span className="block font-medium">强制重建（MODAL_FORCE_BUILD=1）</span>
                    <span className="block text-[11px] leading-relaxed text-[var(--text-3)]">
                      跳过云端镜像缓存并重新安装全部环境，适合更新插件或环境损坏时使用，耗时更长。
                    </span>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={isScriptBusy || parsed?.has_run_download === false}
                  className="items-start py-2"
                  onSelect={() =>
                    void handleTriggerAction("run_download", {
                      force_download: forceDownloadChecked,
                    })
                  }
                >
                  <Download className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--sky)]" />
                  <span className="min-w-0 space-y-1">
                    <span className="block font-medium">
                      预下载模型
                      {forceDownloadChecked ? "（强制重下）" : ""}
                    </span>
                    <span className="block text-[11px] leading-relaxed text-[var(--text-3)]">
                      {parsed?.has_run_download === false
                        ? "当前脚本未定义 run_download 函数，暂不可用。"
                        : "只把脚本登记的模型提前下载到云端缓存目录，不启动完整服务；已存在文件默认跳过。"}
                    </span>
                  </span>
                </DropdownMenuItem>
                {parsed?.run_download_supports_force !== false && (
                  <label
                    htmlFor="comfy-force-dl-toggle"
                    className="px-2.5 py-2 flex items-start gap-2 rounded-[6px] cursor-pointer select-none text-[12px] text-[var(--text-2)] hover:bg-[var(--accent-soft)]"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      id="comfy-force-dl-toggle"
                      type="checkbox"
                      aria-labelledby="comfy-force-dl-title"
                      aria-describedby="comfy-force-dl-description"
                      checked={forceDownloadChecked}
                      onChange={(e) => setForceDownloadChecked(e.target.checked)}
                      className="mt-0.5 shrink-0 accent-[var(--accent)]"
                    />
                    <span className="min-w-0 space-y-1">
                      <span id="comfy-force-dl-title" className="block font-medium">
                        强制重下已有模型（--force-download）
                      </span>
                      <span id="comfy-force-dl-description" className="block text-[11px] leading-relaxed text-[var(--text-3)]">
                        勾选后再点上方预下载模型，会覆盖重下云端同名文件；仅模型损坏或换版本时开启。
                      </span>
                    </span>
                  </label>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <Button
            variant="danger"
            size="md"
            data-testid="comfy-stop-billing-btn"
            disabled={!selectedScript}
            onClick={handleRequestStopBilling}
          >
            <Square className="w-3 h-3" />
            停止计费
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="default"
                size="icon"
                aria-label="更多脚本操作"
                data-testid="comfy-more-actions-btn"
                title="更多操作"
              >
                <MoreHorizontal className="w-4 h-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[200px]">
              <DropdownMenuLabel>脚本台账管理</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => setDiscoverOpen(true)}>
                <FolderSearch className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>发现上级脚本</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setRegisterOpen(true)}>
                <PlusCircle className="w-3.5 h-3.5 text-[var(--sky)]" />
                <span>登记已有脚本</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setCreateOpen(true)}>
                <FilePlus2 className="w-3.5 h-3.5 text-[var(--green)]" />
                <span>从模板新建</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={!selectedScript}
                onSelect={() => setMetaOpen(true)}
              >
                <Info className="w-3.5 h-3.5 text-[var(--text-2)]" />
                <span>脚本台账信息 / 移除</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  refreshComfyData();
                  void appsQuery.refetch();
                  void envQuery.refetch();
                  void parsedQuery.refetch();
                }}
              >
                <RefreshCw className="w-3.5 h-3.5 text-[var(--text-2)]" />
                <span>刷新全部状态</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {/* 空台账快捷引导条 */}
      {comfyScripts.length === 0 && (
        <div className="mx-4 mt-3 rounded-[10px] bg-[var(--bg-l2)] border border-[var(--accent-border)] px-4 py-3 flex items-center justify-between flex-wrap gap-3">
          <div>
            <div className="text-[12.5px] font-semibold text-[var(--text-1)]">
              尚未登记任何 ComfyApp 部署脚本
            </div>
            <p className="text-[11.5px] text-[var(--text-3)] m-0 mt-0.5">
              可一键扫描上级目录发现部署脚本、登记本机已有 .py 文件，或基于脱敏公开模板快速新建。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="subtle"
              size="sm"
              onClick={() => setDiscoverOpen(true)}
            >
              发现上级脚本
            </Button>
            <Button
              variant="default"
              size="sm"
              onClick={() => setRegisterOpen(true)}
            >
              登记已有脚本
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => setCreateOpen(true)}
            >
              从模板新建
            </Button>
          </div>
        </div>
      )}

      {/* 2. 四清晰子视图 Tabs */}
      <nav
        role="tablist"
        aria-label="ComfyApp 部署子视图"
        className="h-[36px] shrink-0 px-4 bg-[var(--bg-l0)] border-b border-[var(--border)] flex items-center justify-between gap-2"
      >
        <div className="flex items-center gap-1 h-full">
          {(
            [
              { id: "cockpit", label: "运行驾驶舱", icon: Terminal },
              {
                id: "visual",
                label: "切卡与模型",
                icon: Cpu,
                count: modelsCount,
              },
              {
                id: "source",
                label: "源码与备份",
                icon: Code2,
                count: backupsCount,
              },
              { id: "volume", label: "Volume 与环境", icon: HardDrive },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeSubtab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`comfy-subtab-${tab.id}`}
                onClick={() => setActiveSubtab(tab.id)}
                className={cn(
                  "h-full px-3 text-[12px] inline-flex items-center gap-1.5 relative transition-colors cursor-pointer whitespace-nowrap",
                  active
                    ? "text-[var(--text-1)] font-medium"
                    : "text-[var(--text-2)] hover:text-[var(--text-1)]",
                )}
              >
                <Icon
                  className={cn(
                    "w-3.5 h-3.5",
                    active ? "text-[var(--accent)]" : "text-[var(--text-3)]",
                  )}
                />
                <span>{tab.label}</span>
                {"count" in tab && tab.count > 0 && (
                  <span className="mono-num text-[10px] px-1.5 py-0 rounded-[4px] bg-[var(--bg-l2)] border border-[var(--border)] text-[var(--text-2)]">
                    {tab.count}
                  </span>
                )}
                {active && (
                  <span className="absolute left-2 right-2 bottom-0 h-[2px] rounded-t-[2px] bg-[var(--accent)]" />
                )}
              </button>
            );
          })}
        </div>

        {envQuery.data && (
          <span className="hidden lg:inline-flex items-center gap-1.5 text-[11px] text-[var(--text-3)] mono-num">
            <span>
              Modal {envQuery.data.modal_version || (envQuery.data.available ? "就绪" : "未就绪")}
            </span>
            {envQuery.data.current_profile && (
              <>
                <span>·</span>
                <span className="text-[var(--text-2)]">
                  Profile: {envQuery.data.current_profile}
                </span>
              </>
            )}
          </span>
        )}
      </nav>

      {/* 3. 子视图内容区 */}
      {activeSubtab === "cockpit" && (
        <CockpitTab
          script={selectedScript}
          parsed={parsed}
          apps={appsQuery.data ?? []}
          containers={activeContainers}
          costs={containerCosts}
          billingProps={{
            billing: billingQuery.data ?? null,
            cycle: billingCycle,
            loading: billingQuery.isFetching,
            error: billingQuery.isError ? extractApiErrorMessage(billingQuery.error, "无法获取 Modal 账单") : null,
            onCycleChange: setBillingCycle,
            onRefresh: () => { void billingQuery.refetch(); },
            onSaveLimit: handleSaveCreditLimit,
            creditLimit: localConfig?.monthly_credit_limit_usd ?? configQuery.data?.monthly_credit_limit_usd ?? billingQuery.data?.monthly_credit_limit_usd ?? 30,
            costs: containerCosts,
          }}
          cloudLoading={appsQuery.isFetching}
          cloudError={
            appsQuery.isError
              ? extractApiErrorMessage(appsQuery.error, "无法获取云端应用状态")
              : null
          }
          jobs={jobsQuery.data ?? []}
          jobsScope={jobsScope}
          onChangeJobsScope={setJobsScope}
          jobsLoading={jobsQuery.isFetching}
          onRefreshCloud={() => {
            void appsQuery.refetch();
            refreshComfyData();
          }}
          onRefreshJobs={() => void jobsQuery.refetch()}
          onSaveDeployUrl={handleSaveDeployUrl}
          onTriggerWarmup={(url) => handleTriggerAction("warmup", { url })}
          onCancelJob={handleCancelJob}
        />
      )}

      {activeSubtab === "visual" && (
        <VisualConfigTab
          parsedResp={parsedQuery.data ?? null}
          loading={parsedQuery.isLoading}
          conflictMessage={visualConflict}
          onReloadScript={handleReloadAllForScript}
          onPreviewDiff={handlePreviewVisualDiff}
          onSaveVisual={handleSaveVisual}
        />
      )}

      {activeSubtab === "source" && (
        <React.Suspense
          fallback={
            <div className="flex-1 flex items-center justify-center">
              <Spinner size="sm" label="正在加载 CodeMirror 6 Python 编辑器..." />
            </div>
          }
        >
          <LazySourceBackupTab
            sourceResp={sourceQuery.data ?? null}
            backups={backupsQuery.data ?? []}
            loading={sourceQuery.isLoading}
            conflictMessage={sourceConflict}
            syntaxErrorMessage={sourceSyntaxError}
            onReloadSource={handleReloadAllForScript}
            onRefreshBackups={() => void backupsQuery.refetch()}
            onSaveSource={handleSaveSource}
            onDiffBackup={handleDiffBackup}
            onRequestRollback={handleRequestRollback}
          />
        </React.Suspense>
      )}

      {activeSubtab === "volume" && (
        <VolumeEnvTab
          key={selectedScriptId ?? "volume"}
          scriptId={selectedScriptId}
          defaultVolumeName={
            parsed?.scalars.volume_name || selectedScript?.volume_name || ""
          }
          envInfo={envQuery.data ?? null}
          config={localConfig ?? configQuery.data ?? null}
          volumes={volumesQuery.data ?? []}
          profiles={
            profilesQuery.data?.profiles ?? envQuery.data?.profiles ?? []
          }
          currentProfile={
            profilesQuery.data?.current_profile ??
            envQuery.data?.current_profile ??
            ""
          }
          onRefreshVolumes={() => void volumesQuery.refetch()}
          onRefreshEnv={() => {
            void envQuery.refetch();
            refreshComfyData();
          }}
          onRefreshProfiles={() => void profilesQuery.refetch()}
          onConfigSaved={(cfg) => setLocalConfig(cfg)}
          onJobCreated={handleJobStarted}
          onRequestDeleteVolumePath={handleRequestDeleteVolumePath}
        />
      )}

      {/* 各类台账、Diff 与确认弹窗 */}
      <DiscoverScriptsDialog
        open={discoverOpen}
        onOpenChange={setDiscoverOpen}
        onRegistered={(script) => {
          refreshComfyData();
          handleSelectScript(script.id);
        }}
      />
      <RegisterScriptDialog
        open={registerOpen}
        onOpenChange={setRegisterOpen}
        onRegistered={(script) => {
          refreshComfyData();
          handleSelectScript(script.id);
        }}
      />
      <CreateScriptDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(script) => {
          refreshComfyData();
          handleSelectScript(script.id);
        }}
      />
      <ScriptMetaDialog
        open={metaOpen}
        onOpenChange={setMetaOpen}
        script={selectedScript}
        onUpdated={() => refreshComfyData()}
        onRequestRemove={handleRequestRemoveScript}
      />
      <DiffModal
        open={diffModal.open}
        onOpenChange={(open) => setDiffModal((prev) => ({ ...prev, open }))}
        title={diffModal.title}
        subtitle={diffModal.subtitle}
        diffData={diffModal.data}
        confirmLabel={diffModal.confirmLabel}
        confirmDanger={diffModal.confirmDanger}
        confirming={diffConfirming}
        onConfirm={
          diffModal.onConfirm
            ? () => {
                setDiffConfirming(true);
                void diffModal
                  .onConfirm!()
                  .finally(() => setDiffConfirming(false));
              }
            : undefined
        }
      />
      <DangerConfirmDialog
        open={Boolean(confirmState)}
        onOpenChange={(open) => {
          if (!open) setConfirmState(null);
        }}
        title={confirmState?.title || ""}
        message={confirmState?.message || ""}
        previewText={confirmState?.previewText}
        confirmLabel={confirmState?.confirmLabel}
        busy={confirmBusy}
        onConfirm={() => {
          if (!confirmState) return;
          setConfirmBusy(true);
          void confirmState
            .run()
            .finally(() => {
              setConfirmBusy(false);
              setConfirmState(null);
            });
        }}
      />
    </div>
  );
}
