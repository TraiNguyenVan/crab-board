import type { Handler } from "hono";
import type { BoardSummary, LiveCountsResponse } from "../../shared/api";
import type { AppEnv } from "../access";
import { readSession } from "../auth";
import { json } from "../http";
import { getBoard, regCall } from "../registry-client";
import type { BoardRecord } from "../types";
import { createBoardSchema, validate } from "../validation";

export const me: Handler<AppEnv> = async (c) => {
  const user = await readSession(c.req.raw, c.env);
  if (!user) return json({ user: null, boards: [] });
  const { boards, owned, cap } = await regCall<{
    boards?: BoardSummary[];
    owned?: number;
    cap?: number;
  }>(c.env, "/boards?email=" + encodeURIComponent(user.email.toLowerCase()));
  return json({ user, boards, owned, cap });
};

async function roomPeerCount(env: Env, board: string): Promise<number> {
  const stub = env.ROOM.get(env.ROOM.idFromName(board));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race([
      stub.fetch(new Request("https://room/internal/peers")),
      new Promise<Response>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("peer count timeout")), 500);
      }),
    ]);
    if (!res.ok) return 0;
    const data = (await res.json()) as { count?: unknown };
    const count = Number(data.count);
    return Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  } catch {
    return 0;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const liveCounts: Handler<AppEnv> = async (c) => {
  const user = await readSession(c.req.raw, c.env);
  if (!user) return json({} satisfies LiveCountsResponse);
  let boards: BoardSummary[] = [];
  try {
    const out = await regCall<{ boards?: BoardSummary[] }>(
      c.env,
      "/boards?email=" + encodeURIComponent(String(user.email).toLowerCase()),
    );
    boards = Array.isArray(out.boards) ? out.boards : [];
  } catch {
    boards = [];
  }
  const names = [...new Set(boards.map((b) => b && b.name).filter((n): n is string => !!n))];
  const entries = await Promise.all(
    names.map(async (name) => [name, await roomPeerCount(c.env, name)] as const),
  );
  const counts: LiveCountsResponse = {};
  for (const [name, count] of entries) counts[name] = count;
  return json(counts);
};

export const createBoard: Handler<AppEnv> = async (c) => {
  const user = await readSession(c.req.raw, c.env);
  if (!user) return json({ error: "sign in first" }, 401);
  const body = await c.req.raw.json().catch(() => null);
  const parsed = validate(createBoardSchema, body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const name = parsed.data.name;
  const existing = await getBoard(c.env, name);
  if (existing) return json({ error: "that board id is taken" }, 409);
  const out = await regCall<{ board?: BoardRecord; error?: string; limit?: number }>(c.env, "/board", {
    method: "POST",
    body: JSON.stringify({
      name,
      title: parsed.data.title || name,
      owner: user.email.toLowerCase(),
    }),
  });
  if (out.error) return json({ error: out.error, limit: out.limit }, out.limit ? 429 : 400);
  return json({ board: out.board });
};
