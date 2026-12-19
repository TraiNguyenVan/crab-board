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

/** Incoming patch safety limits. Stored scenes keep their legacy values. */
export const MAX_VERSION = 0x7fffffff;
export const MAX_VERSION_NONCE = 0x7fffffff;
export const MAX_ELEMENT_ID_BYTES = 256;
export const MAX_PATCH_ELEMENTS = 2000;
export const MAX_ELEMENT_BYTES = 128 * 1024;
export const MAX_PATCH_BYTES = 2 * 1024 * 1024;

const encoder = new TextEncoder();

function finiteInt(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

function validVersion(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

/**
 * Normalize an untrusted element while preserving every extra field.
 * This stays permissive for legacy stored scenes; incoming network patches
 * are checked with validatePatch before they reach the merge.
 */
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

export type PatchValidation = { ok: true; elements: El[] } | { ok: false; error: "invalid-patch" };

/**
 * Strict validation for incoming v1/v2 patches:
 * - at most MAX_PATCH_ELEMENTS elements;
 * - each has a non-empty bounded id and safe integer version/versionNonce;
 * - each serialized element is within MAX_ELEMENT_BYTES UTF-8;
 * - the whole serialized elements array is within MAX_PATCH_BYTES UTF-8.
 */
export function validatePatch(raw: unknown): PatchValidation {
  if (!Array.isArray(raw) || raw.length > MAX_PATCH_ELEMENTS) {
    return { ok: false, error: "invalid-patch" };
  }
  const elements: El[] = [];
  let totalBytes = 0;
  const invalid: PatchValidation = { ok: false, error: "invalid-patch" };
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return invalid;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id !== "string" || !obj.id || utf8Bytes(obj.id) > MAX_ELEMENT_ID_BYTES) {
      return invalid;
    }
    if (!validVersion(obj.version, MAX_VERSION)) return invalid;
    if (!validVersion(obj.versionNonce, MAX_VERSION_NONCE)) return invalid;
    if (obj.isDeleted !== undefined && typeof obj.isDeleted !== "boolean") return invalid;
    let serialized: string;
    try {
      serialized = JSON.stringify(item);
    } catch {
      return invalid;
    }
    if (typeof serialized !== "string") return invalid;
    const size = utf8Bytes(serialized);
    if (size > MAX_ELEMENT_BYTES) return invalid;
    totalBytes += size;
    if (totalBytes > MAX_PATCH_BYTES) return invalid;
    const el = normalizeEl(item);
    if (!el) return invalid;
    elements.push(el);
  }
  try {
    const serializedPatch = JSON.stringify(raw);
    if (typeof serializedPatch !== "string" || utf8Bytes(serializedPatch) > MAX_PATCH_BYTES) {
      return invalid;
    }
  } catch {
    return invalid;
  }
  return { ok: true, elements };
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
