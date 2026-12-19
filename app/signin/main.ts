/**
 * Sign-in page sketch (worker/pages/signin.ts): two demo cursors draw a small
 * sketch in a loop. GSAP only, no React. Bundled as /assets/signin.js.
 * Paused while the tab is hidden; under prefers-reduced-motion the finished
 * sketch is shown still.
 */
import gsap from "gsap";

type Pt = [number, number];
interface Stroke {
  who: 0 | 1;
  color: string;
  points: Pt[];
}

const NS = "http://www.w3.org/2000/svg";
const PEOPLE = [
  { name: "Minh", color: "#6965db" },
  { name: "Lan", color: "#e8590c" },
] as const;

const circle = (cx: number, cy: number, r: number): Pt[] =>
  Array.from({ length: 29 }, (_, i) => [cx + r * Math.cos((i / 28) * Math.PI * 2 - Math.PI / 2), cy + r * Math.sin((i / 28) * Math.PI * 2 - Math.PI / 2)] as Pt);

const STROKES: Stroke[] = [
  { who: 0, color: PEOPLE[0].color, points: [[44, 50], [190, 50], [190, 120], [44, 120], [44, 50]] },
  { who: 1, color: PEOPLE[1].color, points: circle(300, 88, 40) },
  { who: 0, color: PEOPLE[0].color, points: [[190, 85], [236, 85]] },
  { who: 1, color: PEOPLE[1].color, points: [[60, 190], [100, 170], [140, 206], [180, 168], [220, 204], [260, 170], [340, 190]] },
];

const len = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const el = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
};

function init(svg: SVGSVGElement) {
  const strokesG = svg.querySelector("[data-strokes]");
  const cursorsG = svg.querySelector("[data-cursors]");
  if (!strokesG || !cursorsG) return;

  const paths = STROKES.map((s) => {
    const p = el("path", {
      class: "stroke",
      d: s.points.map((pt, i) => `${i ? "L" : "M"}${pt[0].toFixed(1)} ${pt[1].toFixed(1)}`).join(""),
      stroke: s.color,
      pathLength: "1",
    });
    strokesG.appendChild(p);
    return p;
  });

  const cursors = PEOPLE.map((p) => {
    const g = el("g", {});
    g.appendChild(el("path", { d: "M0 0L0 15L4 11.5L7 18L9.5 17L6.6 10.6L12 10.6Z", fill: p.color, stroke: "#fff", "stroke-width": "1.2", "stroke-linejoin": "round" }));
    g.appendChild(el("rect", { x: "12", y: "16", width: String(p.name.length * 7 + 12), height: "17", rx: "8.5", fill: p.color }));
    const t = el("text", { x: "18", y: "28", class: "tag", fill: "#fff" });
    t.textContent = p.name;
    g.appendChild(t);
    cursorsG.appendChild(g);
    return g;
  });

  const mm = gsap.matchMedia();
  mm.add(
    { reduce: "(prefers-reduced-motion: reduce)", full: "(prefers-reduced-motion: no-preference)" },
    (ctx) => {
      const { reduce } = ctx.conditions as { reduce: boolean };
      if (reduce) {
        gsap.set(paths, { strokeDashoffset: 0, opacity: 1 });
        gsap.set(cursors[0], { x: 238, y: 88 });
        gsap.set(cursors[1], { x: 342, y: 188 });
        return;
      }
      const tl = gsap.timeline({ repeat: -1, repeatDelay: 0 });
      gsap.set(paths, { strokeDashoffset: 1, opacity: 1 });
      gsap.set(cursors[0], { x: 24, y: 30 });
      gsap.set(cursors[1], { x: 340, y: 40 });
      const lastPos: Pt[] = [[24, 30], [340, 40]];

      STROKES.forEach((s, i) => {
        const start = s.points[0];
        const segLens = s.points.slice(1).map((p, k) => len(s.points[k], p));
        const total = segLens.reduce((a, b) => a + b, 0);
        const dur = Math.max(0.6, total / 150);
        const cursor = cursors[s.who];
        const travel = Math.min(0.7, Math.max(0.35, len(lastPos[s.who], start) / 260));
        const label = `s${i}`;
        tl.addLabel(label, i === 0 ? 0.3 : i === 1 ? 0.9 : ">-0.4");
        tl.to(cursor, { x: start[0], y: start[1], duration: travel, ease: "power2.inOut" }, label);
        tl.to(paths[i], { strokeDashoffset: 0, duration: dur, ease: "none" }, `${label}+=${travel}`);
        tl.to(
          cursor,
          {
            keyframes: s.points.slice(1).map((p, k) => ({ x: p[0], y: p[1], duration: (segLens[k] / total) * dur, ease: "none" })),
          },
          `${label}+=${travel}`,
        );
        lastPos[s.who] = s.points[s.points.length - 1];
      });
      tl.to({}, { duration: 1.8 });
      tl.to(paths, { opacity: 0, duration: 0.4, ease: "power2.in" });
      tl.to(cursors[0], { x: 24, y: 30, duration: 0.4, ease: "power2.inOut" }, "<");
      tl.to(cursors[1], { x: 340, y: 40, duration: 0.4, ease: "power2.inOut" }, "<");
      tl.set(paths, { strokeDashoffset: 1, opacity: 1 });

      const sync = () => (document.hidden ? tl.pause() : tl.resume());
      document.addEventListener("visibilitychange", sync);
      sync();
      return () => {
        document.removeEventListener("visibilitychange", sync);
        tl.kill();
        gsap.set(paths, { clearProps: "strokeDashoffset,opacity" });
      };
    },
  );
}

const svg = document.querySelector<SVGSVGElement>("svg[data-demo]");
if (svg) init(svg);
