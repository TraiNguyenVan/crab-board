import type { BootConfig, Role, SessionUser } from "../shared/api";
import type { Level } from "../shared/protocol";

export type { BootConfig, Level, Role, SessionUser };

export interface SessionPayload extends SessionUser {
  exp?: number;
  [key: string]: unknown;
}

export interface BoardRecord {
  name: string;
  title: string;
  owner: string;
  members: Record<string, string>;
  createdAt: number;
  updatedAt: number;
  /** Added in stage 3 (activity); absent until the room reports a change. */
  lastEditedBy?: string;
  lastEditedAt?: number;
}

export interface UserRecord {
  sub: string;
  email: string;
  name: string;
  picture: string;
  first: number;
  last: number;
}

export interface InviteRecord {
  token: string;
  board: string;
  role: string;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
}

export interface SceneDoc {
  rev: string;
  elements: unknown[];
  files: Record<string, unknown>;
  appState?: unknown;
  [key: string]: unknown;
}

export interface SceneView extends SceneDoc {
  appState: Record<string, unknown>;
}
