import { privateWindow } from "../../../packages/contracts/src/awaken.ts";
import type {
  Decision,
  DesktopFrame,
  Area,
  Position,
} from "./awaken-decision.ts";
import { matchesFront } from "./awaken-routes.ts";

const windowKinds = [
  "moveWindow",
  "resizeWindow",
  "closeWindow",
  "minimizeWindow",
  "maximizeWindow",
  "restoreWindow",
] as const;
export type WindowKind = (typeof windowKinds)[number];
export function isWindowKind(k: string): k is WindowKind {
  return windowKinds.some((name) => name === k);
}
function usable(f: DesktopFrame) {
  return (
    !!f.windowRef &&
    !!f.windowArea &&
    !f.search &&
    !f.studio &&
    !f.held &&
    !privateWindow(f.application)
  );
}
export interface BoundWindow {
  windowOp: WindowKind;
  windowRef: string;
  origin: Area;
  destination?: Area;
  point?: Position;
  end?: Position;
  menuOnly?: boolean;
  alreadyPlaced?: true;
}
const clamp = (x: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(Math.round(x), hi));
function within(r: Area, p: Position) {
  return (
    p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height
  );
}
export function bindWindow(
  f: DesktopFrame,
  d: Decision,
  pointFor: (p: { x: number | null; y: number | null }) => Position | undefined,
): BoundWindow | undefined {
  if (!usable(f) || !isWindowKind(d.kind) || !matchesFront(f, d.target)) return;
  const o = f.windowArea!,
    b = f.workArea ?? f.bounds;
  const base: BoundWindow = {
    windowOp: d.kind,
    windowRef: f.windowRef!,
    origin: o,
  };
  if (d.kind === "closeWindow" && d.intent?.placement === "menu")
    base.menuOnly = true;
  if (d.kind !== "moveWindow" && d.kind !== "resizeWindow") return base;
  const start = pointFor(d),
    finish = pointFor({ x: d.x2, y: d.y2 });
  const precise = !!start && !!finish && within(o, start);
  const anchor = d.intent?.placement;
  if (!precise && (!anchor || anchor === "menu" || d.kind !== "moveWindow"))
    return;
  const r = { ...o };
  let p: Position;
  if (d.kind === "moveWindow") {
    const edgeX = b.x + b.width - o.width,
      edgeY = b.y + b.height - o.height;
    if (edgeX < b.x || edgeY < b.y) return;
    const dx = precise ? finish.x - start.x : 0,
      dy = precise ? finish.y - start.y : 0;
    const placeX =
      anchor === "center"
        ? (b.x + edgeX) / 2
        : anchor === "left" || anchor === "topLeft" || anchor === "bottomLeft"
          ? b.x
          : anchor === "right" ||
              anchor === "topRight" ||
              anchor === "bottomRight"
            ? edgeX
            : o.x + (anchor ? 0 : dx);
    const placeY =
      anchor === "center"
        ? (b.y + edgeY) / 2
        : anchor === "top" || anchor === "topLeft" || anchor === "topRight"
          ? b.y
          : anchor === "bottom" ||
              anchor === "bottomLeft" ||
              anchor === "bottomRight"
            ? edgeY
            : o.y + (anchor ? 0 : dy);
    r.x = clamp(placeX, b.x, edgeX);
    r.y = clamp(placeY, b.y, edgeY);
    if (anchor && Math.hypot(r.x - o.x, r.y - o.y) < 3)
      return { ...base, alreadyPlaced: true };
    p =
      precise && start.y < o.y + 70
        ? start
        : { x: Math.round(o.x + o.width / 2), y: Math.round(o.y + 14) };
  } else {
    if (!precise) return;
    r.width = clamp(o.width + finish.x - start.x, 128, b.x + b.width - o.x);
    r.height = clamp(o.height + finish.y - start.y, 80, b.y + b.height - o.y);
    p = { x: o.x + o.width - 5, y: o.y + o.height - 5 };
  }
  const end = {
    x: p.x + r.x - o.x + r.width - o.width,
    y: p.y + r.y - o.y + r.height - o.height,
  };
  if (
    Math.hypot(p.x - end.x, p.y - end.y) < 3 ||
    !within(f.bounds, p) ||
    !within(f.bounds, end)
  )
    return;
  return { ...base, point: p, end, destination: r };
}
