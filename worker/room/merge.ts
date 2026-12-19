/**
 * Pure element merge rules shared by the room and its tests.
 *
 * The merge follows Excalidraw's reconcileElements: a higher `version` wins,
 * and on a version tie the lower `versionNonce` wins. Only incoming elements
 * that win are returned so the caller can persist and broadcast them.
 */
import type { El } from "../../shared/protocol";
import { incomingWins } from "../../shared/protocol";
export { incomingWins };

export interface StoredVersion {
  version: number;
  versionNonce: number;
}

function finiteInt(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

/** Normalize an untrusted element while preserving every extra field. */
export function normalizeEl(raw: unknown): El | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id) return null;
  const el = { ...obj } as El;
  el.id = obj.id;
  el.version = finiteInt(obj.version);
  el.versionNonce = finiteInt(obj.versionNonce);
  if (obj.isDeleted !== undefined) el.isDeleted = Boolean(obj.isDeleted);
  return el;
}

export function storedVersionOf(el: Pick<El, "version" | "versionNonce">): StoredVersion {
  return { version: finiteInt(el.version), versionNonce: finiteInt(el.versionNonce) };
}

/**
 * Merge an incoming patch against the stored versions.
 *
 * `stored` maps element id -> the currently stored version metadata.
 * The result contains each winning element once, in the order it first won.
 * A losing element (including an equal version+nonce duplicate) is dropped.
 */
export function mergePatch(
  stored: Map<string, StoredVersion> | Record<string, StoredVersion>,
  incoming: readonly unknown[],
): El[] {
  const storedMap = stored instanceof Map ? stored : new Map(Object.entries(stored));
  const winners = new Map<string, El>();
  const order: string[] = [];

  for (const raw of incoming) {
    const el = normalizeEl(raw);
    if (!el) continue;
    const previousWinner = winners.get(el.id);
    const current = previousWinner ? storedVersionOf(previousWinner) : storedMap.get(el.id);
    if (!incomingWins(current, el)) continue;
    if (!winners.has(el.id)) order.push(el.id);
    winners.set(el.id, el);
  }

  return order.map((id) => winners.get(id)!);
}

/** Alias kept for callers that think in terms of elements rather than patches. */
export const mergeElements = mergePatch;
