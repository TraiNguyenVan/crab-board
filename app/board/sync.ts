/**
 * Browser wiring for the board sync client: socket URLs and WebSocket factory.
 *
 * The v2 client opens `/api/ws?board=<id>[&k=<key>]&v=2`. A v1 room ignores
 * `v=2` and replies with a v1 init; `useBoardSocket` then falls back to
 * `LegacySync` (which speaks v1 whole-scene saves) until the server is on v2.
 */
import type { BootConfig } from "../../shared/api";
import type { SocketLike } from "./v2-client";

export function boardSocketUrl(cfg: Pick<BootConfig, "board" | "key">, opts: { v2?: boolean } = {}): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const params = new URLSearchParams({ board: cfg.board });
  if (cfg.key) params.set("k", cfg.key);
  if (opts.v2) params.set("v", "2");
  return `${proto}//${location.host}/api/ws?${params.toString()}`;
}

export function createBrowserSocket(url: string): SocketLike {
  return new WebSocket(url) as unknown as SocketLike;
}
