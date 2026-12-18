import * as RadixDialog from "@radix-ui/react-dialog";
import { useRef, type ReactNode, type RefObject } from "react";
import { useDialogMotion } from "../motion";
import { cx } from "./cx";
import { IconButton } from "./IconButton";
import { NARROW, useMediaQuery } from "./useMediaQuery";
import { useThemeClass } from "./theme";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  /** The element the dialog opens from (e.g. the Share button). */
  originRef?: RefObject<HTMLElement | null>;
  /** "auto" is a centred dialog, and a bottom sheet under 730 px. */
  variant?: "auto" | "dialog" | "sheet";
  size?: "sm" | "md";
  /** false: no close button, Escape and outside clicks do nothing (BoardGone). */
  dismissible?: boolean;
  role?: "dialog" | "alertdialog";
  /** Overrides where focus lands on open (default: the dialog itself). */
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  originRef,
  variant = "auto",
  size = "md",
  dismissible = true,
  role,
  initialFocusRef,
  className,
}: DialogProps) {
  const narrow = useMediaQuery(NARROW);
  const sheet = variant === "sheet" || (variant === "auto" && narrow);
  const { present, setContent, setOverlay } = useDialogMotion({ open, originRef, variant: sheet ? "sheet" : "dialog" });
  const themeClass = useThemeClass();
  const contentEl = useRef<HTMLDivElement | null>(null);

  if (!present) return null;
  return (
    <RadixDialog.Root open={open || present} onOpenChange={(next) => (dismissible || next) && onOpenChange(next)}>
      <RadixDialog.Portal forceMount>
        <div className={cx(themeClass, "font-sans text-ink")}>
          <RadixDialog.Overlay forceMount ref={setOverlay} className="fixed inset-0 z-[100] bg-backdrop" />
          <div className={cx("pointer-events-none fixed inset-0 z-[100] flex justify-center", sheet ? "items-end" : "items-center p-4")}>
            <RadixDialog.Content
              forceMount
              {...(role ? { role } : {})}
              ref={(el) => {
                contentEl.current = el;
                setContent(el);
              }}
              tabIndex={-1}
              onOpenAutoFocus={(e) => {
                e.preventDefault();
                (initialFocusRef?.current ?? contentEl.current)?.focus({ preventScroll: true });
              }}
              onEscapeKeyDown={(e) => !dismissible && e.preventDefault()}
              onPointerDownOutside={(e) => {
                if (!dismissible || (e.target as HTMLElement | null)?.closest?.("[data-toast-viewport]")) e.preventDefault();
              }}
              onInteractOutside={(e) => {
                // Toasts live outside the dialog (Undo after removing a member): not an "outside" click.
                if (!dismissible || (e.target as HTMLElement | null)?.closest?.("[data-toast-viewport]")) e.preventDefault();
              }}
              // Keep keystrokes away from Excalidraw's document-level shortcuts.
              onKeyDown={(e) => e.stopPropagation()}
              className={cx(
                "pointer-events-auto flex flex-col overflow-hidden bg-island text-sm text-ink shadow-modal outline-none",
                sheet
                  ? "max-h-[88dvh] w-full rounded-t-lg"
                  : cx("max-h-[min(86dvh,40rem)] w-full rounded-lg", size === "sm" ? "max-w-sm" : "max-w-[30rem]"),
                className,
              )}
            >
              <div className="mx-5 flex flex-none items-center justify-between gap-2 border-b border-line pt-4 pb-3">
                <RadixDialog.Title className="m-0 min-w-0 truncate text-xl leading-[1.3] font-semibold">{title}</RadixDialog.Title>
                {dismissible ? (
                  <RadixDialog.Close asChild>
                    <IconButton icon="close" label="Close" className="-mr-2" />
                  </RadixDialog.Close>
                ) : null}
              </div>
              {description ? (
                <RadixDialog.Description className="mx-5 mt-3 mb-0 text-[13px] text-muted">{description}</RadixDialog.Description>
              ) : (
                <RadixDialog.Description className="sr-only">{typeof title === "string" ? title : "Dialog"}</RadixDialog.Description>
              )}
              <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-5 max-narrow:pb-[max(1.25rem,env(safe-area-inset-bottom))]">{children}</div>
            </RadixDialog.Content>
          </div>
        </div>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

/** A Dialog that is always a bottom sheet. */
export function Sheet(props: Omit<DialogProps, "variant">) {
  return <Dialog {...props} variant="sheet" />;
}
