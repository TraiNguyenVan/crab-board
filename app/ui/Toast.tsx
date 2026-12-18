import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Theme } from "../types";
import { useFlipList, useToastMotion } from "../motion";
import { cx } from "./cx";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import { ThemeContext } from "./theme";

export interface ToastOptions {
  message: string;
  kind?: "info" | "success" | "error";
  /** Optional action button, e.g. Undo. Dismisses the toast after it runs. */
  action?: { label: string; onAction: () => void };
  /** ms before it goes away. Default 3500, errors 6000, with an action 7000. 0 = stay. */
  duration?: number;
  /** Pause an associated action while the toast is hovered or focused. */
  onPauseChange?: (paused: boolean) => void;
  /** Reusing an id replaces the toast instead of stacking another one. */
  id?: string;
}

interface ToastApi {
  toast: (opts: ToastOptions | string) => string;
  dismiss: (id: string) => void;
}

interface Item extends ToastOptions {
  id: string;
  leaving: boolean;
}

const ToastContext = createContext<ToastApi | null>(null);

let warned = false;
const fallback: ToastApi = {
  toast: (o) => {
    if (!warned) console.warn("useToast() called without <ToastProvider>; toasts are dropped.");
    warned = true;
    void o;
    return "";
  },
  dismiss: () => {},
};

export const useToast = (): ToastApi => useContext(ToastContext) ?? fallback;

const MAX_VISIBLE = 4;
let seq = 0;

export function ToastProvider({ children, theme }: { children: ReactNode; theme?: Theme }) {
  const [items, setItems] = useState<Item[]>([]);
  const parentTheme = useContext(ThemeContext);

  const dismiss = useCallback((id: string) => setItems((cur) => cur.map((t) => (t.id === id ? { ...t, leaving: true } : t))), []);
  const remove = useCallback((id: string) => setItems((cur) => cur.filter((t) => t.id !== id)), []);
  const toast = useCallback((opts: ToastOptions | string) => {
    const o = typeof opts === "string" ? { message: opts } : opts;
    const id = o.id ?? `t${++seq}`;
    setItems((cur) => [...cur.filter((t) => t.id !== id), { ...o, id, leaving: false }].slice(-MAX_VISIBLE));
    return id;
  }, []);
  const api = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      <ThemeContext.Provider value={theme ?? parentTheme}>{children}</ThemeContext.Provider>
      {typeof document !== "undefined" ? createPortal(<Viewport items={items} theme={theme ?? parentTheme} onGone={remove} onDismiss={dismiss} />, document.body) : null}
    </ToastContext.Provider>
  );
}

function Viewport({ items, theme, onGone, onDismiss }: { items: Item[]; theme?: Theme; onGone: (id: string) => void; onDismiss: (id: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useFlipList(ref, [items.map((t) => `${t.id}${t.leaving ? "-" : ""}`).join()], { enter: false });
  return (
    // aria-live region on the root: stays readable by screen readers while a modal dialog is open.
    // pointer-events:auto because Radix sets pointer-events:none on <body> under a modal.
    <div
      ref={ref}
      aria-live="polite"
      data-toast-viewport=""
      aria-label="Notifications"
      role="region"
      style={{ pointerEvents: "none" }}
      className={cx(
        theme === "dark" && "dark",
        "fixed bottom-4 left-1/2 z-[120] flex w-[min(92vw,26rem)] -translate-x-1/2 flex-col items-center gap-2 font-sans text-sm max-narrow:bottom-24",
      )}
    >
      {items.map((t) => (
        <ToastItem key={t.id} item={t} onGone={onGone} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function ToastItem({ item, onGone, onDismiss }: { item: Item; onGone: (id: string) => void; onDismiss: (id: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const { id, kind = "info", action, leaving } = item;
  const duration = item.duration ?? (action ? 7000 : kind === "error" ? 6000 : 3500);
  useToastMotion(ref, leaving, () => onGone(id));

  useEffect(() => {
    if (!duration || paused || leaving) return;
    const t = setTimeout(() => onDismiss(id), duration);
    return () => clearTimeout(t);
  }, [duration, paused, leaving, id, onDismiss, item]);

  useEffect(() => {
    if (!paused || leaving || !item.onPauseChange) return;
    item.onPauseChange(true);
    return () => item.onPauseChange?.(false);
  }, [paused, leaving, item.onPauseChange]);

  const error = kind === "error";
  return (
    <div data-flip-id={id} style={{ pointerEvents: "auto" }} className="w-full max-w-full">
      <div
        ref={ref}
        role={error ? "alert" : "status"}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className={cx(
          "mx-auto flex w-fit max-w-full items-center gap-2.5 rounded-md py-2.5 pr-3 pl-4 font-medium shadow-island",
          error ? "bg-danger text-on-danger" : "bg-toast text-on-toast",
        )}
      >
        {kind === "success" ? <Icon name="check" /> : error ? <Icon name="alert" /> : null}
        <span className="min-w-0 py-0.5 [overflow-wrap:anywhere]">{item.message}</span>
        {action ? (
          <button
            type="button"
            onClick={() => {
              action.onAction();
              onDismiss(id);
            }}
            className="inline-flex h-7 flex-none cursor-pointer items-center gap-1 rounded-sm border border-current/40 px-2.5 text-[13px] font-semibold hover:bg-current/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current max-narrow:h-9"
          >
            {action.label === "Undo" ? <Icon name="undo" size={14} /> : null}
            {action.label}
          </button>
        ) : null}
        {error || action ? (
          <IconButton icon="close" label="Dismiss" size="sm" onClick={() => onDismiss(id)} className="-mr-1 flex-none text-current hover:bg-current/10 hover:text-current" />
        ) : null}
      </div>
    </div>
  );
}
