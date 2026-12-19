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

/** Cap on ids echoed back in an invalid-patch error. */
export const MAX_INVALID_IDS = 20;

export interface PatchLimits {
  maxElements: number;
  maxElementBytes: number;
  maxPatchBytes: number;
}

/**
 * v2 patches carry only changed elements and are small enough for clients to
 * split when rejected, so they stay tightly bounded.
 */
export const MAX_PATCH_ELEMENTS = 2000;
export const MAX_ELEMENT_BYTES = 128 * 1024;
export const MAX_PATCH_BYTES = 2 * 1024 * 1024;
export const V2_PATCH_LIMITS: PatchLimits = {
  maxElements: MAX_PATCH_ELEMENTS,
  maxElementBytes: MAX_ELEMENT_BYTES,
  maxPatchBytes: MAX_PATCH_BYTES,
};

/**
 * v1 saves resend the whole scene, so legacy boards with thousands of
 * elements and several MiB of JSON must keep working. The outer raw frame
 * and the files/appState carried alongside stay bounded separately.
 */
export const MAX_V1_PATCH_ELEMENTS = 20_000;
export const MAX_V1_ELEMENT_BYTES = 512 * 1024;
export const MAX_V1_PATCH_BYTES = 6 * 1024 * 1024;
export const V1_PATCH_LIMITS: PatchLimits = {
  maxElements: MAX_V1_PATCH_ELEMENTS,
  maxElementBytes: MAX_V1_ELEMENT_BYTES,
  maxPatchBytes: MAX_V1_PATCH_BYTES,
};
export const MAX_V1_FILES = 500;
export const MAX_V1_FILES_BYTES = 8 * 1024 * 1024;
export const MAX_V1_APP_STATE_BYTES = 256 * 1024;
/** Raw v1 save bounds: JSON body over HTTP and WebSocket frames over WS. */
export const MAX_V1_SAVE_BYTES = 16 * 1024 * 1024;
/** Raw v2 WebSocket frame bound (the patch itself is already capped at 2 MiB). */
export const MAX_V2_MESSAGE_BYTES = 4 * 1024 * 1024;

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

export type PatchValidation =
  | { ok: true; elements: El[] }
  | {
      ok: false;
      error: "invalid-patch";
      /** Ids of individually invalid elements, bounded and de-duplicated. */
      invalidIds?: string[];
      /** An aggregate limit was hit; v2 clients should send smaller batches. */
      split?: boolean;
    };

function pushInvalidId(ids: string[], seen: Set<string>, id: string | null): void {
  if (!id || ids.length >= MAX_INVALID_IDS || seen.has(id)) return;
  seen.add(id);
  ids.push(id);
}

/**
 * Strict validation for incoming patches:
 * - at most `limits.maxElements` elements;
 * - each has a non-empty bounded id and safe integer version/versionNonce;
 * - each serialized element is within `limits.maxElementBytes` UTF-8;
 * - the serialized elements array, including brackets and commas, is within
 *   `limits.maxPatchBytes` UTF-8.
 *
 * Individual element violations report `invalidIds`; aggregate violations
 * report `split` so a v2 client can retry in smaller batches. The optional
 * exception is used only for v1 whole-scene saves and may omit an individually
 * invalid element when the caller proves it is unchanged from stored legacy
 * payload. Aggregate byte and element-count limits still apply to every raw
 * element.
 */
export function validatePatch(
  raw: unknown,
  limits: PatchLimits = V2_PATCH_LIMITS,
  isUnchangedStoredLegacy?: (raw: unknown, serialized: string) => boolean,
): PatchValidation {
  if (!Array.isArray(raw)) return { ok: false, error: "invalid-patch" };
  if (raw.length > limits.maxElements) return { ok: false, error: "invalid-patch", split: true };

  const elements: El[] = [];
  const invalidIds: string[] = [];
  const seenInvalid = new Set<string>();
  let totalBytes = 2; // serialized array brackets
  let oversized = false;
  let hasInvalid = false;

  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(item);
    } catch {
      // Cycles cannot arrive through JSON, but callers of this validator may
      // still pass them; a failed array element is invalid and sizes as null.
    }
    const itemJson = serialized ?? "null";
    totalBytes += utf8Bytes(itemJson) + (index > 0 ? 1 : 0);
    if (totalBytes > limits.maxPatchBytes) oversized = true;

    if (!item || typeof item !== "object" || Array.isArray(item)) {
      if (typeof serialized === "string" && isUnchangedStoredLegacy?.(item, serialized)) continue;
      hasInvalid = true;
      continue;
    }
    const obj = item as Record<string, unknown>;
    const id =
      typeof obj.id === "string" && obj.id && utf8Bytes(obj.id) <= MAX_ELEMENT_ID_BYTES ? obj.id : null;
    let valid =
      id !== null &&
      validVersion(obj.version, MAX_VERSION) &&
      validVersion(obj.versionNonce, MAX_VERSION_NONCE) &&
      (obj.isDeleted === undefined || typeof obj.isDeleted === "boolean");
    if (valid) {
      if (typeof serialized !== "string") {
        valid = false;
      } else {
        const size = utf8Bytes(serialized);
        if (size > limits.maxElementBytes) {
          valid = false;
        }
      }
    }
    const el = valid ? normalizeEl(item) : null;
    if (!el) {
      if (typeof serialized === "string" && isUnchangedStoredLegacy?.(item, serialized)) continue;
      hasInvalid = true;
      pushInvalidId(invalidIds, seenInvalid, id);
      continue;
    }
    elements.push(el);
  }

  const hints = invalidIds.length ? { invalidIds } : {};
  if (oversized) {
    return { ok: false, error: "invalid-patch", split: true, ...hints };
  }
  if (hasInvalid) return { ok: false, error: "invalid-patch", ...hints };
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
