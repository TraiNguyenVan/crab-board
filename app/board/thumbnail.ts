/**
 * Board thumbnail sizing. Pure helpers only (unit tested in workerd, no DOM).
 *
 * `exportToSvg` produces an SVG at the scene size; the client shrinks it to
 * fit 320x200 before PUTting the raw SVG to /api/board/thumb.
 */
export const THUMB_MAX_WIDTH = 320;
export const THUMB_MAX_HEIGHT = 200;

export interface SvgSize {
  width: number;
  height: number;
  scale: number;
}

/** Shrink (never enlarge) a w x h drawing to fit inside maxW x maxH. */
export function fitThumbnailSize(
  width: number,
  height: number,
  maxWidth: number = THUMB_MAX_WIDTH,
  maxHeight: number = THUMB_MAX_HEIGHT,
): SvgSize | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  };
}

function parseLength(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*(?:px)?\s*$/.exec(value);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Read the intrinsic size of an SVG from its width/height attributes, falling
 * back to the viewBox width/height when either attribute is missing/percent.
 */
export function readSvgSize(attrs: {
  width?: string | null;
  height?: string | null;
  viewBox?: string | null;
}): { width: number; height: number } | null {
  const w = parseLength(attrs.width);
  const h = parseLength(attrs.height);
  if (w && h) return { width: w, height: h };
  if (!attrs.viewBox) return null;
  const parts = attrs.viewBox.trim().split(/[\s,]+/).map(Number);
  if (parts.length < 4) return null;
  const vbW = parts[2];
  const vbH = parts[3];
  if (!Number.isFinite(vbW) || !Number.isFinite(vbH) || vbW <= 0 || vbH <= 0) return null;
  return { width: vbW, height: vbH };
}
