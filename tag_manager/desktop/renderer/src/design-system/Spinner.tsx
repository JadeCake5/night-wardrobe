import { cn } from "./cn";

export interface SpinnerProps {
  size?: "sm" | "md" | "lg";
  className?: string;
  label?: string;
}

const SIZE_CLASS = {
  sm: "w-3.5 h-3.5 border-[1.5px]",
  md: "w-4 h-4 border-2",
  lg: "w-6 h-6 border-2",
} as const;

export function Spinner({ size = "md", className, label }: SpinnerProps) {
  return (
    <span className="inline-flex items-center gap-2" role="status" aria-label={label || "加载中"}>
      <span
        aria-hidden="true"
        className={cn(
          "inline-block rounded-full border-[rgba(226,222,245,0.16)] border-t-[var(--accent)] animate-spin shrink-0",
          SIZE_CLASS[size],
          className,
        )}
      />
      {label && <span className="text-[12px] text-[var(--text-2)]">{label}</span>}
    </span>
  );
}
