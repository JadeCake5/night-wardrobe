import * as React from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SelectBackendRootResult, SidecarStatus } from "../../../electron/types";
import {
  buildApiUrl,
  cancelComfyJob,
  fetchComfyContainers,
  fetchComfyJobs,
  fetchComfyScripts,
  fetchHealth,
  fetchUpdateCheck,
  type ComfyContainerSummary,
  type ComfyJobSummary,
  type ComfyScriptSummary,
  type HealthResponse,
} from "../platform/api";
import { getPlatformBridge, type PlatformBridge } from "../platform/bridge";
import {
  findModuleByPath,
  getDomainById,
  type DomainConfig,
  type DomainId,
  type ModuleConfig,
} from "./navigation";

export type DockTabId = "jobs" | "live" | "sidecar";

export interface ShellTerminalLog {
  id: string;
  timestamp: string;
  level: "info" | "ok" | "warn" | "err";
  source: string;
  message: string;
}

export type ComfyStreamMode = "idle" | "job" | "app_logs";
export type ComfyStreamStatus =
  | "idle"
  | "connecting"
  | "streaming"
  | "done"
  | "error";

export interface ComfyStreamLine {
  seq: number;
  text: string;
}

export interface ComfyStreamState {
  mode: ComfyStreamMode;
  status: ComfyStreamStatus;
  title: string;
  job: ComfyJobSummary | null;
  scriptId: number | null;
  appName: string;
  lines: ComfyStreamLine[];
  errorMessage: string | null;
}

const INITIAL_COMFY_STREAM: ComfyStreamState = {
  mode: "idle",
  status: "idle",
  title: "实时日志终端",
  job: null,
  scriptId: null,
  appName: "",
  lines: [],
  errorMessage: null,
};

const MAX_STREAM_LINES = 4000;
const EMPTY_SCRIPTS: ComfyScriptSummary[] = [];
const EMPTY_JOBS: ComfyJobSummary[] = [];
const EMPTY_CONTAINERS: ComfyContainerSummary[] = [];

function isSameSidecarStatus(a: SidecarStatus, b: SidecarStatus): boolean {
  if (a === b) return true;
  if (
    a.state !== b.state ||
    a.apiBaseUrl !== b.apiBaseUrl ||
    a.port !== b.port ||
    a.pid !== b.pid ||
    a.pythonExe !== b.pythonExe ||
    a.backendRoot !== b.backendRoot ||
    a.errorMessage !== b.errorMessage ||
    a.startedAt !== b.startedAt ||
    a.logs.length !== b.logs.length
  ) {
    return false;
  }
  for (let i = 0; i < a.logs.length; i += 1) {
    const la = a.logs[i];
    const lb = b.logs[i];
    if (
      la.timestamp !== lb.timestamp ||
      la.stream !== lb.stream ||
      la.message !== lb.message
    ) {
      return false;
    }
  }
  return true;
}

function isSameContainerList(
  a: ComfyContainerSummary[],
  b: ComfyContainerSummary[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ca = a[i];
    const cb = b[i];
    if (
      ca.container_id !== cb.container_id ||
      ca.app_id !== cb.app_id ||
      ca.app_name !== cb.app_name ||
      ca.state !== cb.state ||
      ca.start_time !== cb.start_time
    ) {
      return false;
    }
  }
  return true;
}

export interface ShellContextValue {
  bridge: PlatformBridge;
  apiBaseUrl: string;
  sidecarStatus: SidecarStatus;
  refreshSidecarStatus: () => Promise<SidecarStatus>;
  restartSidecar: () => Promise<SidecarStatus>;
  selectBackendRoot: () => Promise<SelectBackendRootResult>;

  activeDomain: DomainId;
  activeDomainConfig: DomainConfig;
  activeModule: ModuleConfig;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  selectDomain: (domain: DomainId) => void;

  dockOpen: boolean;
  setDockOpen: (open: boolean) => void;
  toggleDock: () => void;
  dockHeight: number;
  setDockHeight: (height: number) => void;
  dockTab: DockTabId;
  setDockTab: (tab: DockTabId) => void;

  cmdOpen: boolean;
  setCmdOpen: (open: boolean) => void;

  health: HealthResponse | null;
  healthLoading: boolean;
  healthError: boolean;
  refetchHealth: () => void;

  comfyScripts: ComfyScriptSummary[];
  comfyJobs: ComfyJobSummary[];
  activeContainers: ComfyContainerSummary[];
  billingSummary: string;
  hasUpdateAvailable: boolean;
  remoteVersion: string | null;
  refreshComfyData: () => void;

  comfyStream: ComfyStreamState;
  subscribeJobStream: (
    job: ComfyJobSummary,
    options?: { openDock?: boolean },
  ) => void;
  subscribeAppLogs: (
    scriptId: number,
    appName: string,
    options?: { openDock?: boolean },
  ) => void;
  stopComfyStream: () => void;
  clearComfyStream: () => void;
  cancelStreamingJob: () => Promise<ComfyJobSummary | null>;

  customLogs: ShellTerminalLog[];
  appendTerminalLog: (
    level: ShellTerminalLog["level"],
    source: string,
    message: string,
  ) => void;
  clearCustomLogs: () => void;
}

const DEFAULT_DOCK_HEIGHT = 200;
const MIN_DOCK_HEIGHT = 136;
const MAX_DOCK_HEIGHT = 480;

const ShellContext = React.createContext<ShellContextValue | null>(null);

function clampDockHeight(val: number): number {
  return Math.max(MIN_DOCK_HEIGHT, Math.min(MAX_DOCK_HEIGHT, Math.round(val)));
}

function isContainerActive(c: ComfyContainerSummary): boolean {
  const st = (c.state || "").toLowerCase();
  if (!st) return true;
  return !["stopped", "terminated", "completed", "failed", "exited"].includes(st);
}

function formatNowShort(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export interface ShellProviderProps {
  bridge?: PlatformBridge;
  initialSidecarStatus?: SidecarStatus;
  initialApiBaseUrl?: string;
  children: React.ReactNode;
}

export function ShellProvider({
  bridge: injectedBridge,
  initialSidecarStatus,
  initialApiBaseUrl,
  children,
}: ShellProviderProps) {
  const bridge = React.useMemo(
    () => injectedBridge ?? getPlatformBridge(),
    [injectedBridge],
  );
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const activeModule = React.useMemo(
    () => findModuleByPath(location.pathname),
    [location.pathname],
  );

  const [activeDomain, setActiveDomain] = React.useState<DomainId>(
    activeModule.domain,
  );
  const [sidebarOpen, setSidebarOpen] = React.useState<boolean>(true);
  const [dockOpen, setDockOpen] = React.useState<boolean>(false);
  const [dockHeight, setDockHeightState] = React.useState<number>(DEFAULT_DOCK_HEIGHT);
  const [dockTab, setDockTab] = React.useState<DockTabId>("jobs");
  const [cmdOpen, setCmdOpen] = React.useState<boolean>(false);
  const [customLogs, setCustomLogs] = React.useState<ShellTerminalLog[]>([]);
  const [comfyStream, setComfyStream] = React.useState<ComfyStreamState>(
    INITIAL_COMFY_STREAM,
  );
  const streamSourceRef = React.useRef<EventSource | null>(null);
  const streamTokenRef = React.useRef<number>(0);
  const streamLastSeqRef = React.useRef<number>(0);
  const streamRouteActiveRef = React.useRef(false);
  streamRouteActiveRef.current = location.pathname === "/comfy-deploy";

  const [sidecarStatus, setSidecarStatus] = React.useState<SidecarStatus>(
    initialSidecarStatus ?? {
      state: bridge.isDesktop ? "starting" : "ready",
      apiBaseUrl: initialApiBaseUrl ?? "",
      port: null,
      pid: null,
      pythonExe: null,
      errorMessage: null,
      logs: [],
      startedAt: null,
    },
  );
  const [apiBaseUrl, setApiBaseUrl] = React.useState<string>(
    initialApiBaseUrl ?? "",
  );

  // 路由切换时同步当前主域
  React.useEffect(() => {
    setActiveDomain(activeModule.domain);
  }, [activeModule.domain]);

  const applySidecarStatus = React.useCallback(
    (status: SidecarStatus, allowClearWebBase = false) => {
      // 仅在状态字段或日志内容真正变化时更新，避免每 2 秒轮询触发全站重渲染
      setSidecarStatus((prev) => (isSameSidecarStatus(prev, status) ? prev : status));
      if (status.apiBaseUrl) {
        const nextBase = status.apiBaseUrl.replace(/\/+$/, "");
        setApiBaseUrl((prev) => (prev === nextBase ? prev : nextBase));
      } else if (allowClearWebBase && !bridge.isDesktop) {
        setApiBaseUrl((prev) => (prev === "" ? prev : ""));
      }
    },
    [bridge.isDesktop],
  );

  const refreshSidecarStatus = React.useCallback(async () => {
    const status = await bridge.getSidecarStatus();
    applySidecarStatus(status, true);
    return status;
  }, [applySidecarStatus, bridge]);

  const restartSidecar = React.useCallback(async () => {
    const status = await bridge.restartSidecar();
    applySidecarStatus(status);
    return status;
  }, [applySidecarStatus, bridge]);

  const selectBackendRoot = React.useCallback(async () => {
    const result = await bridge.selectBackendRoot();
    if (result?.status) {
      applySidecarStatus(result.status);
    }
    return result;
  }, [applySidecarStatus, bridge]);

  // 持续同步状态，覆盖启动前的 stopped 窗口和运行中后端意外退出。
  React.useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const status = await refreshSidecarStatus();
        if (!active) return;
        if (bridge.isDesktop) {
          timer = setTimeout(() => { void poll(); }, status.state === "starting" ? 300 : 2_000);
        }
      } catch {
        if (!active || !bridge.isDesktop) return;
        timer = setTimeout(() => {
          void poll();
        }, 2_000);
      }
    };

    void poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [bridge.isDesktop, refreshSidecarStatus]);

  const backendReadyForQueries =
    !bridge.isDesktop || sidecarStatus.state === "ready";

  // 后端健康探针
  const healthQuery = useQuery({
    queryKey: ["health", apiBaseUrl],
    queryFn: () => fetchHealth(apiBaseUrl),
    enabled: backendReadyForQueries,
    refetchInterval: 20_000,
    retry: 0,
  });

  // 已登记 ComfyApp 部署脚本（供云端域二级面板和 Ctrl+K 使用）
  const scriptsQuery = useQuery({
    queryKey: ["comfy-scripts", apiBaseUrl],
    queryFn: () => fetchComfyScripts(apiBaseUrl),
    enabled: backendReadyForQueries,
    staleTime: 30_000,
    retry: 0,
  });

  // 全局作业列表（供底部终端 Dock 使用）
  const jobsQuery = useQuery({
    queryKey: ["comfy-jobs", apiBaseUrl],
    queryFn: () => fetchComfyJobs(apiBaseUrl, 15),
    enabled: backendReadyForQueries && (dockOpen || activeDomain === "cloud"),
    refetchInterval: dockOpen && location.pathname === "/comfy-deploy" ? 8_000 : false,
    retry: 0,
  });

  // 云端活跃容器定期轻查询（非就绪或未配置 Modal 时静默）
  const containersQuery = useQuery({
    queryKey: ["comfy-containers", apiBaseUrl],
    queryFn: () => fetchComfyContainers(apiBaseUrl),
    enabled: backendReadyForQueries && Boolean(healthQuery.data?.ok),
    refetchInterval: 30_000,
    retry: 0,
  });

  // 轻查询检查更新（每次启动检查一次，静默失败）
  const updateQuery = useQuery({
    queryKey: ["update-check", apiBaseUrl],
    queryFn: () => fetchUpdateCheck(apiBaseUrl),
    enabled: backendReadyForQueries && Boolean(healthQuery.data?.ok),
    staleTime: 5 * 60_000,
    retry: 0,
  });

  // 保留上一次成功拿到的活跃容器状态：查询尚未成功、请求失败或 Sidecar 重启切换动态端口期间不归零
  const [knownActiveContainers, setKnownActiveContainers] = React.useState<
    ComfyContainerSummary[] | null
  >(null);

  React.useEffect(() => {
    if (
      containersQuery.status === "success" &&
      Array.isArray(containersQuery.data)
    ) {
      const nextActive = containersQuery.data.filter(isContainerActive);
      setKnownActiveContainers((prev) =>
        prev && isSameContainerList(prev, nextActive) ? prev : nextActive,
      );
    }
  }, [
    containersQuery.status,
    containersQuery.data,
    containersQuery.dataUpdatedAt,
  ]);

  const activeContainers = React.useMemo(
    () => knownActiveContainers ?? EMPTY_CONTAINERS,
    [knownActiveContainers],
  );

  const billingSummary = React.useMemo(() => {
    if (activeContainers.length === 0) return "";
    const appNames = Array.from(
      new Set(activeContainers.map((c) => c.app_name || c.app_id).filter(Boolean)),
    );
    return appNames.slice(0, 2).join(", ");
  }, [activeContainers]);

  // 仅在至少成功获取过一次容器查询结果后同步托盘计费状态，避免未知/重启失联期间误归零
  React.useEffect(() => {
    if (!bridge.capabilities.trayBillingSync) return;
    if (knownActiveContainers === null) return;
    void bridge.updateBillingStatus({
      activeContainers: knownActiveContainers.length,
      summary: billingSummary,
    });
  }, [bridge, knownActiveContainers, billingSummary]);

  // 全局 Ctrl+K / Cmd+K 快捷键监听
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCmdOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const selectDomain = React.useCallback(
    (domain: DomainId) => {
      if (domain === activeDomain) {
        setSidebarOpen((prev) => !prev);
        return;
      }
      setActiveDomain(domain);
      setSidebarOpen(true);
      const target = getDomainById(domain);
      if (activeModule.domain !== domain) {
        navigate(target.defaultRoute);
      }
    },
    [activeDomain, activeModule.domain, navigate],
  );

  const toggleSidebar = React.useCallback(() => {
    setSidebarOpen((prev) => !prev);
  }, []);

  const toggleDock = React.useCallback(() => {
    setDockOpen((prev) => !prev);
  }, []);

  const setDockHeight = React.useCallback((height: number) => {
    setDockHeightState(clampDockHeight(height));
  }, []);

  const appendTerminalLog = React.useCallback(
    (level: ShellTerminalLog["level"], source: string, message: string) => {
      setCustomLogs((prev) => [
        ...prev.slice(-199),
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: formatNowShort(),
          level,
          source,
          message,
        },
      ]);
    },
    [],
  );

  const clearCustomLogs = React.useCallback(() => {
    setCustomLogs([]);
  }, []);

  const refreshComfyData = React.useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["comfy-scripts"] });
    void queryClient.invalidateQueries({ queryKey: ["comfy-jobs"] });
    void queryClient.invalidateQueries({ queryKey: ["comfy-containers"] });
    void queryClient.invalidateQueries({ queryKey: ["comfy-apps"] });
    void queryClient.invalidateQueries({ queryKey: ["comfy-script-parsed"] });
  }, [queryClient]);

  const closeCurrentEventSource = React.useCallback(() => {
    streamTokenRef.current += 1;
    if (streamSourceRef.current) {
      streamSourceRef.current.close();
      streamSourceRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    streamRouteActiveRef.current = location.pathname === "/comfy-deploy";
    if (!streamRouteActiveRef.current) {
      closeCurrentEventSource();
      setComfyStream((prev) => prev.mode === "idle" ? prev : { ...prev, status: "done" });
    }
    return () => {
      streamRouteActiveRef.current = false;
      closeCurrentEventSource();
    };
  }, [location.pathname, closeCurrentEventSource]);

  const stopComfyStream = React.useCallback(() => {
    closeCurrentEventSource();
    setComfyStream((prev) =>
      prev.mode === "idle"
        ? prev
        : {
            ...prev,
            status: prev.status === "streaming" || prev.status === "connecting" ? "done" : prev.status,
          },
    );
  }, [closeCurrentEventSource]);

  const clearComfyStream = React.useCallback(() => {
    setComfyStream((prev) => ({
      ...prev,
      lines: [],
    }));
  }, []);

  const subscribeJobStream = React.useCallback(
    (job: ComfyJobSummary, options?: { openDock?: boolean }) => {
      // 异步作业请求可能在离页后才完成，不能重新打开已回收的订阅。
      if (!streamRouteActiveRef.current) return;
      closeCurrentEventSource();
      const token = streamTokenRef.current;
      streamLastSeqRef.current = 0;

      const label = job.action_label || job.action || "作业";
      setComfyStream({
        mode: "job",
        status: "connecting",
        title: `作业 #${job.id} · ${label}`,
        job,
        scriptId: job.script_id ?? null,
        appName: "",
        lines: [],
        errorMessage: null,
      });

      if (options?.openDock) {
        setDockOpen(true);
        setDockTab("live");
      }

      if (typeof EventSource === "undefined") {
        setComfyStream((prev) => ({
          ...prev,
          status: "error",
          errorMessage: "当前运行环境不支持 EventSource 实时日志流",
        }));
        return;
      }

      const url = buildApiUrl(
        apiBaseUrl,
        `/api/comfy-deploy/jobs/${job.id}/stream`,
      );
      const es = new EventSource(url);
      streamSourceRef.current = es;

      es.addEventListener("status", (event) => {
        if (streamTokenRef.current !== token) return;
        try {
          const payload = JSON.parse((event as MessageEvent<string>).data) as {
            job?: ComfyJobSummary;
          };
          if (payload.job) {
            setComfyStream((prev) => ({
              ...prev,
              status: payload.job?.is_terminal ? "done" : "streaming",
              job: payload.job ?? prev.job,
            }));
          } else {
            setComfyStream((prev) => ({ ...prev, status: "streaming" }));
          }
        } catch {
          setComfyStream((prev) => ({ ...prev, status: "streaming" }));
        }
      });

      es.addEventListener("log", (event) => {
        if (streamTokenRef.current !== token) return;
        try {
          const payload = JSON.parse((event as MessageEvent<string>).data) as {
            seq?: number;
            line?: string;
          };
          const seq =
            typeof payload.seq === "number"
              ? payload.seq
              : streamLastSeqRef.current + 1;
          if (seq <= streamLastSeqRef.current) return;
          streamLastSeqRef.current = seq;
          const text = String(payload.line ?? "");
          setComfyStream((prev) => {
            const nextLines =
              prev.lines.length >= MAX_STREAM_LINES
                ? [...prev.lines.slice(-(MAX_STREAM_LINES - 1)), { seq, text }]
                : [...prev.lines, { seq, text }];
            return {
              ...prev,
              status: prev.status === "connecting" ? "streaming" : prev.status,
              lines: nextLines,
            };
          });
        } catch {
          // 忽略格式异常帧
        }
      });

      es.addEventListener("done", (event) => {
        if (streamTokenRef.current !== token) return;
        let finalJob: ComfyJobSummary | null = null;
        try {
          const payload = JSON.parse((event as MessageEvent<string>).data) as {
            job?: ComfyJobSummary;
          };
          finalJob = payload.job ?? null;
        } catch {
          finalJob = null;
        }
        es.close();
        if (streamSourceRef.current === es) {
          streamSourceRef.current = null;
        }
        setComfyStream((prev) => ({
          ...prev,
          status: "done",
          job: finalJob ?? prev.job,
        }));
        refreshComfyData();
      });

      es.onerror = () => {
        if (streamTokenRef.current !== token) return;
        if (es.readyState === EventSource.CLOSED) {
          if (streamSourceRef.current === es) {
            streamSourceRef.current = null;
          }
          setComfyStream((prev) =>
            prev.status === "done"
              ? prev
              : {
                  ...prev,
                  status: "error",
                  errorMessage: "实时作业日志连接已断开",
                },
          );
        }
      };
    },
    [apiBaseUrl, closeCurrentEventSource, refreshComfyData],
  );

  const subscribeAppLogs = React.useCallback(
    (scriptId: number, appName: string, options?: { openDock?: boolean }) => {
      if (!streamRouteActiveRef.current) return;
      closeCurrentEventSource();
      const token = streamTokenRef.current;
      streamLastSeqRef.current = 0;

      setComfyStream({
        mode: "app_logs",
        status: "connecting",
        title: `实时应用日志 · ${appName || `脚本 #${scriptId}`}`,
        job: null,
        scriptId,
        appName,
        lines: [],
        errorMessage: null,
      });

      if (options?.openDock) {
        setDockOpen(true);
        setDockTab("live");
      }

      if (typeof EventSource === "undefined") {
        setComfyStream((prev) => ({
          ...prev,
          status: "error",
          errorMessage: "当前运行环境不支持 EventSource 实时日志流",
        }));
        return;
      }

      const url = buildApiUrl(
        apiBaseUrl,
        `/api/comfy-deploy/scripts/${scriptId}/app-logs/stream`,
      );
      const es = new EventSource(url);
      streamSourceRef.current = es;

      es.addEventListener("ready", (event) => {
        if (streamTokenRef.current !== token) return;
        let resolvedName = appName;
        try {
          const payload = JSON.parse((event as MessageEvent<string>).data) as {
            app_name?: string;
          };
          if (payload.app_name) resolvedName = payload.app_name;
        } catch {
          // 保持默认名称
        }
        setComfyStream((prev) => ({
          ...prev,
          status: "streaming",
          appName: resolvedName,
          title: `实时应用日志 · ${resolvedName || `脚本 #${scriptId}`}`,
        }));
      });

      es.addEventListener("log", (event) => {
        if (streamTokenRef.current !== token) return;
        try {
          const payload = JSON.parse((event as MessageEvent<string>).data) as {
            seq?: number;
            line?: string;
          };
          const seq =
            typeof payload.seq === "number"
              ? payload.seq
              : streamLastSeqRef.current + 1;
          if (seq <= streamLastSeqRef.current) return;
          streamLastSeqRef.current = seq;
          const text = String(payload.line ?? "");
          setComfyStream((prev) => {
            const nextLines =
              prev.lines.length >= MAX_STREAM_LINES
                ? [...prev.lines.slice(-(MAX_STREAM_LINES - 1)), { seq, text }]
                : [...prev.lines, { seq, text }];
            return {
              ...prev,
              status: "streaming",
              lines: nextLines,
            };
          });
        } catch {
          // 忽略异常帧
        }
      });

      es.addEventListener("end", () => {
        if (streamTokenRef.current !== token) return;
        es.close();
        if (streamSourceRef.current === es) {
          streamSourceRef.current = null;
        }
        setComfyStream((prev) => ({
          ...prev,
          status: "done",
        }));
      });

      es.onerror = () => {
        if (streamTokenRef.current !== token) return;
        es.close();
        if (streamSourceRef.current === es) {
          streamSourceRef.current = null;
        }
        setComfyStream((prev) =>
          prev.status === "done"
            ? prev
            : {
                ...prev,
                status: "error",
                errorMessage: "应用实时日志流已断开或云端应用未运行",
              },
        );
      };
    },
    [apiBaseUrl, closeCurrentEventSource],
  );

  const cancelStreamingJob = React.useCallback(async () => {
    const targetJob = comfyStream.job;
    if (!targetJob) return null;
    const res = await cancelComfyJob(targetJob.id, apiBaseUrl);
    setComfyStream((prev) => ({
      ...prev,
      job: res.job,
    }));
    refreshComfyData();
    return res.job;
  }, [apiBaseUrl, comfyStream.job, refreshComfyData]);

  const hasUpdateAvailable = updateQuery.data?.status === "behind";
  const remoteVersion = updateQuery.data?.remote_version ?? null;
  const activeDomainConfig = React.useMemo(
    () => getDomainById(activeDomain),
    [activeDomain],
  );
  const {
    data: healthData,
    isLoading: healthLoading,
    isError: healthError,
    refetch: refetchHealthQuery,
  } = healthQuery;
  const refetchHealth = React.useCallback(() => {
    void refetchHealthQuery();
  }, [refetchHealthQuery]);
  const comfyScripts = scriptsQuery.data ?? EMPTY_SCRIPTS;
  const comfyJobs = jobsQuery.data ?? EMPTY_JOBS;

  const value = React.useMemo<ShellContextValue>(
    () => ({
      bridge,
      apiBaseUrl,
      sidecarStatus,
      refreshSidecarStatus,
      restartSidecar,
      selectBackendRoot,
      activeDomain,
      activeDomainConfig,
      activeModule,
      sidebarOpen,
      setSidebarOpen,
      toggleSidebar,
      selectDomain,
      dockOpen,
      setDockOpen,
      toggleDock,
      dockHeight,
      setDockHeight,
      dockTab,
      setDockTab,
      cmdOpen,
      setCmdOpen,
      health: healthData ?? null,
      healthLoading,
      healthError,
      refetchHealth,
      comfyScripts,
      comfyJobs,
      activeContainers,
      billingSummary,
      hasUpdateAvailable,
      remoteVersion,
      refreshComfyData,
      comfyStream,
      subscribeJobStream,
      subscribeAppLogs,
      stopComfyStream,
      clearComfyStream,
      cancelStreamingJob,
      customLogs,
      appendTerminalLog,
      clearCustomLogs,
    }),
    [
      bridge,
      apiBaseUrl,
      sidecarStatus,
      refreshSidecarStatus,
      restartSidecar,
      selectBackendRoot,
      activeDomain,
      activeDomainConfig,
      activeModule,
      sidebarOpen,
      toggleSidebar,
      selectDomain,
      dockOpen,
      toggleDock,
      dockHeight,
      setDockHeight,
      dockTab,
      cmdOpen,
      healthData,
      healthLoading,
      healthError,
      refetchHealth,
      comfyScripts,
      comfyJobs,
      activeContainers,
      billingSummary,
      hasUpdateAvailable,
      remoteVersion,
      refreshComfyData,
      comfyStream,
      subscribeJobStream,
      subscribeAppLogs,
      stopComfyStream,
      clearComfyStream,
      cancelStreamingJob,
      customLogs,
      appendTerminalLog,
      clearCustomLogs,
    ],
  );

  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

export function useShell(): ShellContextValue {
  const ctx = React.useContext(ShellContext);
  if (!ctx) {
    throw new Error("useShell 必须在 ShellProvider 内使用");
  }
  return ctx;
}
