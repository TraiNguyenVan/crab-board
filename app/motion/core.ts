/**
 * Motion core: one place that registers GSAP plugins and holds the timing language.
 * Rules: 150-350 ms, expo/power ease-out, animate transform/opacity/filter only,
 * never on the Excalidraw canvas. The only overshoot is the avatar join (EASE.pop).
 */
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { Flip } from "gsap/Flip";

gsap.registerPlugin(useGSAP, Flip);

export { gsap, useGSAP, Flip };

export const DUR = { xs: 0.15, sm: 0.22, md: 0.3, lg: 0.35 } as const;
export const EASE = { out: "expo.out", in: "power2.in", inOut: "power2.inOut", pop: "back.out(1.6)" } as const;

export const REDUCED = "(prefers-reduced-motion: reduce)";
export const NO_PREFERENCE = "(prefers-reduced-motion: no-preference)";

export const prefersReduced = (): boolean => typeof window !== "undefined" && window.matchMedia(REDUCED).matches;

/** Pick a value by the current motion preference (for imperative one-off tweens). */
export const pick = <T>(full: T, reduced: T): T => (prefersReduced() ? reduced : full);

type Cleanup = void | (() => void);

/**
 * `gsap.matchMedia` wrapper with two branches. `reduced` runs under
 * prefers-reduced-motion (fades <= 150 ms, no movement, no Flip); `full` otherwise.
 * It re-runs live if the user flips the OS setting. Returns the MatchMedia: call
 * `.revert()` in the cleanup (useGSAP callbacks: `return () => m.revert()`).
 */
export function matchMotion(handlers: { full?: () => Cleanup; reduced?: () => Cleanup }): gsap.MatchMedia {
  const m = gsap.matchMedia();
  m.add({ reduce: REDUCED, full: NO_PREFERENCE }, (ctx) => {
    const { reduce } = ctx.conditions as { reduce: boolean };
    return reduce ? handlers.reduced?.() : handlers.full?.();
  });
  return m;
}
