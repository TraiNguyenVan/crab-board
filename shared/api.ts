/**
 * JSON shapes of the HTTP API, as returned today by src/index.js.
 *
 * Owner: lead. Stage 1 must keep every response byte-compatible with these
 * shapes; later stages only add optional fields.
 */

import type { Level } from "./protocol";

export type Role = "owner" | "editor" | "viewer";

export interface SessionUser {
  sub: string;
  email: string;
  name: string;
  picture: string;
}

/** `window.__CFG`, injected by the Worker into the board page. */
export interface BootConfig {
  board: string;
  view: boolean;
  /** The ?k= key from the URL, if any (also stored as the board_key cookie). */
  key: string;
  level: Level;
  role: Role | null;
  canShare: boolean;
  canManage: boolean;
  user: { email: string; name: string; picture: string } | null;
}

/** `window.__HOME`, injected by the Worker into the signed-in boards page (no board in the URL). */
export interface HomeConfig {
  user: { email: string; name: string; picture: string };
  boards: BoardSummary[];
  owned: number;
  cap: number;
  /** One-line notice from the server (e.g. `?error=` or the board-limit message). */
  error: string | null;
}

export interface BoardSummary {
  name: string;
  title: string;
  role: Role;
  updatedAt: number;
  /** Added in stage 3 (activity). */
  lastEditedBy?: string;
  lastEditedAt?: number;
}

/** GET /api/me */
export interface MeResponse {
  user: SessionUser | null;
  boards: BoardSummary[];
  owned?: number;
  cap?: number;
}

export interface Member {
  email: string;
  role: Role;
  name: string;
  picture: string;
}

/** GET /api/board/meta */
export interface BoardMetaResponse {
  board: string;
  title: string;
  owner: string | null;
  role: Role | null;
  level: Level;
  canShare: boolean;
  canManage: boolean;
  signedIn: boolean;
  members: Member[];
}

/** POST/DELETE /api/board/member */
export interface MembersResponse {
  ok: true;
  members: { email: string; role: Role }[];
}

/** POST /api/board/invite */
export interface InviteResponse {
  url: string;
  role: Exclude<Role, "owner">;
  expiresAt: number;
}

/** POST /api/boards */
export interface CreateBoardResponse {
  board: { name: string; title: string; owner: string; members: Record<string, Role>; createdAt: number; updatedAt: number };
}

/** Every error response. `limit` is present on cap errors (429). */
export interface ErrorResponse {
  error: string;
  limit?: number;
}

/** GET /api/boards/live (stage 3): peers currently connected, per board. */
export type LiveCountsResponse = Record<string, number>;
