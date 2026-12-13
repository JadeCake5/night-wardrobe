import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "./cn";

export const badgeVariants = cva(
  "inline-flex items-center gap-[5px] px-[7px] py-[2px] rounded-[6px] text-[11px] font-medium border whitespace-nowrap leading-tight",
  {
    variants: {
      tone: {
        neutral:
          "bg-[var(--bg-l2)] text-[var(--text-2)] border-[var(--border)]",
        accent:
          "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]",
        green:
          "bg-[var(--green-soft)] text-[var(--green)] border-[var(--green-border)]",
        amber:
          "bg-[var(--amber-soft)] text-[var(--amber)] border-[var(--amber-border)]",
        red: "bg-[var(--red-soft)] text-[var(--red)] border-[var(--red-border)]",
        sky: "bg-[var(--sky-soft)] text-[var(--sky)] border-[var(--sky-border)]",
      },
    },
    defaultVariants: {
      tone: "neutral",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}

const DOT_COLORS = {
  green: "bg-[var(--green)]",
  amber: "bg-[var(--amber)]",
  red: "bg-[var(--red)]",
  sky: "bg-[var(--sky)]",
  accent: "bg-[var(--accent)]",
  muted: "bg-[var(--text-3)]",
} as const;

export type StatusDotTone = keyof typeof DOT_COLORS;

export interface StatusPillProps extends React.HTMLAttributes<HTMLSpanElement> {
  dotTone?: StatusDotTone;
  tone?: VariantProps<typeof badgeVariants>["tone"];
  pulse?: boolean;
}

export function StatusPill({
  className,
  dotTone = "muted",
  tone = "neutral",
  pulse = false,
  children,
  ...props
}: StatusPillProps) {
  return (
    <span className={cn(badgeVariants({ tone }), className)} {...props}>
      <span
        aria-hidden="true"
        className={cn(
          "w-[6px] h-[6px] rounded-full shrink-0",
          DOT_COLORS[dotTone],
          pulse && "animate-pulse",
        )}
      />
      {children}
    </span>
  );
}
