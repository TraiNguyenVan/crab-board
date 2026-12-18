import { useEffect, useRef, useState } from "react";
import type { BootConfig } from "../../../../shared/api";
import type { Theme } from "../../../types";
import { DUR, EASE, gsap, matchMotion, useGSAP } from "../../../motion";
import { Button } from "../../Button";
import { Dialog } from "../../Dialog";
import { cx, focusRing } from "../../cx";
import { IconButton } from "../../IconButton";
import { Skeleton } from "../../Input";
import { ThemeContext } from "../../theme";
import { useToast } from "../../Toast";
import { ago } from "../api";
import { HistoryPreview } from "./HistoryPreview";
import { useHistory, useRestore, useSnapshot, type SnapshotMeta } from "./api";
import { snapshotLabel } from "./label";

interface Props {
  cfg: BootConfig;
  theme: Theme;
  open: boolean;
  onClose: () => void;
  /** Viewers (and read-only connections) can scrub and preview but never restore. */
  canRestore: boolean;
}

/**
 * Version history: timeline + scrubber on the right (bottom sheet under 730 px). Scrubbing
 * shows a read-only preview over the canvas. Restore asks first, then offers Undo using the
 * `undoSnapshotId` the server returns.
 */
export function HistoryPanel({ cfg, theme, open, onClose, canRestore }: Props) {
  const { toast } = useToast();
  const history = useHistory(cfg, open);
  const restore = useRestore(cfg);
  const [selected, setSelected] = useState<number | null>(null); // null = current (no preview)
  const [confirm, setConfirm] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const restoreBtn = useRef<HTMLButtonElement>(null);

  const list = history.data ?? [];
  const asc = [...list].sort((a, b) => a.id - b.id);
  const snapshot = useSnapshot(cfg, open ? selected : null);
  const selectedMeta = selected == null ? null : (list.find((s) => s.id === selected) ?? null);
  const sliderValue = selected == null ? asc.length : Math.max(0, asc.findIndex((s) => s.id === selected));

  // Leaving the panel always drops the preview.
  useEffect(() => {
    if (!open) {
      setSelected(null);
      setConfirm(false);
    }
  }, [open]);

  useEffect(() => {
    if (open) heading.current?.focus({ preventScroll: true });
  }, [open]);

  // Clicking the preview can move focus outside the panel. Nested dialogs
  // and menus must still get their own Escape before history closes.
  useEffect(() => {
    if (!open || confirm) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      // Excalidraw's permanent color controls also have role="dialog".
      if (document.querySelector('[data-state="open"]:is([role="dialog"], [role="alertdialog"], [role="menu"])')) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [open, confirm, onClose]);

  // A snapshot that left the list (trimmed to the newest 50) can't stay selected.
  useEffect(() => {
    if (selected != null && history.data && !history.data.some((s) => s.id === selected)) setSelected(null);
  }, [history.data, selected]);

  useGSAP(
    () => {
      const el = panel.current;
      if (!el || !open) return;
      const narrow = window.matchMedia("(max-width: 729px)").matches;
      const m = matchMotion({
        full: () => void gsap.fromTo(el, narrow ? { yPercent: 100 } : { xPercent: 12, opacity: 0 }, { yPercent: 0, xPercent: 0, opacity: 1, duration: DUR.md, ease: EASE.out, clearProps: "transform,opacity" }),
        reduced: () => void gsap.fromTo(el, { opacity: 0 }, { opacity: 1, duration: DUR.xs, clearProps: "opacity" }),
      });
      return () => m.revert();
    },
    { dependencies: [open], scope: panel },
  );

  const doRestore = () => {
    if (!selectedMeta) return;
    const target = selectedMeta;
    restore.mutate(target.id, {
      onSuccess: (res) => {
        setConfirm(false);
        setSelected(null);
        toast({
          message: `Restored the version from ${snapshotLabel(target)}.`,
          kind: "success",
          action: {
            label: "Undo",
            onAction: () =>
              restore.mutate(res.undoSnapshotId, {
                onSuccess: () => toast({ message: "Restore undone." }),
                onError: (e) => toast({ message: e.message || "Could not undo the restore.", kind: "error" }),
              }),
          },
        });
      },
      onError: (e) => {
        setConfirm(false);
        toast({ message: e.message || "Could not restore that version.", kind: "error" });
      },
    });
  };

  if (!open) return null;

  const empty = !history.isPending && list.length === 0;

  return (
    <ThemeContext.Provider value={theme}>
      {selected != null ? (
        <div className="crab-history-overlay" data-testid="history-overlay">
          <HistoryPreview cfg={cfg} theme={theme} snapshot={snapshot.data} />
          <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-full bg-toast px-3 py-1.5 text-[13px] font-semibold text-on-toast shadow-modal" role="status">
            {snapshot.isError ? "Could not load this version" : snapshot.isPending ? "Loading preview…" : `Previewing ${selectedMeta ? snapshotLabel(selectedMeta) : "version"} · read-only`}
          </div>
        </div>
      ) : null}

      <aside
        ref={panel}
        aria-label="Version history"
        data-testid="history-panel"
        className={cx(
          theme === "dark" && "dark",
          "fixed z-50 flex flex-col bg-island font-sans text-sm text-ink shadow-modal",
          "top-16 right-3 bottom-3 w-80 rounded-lg",
          "max-narrow:inset-x-0 max-narrow:top-auto max-narrow:right-0 max-narrow:bottom-0 max-narrow:max-h-[62dvh] max-narrow:w-full max-narrow:rounded-t-lg max-narrow:rounded-b-none",
        )}
        onKeyDown={(e) => {
          e.stopPropagation();
        }}
      >
        <div className="flex flex-none items-center justify-between gap-2 border-b border-line px-4 pt-3 pb-2">
          <h2 ref={heading} tabIndex={-1} className="m-0 text-lg font-semibold outline-none">
            Version history
          </h2>
          <IconButton icon="close" label="Close version history" onClick={onClose} className="-mr-2" />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-4 max-narrow:pb-[max(1rem,env(safe-area-inset-bottom))]">
          {history.isPending ? (
            <div className="flex flex-col gap-2" aria-busy="true">
              <Skeleton className="h-11" />
              <Skeleton className="h-11" />
              <Skeleton className="h-11" />
            </div>
          ) : history.isError ? (
            <div role="alert" className="flex flex-col items-start gap-2">
              <p className="m-0 text-muted">Could not load the history.</p>
              <Button size="sm" onClick={() => history.refetch()}>
                Try again
              </Button>
            </div>
          ) : empty ? (
            <p className="m-0 text-muted" data-testid="history-empty">
              No earlier versions yet. Versions are saved automatically as the board changes.
            </p>
          ) : (
            <>
              <label className="mb-1 block text-[12.5px] font-semibold text-muted" htmlFor="history-scrub">
                Scrub through versions
              </label>
              <input
                id="history-scrub"
                data-testid="history-scrub"
                type="range"
                min={0}
                max={asc.length}
                step={1}
                value={sliderValue}
                aria-valuetext={selectedMeta ? `${snapshotLabel(selectedMeta)}, ${selectedMeta.by}` : "Current board"}
                onChange={(e) => {
                  const i = Number(e.target.value);
                  setSelected(i >= asc.length ? null : (asc[i]?.id ?? null));
                }}
                className={cx("mb-3 h-11 w-full cursor-pointer accent-primary", focusRing)}
              />
              <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label="Versions">
                <Row label="Current board" sub="Live version" active={selected == null} onSelect={() => setSelected(null)} testid="history-current" />
                {list.map((s) => (
                  <Row key={s.id} snap={s} active={selected === s.id} onSelect={() => setSelected(s.id)} />
                ))}
              </ul>
            </>
          )}
        </div>

        {selectedMeta ? (
          <div className="flex flex-none flex-col gap-2 border-t border-line px-4 py-3 max-narrow:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {canRestore ? (
              <Button ref={restoreBtn} variant="primary" icon="undo" onClick={() => setConfirm(true)} data-testid="history-restore">
                Restore this version
              </Button>
            ) : (
              <p className="m-0 text-[13px] text-muted" data-testid="history-readonly-note">
                You have view-only access, so you can preview versions but not restore them.
              </p>
            )}
          </div>
        ) : null}
      </aside>

      {canRestore ? (
        <Dialog
          open={confirm}
          onOpenChange={(v) => !restore.isPending && setConfirm(v)}
          title="Restore this version?"
          description={`The board goes back to ${selectedMeta ? snapshotLabel(selectedMeta) : "this version"}. Everyone sees the change. Your current board is saved first, so you can undo this.`}
          originRef={restoreBtn}
          role="alertdialog"
          size="sm"
        >
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirm(false)} disabled={restore.isPending}>
              Cancel
            </Button>
            <Button variant="primary" loading={restore.isPending} onClick={doRestore} data-testid="history-restore-confirm">
              Restore
            </Button>
          </div>
        </Dialog>
      ) : null}
    </ThemeContext.Provider>
  );
}

function Row({ snap, label, sub, active, onSelect, testid }: { snap?: SnapshotMeta; label?: string; sub?: string; active: boolean; onSelect: () => void; testid?: string }) {
  return (
    <li>
      <button
        type="button"
        aria-current={active ? "true" : undefined}
        data-testid={testid ?? "history-item"}
        data-snapshot-id={snap?.id}
        onClick={onSelect}
        className={cx(
          "flex min-h-11 w-full cursor-pointer flex-col items-start justify-center rounded-md px-3 py-1.5 text-left transition-colors duration-100",
          active ? "bg-primary-light text-ink" : "bg-transparent hover:bg-surface-high",
          focusRing,
        )}
      >
        <span className="font-semibold">{snap ? snapshotLabel(snap) : label}</span>
        <span className="text-[12.5px] text-muted">{snap ? `${snap.by} · ${snap.count} ${snap.count === 1 ? "shape" : "shapes"} · ${ago(snap.at)}` : sub}</span>
      </button>
    </li>
  );
}
