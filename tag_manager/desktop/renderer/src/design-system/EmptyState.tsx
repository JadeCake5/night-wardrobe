import * as React from "react";
import { cn } from "./cn";

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center text-center py-8 px-4 rounded-[10px] border border-dashed border-[var(--border)] bg-[var(--bg-l1)]/60 gap-2",
        className,
      )}
    >
      {icon && (
        <div className="w-9 h-9 rounded-[8px] bg-[var(--bg-l2)] border border-[var(--border)] flex items-center justify-center text-[var(--text-3)] mb-1">
          {icon}
        </div>
      )}
      <div className="text-[12.5px] font-medium text-[var(--text-1)]">{title}</div>
      {description && (
        <p className="text-[11.5px] text-[var(--text-3)] max-w-[360px] m-0 leading-relaxed">
          {description}
        </p>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
