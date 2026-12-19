/**
 * HTTP calls the v2 client makes outside the WebSocket: per-shape files and
 * the board thumbnail. Uses the existing key-cookie/link conventions (board,
 * optional ?k=, same-origin credentials).
 */
import type { BootConfig } from "../../shared/api";
import type { FileData } from "../../shared/protocol";

type Cfg = Pick<BootConfig, "board" | "key">;

export function boardApiUrl(cfg: Cfg, path: string, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams({ board: cfg.board, ...extra });
  if (cfg.key) q.set("k", cfg.key);
  return `${path}?${q}`;
}

export interface UploadResult {
  ok: boolean;
  status: number;
}

/** PUT /api/file?board&id with the file object; successful only on 2xx. */
export async function uploadBoardFile(cfg: Cfg, file: FileData): Promise<UploadResult> {
  try {
    const res = await fetch(boardApiUrl(cfg, "/api/file", { id: file.id }), {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: file.id,
        mimeType: file.mimeType,
        dataURL: file.dataURL,
        created: file.created,
      }),
    });
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

/**
 * GET /api/file?board&id returns the JSON object that was PUT (mimeType,
 * dataURL, created). Normalise it into Excalidraw's BinaryFileData shape.
 */
export async function fetchBoardFile(cfg: Cfg, id: string): Promise<FileData | null> {
  try {
    const res = await fetch(boardApiUrl(cfg, "/api/file", { id }), {
      credentials: "same-origin",
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as Partial<FileData> | null;
    if (!json || typeof json.dataURL !== "string" || typeof json.mimeType !== "string") return null;
    return {
      id: typeof json.id === "string" && json.id ? json.id : id,
      mimeType: json.mimeType,
      dataURL: json.dataURL,
      created: typeof json.created === "number" ? json.created : Date.now(),
      ...(typeof json.lastRetrieved === "number" ? { lastRetrieved: json.lastRetrieved } : {}),
    };
  } catch {
    return null;
  }
}

/** PUT /api/board/thumb with the raw SVG document (not JSON). */
export async function putBoardThumbnail(cfg: Cfg, svg: string): Promise<boolean> {
  try {
    const res = await fetch(boardApiUrl(cfg, "/api/board/thumb"), {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "image/svg+xml" },
      body: svg,
    });
    return res.ok;
  } catch {
    return false;
  }
}
