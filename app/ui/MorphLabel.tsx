import { useRef, type ReactNode } from "react";
import { useMorphLabel } from "../motion";
import { cx } from "./cx";

/**
 * Text that cross-fades when `state` changes (not when only the text does). Pass children
 * as the visible label. With `check`, a check mark is drawn when the state flips.
 */
export function MorphLabel({ state, check, className, children }: { state: string; check?: boolean; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  useMorphLabel(ref, state, { check });
  return (
    <span ref={ref} className="relative inline-flex items-center">
      <span data-morph-content className={cx("inline-flex items-center gap-1.5", className)}>
        {check ? (
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="flex-none">
            <path data-morph-check pathLength={1} d="M5 12l5 5l10 -10" />
          </svg>
        ) : null}
        {children}
      </span>
    </span>
  );
}
