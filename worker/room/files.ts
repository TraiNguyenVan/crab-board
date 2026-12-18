/**
 * File upload validation and SVG thumbnail sanitizing.
 */
import type { FileData } from "../../shared/protocol";

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_THUMB_BYTES = 80 * 1024;

export const THUMB_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

export interface StoredFileBody {
  mimeType: string;
  dataURL: string;
  created: number;
  [key: string]: unknown;
}

/** Validate the JSON body of PUT /api/file. Extra fields are preserved. */
export function parseFileBody(raw: unknown): StoredFileBody | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.mimeType !== "string" || !obj.mimeType) return null;
  if (typeof obj.dataURL !== "string") return null;
  const created = typeof obj.created === "number" ? obj.created : Number(obj.created);
  if (!Number.isFinite(created)) return null;
  return { ...obj, mimeType: obj.mimeType, dataURL: obj.dataURL, created };
}

/** Coerce a legacy FileData entry into the stored JSON body shape. */
export function legacyFileBody(file: unknown, fallbackId: string): StoredFileBody | null {
  if (!file || typeof file !== "object" || Array.isArray(file)) return null;
  const obj = file as Record<string, unknown>;
  const mimeType = typeof obj.mimeType === "string" && obj.mimeType ? obj.mimeType : "application/octet-stream";
  const dataURL = typeof obj.dataURL === "string" ? obj.dataURL : "";
  const created = typeof obj.created === "number" && Number.isFinite(obj.created) ? obj.created : 0;
  const id = typeof obj.id === "string" && obj.id ? obj.id : fallbackId;
  return { ...obj, id, mimeType, dataURL, created };
}

export function fileFromLegacy(file: unknown, fallbackId: string): FileData | null {
  const body = legacyFileBody(file, fallbackId);
  if (!body) return null;
  return body as unknown as FileData;
}

const BAD_SVG_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "script", re: /<\s*(?:[a-z0-9_-]+:)?script\b/i },
  { name: "event attribute", re: /(?:^|[\s"'/])on[a-z0-9_-]*\s*=/i },
  { name: "javascript url", re: /javascript\s*:/i },
  { name: "foreignObject", re: /<\s*(?:[a-z0-9_-]+:)?foreignobject\b/i },
];

/** Returns the first rejected pattern name, or null when the SVG is safe. */
export function svgRejection(svg: string): string | null {
  for (const { name, re } of BAD_SVG_PATTERNS) {
    if (re.test(svg)) return name;
  }
  return null;
}

export function isSafeSvg(svg: string): boolean {
  return svgRejection(svg) === null;
}

export function svgLooksLikeSvg(svg: string): boolean {
  return /<\s*svg\b/i.test(svg);
}
