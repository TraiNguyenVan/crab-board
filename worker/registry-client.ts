import type { BoardRecord, SessionUser } from "./types";

export function registryStub(env: Env): DurableObjectStub {
  return env.REGISTRY.get(env.REGISTRY.idFromName("global"));
}

export async function regCall<T = unknown>(env: Env, path: string, init?: RequestInit): Promise<T> {
  const res = await registryStub(env).fetch(new Request("https://registry" + path, init));
  return (await res.json()) as T;
}

export async function getBoard(env: Env, name: string): Promise<BoardRecord | null> {
  const { board } = await regCall<{ board?: BoardRecord | null }>(
    env,
    "/board?name=" + encodeURIComponent(name),
  );
  return board ?? null;
}

export async function rememberUser(
  env: Env,
  user: Pick<SessionUser, "sub" | "email" | "name" | "picture">,
): Promise<void> {
  await regCall(env, "/user", {
    method: "POST",
    body: JSON.stringify({ sub: user.sub, email: user.email, name: user.name, picture: user.picture }),
  });
}
