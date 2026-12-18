/**
 * Tiny fuzzy matcher for the command palette. Pure (no DOM) so it is unit-tested.
 * Subsequence match, case-insensitive; rewards word starts, consecutive runs and
 * early matches, penalises gaps. Returns null when `query` is not a subsequence.
 */
export interface FuzzyMatch {
  score: number;
  /** Indices of matched characters in the target (for highlighting). */
  indices: number[];
}

const isBoundary = (s: string, i: number) => i === 0 || /[\s\-_/.:]/.test(s[i - 1]!);

export function fuzzyMatch(query: string, target: string): FuzzyMatch | null {
  const q = query.trim().toLowerCase().replace(/\s+/g, "");
  if (!q) return { score: 0, indices: [] };
  const t = target.toLowerCase();
  if (q.length > t.length) return null;

  // Exact substring beats any scattered match.
  const at = t.indexOf(q);
  if (at >= 0) {
    const indices = Array.from({ length: q.length }, (_, i) => at + i);
    return { score: 1000 + (isBoundary(t, at) ? 200 : 0) - at - (t.length - q.length) * 0.1, indices };
  }

  const indices: number[] = [];
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi]!;
    let found = -1;
    for (let j = ti; j < t.length; j++) {
      if (t[j] === ch) {
        found = j;
        break;
      }
    }
    if (found < 0) return null;
    score += 10;
    if (found === prev + 1) score += 15;
    if (isBoundary(t, found)) score += 12;
    score -= Math.min(found - ti, 8);
    indices.push(found);
    prev = found;
    ti = found + 1;
  }
  return { score, indices };
}

export interface Searchable {
  label: string;
  /** Extra words that also match (e.g. "share" for Invite). Weighted lower than the label. */
  keywords?: readonly string[];
}

export interface Ranked<T> {
  item: T;
  score: number;
  indices: number[];
}

/** Filter and rank. Empty query keeps the input order. Ties keep the input order (stable). */
export function fuzzyFilter<T extends Searchable>(query: string, items: readonly T[]): Ranked<T>[] {
  if (!query.trim()) return items.map((item) => ({ item, score: 0, indices: [] }));
  const out: Array<Ranked<T> & { order: number }> = [];
  items.forEach((item, order) => {
    const label = fuzzyMatch(query, item.label);
    if (label) {
      out.push({ item, score: label.score + 100, indices: label.indices, order });
      return;
    }
    let best: FuzzyMatch | null = null;
    for (const k of item.keywords ?? []) {
      const m = fuzzyMatch(query, k);
      if (m && (!best || m.score > best.score)) best = m;
    }
    if (best) out.push({ item, score: best.score, indices: [], order });
  });
  out.sort((a, b) => b.score - a.score || a.order - b.order);
  return out.map(({ item, score, indices }) => ({ item, score, indices }));
}
