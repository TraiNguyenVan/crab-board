/** Pure formatting for the timeline (no DOM, unit-tested). */
export function snapshotLabel(s: { at: number }, now = Date.now()): string {
  const d = new Date(s.at);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return sameDay ? `Today, ${time}` : `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}
