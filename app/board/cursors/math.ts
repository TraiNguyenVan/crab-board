/**
 * Scene -> screen coordinate maths for remote cursors. Pure and unit tested.
 *
 * Excalidraw's scene coordinates map to the canvas viewport as:
 *   screen = (scene + scroll) * zoom + offset
 * where offset is the canvas's position inside the cursor layer's parent.
 */
export interface CursorViewport {
  scrollX: number;
  scrollY: number;
  zoom: number;
  offsetLeft?: number;
  offsetTop?: number;
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

export function sceneToScreen(sceneX: number, sceneY: number, viewport: CursorViewport): { x: number; y: number } {
  const zoom = viewport.zoom > 0 && Number.isFinite(viewport.zoom) ? viewport.zoom : 1;
  const scrollX = finite(viewport.scrollX, 0);
  const scrollY = finite(viewport.scrollY, 0);
  const offsetLeft = finite(viewport.offsetLeft ?? 0, 0);
  const offsetTop = finite(viewport.offsetTop ?? 0, 0);
  return {
    x: (finite(sceneX, 0) + scrollX) * zoom + offsetLeft,
    y: (finite(sceneY, 0) + scrollY) * zoom + offsetTop,
  };
}
