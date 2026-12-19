import { z } from "zod";

export const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function prop(raw: unknown, key: string): unknown {
  if (raw == null) return undefined;
  return (raw as Record<string, unknown>)[key];
}

/** Custom Zod error hook: every schema failure carries the legacy message. */
export function zodErrorHook(error: z.ZodError): string {
  return error.issues[0]?.message || "bad request";
}

export type ValidationResult<T> = { ok: true; data: T } | { ok: false; error: string };

export function validate<T>(schema: z.ZodType<T>, input: unknown): ValidationResult<T> {
  const result = schema.safeParse(input);
  if (result.success) return { ok: true, data: result.data };
  return { ok: false, error: zodErrorHook(result.error) };
}

export const credentialBodySchema = z.preprocess(
  (raw) => ({
    credential: prop(raw, "credential"),
    next: prop(raw, "next"),
  }),
  z.object({
    credential: z.unknown().refine((value) => Boolean(value), { message: "missing credential" }),
    next: z.unknown(),
  }),
);

export const createBoardSchema = z.preprocess(
  (raw) => ({
    name: String(prop(raw, "name") || "").toLowerCase(),
    title: prop(raw, "title"),
  }),
  z.object({
    name: z.string().regex(NAME_RE, { message: "board id must be a-z, 0-9, - or _ (max 32)" }),
    title: z.unknown(),
  }),
);

export const renameBoardSchema = z.preprocess(
  (raw) => String(prop(raw, "title") || "").trim().slice(0, 80),
  z.string().min(1, { message: "title cannot be empty" }),
);

export const memberAddSchema = z.preprocess(
  (raw) => ({
    email: String(prop(raw, "email") || "").trim().toLowerCase(),
    role: prop(raw, "role"),
  }),
  z.object({
    email: z.string().regex(EMAIL_RE, { message: "that is not an email address" }),
    role: z.unknown(),
  }),
);

export const inviteBodySchema = z.preprocess(
  (raw) => ({
    role: prop(raw, "role"),
  }),
  z.object({
    role: z.unknown(),
  }),
);

export function deleteBoardSchema(board: string) {
  return z.preprocess(
    (raw) => ({ confirm: prop(raw, "confirm") }),
    z.object({
      confirm: z.literal(board, { message: "type the board id to confirm" }),
    }),
  );
}

export const emailQuerySchema = z.preprocess(
  (value) => String(value || "").trim().toLowerCase(),
  z.string(),
);

export function isNameValid(name: string): boolean {
  return NAME_RE.test(name);
}
