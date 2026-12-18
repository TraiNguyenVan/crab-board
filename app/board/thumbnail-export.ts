/**
 * DOM-side thumbnail export: render the current scene with Excalidraw's
 * exportToSvg, shrink the SVG to fit 320x200 and serialize it as raw SVG.
 */
import { exportToSvg } from "@excalidraw/excalidraw";
import type { BoardApi } from "./useBoardSocket";
import { THUMB_MAX_HEIGHT, THUMB_MAX_WIDTH, fitThumbnailSize, readSvgSize } from "./thumbnail";

export async function renderThumbnailSvg(api: BoardApi): Promise<string | null> {
  const elements = api.getSceneElements();
  const appState = api.getAppState();
  const files = api.getFiles();
  const viewBackgroundColor =
    typeof appState.viewBackgroundColor === "string" ? appState.viewBackgroundColor : "#ffffff";

  const svg = await exportToSvg(
    elements as unknown as Parameters<typeof exportToSvg>[0],
    {
      ...appState,
      exportBackground: true,
      exportScale: 1,
      viewBackgroundColor,
    },
    files,
    { skipInliningFonts: true },
  );

  const size = readSvgSize({
    width: svg.getAttribute("width"),
    height: svg.getAttribute("height"),
    viewBox: svg.getAttribute("viewBox"),
  });
  if (!size) return null;
  const fit = fitThumbnailSize(size.width, size.height, THUMB_MAX_WIDTH, THUMB_MAX_HEIGHT);
  if (!fit) return null;

  if (!svg.getAttribute("viewBox")) {
    svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
  }
  svg.setAttribute("width", String(fit.width));
  svg.setAttribute("height", String(fit.height));
  if (!svg.getAttribute("xmlns")) {
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  }
  return new XMLSerializer().serializeToString(svg);
}
