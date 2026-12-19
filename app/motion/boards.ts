/** Motion for the boards page: first-load card sequence and card hover. */
import { useRef, type RefObject } from "react";
import { DUR, EASE, gsap, matchMotion, useGSAP } from "./core";

const INTRO_KEY = "crab-boards-intro";

/** Has the intro already played in this browser session? (Storage can be blocked: then it plays.) */
function introPlayed(): boolean {
  try {
    return sessionStorage.getItem(INTRO_KEY) === "1";
  } catch {
    return false;
  }
}
function markIntroPlayed() {
  try {
    sessionStorage.setItem(INTRO_KEY, "1");
  } catch {
    /* ignore */
  }
}

/**
 * Cards fade up in sequence on first load, once per session (`stagger .03`). Reduced motion:
 * a single 150 ms fade, no movement. `ready` is false until there are cards to show.
 */
export function useGridIntro(ref: RefObject<HTMLElement | null>, ready: boolean) {
  const done = useRef(false);
  useGSAP(
    () => {
      const root = ref.current;
      if (!root || !ready || done.current) return;
      done.current = true;
      if (introPlayed()) return;
      markIntroPlayed();
      const cards = Array.from(root.querySelectorAll<HTMLElement>("[data-flip-id]"));
      if (!cards.length) return;
      const m = matchMotion({
        full: () => {
          gsap.from(cards, { opacity: 0, y: 14, duration: DUR.lg, ease: EASE.out, stagger: 0.03, clearProps: "opacity,transform" });
        },
        reduced: () => {
          gsap.from(cards, { opacity: 0, duration: DUR.xs, clearProps: "opacity" });
        },
      });
      return () => m.revert();
    },
    { scope: ref, dependencies: [ready] },
  );
}

/**
 * Card hover: thumbnail scales to 1.04 and the card lifts 2 px (.25 s expo.out). Only on devices
 * that can hover and only without a reduced-motion preference. Focus within the card does the same.
 */
export function useCardHover(cardRef: RefObject<HTMLElement | null>, thumbSelector = "[data-thumb]") {
  useGSAP(
    () => {
      const card = cardRef.current;
      if (!card) return;
      const mm = gsap.matchMedia();
      mm.add("(hover: hover) and (prefers-reduced-motion: no-preference)", () => {
        const thumb = card.querySelector<HTMLElement>(thumbSelector);
        const over = () => {
          if (thumb) gsap.to(thumb, { scale: 1.04, duration: 0.25, ease: EASE.out, overwrite: "auto" });
          gsap.to(card, { y: -2, duration: 0.25, ease: EASE.out, overwrite: "auto" });
        };
        const out = () => {
          if (thumb) gsap.to(thumb, { scale: 1, duration: 0.25, ease: EASE.out, overwrite: "auto" });
          gsap.to(card, { y: 0, duration: 0.25, ease: EASE.out, overwrite: "auto" });
        };
        card.addEventListener("pointerenter", over);
        card.addEventListener("pointerleave", out);
        card.addEventListener("focusin", over);
        card.addEventListener("focusout", out);
        return () => {
          card.removeEventListener("pointerenter", over);
          card.removeEventListener("pointerleave", out);
          card.removeEventListener("focusin", over);
          card.removeEventListener("focusout", out);
          gsap.set([card, thumb].filter((n): n is HTMLElement => !!n), { clearProps: "transform" });
        };
      });
      return () => mm.revert();
    },
    { scope: cardRef },
  );
}
