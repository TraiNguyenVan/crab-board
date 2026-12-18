/**
 * Data layer for the boards page: the signed-in list from /api/me (first page comes from
 * window.__HOME), live counts, and create / rename / delete / leave against the existing API.
 */
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { BoardSummary, CreateBoardResponse, HomeConfig, LiveCountsResponse, MeResponse } from "../../shared/api";
import { ApiError, apiUrl, request } from "../ui/board/api";
import { useToast } from "../ui/Toast";

export const meKey = ["me"] as const;
export const liveKey = ["boards-live"] as const;

const bare = (board: string) => ({ board, key: "" });

export function useMe(home: HomeConfig) {
  return useQuery({
    queryKey: meKey,
    queryFn: () => request<MeResponse>("/api/me"),
    initialData: (): MeResponse => ({ user: null, boards: home.boards, owned: home.owned, cap: home.cap }),
    initialDataUpdatedAt: Date.now(),
    staleTime: 10_000,
  });
}

/** GET /api/boards/live. Anything but a JSON object of numbers (404 before stage 3 ships, 500, offline) means "no counts". */
export async function fetchLive(): Promise<LiveCountsResponse> {
  try {
    const res = await fetch("/api/boards/live", { credentials: "same-origin" });
    if (!res.ok) return {};
    const body: unknown = await res.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return {};
    const out: LiveCountsResponse = {};
    for (const [k, v] of Object.entries(body)) if (typeof v === "number" && v > 0) out[k] = v;
    return out;
  } catch {
    return {};
  }
}

/** Polled every 20 s while the tab is visible (react-query pauses polling in a hidden tab). */
export function useLiveCounts() {
  return useQuery({
    queryKey: liveKey,
    queryFn: fetchLive,
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
    staleTime: 10_000,
    retry: false,
  });
}

export const thumbUrl = (b: Pick<BoardSummary, "name" | "updatedAt">) => `/api/board/thumb?board=${encodeURIComponent(b.name)}&v=${b.updatedAt || 0}`;

function patchMe(qc: QueryClient, fn: (me: MeResponse) => MeResponse) {
  const prev = qc.getQueryData<MeResponse>(meKey);
  if (prev) qc.setQueryData(meKey, fn(prev));
  return prev;
}

export const withoutBoard = (me: MeResponse, name: string, ownedDelta = 0): MeResponse => ({
  ...me,
  boards: me.boards.filter((b) => b.name !== name),
  owned: typeof me.owned === "number" ? Math.max(0, me.owned + ownedDelta) : me.owned,
});

export function useCreateBoard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { name: string; title: string }) => request<CreateBoardResponse>("/api/boards", "POST", v),
    onSuccess: ({ board }) => {
      patchMe(qc, (me) => ({
        ...me,
        boards: [{ name: board.name, title: board.title, role: "owner", updatedAt: board.updatedAt }, ...me.boards.filter((b) => b.name !== board.name)],
        owned: (me.owned ?? 0) + 1,
      }));
      void qc.invalidateQueries({ queryKey: meKey });
    },
  });
}

export function useRenameBoard() {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: (v: { name: string; title: string }) => request(apiUrl(bare(v.name), "/api/board/rename"), "POST", { title: v.title }),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: meKey });
      return { prev: patchMe(qc, (me) => ({ ...me, boards: me.boards.map((b) => (b.name === v.name ? { ...b, title: v.title } : b)) })) };
    },
    onSuccess: () => toast({ message: "Renamed.", kind: "success" }),
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(meKey, ctx.prev);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: meKey }),
  });
}

/** The server requires `confirm` to equal the board id. */
export function useDeleteBoard() {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: (v: { name: string; confirm: string }) => request(apiUrl(bare(v.name), "/api/board/delete"), "POST", { confirm: v.confirm }),
    onSuccess: (_d, v) => {
      patchMe(qc, (me) => withoutBoard(me, v.name, -1));
      toast({ message: "Board deleted.", kind: "success" });
      void qc.invalidateQueries({ queryKey: meKey });
    },
  });
}

/** Leave = remove yourself from the board. keepalive lets it finish if the tab closes right after. */
export function leaveRequest(board: string, email: string): Promise<unknown> {
  return request(apiUrl(bare(board), "/api/board/member", { email }), "DELETE", undefined, { keepalive: true });
}

export { ApiError };
