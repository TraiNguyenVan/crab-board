/**
 * Data layer for the board overlay: typed fetch helpers and TanStack Query hooks against
 * the existing API (shared/api.ts). Requests carry ?board=<id> and ?k=<key> when the
 * page was opened with a key link, like crab-ui.js did.
 */
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { BoardMetaResponse, BootConfig, ErrorResponse, InviteResponse, MeResponse, Member, MembersResponse, Role } from "../../../shared/api";
import { useToast } from "../Toast";

/** Navigation seam so the gallery (and tests) can intercept redirects. */
export const nav = {
  go: (url: string) => {
    window.location.assign(url);
  },
};

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const apiUrl = (cfg: Pick<BootConfig, "board" | "key">, path: string, extra: Record<string, string> = {}) => {
  const q = new URLSearchParams({ board: cfg.board, ...extra });
  if (cfg.key) q.set("k", cfg.key);
  return `${path}?${q}`;
};

export async function request<T>(url: string, method = "GET", body?: unknown, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("You look to be offline. Check your connection and try again.", 0);
  }
  const json = (await res.json().catch(() => ({}))) as Partial<ErrorResponse> & T;
  if (!res.ok) throw new ApiError(json.error || `Request failed (${res.status}).`, res.status);
  return json;
}

type Cfg = Pick<BootConfig, "board" | "key">;
export type EditableRole = Exclude<Role, "owner">;

export const metaKey = (cfg: Cfg) => ["board-meta", cfg.board] as const;

export function useBoardMeta(cfg: Cfg) {
  return useQuery({
    queryKey: metaKey(cfg),
    queryFn: () => request<BoardMetaResponse>(apiUrl(cfg, "/api/board/meta")),
    staleTime: 10_000,
  });
}

/** Apply `fn` to the cached meta; returns the previous value for rollback. */
function patchMeta(qc: QueryClient, cfg: Cfg, fn: (m: BoardMetaResponse) => BoardMetaResponse) {
  const prev = qc.getQueryData<BoardMetaResponse>(metaKey(cfg));
  if (prev) qc.setQueryData(metaKey(cfg), fn(prev));
  return prev;
}

const rollback = (qc: QueryClient, cfg: Cfg, prev: BoardMetaResponse | undefined) => {
  if (prev) qc.setQueryData(metaKey(cfg), prev);
};

export function useRename(cfg: Cfg) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: (title: string) => request(apiUrl(cfg, "/api/board/rename"), "POST", { title }),
    onMutate: async (title) => {
      await qc.cancelQueries({ queryKey: metaKey(cfg) });
      return { prev: patchMeta(qc, cfg, (m) => ({ ...m, title })) };
    },
    onSuccess: (_d, title) => {
      document.title = `${title} · Crab Board`;
      toast({ message: "Renamed.", kind: "success" });
    },
    onError: (e, _t, ctx) => {
      rollback(qc, cfg, ctx?.prev);
      toast({ message: e.message || "Could not rename.", kind: "error" });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: metaKey(cfg) }),
  });
}

interface MemberVars {
  email: string;
  role: EditableRole;
}

/** Add a member or change their role (the endpoint is an upsert). Optimistic. */
export function useSetMember(cfg: Cfg, opts: { onDone?: (v: MemberVars) => void; quiet?: boolean } = {}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: (v: MemberVars) => request<MembersResponse>(apiUrl(cfg, "/api/board/member"), "POST", v),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: metaKey(cfg) });
      return {
        prev: patchMeta(qc, cfg, (m) => {
          const exists = m.members.some((x) => x.email === v.email);
          const members: Member[] = exists
            ? m.members.map((x) => (x.email === v.email ? { ...x, role: v.role } : x))
            : [...m.members, { email: v.email, role: v.role, name: "", picture: "" }];
          return { ...m, members };
        }),
      };
    },
    onSuccess: (_d, v) => {
      opts.onDone?.(v);
      if (!opts.quiet) toast({ message: "Saved.", kind: "success", id: "member-saved" });
    },
    onError: (e, _v, ctx) => {
      rollback(qc, cfg, ctx?.prev);
      toast({ message: e.message || "Could not save.", kind: "error" });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: metaKey(cfg) }),
  });
}

/** Remove a member. Optimistic; the toast offers Undo, which re-adds them with the same role. */
export function useRemoveMember(cfg: Cfg) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const readd = useSetMember(cfg, { quiet: true });
  return useMutation({
    mutationFn: (m: Member) => request<MembersResponse>(apiUrl(cfg, "/api/board/member", { email: m.email }), "DELETE"),
    onMutate: async (m) => {
      await qc.cancelQueries({ queryKey: metaKey(cfg) });
      return { prev: patchMeta(qc, cfg, (meta) => ({ ...meta, members: meta.members.filter((x) => x.email !== m.email) })) };
    },
    onSuccess: (_d, m) => {
      toast({
        message: `Removed ${m.email}.`,
        id: `removed-${m.email}`,
        action: { label: "Undo", onAction: () => m.role !== "owner" && readd.mutate({ email: m.email, role: m.role }) },
      });
    },
    onError: (e, _m, ctx) => {
      rollback(qc, cfg, ctx?.prev);
      toast({ message: e.message || "Could not remove.", kind: "error" });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: metaKey(cfg) }),
  });
}

export function useCreateInvite(cfg: Cfg) {
  return useMutation({ mutationFn: (role: EditableRole) => request<InviteResponse>(apiUrl(cfg, "/api/board/invite"), "POST", { role }) });
}

export function useDeleteBoard(cfg: Cfg) {
  const { toast } = useToast();
  return useMutation({
    mutationFn: (confirm: string) => request(apiUrl(cfg, "/api/board/delete"), "POST", { confirm }),
    onSuccess: () => nav.go("/"),
    onError: (e) => toast({ message: e.message || "Could not delete.", kind: "error" }),
  });
}

export function useLeaveBoard(cfg: Cfg & { user: BootConfig["user"] }) {
  const { toast } = useToast();
  return useMutation({
    mutationFn: () => request(apiUrl(cfg, "/api/board/member", { email: cfg.user?.email ?? "" }), "DELETE"),
    onSuccess: () => nav.go("/"),
    onError: (e) => toast({ message: e.message || "Could not leave.", kind: "error" }),
  });
}

export function useLogout() {
  const { toast } = useToast();
  return useMutation({
    mutationFn: () => request("/api/auth/logout", "POST"),
    onSuccess: () => nav.go("/"),
    onError: (e) => toast({ message: e.message || "Could not sign out.", kind: "error" }),
  });
}

/** Rough "2s ago" for the save indicator. */
export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 2) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
}

/* ------------------------------------------------------------------ /api/me (palette boards) */

export const meKey = ["me"] as const;

/** The signed-in user's boards, for "Go to board" in the palette. Only fetched while `enabled`. */
export function useMyBoards(enabled: boolean, signedIn: boolean) {
  return useQuery({
    queryKey: meKey,
    enabled: enabled && signedIn,
    staleTime: 15_000,
    queryFn: () => request<MeResponse>("/api/me"),
  });
}
