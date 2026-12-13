import * as React from "react";
import { cn } from "./cn";

const BASE_FIELD_CLASS =
  "w-full bg-[var(--bg-l0)] border border-[var(--border)] rounded-[6px] text-[var(--text-1)] placeholder:text-[var(--text-3)] text-[12px] outline-none transition-colors duration-150 hover:border-[var(--border-hover)] focus:border-[var(--border-focus)] disabled:opacity-50 disabled:cursor-not-allowed";

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      className={cn(BASE_FIELD_CLASS, "h-[30px] px-[10px]", className)}
      {...props}
    />
  ),
);
Input.displayName = "Input";

export interface TextareaProps
  extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, ...props }, ref) => (
    <textarea
      ref={ref}
      className={cn(
        BASE_FIELD_CLASS,
        "min-h-[72px] px-[10px] py-[8px] leading-[1.55] resize-y",
        className,
      )}
      {...props}
    />
  ),
);
Textarea.displayName = "Textarea";

export interface SelectProps
  extends React.SelectHTMLAttributes<HTMLSelectElement> {}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, children, ...props }, ref) => (
    <select
      ref={ref}
      className={cn(BASE_FIELD_CLASS, "h-[30px] px-[10px] cursor-pointer", className)}
      {...props}
    >
      {children}
    </select>
  ),
);
Select.displayName = "Select";
