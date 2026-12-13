import * as React from "react";
import { X } from "lucide-react";
import { cn } from "./cn";

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  width?: number;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export function Drawer({
  open,
  onClose,
  title,
  width = 380,
  footer,
  children,
}: DrawerProps) {
  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 top-[40px] z-[180] flex justify-end">
      <div
        aria-hidden="true"
        onClick={onClose}
        className="absolute inset-0 bg-[rgba(8,7,12,0.52)]"
      />
      <aside
        role="dialog"
        aria-label={typeof title === "string" ? title : "侧边抽屉"}
        style={{ width }}
        className={cn(
          "relative z-10 h-full max-w-[92vw] bg-[var(--bg-l3)] border-l border-[var(--border-hover)] shadow-[-12px_0_36px_rgba(0,0,0,0.5)] flex flex-col",
        )}
      >
        <div className="h-[46px] px-4 border-b border-[var(--border)] flex items-center justify-between shrink-0">
          <div className="text-[13px] font-semibold text-[var(--text-1)] truncate">
            {title}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭抽屉"
            className="w-7 h-7 rounded-[6px] inline-flex items-center justify-center text-[var(--text-3)] hover:text-[var(--text-1)] hover:bg-[rgba(226,222,245,0.06)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-3">
          {children}
        </div>
        {footer && (
          <div className="px-4 py-3 border-t border-[var(--border)] bg-[rgba(17,16,24,0.5)] flex items-center justify-end gap-2 shrink-0">
            {footer}
          </div>
        )}
      </aside>
    </div>
  );
}
