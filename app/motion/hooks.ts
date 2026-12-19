/**
 * Motion hooks. Every hook scopes its tweens with useGSAP (cleanup on unmount) and has a
 * reduced-motion branch: opacity fades <= 150 ms, no movement, no Flip, text swaps.
 * Only transform / opacity / filter are animated (plus the stroke-dashoffset of the
 * save check mark). Nothing here ever touches the Excalidraw canvas.
 */
import { useLayoutEffect, useRef, useState, type DependencyList, type RefObject } from "react";
import { DUR, EASE, Flip, gsap, matchMotion, pick, useGSAP } from "./core";

type ElRef = RefObject<HTMLElement | null>;

const keySelector = (key: string) => `[data-presence-key="${CSS.escape(key)}"]`;

/* ------------------------------------------------------------------ useFlipList */

/**
 * Flip a list when `deps` change. Rows need a stable `data-flip-id`. The "before" state
 * is read while rendering (the DOM still shows the old layout), the Flip runs after the
 * commit. New rows fade/scale in (opt out with `enter: false`).
 * Reduced motion: new rows fade in over 150 ms, nothing moves.
 */
export function useFlipList(
  containerRef: ElRef,
  deps: DependencyList,
  opts: { selector?: string; enter?: boolean; scale?: boolean } = {},
) {
  const { selector = "[data-flip-id]", enter = true, scale = false } = opts;
  const stateRef = useRef<ReturnType<typeof Flip.getState> | null>(null);
  const idsRef = useRef<Set<string>>(new Set());
  const mounted = useRef(false);

  const root = containerRef.current;
  if (root) {
    const nodes = Array.from(root.querySelectorAll<HTMLElement>(selector));
    stateRef.current = Flip.getState(nodes);
    idsRef.current = new Set(nodes.map((n) => n.dataset.flipId ?? ""));
  }

  useGSAP(
    () => {
      if (!mounted.current) {
        mounted.current = true;
        return;
      }
      const state = stateRef.current;
      const el = containerRef.current;
      if (!state || !el) return;
      const fresh = () =>
        Array.from(el.querySelectorAll<HTMLElement>(selector)).filter((n) => !idsRef.current.has(n.dataset.flipId ?? ""));
      const m = matchMotion({
        full: () => {
          Flip.from(state, {
            duration: DUR.md,
            ease: EASE.out,
            scale,
            onEnter: enter
              ? (els) => gsap.fromTo(els, { opacity: 0, scale: 0.96 }, { opacity: 1, scale: 1, duration: DUR.sm, ease: EASE.out })
              : undefined,
          });
        },
        reduced: () => {
          const added = enter ? fresh() : [];
          if (added.length) gsap.fromTo(added, { opacity: 0 }, { opacity: 1, duration: DUR.xs });
        },
      });
      return () => m.revert();
    },
    { dependencies: [...deps], scope: containerRef, revertOnUpdate: true },
  );
}

/* ------------------------------------------------------------------ usePresenceStack */

export interface PresenceEntry<T> {
  key: string;
  item: T;
  /** True while the leave animation runs (the element is already on its way out). */
  leaving: boolean;
}

interface Ghost<T> {
  key: string;
  item: T;
  index: number;
}

/**
 * Pop in / pop out for a stack of things (avatars of peers). Returns the entries to
 * render: current items plus the ones still animating out. Give each rendered element
 * `data-presence-key={entry.key}`. The first render never animates.
 * Join: scale .4 -> 1 with back.out(1.6) (the one overshoot in the UI). Leave: scale .6 + fade.
 * Reduced motion: opacity fades only.
 */
export function usePresenceStack<T>(ref: ElRef, items: readonly T[], getKey: (item: T) => string): PresenceEntry<T>[] {
  const [ghosts, setGhosts] = useState<Ghost<T>[]>([]);
  const prev = useRef<{ key: string; item: T }[] | null>(null);
  const keyOf = useRef(getKey);
  keyOf.current = getKey;

  useLayoutEffect(() => {
    const cur = items.map((item) => ({ key: keyOf.current(item), item }));
    const before = prev.current;
    prev.current = cur;
    if (!before) return;
    const curKeys = new Set(cur.map((c) => c.key));
    const beforeKeys = new Set(before.map((b) => b.key));

    const removed = before.map((b, index) => ({ ...b, index })).filter((b) => !curKeys.has(b.key));
    setGhosts((g) => {
      const kept = g.filter((x) => !curKeys.has(x.key));
      const have = new Set(kept.map((x) => x.key));
      const add = removed.filter((r) => !have.has(r.key));
      return add.length || kept.length !== g.length ? [...kept, ...add] : g;
    });

    const root = ref.current;
    if (!root) return;
    for (const c of cur) {
      if (beforeKeys.has(c.key)) continue;
      const el = root.querySelector<HTMLElement>(keySelector(c.key));
      if (!el) continue;
      gsap.killTweensOf(el);
      delete el.dataset.leaving;
      el.style.pointerEvents = "";
      if (pick(false, true)) gsap.fromTo(el, { opacity: 0 }, { opacity: 1, duration: DUR.xs, clearProps: "opacity" });
      else
        gsap.fromTo(
          el,
          { scale: 0.4, opacity: 0 },
          { scale: 1, opacity: 1, duration: 0.45, ease: EASE.pop, clearProps: "transform,opacity" },
        );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  useGSAP(
    (_ctx, contextSafe) => {
      const root = ref.current;
      if (!root || !ghosts.length) return;
      for (const g of ghosts) {
        const el = root.querySelector<HTMLElement>(keySelector(g.key));
        if (!el || el.dataset.leaving) continue;
        el.dataset.leaving = "1";
        el.style.pointerEvents = "none";
        const done = contextSafe!(() => setGhosts((cur) => cur.filter((x) => x.key !== g.key)));
        if (pick(false, true)) gsap.to(el, { opacity: 0, duration: DUR.xs, onComplete: done });
        else gsap.to(el, { scale: 0.6, opacity: 0, duration: 0.2, ease: EASE.in, onComplete: done });
      }
    },
    { dependencies: [ghosts], revertOnUpdate: false },
  );

  const out: PresenceEntry<T>[] = items.map((item) => ({ key: keyOf.current(item), item, leaving: false }));
  const present = new Set(out.map((o) => o.key));
  [...ghosts]
    .filter((g) => !present.has(g.key))
    .sort((a, b) => a.index - b.index)
    .forEach((g) => out.splice(Math.min(g.index, out.length), 0, { key: g.key, item: g.item, leaving: true }));
  return out;
}

/* ------------------------------------------------------------------ useMorphLabel */

/**
 * Cross-fade a label when `state` changes ("Saving…" -> check -> "Saved · 2s ago").
 * `ref` is a `position: relative` wrapper whose first child has `data-morph-content`;
 * an optional `<path data-morph-check pathLength="1">` inside it is drawn on when
 * `opts.check` is true. Text that changes without a state change updates in place.
 * Reduced motion: plain text swap.
 */
export function useMorphLabel(ref: ElRef, state: string, opts: { check?: boolean } = {}) {
  const last = useRef<{ state: string; text: string } | null>(null);
  const content = () => ref.current?.querySelector<HTMLElement>("[data-morph-content]") ?? null;

  useGSAP(
    () => {
      const el = ref.current;
      const node = content();
      const before = last.current;
      if (!el || !node || !before || before.state === state) return;
      if (pick(false, true)) return;
      const ghost = document.createElement("span");
      ghost.setAttribute("aria-hidden", "true");
      ghost.className = node.className;
      ghost.textContent = before.text;
      Object.assign(ghost.style, { position: "absolute", left: "0", top: "0", whiteSpace: "nowrap", pointerEvents: "none" });
      el.appendChild(ghost);
      gsap.to(ghost, { opacity: 0, y: -4, duration: DUR.sm, ease: EASE.out, onComplete: () => ghost.remove() });
      gsap.fromTo(node, { opacity: 0, y: 4 }, { opacity: 1, y: 0, duration: DUR.sm, ease: EASE.out, clearProps: "transform,opacity" });
      const check = node.querySelector<SVGPathElement>("[data-morph-check]");
      if (check && opts.check) {
        gsap.fromTo(check, { strokeDasharray: 1, strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: DUR.sm, delay: 0.06, ease: EASE.out });
      }
    },
    { dependencies: [state], scope: ref },
  );

  // Runs after the effect above on every commit: remembers what the label said.
  useLayoutEffect(() => {
    last.current = { state, text: content()?.textContent ?? "" };
  });
}

/* ------------------------------------------------------------------ useToastMotion */

/**
 * Toast enter (y 14 -> 0, opacity; .3 s expo.out) and exit once `leaving` flips on;
 * `onGone` fires when the exit finished. Reduced motion: opacity only, .15 s.
 */
export function useToastMotion(ref: ElRef, leaving: boolean, onGone: () => void) {
  const gone = useRef(onGone);
  gone.current = onGone;

  useGSAP(
    () => {
      const el = ref.current;
      if (!el) return;
      const m = matchMotion({
        full: () => {
          gsap.fromTo(el, { y: 14, opacity: 0 }, { y: 0, opacity: 1, duration: DUR.md, ease: EASE.out, clearProps: "transform" });
        },
        reduced: () => {
          gsap.fromTo(el, { opacity: 0 }, { opacity: 1, duration: DUR.xs });
        },
      });
      return () => m.revert();
    },
    { scope: ref },
  );

  useGSAP(
    (_ctx, contextSafe) => {
      const el = ref.current;
      if (!leaving || !el) return;
      const done = contextSafe!(() => gone.current());
      if (pick(false, true)) gsap.to(el, { opacity: 0, duration: DUR.xs, onComplete: done });
      else gsap.to(el, { y: 8, opacity: 0, duration: DUR.sm, ease: EASE.in, onComplete: done });
    },
    { dependencies: [leaving], revertOnUpdate: false },
  );
}

/* ------------------------------------------------------------------ useDialogMotion */

export interface DialogMotionOptions {
  open: boolean;
  /** Element the dialog grows out of (the Share button). Falls back to the focused element at open time. */
  originRef?: ElRef;
  /** "sheet" slides up from the bottom edge (small screens). */
  variant: "dialog" | "sheet";
}

/**
 * Drives mount/unmount of a Radix dialog with GSAP. Render the portal only while
 * `present` is true, pass `setContent` / `setOverlay` as the refs of the content and
 * overlay. Open: from the trigger, scale .96 -> 1 + fade (.22 s expo.out); sheet: slide up
 * (.35 s). Close plays the reverse, then `present` turns false. Reduced: 150 ms fades.
 */
export function useDialogMotion({ open, originRef, variant }: DialogMotionOptions) {
  const [present, setPresent] = useState(open);
  const [content, setContent] = useState<HTMLElement | null>(null);
  const [overlay, setOverlay] = useState<HTMLElement | null>(null);
  const originRect = useRef<DOMRect | null>(null);
  const entered = useRef(false);
  if (open && !present) setPresent(true);

  // Remember where the dialog opens from while the trigger still has focus.
  useLayoutEffect(() => {
    if (!open) return;
    const origin = originRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    originRect.current = origin && origin !== document.body ? origin.getBoundingClientRect() : null;
  }, [open, originRef]);

  useGSAP(
    (_ctx, contextSafe) => {
      if (!content) return;
      gsap.killTweensOf([content, overlay]);
      if (open) {
        if (entered.current) return;
        entered.current = true;
        const rect = originRect.current;
        const m = matchMotion({
          full: () => {
            if (overlay) gsap.fromTo(overlay, { opacity: 0 }, { opacity: 1, duration: DUR.sm, ease: EASE.out });
            if (variant === "sheet") {
              gsap.fromTo(content, { yPercent: 100 }, { yPercent: 0, duration: DUR.lg, ease: EASE.out, clearProps: "transform" });
              return;
            }
            const box = content.getBoundingClientRect();
            if (rect) {
              const ox = Math.min(Math.max(rect.left + rect.width / 2 - box.left, 0), box.width);
              const oy = Math.min(Math.max(rect.top + rect.height / 2 - box.top, -40), box.height);
              gsap.set(content, { transformOrigin: `${ox}px ${oy}px` });
            }
            gsap.fromTo(content, { scale: 0.96, opacity: 0 }, { scale: 1, opacity: 1, duration: DUR.sm, ease: EASE.out, clearProps: "transform,opacity" });
          },
          reduced: () => {
            if (overlay) gsap.fromTo(overlay, { opacity: 0 }, { opacity: 1, duration: DUR.xs });
            gsap.fromTo(content, { opacity: 0 }, { opacity: 1, duration: DUR.xs, clearProps: "opacity" });
          },
        });
        return () => m.revert();
      }
      entered.current = false;
      const done = contextSafe!(() => setPresent(false));
      if (pick(false, true)) {
        if (overlay) gsap.to(overlay, { opacity: 0, duration: DUR.xs });
        gsap.to(content, { opacity: 0, duration: DUR.xs, onComplete: done });
      } else {
        if (overlay) gsap.to(overlay, { opacity: 0, duration: DUR.xs, ease: EASE.in });
        if (variant === "sheet") gsap.to(content, { yPercent: 100, duration: DUR.sm, ease: EASE.in, onComplete: done });
        else gsap.to(content, { scale: 0.98, opacity: 0, duration: DUR.xs, ease: EASE.in, onComplete: done });
      }
    },
    { dependencies: [open, content, overlay, variant], revertOnUpdate: false },
  );

  return { present, setContent, setOverlay };
}
