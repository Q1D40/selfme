// Shared by the desktop HUD and the isolated interaction preview.
import {
  awakenPointerScale,
  pointerHotspot,
  selfmePointerOutline,
} from "./browser-pointer-visual.ts";

export type Point = { x: number; y: number };
export function center(el: Element): Point {
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}
export function mix(a: number, b: number, t: number) {
  return a + (b - a) * t;
}
export const clamp = (v: number, lo = 0, hi = 1) =>
  Math.max(lo, Math.min(hi, v));
export const smooth = (v: number) => v * v * (3 - 2 * v);
export const step = (a: number, b: number, t: number) =>
  smooth(clamp((t - a) / (b - a)));

export const bubbleExitDuration = (reduced = false) => (reduced ? 180 : 220);

export function travel(p: Point, q: Point, t: number, bend: number) {
  const dx = q.x - p.x,
    dy = q.y - p.y;
  const k = (4 * t * (1 - t) * bend) / Math.max(1, Math.hypot(dx, dy));
  return { x: mix(p.x, q.x, t) - dy * k, y: mix(p.y, q.y, t) + dx * k };
}

export type Area = Pick<DOMRect, "top" | "bottom" | "left" | "right">;
export type Workspace = {
  width: number;
  bottom: number;
  // Protected regions (target, input, value) have priority over window chrome.
  protected: Area[];
  windows: Area[];
  focus?: Point;
};
export function bubblePlace(
  origin: Point,
  size: { width: number; height: number },
  space: Workspace,
  previous?: Point,
) {
  const half = size.width / 2,
    h = size.height / 2,
    left = half + 14,
    right = space.width - left,
    top = origin.y + 101 + h,
    bottom = Math.max(top, space.bottom - 10 - h);
  const keepInView = (x: number, y: number) => ({
    x: clamp(x, left, right),
    y: clamp(y, top, bottom),
  });
  const home = keepInView(origin.x, top);
  const overlap = (p: Point, b: Area, gap: number) => {
    const x = Math.max(
      0,
      Math.min(p.x + half, b.right + gap) - Math.max(p.x - half, b.left - gap),
    );
    const y = Math.max(
      0,
      Math.min(p.y + h, b.bottom + gap) - Math.max(p.y - h, b.top - gap),
    );
    return (x * y) / (size.width * size.height);
  };
  // If a surface fills the stage there is no outside to move to. Compare
  // its useful regions rather than treating the entire display as an obstacle.
  const windows = space.windows.filter(
    (b) =>
      b.left > 0 ||
      b.right < space.width ||
      b.top > top - h ||
      b.bottom < bottom + h,
  );
  const free = (p: Point, gap: number) =>
    [...space.protected, ...windows].every((b) => !overlap(p, b, gap));
  // Keep already visible text still when a window moves nearby. A deliberate
  // change of dock, a fresh reply or the end of a drag can re-anchor it.
  if (
    previous &&
    previous.x >= left &&
    previous.x <= right &&
    previous.y >= top &&
    previous.y <= bottom &&
    free(previous, 9)
  )
    return previous;
  if (free(home, 12)) return home;
  const focus = space.focus ?? home;
  const candidates = [home];
  for (const b of [...windows, ...space.protected]) {
    for (const gap of [28, 12]) {
      for (const x of [b.left - half - gap, b.right + half + gap]) {
        candidates.push(keepInView(x, focus.y), keepInView(x, top));
      }
      for (const y of [b.top - h - gap, b.bottom + h + gap]) {
        candidates.push(keepInView(focus.x, y), keepInView(home.x, y));
      }
    }
  }
  // Corners are a last resort. Compare the actual footprint, not the
  // quadrant of the pointer. A mostly empty full-screen window is fine.
  for (const x of [left, right])
    for (const y of [top, bottom]) candidates.push({ x, y });
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const score = (p: Point) => {
    let cost = distance(p, focus) * 0.48 + distance(p, home) * 0.35;
    for (const b of space.protected) cost += overlap(p, b, 12) * 50000;
    for (const b of windows)
      cost += overlap(p, b, 10) * 6500 + overlap(p, b, 26) * 260;
    return cost;
  };
  let best = home,
    min = Infinity;
  for (const p of candidates) {
    const s = score(p);
    if (s < min) {
      best = p;
      min = s;
    }
  }
  return best;
}

// The outline has eight segments (two quadratic tips and six cubics). A round
// starting path uses exactly the same winding and control points. Only the
// intermediate shapes are interpolated. At full size the original SVG is used.
const outline = selfmePointerOutline.match(/[A-Z]|-?(?:\d*\.)?\d+/g)!;
const seed = (() => {
  const pts: number[] = [];
  const angle = Math.PI / 4,
    r = 9.5;
  const add = (a: number, tangent = 0, radius = r) =>
    pts.push(
      Math.cos(a) * radius - Math.sin(a) * tangent,
      11 + Math.sin(a) * radius + Math.cos(a) * tangent,
    );
  let a = -Math.PI / 2 - angle / 2;
  add(a);
  for (let i = 0; i < 8; i++) {
    if (i % 4 === 0) add(a + angle / 2, 0, r / Math.cos(angle / 2));
    else {
      const k = (4 * r * Math.tan(angle / 4)) / 3;
      add(a, k);
      add(a + angle, -k);
    }
    a += angle;
    add(a);
  }
  return pts;
})();
export function arrowPath(amount: number) {
  if (amount >= 1) return selfmePointerOutline;
  let i = 0;
  return outline
    .map((c) => (isNaN(+c) ? c : mix(seed[i++], +c, amount).toFixed(3)))
    .join(" ");
}

// Leave the eye on the side facing the target, bending round the status pill.
// Reversing the parameter reuses the same path for the return flight.
function peel(
  start: Point,
  end: Point,
  t: number,
  dir: number,
  clearance: number,
) {
  const u = 1 - t,
    dx = end.x - start.x,
    dy = end.y - start.y;
  const lead = Math.min(clearance, Math.abs(dy) * 0.5);
  return {
    x:
      start.x +
      3 * u * u * t * dir * lead +
      3 * u * t * t * (dx * 0.68 + dir * lead * 0.34) +
      t * t * t * dx,
    y:
      start.y +
      3 * u * u * t * lead * 0.31 +
      3 * u * t * t * dy * 0.61 +
      t * t * t * dy,
  };
}
export type PointerPose = Point & { size: number; shape: number };
export function pointerFlight(
  pupil: Point,
  dest: PointerPose,
  amount: number,
  axisX = pupil.x,
): PointerPose {
  const dir = dest.x < axisX ? -1 : 1;
  const eyeEdge = { x: pupil.x + dir * 5, y: pupil.y + 4 };
  const v = smooth(clamp(amount)),
    point = peel(eyeEdge, dest, v, dir, 148);
  const shape = step(0.24, 0.71, amount) * dest.shape;
  return {
    ...point,
    shape,
    size:
      mix(Math.min(0.72, dest.size), dest.size, step(0.22, 0.74, amount)) *
      step(0, 0.18, amount),
  };
}
export const fullPointer = (p: Point): PointerPose => ({
  ...p,
  shape: 1,
  size: awakenPointerScale,
});
const dotCenter = 3.1 + (11 * 0.85) / Math.SQRT2;
export function pointerStyle(size: number, shape: number) {
  const ink = step(0.65, 1.17, size);
  return {
    hot: mix(dotCenter, pointerHotspot, shape) * size,
    outline: arrowPath(shape),
    fill: `rgb(${mix(8, 21, ink)} ${mix(212, 21, ink)} ${mix(177, 21, ink)})`,
    stroke: step(0.56, 1.03, size),
  };
}
export function drawPointer(
  node: HTMLElement,
  path: SVGPathElement,
  pose: PointerPose,
) {
  const { size, shape, x, y } = pose;
  node.hidden = size < 0.001;
  if (node.hidden) return;
  const { hot, outline, fill, stroke } = pointerStyle(size, shape);
  node.style.width = 22 * size + "px";
  node.style.height = 24 * size + "px";
  node.style.transform = `translate3d(${x - hot}px,${y - hot}px,0)`;
  if (path.getAttribute("d") !== outline) path.setAttribute("d", outline);
  path.style.fill = fill;
  path.style.strokeOpacity = String(stroke);
}

// Only the surface reverses. Flight always uses the original progress, so
// even a reply dismissed mid-flight closes where it was interrupted.
export function dropPose(
  eye: Point,
  target: Point,
  width: number,
  height: number,
  amount: number,
  exit = 0,
  reduced = false,
) {
  const dir = target.x < eye.x ? -1 : 1;
  const side = clamp(Math.abs(target.x - eye.x) / 110);
  const start = { x: eye.x + dir * side * 8, y: eye.y + 20 };
  const travel = step(0.055, 0.71, amount);
  const point = peel(start, target, travel, dir, side * 93);
  // Reverse only the opening geometry. The surface keeps its current colour
  // and fades while it still has width. An interrupted drop never grows.
  const fold = reduced ? 0 : exit;
  const folded = Math.min(amount, 0.68);
  const form = mix(amount, folded, clamp((fold - 0.08) / 0.82));
  const fadeStart = reduced ? 0 : 0.36 * step(0.68, 0.94, amount);
  const bead = 14 * step(0, 0.19, amount);
  const stretch = 1 + 0.14 * Math.sin(travel * Math.PI);
  const expand = step(0.58, 1, form);
  return {
    ...point,
    width: mix(bead / stretch, width, expand),
    height: mix(bead * stretch, height, step(0.54, 0.93, form)),
    radius: mix(32, 22, expand),
    ink: step(0.43, 0.74, amount),
    text: step(0.9, 1, amount) * (1 - step(0, 0.25, fold)),
    opacity: 1 - step(fadeStart, 1, exit),
  };
}

// A small curved connection narrows as the bead leaves the eye, then
// re-forms on contact. Its root stays away from the pupil's highlight.
export function joinBead(
  path: SVGPathElement,
  source: Point,
  tip: Point,
  radius: number,
) {
  const dx = tip.x - source.x,
    dy = tip.y - source.y;
  const d = Math.hypot(dx, dy);
  if (radius < 1 || d > 22 || d < 1) {
    if (path.hasAttribute("d")) path.removeAttribute("d");
    return;
  }
  const width = Math.min(radius, 4.7);
  const pinch = step(5, 21, d);
  const base = width * (1 - 0.75 * pinch);
  const mid = base * (1 - 2 * pinch);
  path.setAttribute(
    "transform",
    `translate(${source.x},${source.y}) rotate(${(Math.atan2(dy, dx) * 180) / Math.PI})`,
  );
  path.setAttribute(
    "d",
    `M0 ${base} Q ${d * 0.52} ${mid} ${d} ${base} V${-base} Q${d * 0.52} ${-mid} 0 ${-base}Z`,
  );
}
