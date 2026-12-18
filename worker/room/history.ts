/**
 * History snapshot scheduling and gzip helpers.
 */
import type { El } from "../../shared/protocol";

export const SNAPSHOT_DELAY_MS = 30_000;
export const SNAPSHOT_INTERVAL_MS = 5 * 60_000;
export const SNAPSHOT_LIMIT = 50;
export const TOMBSTONE_TTL_MS = 7 * 24 * 60 * 60_000;

/** Snapshot immediately when there is no snapshot yet or the last one is over 5 minutes old. */
export function shouldSnapshotNow(now: number, lastSnapAt: number): boolean {
  if (!Number.isFinite(lastSnapAt) || lastSnapAt <= 0) return true;
  return now - lastSnapAt > SNAPSHOT_INTERVAL_MS;
}

export function alarmAt(now: number): number {
  return now + SNAPSHOT_DELAY_MS;
}

export interface SnapshotPayload {
  elements: El[];
}

export function snapshotElements(elements: readonly El[]): El[] {
  return elements.filter((el) => !el.isDeleted);
}

export function snapshotCount(elements: readonly El[]): number {
  return snapshotElements(elements).length;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBytes(input: ArrayBuffer | Uint8Array): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}

async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([toBytes(bytes)]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([toBytes(bytes)]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gzipSnapshot(payload: SnapshotPayload): Promise<Uint8Array> {
  return gzipBytes(encoder.encode(JSON.stringify(payload)));
}

export async function gunzipSnapshot(gz: ArrayBuffer | Uint8Array): Promise<SnapshotPayload> {
  const bytes = await gunzipBytes(toBytes(gz));
  const parsed = JSON.parse(decoder.decode(bytes)) as SnapshotPayload | El[];
  if (Array.isArray(parsed)) return { elements: parsed };
  if (parsed && Array.isArray(parsed.elements)) return { elements: parsed.elements };
  return { elements: [] };
}
