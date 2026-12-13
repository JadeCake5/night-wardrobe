import * as React from "react";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
} from "../../design-system";
import { type BillingCycle, type ComfyBilling } from "./api";
import { formatElapsed, type ContainerCost } from "./billing";

export interface BillingCardProps {
  billing: ComfyBilling | null;
  cycle: BillingCycle;
  loading: boolean;
  error: string | null;
  onCycleChange: (cycle: BillingCycle) => void;
  onRefresh: () => void;
  onSaveLimit: (limit: number) => Promise<void>;
  creditLimit: number;
  costs: ContainerCost[];
}

export function BillingCard({
  billing,
  cycle,
  loading,
  error,
  onCycleChange,
  onRefresh,
  onSaveLimit,
  creditLimit,
  costs,
}: BillingCardProps) {
  const [limitInput, setLimitInput] = React.useState(String(creditLimit));
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  React.useEffect(() => setLimitInput(String(creditLimit)), [creditLimit]);
  const saveLimit = async (value: number) => {
    if (!Number.isFinite(value) || value < 0 || value > 100000) {
      setSaveError("月度额度上限必须为 0 到 100000 之间的数值");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await onSaveLimit(value);
      setLimitInput(String(value));
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存额度上限失败");
    } finally {
      setSaving(false);
    }
  };
  const limit = creditLimit;
  const remaining = billing ? Math.max(0, limit - billing.credits_used) : null;
  const progress = !billing
    ? 0
    : limit > 0
      ? Math.min(100, Math.max(0, billing.credits_used / limit * 100))
      : billing.credits_used > 0 ? 100 : 0;
  const rate = costs.reduce((total, item) => total + (item.rate ?? 0), 0);
  const inFlight = costs.reduce((total, item) => total + (item.cost ?? 0), 0);
  const unknown = costs.filter((item) => item.rate === null).length;
  return (
    <Card data-testid="comfy-billing-card">
      <CardHeader>
        <CardTitle>Modal {cycle === "this month" ? "本月" : "上月"}额度与实时消耗监测</CardTitle>
        <div className="flex gap-2">
          <Button size="xs" variant={cycle === "this month" ? "subtle" : "ghost"} onClick={() => onCycleChange("this month")}>本月</Button>
          <Button size="xs" variant={cycle === "last month" ? "subtle" : "ghost"} onClick={() => onCycleChange("last month")}>上月</Button>
          <Button size="xs" variant="ghost" disabled={loading} onClick={onRefresh}>刷新账单</Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-[12px]">
        {error && <div role="alert" className="text-[var(--amber)]">{error}</div>}
        {loading && <span>正在查询 Modal 账单...</span>}
        {billing && <>
          <div className="flex justify-between flex-wrap gap-2">
            <strong data-testid="billing-remaining">预计剩余免费额度 ${remaining?.toFixed(2)} / ${limit.toFixed(2)}</strong>
            <span>{cycle === "this month" ? "本月" : "上月"}已用额度（Credits 抵扣 ${billing.credits_used.toFixed(2)}）</span>
          </div>
          <div role="progressbar" aria-label="额度使用进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} className="h-2 rounded-full bg-[var(--bg-l2)] overflow-hidden">
            <div className="h-full bg-[var(--accent)]" style={{ width: `${progress}%` }} />
          </div>
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 mono-num">
            <span>算力消耗 ${billing.compute_cost.toFixed(2)}</span>
            <span>Volume 存储费用 ${billing.storage_cost.toFixed(2)}<br /><small>免费存储已抵扣 ${billing.free_storage_offset.toFixed(2)}</small></span>
            <span>网络出站费用 ${billing.network_egress_cost.toFixed(2)}<br /><small>已抵扣 ${billing.network_egress_offset.toFixed(2)}</small></span>
            <span>实际出账金额 ${billing.billed_cost.toFixed(2)}</span>
          </div>
          <span className="text-[var(--text-3)]">账单查询时间：{new Date(billing.fetched_at).toLocaleString()} · 月度额度上限为本地估算基准</span>
        </>}
        <div className="flex items-center flex-wrap gap-2">
          <span>月度额度上限</span>
          <Button size="xs" variant="subtle" disabled={saving} onClick={() => void saveLimit(30)}>$30 Starter</Button>
          <Button size="xs" variant="subtle" disabled={saving} onClick={() => void saveLimit(100)}>$100 Team</Button>
          <Input type="number" min={0} max={100000} step="any" aria-label="自定义月度额度上限" value={limitInput} onChange={(event) => setLimitInput(event.target.value)} className="w-28" />
          <Button size="xs" disabled={saving} onClick={() => void saveLimit(limitInput.trim() ? Number(limitInput) : NaN)}>保存额度上限</Button>
          {saveError && <span role="alert" className="text-[var(--red)]">{saveError}</span>}
        </div>
        {costs.length > 0 && <div data-testid="billing-live-estimate" className="mono-num rounded-md bg-[var(--accent-soft)] p-2.5">
          当前计费速率 ~${(rate * 3600).toFixed(2)}/h · 已运行时长 {formatElapsed(Math.max(...costs.map((item) => item.elapsedSeconds)))} · 本次在途预计已消耗 ~${inFlight.toFixed(4)}
          {cycle === "this month" && remaining !== null && <> · 扣减在途后预计剩余额度 ~${Math.max(0, remaining - inFlight).toFixed(2)}</>}
          {cycle === "last month" && <span> · 当前活跃容器估算不计入上月账单</span>}
          {unknown > 0 && <span> · {unknown} 个容器单价未知，未计入合计</span>}
        </div>}
        <p className="text-[11px] text-[var(--text-3)]">官方账单有数分钟入库延迟，在途容器按显卡基础费率实时估算；当前会话完整运行费用可能已部分计入账单，扣减结果为保守估算，不含 CPU 与内存费用。</p>
      </CardContent>
    </Card>
  );
}
