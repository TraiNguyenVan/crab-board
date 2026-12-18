/**
 * Contracts between the board page (Codex-B, app/board/**) and the UI kit
 * (Sonnet, app/ui/**). Owner: lead. Propose changes in your report.
 */
import type { BootConfig } from "../shared/api";

/** Connection state shown in the top-right status (replaces reading #hud). */
export type ConnStatus = "connecting" | "live" | "saving" | "saved" | "offline" | "readonly" | "error";

export type Theme = "light" | "dark";

/** Rendered by the board page inside Excalidraw's renderTopRightUI slot. */
export interface TopRightProps {
  cfg: BootConfig;
  status: ConnStatus;
  theme: Theme;
  /** Epoch ms of the last confirmed save, for "Saved · 2s ago". */
  lastSavedAt: number | null;
}

/** Full-screen notice when the board was deleted or access was removed. */
export interface BoardGoneProps {
  theme: Theme;
}
