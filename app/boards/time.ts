/** "just now", "2 min ago", "3 h ago", "yesterday", "5 d ago", then a short date. */
export function timeAgo(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${Math.max(1, m)} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return "yesterday";
  if (d < 30) return `${d} d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** A readable name for an editor: their profile name, else the part of the email before "@". */
export function shortName(email: string, name?: string | null): string {
  const n = (name || "").trim();
  if (n) return n.split(/\s+/)[0]!;
  return email.split("@")[0] || email;
}
