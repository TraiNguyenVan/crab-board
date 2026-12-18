import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Peer } from "../../../shared/protocol";
import { gsap, prefersReduced, useGSAP } from "../../motion/core";
import type { BoardApi } from "../useBoardSocket";
import { sceneToScreen, type CursorViewport } from "./math";
import type { RemoteCursor } from "./types";

interface CursorLayerProps {
  cursors: RemoteCursor[];
  peers: Peer[];
  api: BoardApi | null;
}

interface Offset {
  left: number;
  top: number;
}

const LABEL_QUIET_MS = 3000;
const LASER_TRAIL_MS = 600;
const FALLBACK_COLOR = "#6965db";

/** Name tag fades after 3 s without cursor updates. */
function CursorLabel({
  name,
  color,
  quiet,
}: {
  name: string;
  color: string;
  quiet: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      const el = ref.current;
      if (!el) return;
      gsap.to(el, {
        opacity: quiet ? 0 : 1,
        duration: prefersReduced() ? 0 : 0.15,
        ease: "power2.out",
        overwrite: "auto",
      });
    },
    { dependencies: [quiet], scope: ref },
  );

  return (
    <div
      ref={ref}
      data-testid="cursor-label"
      className="pointer-events-none absolute top-[17px] left-[13px] max-w-[180px] truncate rounded-md px-1.5 py-0.5 text-[11px] leading-[1.3] font-semibold whitespace-nowrap text-white shadow-sm"
      style={{ background: color }}
    >
      {name}
    </div>
  );
}

function CursorView({
  cursor,
  peer,
  viewport,
  offset,
}: {
  cursor: RemoteCursor;
  peer: Peer | undefined;
  viewport: CursorViewport;
  offset: Offset;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const quick = useRef<{ x: (v: number) => void; y: (v: number) => void } | null>(null);
  const [quiet, setQuiet] = useState(false);

  const pos = sceneToScreen(cursor.x, cursor.y, {
    ...viewport,
    offsetLeft: offset.left,
    offsetTop: offset.top,
  });
  const posRef = useRef(pos);
  posRef.current = pos;

  useGSAP(
    () => {
      const el = ref.current;
      if (!el) return;
      gsap.set(el, { x: posRef.current.x, y: posRef.current.y });
      if (!prefersReduced()) {
        quick.current = {
          x: gsap.quickTo(el, "x", { duration: 0.12, ease: "power3.out" }),
          y: gsap.quickTo(el, "y", { duration: 0.12, ease: "power3.out" }),
        };
      }
      return () => {
        quick.current = null;
      };
    },
    { scope: ref },
  );

  useGSAP(
    () => {
      const el = ref.current;
      if (!el) return;
      if (prefersReduced() || !quick.current) {
        gsap.set(el, { x: pos.x, y: pos.y });
      } else {
        quick.current.x(pos.x);
        quick.current.y(pos.y);
      }
    },
    { dependencies: [pos.x, pos.y], scope: ref, revertOnUpdate: false },
  );

  useEffect(() => {
    setQuiet(false);
    const timer = setTimeout(() => setQuiet(true), LABEL_QUIET_MS);
    return () => clearTimeout(timer);
  }, [cursor.n, cursor.id]);

  const color = peer?.color || FALLBACK_COLOR;
  const name = peer?.name || "Guest";

  return (
    <div
      ref={ref}
      data-testid="remote-cursor"
      data-peer-id={cursor.id}
      data-tool={cursor.tool}
      className="pointer-events-none absolute top-0 left-0 will-change-transform"
    >
      {cursor.tool === "laser" ? (
        <span
          className="block size-3 rounded-full"
          style={{ background: color, boxShadow: `0 0 10px 2px ${color}` }}
        />
      ) : (
        <svg width="18" height="22" viewBox="0 0 18 22" aria-hidden="true" className="block drop-shadow-sm">
          <path
            d="M2 2 L2 17 L6.5 13 L9.5 20 L12.5 18.5 L9.5 11.5 L15.5 11.5 Z"
            fill={color}
            stroke="#ffffff"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
      )}
      <CursorLabel name={name} color={color} quiet={quiet} />
    </div>
  );
}

interface TrailPoint {
  x: number;
  y: number;
  t: number;
}

/** Short-lived polyline trail for peers drawing with the laser tool. */
function LaserTrails({
  cursors,
  peers,
  viewport,
  offset,
}: {
  cursors: RemoteCursor[];
  peers: Peer[];
  viewport: CursorViewport;
  offset: Offset;
}) {
  const [trails, setTrails] = useState<Record<string, TrailPoint[]>>({});
  const seenRef = useRef<Map<string, number>>(new Map());

  const viewportRef = useRef({ viewport, offset });
  viewportRef.current = { viewport, offset };

  useEffect(() => {
    const now = Date.now();
    const { viewport: vp, offset: off } = viewportRef.current;
    setTrails((prev) => {
      const next: Record<string, TrailPoint[]> = {};
      for (const [id, points] of Object.entries(prev)) {
        const kept = points.filter((point) => now - point.t <= LASER_TRAIL_MS);
        if (kept.length) next[id] = kept;
      }
      const liveLaserIds = new Set<string>();
      for (const cursor of cursors) {
        if (cursor.tool !== "laser") {
          seenRef.current.delete(cursor.id);
          continue;
        }
        liveLaserIds.add(cursor.id);
        if (seenRef.current.get(cursor.id) === cursor.n) continue;
        seenRef.current.set(cursor.id, cursor.n);
        const pos = sceneToScreen(cursor.x, cursor.y, {
          ...vp,
          offsetLeft: off.left,
          offsetTop: off.top,
        });
        const points = next[cursor.id] ?? [];
        points.push({ x: pos.x, y: pos.y, t: now });
        next[cursor.id] = points;
      }
      for (const id of [...seenRef.current.keys()]) {
        if (!liveLaserIds.has(id)) seenRef.current.delete(id);
      }
      return next;
    });
  }, [cursors]);

  const hasTrails = Object.keys(trails).length > 0;
  useEffect(() => {
    if (!hasTrails) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setTrails((prev) => {
        let changed = false;
        const next: Record<string, TrailPoint[]> = {};
        for (const [id, points] of Object.entries(prev)) {
          const kept = points.filter((point) => now - point.t <= LASER_TRAIL_MS);
          if (kept.length !== points.length) changed = true;
          if (kept.length) next[id] = kept;
        }
        return changed ? next : prev;
      });
    }, 100);
    return () => clearInterval(timer);
  }, [hasTrails]);

  const peerMap = new Map(peers.map((p) => [p.id, p]));
  const entries = Object.entries(trails).filter(([, points]) => points.length > 0);
  if (!entries.length) return null;

  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
      {entries.map(([id, points]) => {
        const color = peerMap.get(id)?.color || FALLBACK_COLOR;
        return (
          <polyline
            key={id}
            data-testid="laser-trail"
            data-peer-id={id}
            points={points.map((p) => `${p.x},${p.y}`).join(" ")}
            fill="none"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={0.75}
          />
        );
      })}
    </svg>
  );
}

/**
 * Overlay for remote cursors and laser trails. Ignores pointer events; every
 * position is recomputed from scene coordinates whenever Excalidraw's
 * scroll/zoom changes and on resize.
 */
export function CursorLayer({ cursors, peers, api }: CursorLayerProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState<Offset>({ left: 0, top: 0 });
  const [viewport, setViewport] = useState<CursorViewport>({ scrollX: 0, scrollY: 0, zoom: 1 });

  useEffect(() => {
    if (!api) return;
    const read = () => {
      const appState = api.getAppState();
      setViewport((prev) =>
        prev.scrollX === appState.scrollX &&
        prev.scrollY === appState.scrollY &&
        prev.zoom === appState.zoom.value
          ? prev
          : { scrollX: appState.scrollX, scrollY: appState.scrollY, zoom: appState.zoom.value },
      );
    };
    read();
    try {
      return api.onScrollChange((scrollX, scrollY, zoom) => {
        setViewport((prev) =>
          prev.scrollX === scrollX && prev.scrollY === scrollY && prev.zoom === zoom.value
            ? prev
            : { scrollX, scrollY, zoom: zoom.value },
        );
      });
    } catch {
      return;
    }
  }, [api]);

  useLayoutEffect(() => {
    const measure = () => {
      const root = rootRef.current;
      if (!root) return;
      const board = root.closest(".crab-board") ?? document;
      const canvas = board.querySelector("canvas");
      const rootRect = root.getBoundingClientRect();
      const canvasRect = canvas?.getBoundingClientRect();
      const next: Offset = canvasRect
        ? { left: canvasRect.left - rootRect.left, top: canvasRect.top - rootRect.top }
        : { left: 0, top: 0 };
      setOffset((prev) =>
        Math.abs(prev.left - next.left) < 0.5 && Math.abs(prev.top - next.top) < 0.5 ? prev : next,
      );
    };

    measure();
    const raf = requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    const root = rootRef.current;
    const board = root?.closest(".crab-board");
    const canvas = board?.querySelector("canvas");
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (observer && root) observer.observe(root);
    if (observer && board) observer.observe(board);
    if (observer && canvas) observer.observe(canvas);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [viewport.zoom, viewport.scrollX, viewport.scrollY]);

  const peerMap = new Map(peers.map((p) => [p.id, p]));

  return (
    <div
      ref={rootRef}
      data-testid="cursor-layer"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden select-none"
    >
      <LaserTrails cursors={cursors} peers={peers} viewport={viewport} offset={offset} />
      {cursors.map((cursor) => (
        <CursorView
          key={cursor.id}
          cursor={cursor}
          peer={peerMap.get(cursor.id)}
          viewport={viewport}
          offset={offset}
        />
      ))}
    </div>
  );
}
