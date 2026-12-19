/**
 * WebSocket protocol between the board page and the BoardRoom Durable Object.
 *
 * Owner: lead. Agents propose changes in their report; do not edit directly.
 *
 * v1 is today's protocol (whole-scene saves, last writer wins). It stays
 * supported until one release after stage 3 ships, so tabs left open on the
 * old client keep working.
 *
 * v2 is opened with `/api/ws?board=<id>&v=2` (plus `&k=` for key links) and
 * syncs per element: clients send only changed elements, the room merges by
 * version with the same tie-break as Excalidraw's reconcileElements.
 */

export type Level = "edit" | "view";

/**
 * Minimal structural view of an Excalidraw element. The room never needs more
 * than these fields; everything else is carried through untouched.
 */
export interface El {
  id: string;
  version: number;
  versionNonce: number;
  isDeleted?: boolean;
  updated?: number;
  [key: string]: unknown;
}

/** Excalidraw BinaryFileData, as stored by the v1 room inside the scene. */
export interface FileData {
  id: string;
  mimeType: string;
  dataURL: string;
  created: number;
  lastRetrieved?: number;
}
export type Files = Record<string, FileData>;

// ----------------------------------------------------------------------- v1

export type V1ClientMsg =
  | { type: "save"; elements: El[]; files?: Files; appState?: Record<string, unknown> }
  | { type: "ping" };

export type V1ServerMsg =
  | { type: "init"; level: Level; rev: string; elements: El[]; files: Files; appState: Record<string, unknown> }
  | { type: "scene"; rev: string; elements: El[]; files: Files }
  | { type: "saved"; rev: string }
  | { type: "error"; error: string }
  | { type: "deleted" }
  | { type: "pong" };

// ----------------------------------------------------------------------- v2

export interface Peer {
  /** Per-socket id (a user with two tabs is two peers). */
  id: string;
  name: string;
  /** Hex colour, hashed from the email; random for guests. */
  color: string;
  picture?: string;
  level: Level;
  /** True for key-link visitors without a Google session. */
  guest: boolean;
}

export type CursorTool = "pointer" | "laser";

/** Client -> room. */
export type C2S =
  /** Changed elements only. Deletions are sent as elements with isDeleted: true. */
  | { type: "patch"; elements: El[] }
  /** Scene coordinates. Clients send at most 20 per second; the room caps at 25. */
  | { type: "cursor"; x: number; y: number; tool: CursorTool; sel?: string[] }
  /** Stop showing my cursor (pointer left the canvas or tab hidden). */
  | { type: "idle" }
  | { type: "ping" };

/** Room -> client. */
export type S2C =
  | {
      type: "init";
      v: 2;
      level: Level;
      /** Monotonic per room; increases on every accepted patch. */
      seq: number;
      elements: El[];
      /** Ids of files stored in the room; fetch with GET /api/file. */
      fileIds: string[];
      appState: Record<string, unknown>;
      you: Peer;
      peers: Peer[];
    }
  /** Only the elements that won the merge. `from` is the sender's peer id. */
  | { type: "patch"; seq: number; from: string; elements: El[] }
  /** Sent to the author of a patch once it is stored. */
  | { type: "ack"; seq: number }
  | { type: "peer-join"; peer: Peer }
  | { type: "peer-leave"; id: string }
  | { type: "cursor"; id: string; x: number; y: number; tool: CursorTool; sel?: string[] }
  | { type: "idle"; id: string }
  /** A history snapshot was restored; a `patch` with the restored elements follows. */
  | { type: "restored"; seq: number; snapshotId: number; by: string }
  | { type: "deleted" }
  | { type: "error"; error: string }
  | { type: "pong" };

/** Close code the room uses when the board was deleted. */
export const CLOSE_BOARD_DELETED = 4404;

/**
 * Merge rule shared by room and client tests: does `incoming` replace `stored`?
 * Same tie-break as Excalidraw's reconcileElements (lower versionNonce wins a tie).
 */
export function incomingWins(stored: Pick<El, "version" | "versionNonce"> | undefined, incoming: Pick<El, "version" | "versionNonce">): boolean {
  if (!stored) return true;
  if (incoming.version !== stored.version) return incoming.version > stored.version;
  return incoming.versionNonce < stored.versionNonce;
}

/** Match Excalidraw's fractional stacking order, retaining legacy unindexed slots. */
export function sceneOrder(elements: El[]): El[] {
  const indexed = (el: El): el is El & { index: string } => typeof el.index === "string" && !!el.index;
  const ordered = elements.filter(indexed);
  if (ordered.length < 2) return elements;
  ordered.sort((a, b) => {
    if (a.index !== b.index) return a.index < b.index ? -1 : 1;
    return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
  });
  let i = 0;
  return elements.map(el => indexed(el) ? ordered[i++]! : el);
}
