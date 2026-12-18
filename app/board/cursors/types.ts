import type { CursorTool } from "../../../shared/protocol";

/** A remote peer's latest cursor position, in scene coordinates. */
export interface RemoteCursor {
  id: string;
  x: number;
  y: number;
  tool: CursorTool;
  sel?: string[];
  /** Timestamp (ms) when the update was received. */
  at: number;
  /** Monotonic update counter for this cursor (used to detect new samples). */
  n: number;
}
