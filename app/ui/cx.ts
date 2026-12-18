export type ClassValue = string | false | null | undefined;
export const cx = (...v: ClassValue[]): string => v.filter(Boolean).join(" ");

/** Focus ring shared by every interactive element (also forced via data-force="focus" in the gallery). */
export const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
