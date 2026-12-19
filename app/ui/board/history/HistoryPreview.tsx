import { useEffect, useRef } from "react";
import { exportToSvg } from "@excalidraw/excalidraw";
import type { BootConfig } from "../../../../shared/api";
import type { FileData } from "../../../../shared/protocol";
import type { Theme } from "../../../types";
import { fetchBoardFile } from "../../../board/http";
import { gsap, pick } from "../../../motion";
import type { SnapshotDetail } from "./api";

type Cfg = Pick<BootConfig, "board" | "key">;
type ExportArgs = Parameters<typeof exportToSvg>[0];
type Files = NonNullable<ExportArgs["files"]>;

/**
 * Read-only preview of a snapshot. It is a separate DOM layer stacked above the canvas and
 * renders with exportToSvg into its own nodes: the live Excalidraw scene, its API and the
 * sync client are never touched, so nothing here can be written back to the board.
 * Image files come from fetchBoardFile (GET only) and are cached per board for the session.
 * Switching snapshots cross-fades two layers (0.18 s power2.inOut, instant when reduced).
 */
export function HistoryPreview({ cfg, theme, snapshot }: { cfg: Cfg; theme: Theme; snapshot: SnapshotDetail | null | undefined }) {
  const host = useRef<HTMLDivElement>(null);
  const files = useRef(new Map<string, FileData | null>());
  const token = useRef(0);

  useEffect(() => {
    const el = host.current;
    if (!el || !snapshot) return;
    const mine = ++token.current;
    let cancelled = false;

    void (async () => {
      const live = snapshot.elements.filter((e) => !e.isDeleted);
      const ids = [...new Set(live.map((e) => (e.type === "image" ? (e.fileId as string | null) : null)).filter((x): x is string => !!x))];
      await Promise.all(
        ids
          .filter((id) => !files.current.has(id))
          .map(async (id) => {
            files.current.set(id, await fetchBoardFile(cfg, id));
          }),
      );
      const binary: Record<string, FileData> = {};
      for (const id of ids) {
        const f = files.current.get(id);
        if (f) binary[id] = f;
      }
      let svg: SVGSVGElement;
      try {
        svg = await exportToSvg({
          elements: live as unknown as ExportArgs["elements"],
          appState: { exportBackground: false, exportWithDarkMode: theme === "dark", exportPadding: 48 } as ExportArgs["appState"],
          files: binary as unknown as Files,
          exportPadding: 48,
        });
      } catch {
        return;
      }
      if (cancelled || mine !== token.current || !host.current) return;
      svg.removeAttribute("width");
      svg.removeAttribute("height");
      svg.setAttribute("aria-hidden", "true");
      svg.style.cssText = "width:100%;height:100%;display:block";

      const layer = document.createElement("div");
      layer.className = "crab-history-layer";
      layer.dataset.snapshot = String(snapshot.id);
      layer.append(svg);
      const previous = Array.from(host.current.querySelectorAll<HTMLElement>(".crab-history-layer"));
      host.current.append(layer);
      const dur = pick(0.18, 0);
      gsap.fromTo(layer, { opacity: 0 }, { opacity: 1, duration: dur, ease: "power2.inOut" });
      for (const old of previous) {
        gsap.killTweensOf(old);
        gsap.to(old, { opacity: 0, duration: dur, ease: "power2.inOut", onComplete: () => old.remove() });
      }
      host.current.dataset.shown = String(snapshot.id);
    })();

    return () => {
      cancelled = true;
    };
  }, [cfg, theme, snapshot]);

  useEffect(() => {
    const el = host.current;
    return () => {
      if (el) gsap.killTweensOf(el.querySelectorAll(".crab-history-layer"));
    };
  }, []);

  return (
    <div
      ref={host}
      data-testid="history-preview"
      data-shown=""
      data-theme={theme}
      role="img"
      aria-label="Read-only preview of an earlier version of the board"
      className="crab-history-preview"
    />
  );
}
