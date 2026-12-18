/** Board id rule: same as the server (worker/validation.ts NAME_RE). */
export const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const ID_RULE = "Use a–z, 0–9, dash or underscore (up to 32), starting with a letter or number.";

/** `My Plan` → `my-plan`. Accents are folded (`Café` → `cafe`); the result always fits the id rule or is "". */
export function slugify(title: string): string {
  const s = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[-_]+/, "")
    .slice(0, 32)
    .replace(/[-_]+$/, "");
  return s;
}

/** null when fine, otherwise the message to show under the id field. */
export function idProblem(id: string, existing: readonly string[] = []): string | null {
  if (!id) return "Enter a board id.";
  if (!NAME_RE.test(id)) return ID_RULE;
  if (existing.includes(id)) return "You already have a board with that id.";
  return null;
}
