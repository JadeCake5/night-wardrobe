import * as React from "react";
import { X } from "lucide-react";
import { cn } from "./cn";

export type ToastTone = "info" | "success" | "warning" | "error";

export interface ToastMessage {
  id: string;
  message: string;
  tone: ToastTone;
}

interface ToastContextValue {
  showToast: (message: string, tone?: ToastTone, durationMs?: number) => void;
}

const ToastContext = React.createContext<ToastContextValue>({
  showToast: () => {},
});

const TONE_DOT: Record<ToastTone, string> = {
  info: "bg-[var(--accent)]",
  success: "bg-[var(--green)]",
  warning: "bg-[var(--amber)]",
  error: "bg-[var(--red)]",
};

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastMessage[]>([]);
  const timersRef = React.useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = React.useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setItems((prev) => prev.filter((it) => it.id !== id));
  }, []);

  const showToast = React.useCallback(
    (message: string, tone: ToastTone = "info", durationMs = 2800) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setItems((prev) => [...prev.slice(-3), { id, message, tone }]);
      const timer = setTimeout(() => {
        dismiss(id);
      }, durationMs);
      timersRef.current.set(id, timer);
    },
    [dismiss],
  );

  React.useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div
        aria-live="polite"
        className="fixed right-5 bottom-10 z-[300] flex flex-col gap-2 pointer-events-none"
      >
        {items.map((item) => (
          <div
            key={item.id}
            role="status"
            className="animate-toast-in pointer-events-auto bg-[var(--bg-l3)] border border-[var(--border-hover)] rounded-[8px] px-3 py-2 text-[12px] text-[var(--text-1)] shadow-[var(--shadow-float)] flex items-center gap-2 max-w-[360px]"
          >
            <span
              className={cn("w-1.5 h-1.5 rounded-full shrink-0", TONE_DOT[item.tone])}
            />
            <span className="flex-1 break-words">{item.message}</span>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => dismiss(item.id)}
              className="text-[var(--text-3)] hover:text-[var(--text-1)] p-0.5 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  return React.useContext(ToastContext);
}
