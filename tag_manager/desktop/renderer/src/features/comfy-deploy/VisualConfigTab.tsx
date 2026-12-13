import * as React from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Cpu,
  FileDiff,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Drawer,
  EmptyState,
  Input,
  Select,
  StatusPill,
  cn,
  useToast,
} from "../../design-system";
import {
  MODEL_CATEGORY_PRESETS,
  classifyModelPathClient,
  getGpuPricing,
  type ComfyParsedResponse,
  type ParsedModelItem,
  type VisualUpdateDraft,
} from "./api";

export interface VisualConfigTabProps {
  parsedResp: ComfyParsedResponse | null;
  loading: boolean;
  conflictMessage: string | null;
  onReloadScript: () => void;
  onPreviewDiff: (draft: VisualUpdateDraft) => Promise<void>;
  onSaveVisual: (draft: VisualUpdateDraft) => Promise<void>;
}

interface EditableModelGroup {
  name: string;
  label: string;
  editable: boolean;
  items: ParsedModelItem[];
}

interface ModelDrawerState {
  mode: "create" | "edit";
  groupName: string;
  index: number;
  filename: string;
  path: string;
  url: string;
  urlIsNone: boolean;
}

const SCALAR_FIELD_DEFS: Array<{
  key: string;
  label: string;
  type: "text" | "number";
  mono?: boolean;
  placeholder?: string;
}> = [
  { key: "app_name", label: "Modal App 名称", type: "text", mono: true },
  { key: "volume_name", label: "主缓存 Volume 名", type: "text", mono: true },
  { key: "comfyui_port", label: "ComfyUI 端口", type: "number", mono: true },
  { key: "timeout_seconds", label: "容器超时（秒）", type: "number", mono: true },
  {
    key: "scaledown_window_seconds",
    label: "保活缩容窗口（秒）",
    type: "number",
    mono: true,
  },
  { key: "sage_version", label: "SageAttention 版本", type: "text", mono: true },
  { key: "comfyui_commit", label: "ComfyUI Commit", type: "text", mono: true },
  { key: "kjnodes_commit", label: "KJNodes Commit", type: "text", mono: true },
  { key: "krea2edit_commit", label: "Krea2Edit Commit", type: "text", mono: true },
  {
    key: "encrypt_video_node_url",
    label: "视频节点仓库地址",
    type: "text",
    mono: true,
  },
];

function serializeDraftForCompare(
  scalars: Record<string, string>,
  customNodes: string[],
  modelGroups: EditableModelGroup[],
): string {
  return JSON.stringify({
    scalars,
    customNodes,
    modelGroups: modelGroups.map((g) => ({
      name: g.name,
      items: g.items.map((it) => ({
        url: it.url,
        url_is_none: Boolean(it.url_is_none),
        filename: it.filename,
        path: it.path,
      })),
    })),
  });
}

export function VisualConfigTab({
  parsedResp,
  loading,
  conflictMessage,
  onReloadScript,
  onPreviewDiff,
  onSaveVisual,
}: VisualConfigTabProps) {
  const { showToast } = useToast();
  const parsed = parsedResp?.parsed ?? null;

  const [scalars, setScalars] = React.useState<Record<string, string>>({});
  const [customNodes, setCustomNodes] = React.useState<string[]>([]);
  const [modelGroups, setModelGroups] = React.useState<EditableModelGroup[]>([]);
  const [baselineSnapshot, setBaselineSnapshot] = React.useState("");

  const [newNodeInput, setNewNodeInput] = React.useState("");
  const [nodeSearch, setNodeSearch] = React.useState("");
  const [activeGroupFilter, setActiveGroupFilter] = React.useState<string>("all");
  const [activeCategoryFilter, setActiveCategoryFilter] =
    React.useState<string>("all");
  const [modelSearch, setModelSearch] = React.useState("");
  const [drawer, setDrawer] = React.useState<ModelDrawerState | null>(null);
  const [busyAction, setBusyAction] = React.useState<"diff" | "save" | null>(null);

  const hydrateFromParsed = React.useCallback((resp: ComfyParsedResponse | null) => {
    if (!resp) {
      setScalars({});
      setCustomNodes([]);
      setModelGroups([]);
      setBaselineSnapshot("");
      return;
    }
    const p = resp.parsed;
    const nextScalars: Record<string, string> = {};
    for (const [key, meta] of Object.entries(p.scalar_fields || {})) {
      if (meta.present) {
        nextScalars[key] = meta.value != null ? String(meta.value) : "";
      }
    }
    if (!("gpu_type" in nextScalars) && p.scalars.gpu_type) {
      nextScalars.gpu_type = p.scalars.gpu_type;
    }
    const nextNodes = [...(p.custom_nodes || [])];
    const nextGroups: EditableModelGroup[] = (p.model_groups || []).map((g) => ({
      name: g.name,
      label: g.label,
      editable: g.editable,
      items: g.items.map((it) => ({ ...it })),
    }));
    setScalars(nextScalars);
    setCustomNodes(nextNodes);
    setModelGroups(nextGroups);
    setBaselineSnapshot(
      serializeDraftForCompare(nextScalars, nextNodes, nextGroups),
    );
    setDrawer(null);
  }, []);

  React.useEffect(() => {
    hydrateFromParsed(parsedResp);
  }, [parsedResp, hydrateFromParsed]);

  const isDirty = React.useMemo(() => {
    if (!parsedResp || !baselineSnapshot) return false;
    return (
      serializeDraftForCompare(scalars, customNodes, modelGroups) !==
      baselineSnapshot
    );
  }, [parsedResp, baselineSnapshot, scalars, customNodes, modelGroups]);

  const buildUpdateDraft = React.useCallback((): VisualUpdateDraft => {
    const outScalars: Record<string, string | number | null> = {};
    if (parsed) {
      for (const [key, val] of Object.entries(scalars)) {
        const meta = parsed.scalar_fields[key];
        if (!meta?.present) continue;
        if (
          key === "comfyui_port" ||
          key === "timeout_seconds" ||
          key === "scaledown_window_seconds"
        ) {
          const num = Number(val);
          outScalars[key] = Number.isFinite(num) ? Math.trunc(num) : val;
        } else {
          outScalars[key] = val.trim();
        }
      }
    }
    const draft: VisualUpdateDraft = { scalars: outScalars };
    if (parsed?.has_custom_nodes && parsed.custom_nodes_editable) {
      draft.custom_nodes = customNodes;
    }
    const editableGroups = modelGroups.filter((g) => g.editable);
    if (editableGroups.length > 0) {
      draft.model_groups = editableGroups.map((g) => ({
        name: g.name,
        items: g.items.map((it) => ({
          url: it.url,
          url_is_none: Boolean(it.url_is_none),
          filename: it.filename,
          path: it.path,
        })),
      }));
    }
    return draft;
  }, [customNodes, modelGroups, parsed, scalars]);

  const selectedGpu = scalars.gpu_type || parsed?.scalars.gpu_type || "";
  const selectedArch = selectedGpu
    ? parsed?.gpu_arch_map?.[selectedGpu] || "自动适配"
    : "—";

  const filteredNodes = React.useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    return customNodes
      .map((node, index) => ({ node, index }))
      .filter(({ node }) => !q || node.toLowerCase().includes(q));
  }, [customNodes, nodeSearch]);

  const flattenedModels = React.useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    const list: Array<{
      groupName: string;
      groupLabel: string;
      groupEditable: boolean;
      index: number;
      item: ParsedModelItem;
    }> = [];
    for (const group of modelGroups) {
      if (activeGroupFilter !== "all" && group.name !== activeGroupFilter) {
        continue;
      }
      group.items.forEach((item, index) => {
        if (
          activeCategoryFilter !== "all" &&
          item.category !== activeCategoryFilter
        ) {
          return;
        }
        if (
          q &&
          !`${item.filename} ${item.path} ${item.url} ${item.category_label}`
            .toLowerCase()
            .includes(q)
        ) {
          return;
        }
        list.push({
          groupName: group.name,
          groupLabel: group.label,
          groupEditable: group.editable,
          index,
          item,
        });
      });
    }
    return list;
  }, [modelGroups, activeGroupFilter, activeCategoryFilter, modelSearch]);

  const categoryCounts = React.useMemo(() => {
    const counts: Record<string, number> = {};
    for (const group of modelGroups) {
      if (activeGroupFilter !== "all" && group.name !== activeGroupFilter) {
        continue;
      }
      for (const item of group.items) {
        counts[item.category] = (counts[item.category] || 0) + 1;
      }
    }
    return counts;
  }, [modelGroups, activeGroupFilter]);

  const totalModelsCount = React.useMemo(
    () => modelGroups.reduce((acc, g) => acc + g.items.length, 0),
    [modelGroups],
  );

  const handleAddNode = () => {
    const val = newNodeInput.trim();
    if (!val) return;
    if (customNodes.includes(val)) {
      showToast("该自定义节点已在列表中", "warning");
      return;
    }
    setCustomNodes((prev) => [...prev, val]);
    setNewNodeInput("");
  };

  const handleMoveNode = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= customNodes.length) return;
    setCustomNodes((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  };

  const openCreateModelDrawer = () => {
    const editableGroup =
      modelGroups.find(
        (g) => g.editable && (activeGroupFilter === "all" || g.name === activeGroupFilter),
      ) || modelGroups.find((g) => g.editable);
    if (!editableGroup) {
      showToast("当前脚本没有可编辑的模型清单分组，请使用源码视图编辑", "warning");
      return;
    }
    setDrawer({
      mode: "create",
      groupName: editableGroup.name,
      index: -1,
      filename: "",
      path: "models/checkpoints/",
      url: "",
      urlIsNone: false,
    });
  };

  const openEditModelDrawer = (
    groupName: string,
    index: number,
    item: ParsedModelItem,
  ) => {
    setDrawer({
      mode: "edit",
      groupName,
      index,
      filename: item.filename,
      path: item.path,
      url: item.url,
      urlIsNone: Boolean(item.url_is_none),
    });
  };

  const handleSaveModelDrawer = () => {
    if (!drawer) return;
    const filename = drawer.filename.trim();
    const path = drawer.path.trim();
    const url = drawer.url.trim();
    if (!filename) {
      showToast("请填写模型文件名（filename）", "warning");
      return;
    }
    if (!path) {
      showToast("请填写 ComfyUI 目标路径（path）", "warning");
      return;
    }
    const { category, category_label } = classifyModelPathClient(path);
    const nextItem: ParsedModelItem = {
      filename,
      path,
      url: drawer.urlIsNone && !url ? "" : url,
      url_is_none: drawer.urlIsNone && !url,
      category,
      category_label,
    };
    setModelGroups((prev) =>
      prev.map((g) => {
        if (g.name !== drawer.groupName) return g;
        const items = [...g.items];
        if (drawer.mode === "create") {
          items.push(nextItem);
        } else if (drawer.index >= 0 && drawer.index < items.length) {
          items[drawer.index] = nextItem;
        }
        return { ...g, items };
      }),
    );
    setDrawer(null);
    showToast(
      drawer.mode === "create"
        ? `已添加模型条目 ${filename}（记得保存修改）`
        : `已更新模型条目 ${filename}（记得保存修改）`,
      "success",
    );
  };

  const handleDeleteModelFromDrawer = () => {
    if (!drawer || drawer.mode !== "edit") return;
    setModelGroups((prev) =>
      prev.map((g) => {
        if (g.name !== drawer.groupName) return g;
        return { ...g, items: g.items.filter((_, idx) => idx !== drawer.index) };
      }),
    );
    setDrawer(null);
    showToast("已移除该模型条目（保存后写入脚本）", "info");
  };

  const handlePreview = async () => {
    setBusyAction("diff");
    try {
      await onPreviewDiff(buildUpdateDraft());
    } finally {
      setBusyAction(null);
    }
  };

  const handleSave = async () => {
    setBusyAction("save");
    try {
      await onSaveVisual(buildUpdateDraft());
    } finally {
      setBusyAction(null);
    }
  };

  if (loading && !parsed) {
    return (
      <div className="flex-1 flex items-center justify-center text-[var(--text-2)] text-[12px]">
        正在解析部署脚本 AST 配置...
      </div>
    );
  }

  if (!parsed) {
    return (
      <div className="p-6">
        <EmptyState
          icon={<Cpu className="w-4 h-4" />}
          title="暂未加载可可视化编辑的部署脚本"
          description="请先在顶栏选择或登记一个 Python Modal 部署脚本。"
        />
      </div>
    );
  }

  const presentScalars = SCALAR_FIELD_DEFS.filter(
    (def) => parsed.scalar_fields[def.key]?.present,
  );
  const editableModelGroupOptions = modelGroups.filter((g) => g.editable);

  return (
    <div
      data-testid="comfy-visual-tab"
      className="flex-1 min-h-0 flex flex-col overflow-hidden"
    >
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 flex flex-col gap-3.5">
        {/* 409 乐观锁冲突横幅 */}
        {conflictMessage && (
          <div
            role="alert"
            data-testid="visual-conflict-banner"
            className="rounded-[10px] bg-[var(--amber-soft)] border border-[var(--amber-border)] px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap"
          >
            <div className="flex items-center gap-2 text-[12px] text-[var(--text-1)]">
              <AlertTriangle className="w-4 h-4 text-[var(--amber)] shrink-0" />
              <span>
                <strong>文件并发冲突（HTTP 409）：</strong>
                {conflictMessage}
              </span>
            </div>
            <Button variant="default" size="xs" onClick={onReloadScript}>
              重新加载最新内容
            </Button>
          </div>
        )}

        {/* AST 解析警告 */}
        {parsed.warnings.length > 0 && (
          <div className="rounded-[8px] bg-[var(--bg-l2)] border border-[var(--amber-border)] px-3 py-2 text-[11.5px] text-[var(--amber)] flex flex-col gap-1">
            {parsed.warnings.map((w, idx) => (
              <div key={idx}>· {w}</div>
            ))}
          </div>
        )}

        {/* 1. 紧凑分段 GPU 切卡区 */}
        <Card>
          <CardHeader>
            <CardTitle>
              <Cpu className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>GPU 算力切卡与架构自适应</span>
            </CardTitle>
            <div className="flex items-center gap-2">
              <Badge tone="sky" className="mono-num" data-testid="selected-gpu-arch">
                {selectedGpu || "未指定"} · {selectedArch}
              </Badge>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-2">
              {parsed.gpu_options.map((gpu) => {
                const active = selectedGpu === gpu;
                const pricing = getGpuPricing(gpu);
                const arch = parsed.gpu_arch_map?.[gpu] || pricing?.architecture || "";
                return (
                  <button
                    key={gpu}
                    type="button"
                    data-testid={`gpu-option-${gpu}`}
                    onClick={() =>
                      setScalars((prev) => ({ ...prev, gpu_type: gpu }))
                    }
                    className={cn(
                      "rounded-[8px] border px-2.5 py-2 text-left transition-colors cursor-pointer flex flex-col gap-0.5",
                      active
                        ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--text-1)]"
                        : "bg-[var(--bg-l1)] border-[var(--border)] text-[var(--text-2)] hover:border-[var(--border-hover)] hover:text-[var(--text-1)]",
                    )}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="mono-num text-[12px] font-semibold truncate">
                        {gpu}
                      </span>
                      {active && (
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />
                      )}
                    </div>
                    <span className="mono-num text-[10.5px] text-[var(--text-3)]">
                      {pricing ? `${pricing.memory_gb}GB · ` : ""}{arch || "默认架构"}
                    </span>
                    <span className="mono-num text-[11.5px] font-medium">
                      {pricing ? `~$${(pricing.usd_per_second * 3600).toFixed(2)}/h` : "单价未知"}
                    </span>
                    {pricing && <span className="mono-num text-[10px] text-[var(--text-3)]">${pricing.usd_per_second.toFixed(6)}/s</span>}
                  </button>
                );
              })}
            </div>
            <p className="mt-3 text-[11px] text-[var(--text-3)]">以上为 Modal 显卡基础单价（按秒计费），容器运行时另计 CPU（约 $0.047/核·时）与内存（约 $0.008/GiB·时）</p>
          </CardContent>
        </Card>

        {/* 2. 核心常量表单 */}
        {presentScalars.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>核心常量与运行参数</CardTitle>
              <div className="flex items-center gap-1.5 flex-wrap">
                {parsed.volumes.map((v) => (
                  <Badge
                    key={v.var_name}
                    tone={v.is_primary ? "accent" : "neutral"}
                    className="mono-num text-[10.5px]"
                  >
                    {v.is_primary ? "主卷" : "副卷"}: {v.name}
                  </Badge>
                ))}
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                {presentScalars.map((def) => (
                  <label key={def.key} className="flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-2)] flex items-center justify-between">
                      <span>{def.label}</span>
                      {parsed.scalar_fields[def.key]?.symbol_name && (
                        <code className="mono-num text-[10px] text-[var(--text-3)]">
                          {parsed.scalar_fields[def.key].symbol_name}
                        </code>
                      )}
                    </span>
                    <Input
                      type={def.type}
                      value={scalars[def.key] ?? ""}
                      onChange={(e) =>
                        setScalars((prev) => ({
                          ...prev,
                          [def.key]: e.target.value,
                        }))
                      }
                      className={cn(def.mono && "mono-num")}
                    />
                  </label>
                ))}
              </div>
            </CardContent>
          </Card>
        )}

        {/* 3. custom_nodes 搜索与增删列表 */}
        {parsed.has_custom_nodes && (
          <Card>
            <CardHeader>
              <CardTitle>
                <span>自定义节点（custom_nodes）</span>
                <Badge tone="neutral" className="mono-num">
                  {customNodes.length}
                </Badge>
                {!parsed.custom_nodes_editable && (
                  <Badge tone="amber">只读保护</Badge>
                )}
              </CardTitle>
              <div className="relative w-[200px]">
                <Search className="w-3 h-3 text-[var(--text-3)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <Input
                  value={nodeSearch}
                  onChange={(e) => setNodeSearch(e.target.value)}
                  placeholder="搜索节点..."
                  className="h-[26px] pl-7 text-[11.5px]"
                />
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {parsed.custom_nodes_editable && (
                <div className="flex items-center gap-2">
                  <Input
                    data-testid="new-custom-node-input"
                    value={newNodeInput}
                    onChange={(e) => setNewNodeInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddNode();
                      }
                    }}
                    placeholder="输入节点 Git 仓库 URL 或 Comfy Registry 节点名..."
                    className="flex-1 mono-num text-[11.5px]"
                  />
                  <Button
                    variant="default"
                    size="sm"
                    data-testid="add-custom-node-btn"
                    onClick={handleAddNode}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    添加节点
                  </Button>
                </div>
              )}

              {filteredNodes.length === 0 ? (
                <div className="py-3 text-center text-[11.5px] text-[var(--text-3)]">
                  暂无匹配的自定义节点
                </div>
              ) : (
                <div className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-[8px] border border-[var(--border)] bg-[var(--bg-l1)] max-h-[210px] overflow-y-auto">
                  {filteredNodes.map(({ node, index }) => (
                    <div
                      key={`${node}-${index}`}
                      className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11.5px]"
                    >
                      <span className="mono-num text-[var(--text-1)] truncate">
                        {node}
                      </span>
                      {parsed.custom_nodes_editable && (
                        <div className="flex items-center gap-1 shrink-0">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            disabled={index === 0}
                            onClick={() => handleMoveNode(index, -1)}
                            title="上移"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            disabled={index === customNodes.length - 1}
                            onClick={() => handleMoveNode(index, 1)}
                            title="下移"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={() =>
                              setCustomNodes((prev) =>
                                prev.filter((_, idx) => idx !== index),
                              )
                            }
                            title="移除节点"
                            className="hover:text-[var(--red)]"
                          >
                            <Trash2 className="w-3 h-3" />
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* 4. 模型清单（点击行右侧 Drawer 编辑） */}
        <Card>
          <CardHeader>
            <CardTitle>
              <span>模型清单</span>
              <Badge tone="accent" className="mono-num">
                {flattenedModels.length} / {totalModelsCount}
              </Badge>
            </CardTitle>
            <Button
              variant="default"
              size="xs"
              data-testid="add-model-entry-btn"
              onClick={openCreateModelDrawer}
              disabled={editableModelGroupOptions.length === 0}
            >
              <Plus className="w-3 h-3" />
              新增模型
            </Button>
          </CardHeader>

          <CardContent className="flex flex-col gap-2.5">
            {/* 分组筛选（多分组脚本显示） */}
            {modelGroups.length > 1 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => setActiveGroupFilter("all")}
                  className={cn(
                    "h-[24px] px-2.5 rounded-[6px] text-[11px] border cursor-pointer",
                    activeGroupFilter === "all"
                      ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] font-medium"
                      : "bg-[var(--bg-l1)] border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)]",
                  )}
                >
                  全部分组 ({totalModelsCount})
                </button>
                {modelGroups.map((g) => (
                  <button
                    key={g.name}
                    type="button"
                    onClick={() => setActiveGroupFilter(g.name)}
                    className={cn(
                      "h-[24px] px-2.5 rounded-[6px] text-[11px] border cursor-pointer",
                      activeGroupFilter === g.name
                        ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] font-medium"
                        : "bg-[var(--bg-l1)] border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text-1)]",
                    )}
                  >
                    {g.label} ({g.items.length})
                  </button>
                ))}
              </div>
            )}

            {/* 分类芯片 + 搜索框 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 flex-wrap">
                <button
                  type="button"
                  onClick={() => setActiveCategoryFilter("all")}
                  className={cn(
                    "h-[24px] px-2 rounded-[6px] text-[11px] border cursor-pointer",
                    activeCategoryFilter === "all"
                      ? "bg-[var(--bg-l3)] border-[var(--border-hover)] text-[var(--text-1)] font-medium"
                      : "bg-transparent border-[var(--border-subtle)] text-[var(--text-3)] hover:text-[var(--text-2)]",
                  )}
                >
                  全部分类
                </button>
                {[
                  "checkpoints",
                  "diffusion_models",
                  "text_encoders",
                  "vae",
                  "loras",
                  "clip_vision",
                  "controlnet",
                  "upscale_models",
                  "other",
                ]
                  .filter(
                    (cat) =>
                      (categoryCounts[cat] || 0) > 0 ||
                      ["checkpoints", "diffusion_models", "text_encoders", "vae", "loras"].includes(cat),
                  )
                  .map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      data-testid={`model-cat-filter-${cat}`}
                      onClick={() => setActiveCategoryFilter(cat)}
                      className={cn(
                        "h-[24px] px-2 rounded-[6px] text-[11px] border cursor-pointer mono-num",
                        activeCategoryFilter === cat
                          ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] font-medium"
                          : "bg-transparent border-[var(--border-subtle)] text-[var(--text-3)] hover:text-[var(--text-2)]",
                      )}
                    >
                      {cat} ({categoryCounts[cat] || 0})
                    </button>
                  ))}
              </div>

              <div className="relative w-[220px]">
                <Search className="w-3 h-3 text-[var(--text-3)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <Input
                  value={modelSearch}
                  onChange={(e) => setModelSearch(e.target.value)}
                  placeholder="按文件名 / 路径 / URL 搜索..."
                  className="h-[26px] pl-7 text-[11.5px]"
                />
              </div>
            </div>

            {/* 模型高密度表格 */}
            {flattenedModels.length === 0 ? (
              <div className="py-6 text-center text-[11.5px] text-[var(--text-3)]">
                暂无匹配的模型条目
              </div>
            ) : (
              <div className="overflow-x-auto rounded-[8px] border border-[var(--border)] bg-[var(--bg-l1)]">
                <table className="w-full text-left border-collapse text-[11.5px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-[var(--text-3)] text-[11px] bg-[var(--bg-l2)]/60">
                      {modelGroups.length > 1 && (
                        <th className="py-2 px-2.5 font-medium">分组</th>
                      )}
                      <th className="py-2 px-2.5 font-medium">分类</th>
                      <th className="py-2 px-2.5 font-medium">文件名（点击行抽屉编辑）</th>
                      <th className="py-2 px-2.5 font-medium">ComfyUI 挂载路径</th>
                      <th className="py-2 px-2.5 font-medium">下载源</th>
                    </tr>
                  </thead>
                  <tbody>
                    {flattenedModels.map((row) => (
                      <tr
                        key={`${row.groupName}-${row.index}`}
                        data-testid={`model-row-${row.groupName}-${row.index}`}
                        onClick={() => {
                          if (!row.groupEditable) {
                            showToast("该模型分组含动态表达式，已切换只读保护", "warning");
                            return;
                          }
                          openEditModelDrawer(row.groupName, row.index, row.item);
                        }}
                        className={cn(
                          "border-b border-[var(--border-subtle)] last:border-b-0 transition-colors",
                          row.groupEditable
                            ? "cursor-pointer hover:bg-[rgba(159,133,247,0.08)]"
                            : "opacity-70",
                        )}
                      >
                        {modelGroups.length > 1 && (
                          <td className="py-2 px-2.5 text-[var(--text-3)] mono-num">
                            {row.groupName}
                          </td>
                        )}
                        <td className="py-2 px-2.5">
                          <Badge tone="neutral" className="py-0 text-[10px] mono-num">
                            {row.item.category}
                          </Badge>
                        </td>
                        <td className="py-2 px-2.5 mono-num font-medium text-[var(--text-1)] max-w-[260px] truncate">
                          {row.item.filename}
                        </td>
                        <td className="py-2 px-2.5 mono-num text-[var(--text-2)] max-w-[280px] truncate">
                          {row.item.path}
                        </td>
                        <td className="py-2 px-2.5 text-[var(--text-3)] max-w-[220px] truncate mono-num">
                          {row.item.url ? (
                            row.item.url
                          ) : (
                            <span className="text-[var(--amber)]">
                              手动 Volume ({row.item.url_is_none ? "None" : '""'})
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 底部粘性动作条 */}
      <div
        data-testid="visual-sticky-footer"
        className={cn(
          "shrink-0 px-4 py-2.5 border-t flex items-center justify-between gap-3 flex-wrap transition-colors",
          isDirty
            ? "bg-[var(--bg-l2)] border-[var(--accent-border)]"
            : "bg-[var(--bg-l1)] border-[var(--border)]",
        )}
      >
        <div className="flex items-center gap-2.5">
          <StatusPill
            dotTone={isDirty ? "amber" : "green"}
            tone={isDirty ? "amber" : "green"}
          >
            {isDirty ? "存在未保存修改" : "已与磁盘同步"}
          </StatusPill>
          <span className="mono-num text-[11px] text-[var(--text-3)]">
            SHA: {parsedResp?.file_hash ? parsedResp.file_hash.slice(0, 10) : "—"} ·{" "}
            {parsed.newline}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={!isDirty || busyAction !== null}
            onClick={() => hydrateFromParsed(parsedResp)}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            放弃修改
          </Button>
          <Button
            variant={isDirty ? "subtle" : "default"}
            size="sm"
            data-testid="preview-visual-diff-btn"
            disabled={busyAction !== null}
            onClick={() => void handlePreview()}
          >
            <FileDiff className="w-3.5 h-3.5" />
            {busyAction === "diff" ? "生成 Diff..." : "预览 Diff"}
          </Button>
          <Button
            variant={isDirty ? "primary" : "default"}
            size="sm"
            data-testid="save-visual-btn"
            disabled={!isDirty || busyAction !== null}
            onClick={() => void handleSave()}
          >
            <Save className="w-3.5 h-3.5" />
            {busyAction === "save" ? "保存中..." : "保存并自动备份"}
          </Button>
        </div>
      </div>

      {/* 右侧模型编辑抽屉 */}
      <Drawer
        open={Boolean(drawer)}
        onClose={() => setDrawer(null)}
        width={420}
        title={drawer?.mode === "create" ? "新增模型条目" : "编辑模型条目"}
        footer={
          drawer && (
            <div className="w-full flex items-center justify-between gap-2">
              {drawer.mode === "edit" ? (
                <Button
                  variant="danger"
                  size="sm"
                  data-testid="drawer-delete-model-btn"
                  onClick={handleDeleteModelFromDrawer}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  移除条目
                </Button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => setDrawer(null)}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  data-testid="drawer-save-model-btn"
                  onClick={handleSaveModelDrawer}
                >
                  确定
                </Button>
              </div>
            </div>
          )
        }
      >
        {drawer && (
          <div
            data-testid="model-editor-drawer"
            className="flex flex-col gap-3"
          >
            {editableModelGroupOptions.length > 1 && (
              <label className="flex flex-col gap-1">
                <span className="text-[11.5px] text-[var(--text-2)]">目标模型分组</span>
                <Select
                  value={drawer.groupName}
                  disabled={drawer.mode === "edit"}
                  onChange={(e) =>
                    setDrawer({ ...drawer, groupName: e.target.value })
                  }
                >
                  {editableModelGroupOptions.map((g) => (
                    <option key={g.name} value={g.name}>
                      {g.label}
                    </option>
                  ))}
                </Select>
              </label>
            )}

            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">
                文件名（filename）
              </span>
              <Input
                data-testid="drawer-model-filename"
                value={drawer.filename}
                onChange={(e) =>
                  setDrawer({ ...drawer, filename: e.target.value })
                }
                placeholder="例如 sample_model.safetensors"
                className="mono-num"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">
                ComfyUI 挂载路径（path）
              </span>
              <Input
                data-testid="drawer-model-path"
                value={drawer.path}
                onChange={(e) => setDrawer({ ...drawer, path: e.target.value })}
                placeholder="例如 models/checkpoints/sample_model.safetensors"
                className="mono-num"
              />
            </label>

            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[var(--text-3)]">
                快速填充目录前缀
              </span>
              <div className="flex flex-wrap gap-1">
                {MODEL_CATEGORY_PRESETS.map((preset) => (
                  <button
                    key={preset.code}
                    type="button"
                    onClick={() => {
                      const fname = drawer.filename.trim();
                      setDrawer({
                        ...drawer,
                        path: fname ? `${preset.prefix}${fname}` : preset.prefix,
                      });
                    }}
                    className="h-[22px] px-2 rounded-[5px] bg-[var(--bg-l2)] border border-[var(--border)] text-[10.5px] mono-num text-[var(--text-2)] hover:border-[var(--accent-border)] hover:text-[var(--accent)] cursor-pointer"
                  >
                    {preset.code}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-2)]">
                下载链接（url，手动放 Volume 可留空）
              </span>
              <Input
                data-testid="drawer-model-url"
                value={drawer.url}
                onChange={(e) => setDrawer({ ...drawer, url: e.target.value })}
                placeholder="https://example.invalid/models/sample.safetensors"
                className="mono-num"
              />
            </label>

            <label className="inline-flex items-center gap-2 text-[11.5px] text-[var(--text-2)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={drawer.urlIsNone}
                onChange={(e) =>
                  setDrawer({ ...drawer, urlIsNone: e.target.checked })
                }
                className="accent-[var(--accent)]"
              />
              <span>URL 留空时序列化为 Python 的 None（默认为空字符串 &quot;&quot;）</span>
            </label>
          </div>
        )}
      </Drawer>
    </div>
  );
}
