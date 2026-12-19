import type { Handler } from "hono";
import type { BoardSummary } from "../../shared/api";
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
