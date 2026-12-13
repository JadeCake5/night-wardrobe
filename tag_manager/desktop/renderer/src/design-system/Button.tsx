import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "./cn";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap font-medium transition-colors duration-150 select-none cursor-pointer disabled:pointer-events-none disabled:opacity-45 focus-visible:outline-none focus-visible:border-[var(--border-focus)] shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--bg-l2)] text-[var(--text-1)] border border-[var(--border)] hover:bg-[var(--bg-l3)] hover:border-[var(--border-hover)]",
        primary:
          "bg-[var(--accent)] text-[#0E0C17] border border-[var(--accent)] font-semibold hover:bg-[var(--accent-hover)] hover:border-[var(--accent-hover)]",
        ghost:
          "bg-transparent text-[var(--text-2)] border border-transparent hover:bg-[rgba(226,222,245,0.06)] hover:text-[var(--text-1)]",
        danger:
          "bg-[var(--red-soft)] text-[var(--red)] border border-[var(--red-border)] hover:bg-[rgba(248,113,113,0.20)] hover:border-[rgba(248,113,113,0.48)]",
        subtle:
          "bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] hover:bg-[rgba(159,133,247,0.18)]",
      },
      size: {
        xs: "h-[22px] px-[7px] text-[11px] rounded-[6px]",
        sm: "h-[26px] px-[9px] text-[11.5px] rounded-[6px]",
        md: "h-[30px] px-[11px] text-[12px] rounded-[6px]",
        icon: "h-[28px] w-[28px] p-0 rounded-[6px]",
        "icon-sm": "h-[24px] w-[24px] p-0 rounded-[6px]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  active?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, active, type = "button", ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        ref={ref}
        type={asChild ? undefined : type}
        className={cn(
          buttonVariants({ variant, size }),
          active &&
            "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]",
          className,
        )}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";
