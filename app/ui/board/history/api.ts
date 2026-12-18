/**
 * Version history data layer (room.ts: GET /api/board/history, GET /api/board/history/:id,
 * POST /api/board/restore). Read-only except `useRestore`, which the server refuses for viewers.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BootConfig } from "../../../../shared/api";
import { apiUrl, request } from "../api";

type Cfg = Pick<BootConfig, "board" | "key">;

export interface SnapshotMeta {
  id: number;
  at: number;
  by: string;
  count: number;
}

export interface SnapshotDetail extends SnapshotMeta {
  elements: Array<Record<string, unknown>>;
}

export interface RestoreResponse {
  ok: boolean;
  seq: number;
  undoSnapshotId: number;
  snapshotId: number;
  by: string;
}

export const historyKey = (cfg: Cfg) => ["board-history", cfg.board] as const;
export const snapshotKey = (cfg: Cfg, id: number) => ["board-snapshot", cfg.board, id] as const;

export function useHistory(cfg: Cfg, enabled: boolean) {
  return useQuery({
    queryKey: historyKey(cfg),
    enabled,
    staleTime: 0,
    queryFn: async () => (await request<{ snapshots: SnapshotMeta[] }>(apiUrl(cfg, "/api/board/history"))).snapshots,
  });
}

export function useSnapshot(cfg: Cfg, id: number | null) {
  return useQuery({
    queryKey: snapshotKey(cfg, id ?? 0),
    enabled: id != null,
    // Snapshots are immutable, so keep them for the session.
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    queryFn: () => request<SnapshotDetail>(apiUrl(cfg, `/api/board/history/${id}`)),
  });
}

export function useRestore(cfg: Cfg) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (snapshotId: number) => request<RestoreResponse>(apiUrl(cfg, "/api/board/restore"), "POST", { snapshotId }),
    onSettled: () => qc.invalidateQueries({ queryKey: historyKey(cfg) }),
  });
}
