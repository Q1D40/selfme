import {
  bubblePlace,
  bubbleExitDuration,
  clamp,
  dropPose,
  mix,
  smooth,
  step,
  joinBead,
  type Workspace,
  type Point,
} from "./awaken-motion.ts";
import {
  mountReply,
  type OverlayState,
  type OverlayAction,
} from "./awaken-overlay.ts";

export type ReplySpace = { eye: Point; space: Workspace };

// The reply is rendered in local display coordinates. Only the footprint of
// the readable paper ever accepts input. Nothing here moves the system cursor.
export function mountFloatingReply(
  root: HTMLElement,
  emit: (a: OverlayAction) => void,
) {
  const view = mountReply(root, (a) => {
    if (typeof a === "object" && "height" in a) return;
    emit(a);
  });
  const paper = root.querySelector<HTMLElement>(".ao-paper")!;
  const drop = document.createElement("div");
  const bridge = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const join = document.createElementNS(
    bridge.namespaceURI!,
    "path",
  ) as SVGPathElement;
  bridge.style.cssText =
    "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;fill:#08caaa";
  bridge.append(join);
  const style = document.createElement("style");
  style.textContent = `
    .ao-reply{padding:0;pointer-events:none;width:auto}
    .ao-reply .ao-paper,.ao-drop{position:absolute;top:0;left:0;box-sizing:border-box;will-change:transform,opacity}
    .ao-reply .ao-paper{opacity:0;background:transparent;box-shadow:none;border:0;padding:20px 25px;width:max-content;max-width:min(440px,calc(100vw - 30px));border-radius:22px}
    .ao-reply .ao-message{font-size:clamp(18px,1.6vw,22px);line-height:1.5;text-wrap:balance}
    .ao-drop{background:linear-gradient(160deg,rgba(43,50,51,.98),rgba(19,23,24,.99));box-shadow:inset 0 0 0 1px #ffffff2d,0 9px 30px rgba(5,20,24,calc(.18 * var(--shadow))),0 2px 5px rgba(6,22,25,calc(.13 * var(--shadow)));opacity:0;pointer-events:none}
    .ao-drop:before{content:"";position:absolute;inset:0;background:#08caaa;border-radius:inherit;opacity:calc(1 - var(--pigment))}
  `;
  drop.className = "ao-drop";
  root.prepend(style, bridge, drop);
  let raf = 0,
    visible = false,
    started = 0,
    progress = 0,
    previous: Point | undefined,
    at: Point | undefined,
    home: Point | undefined,
    geometry: ReplySpace | undefined;
  const reduced = matchMedia("(prefers-reduced-motion:reduce)");
  let lastBounds = "",
    box: { x: number; y: number; width: number; height: number } | undefined;
  function hit(x = 0, y = 0, width = 0, height = 0) {
    const id = [x, y, width, height].join(",");
    if (id === lastBounds) return;
    lastBounds = id;
    paper.style.pointerEvents = width ? "auto" : "none";
    emit({ x, y, width, height });
  }
  function render(exit = false) {
    if (!geometry || !visible) return;
    const { eye, space } = geometry;
    const width = paper.offsetWidth,
      height = paper.offsetHeight;
    const sameDock = home?.x === eye.x && home.y === eye.y;
    home = eye;
    const target =
      exit && at
        ? at
        : bubblePlace(
            eye,
            { width, height },
            space,
            sameDock ? previous : undefined,
          );
    const begin = performance.now(),
      from = at,
      prior = box;
    const resizing =
      !!prior && (prior.width !== width || prior.height !== height);
    if (!exit && visible) hit();
    const still = reduced.matches;
    cancelAnimationFrame(raf);
    if (exit) hit();
    else previous = target;
    const tick = (now: number) => {
      const elapsed = Math.max(0, now - begin);
      const t = exit ? clamp(elapsed / bubbleExitDuration(still)) : 0;
      if (!exit) progress = still ? 1 : clamp((now - started) / 640);
      const slide =
        exit || still || !from || progress < 1
          ? 1
          : smooth(clamp(elapsed / 265));
      at = from
        ? { x: mix(from.x, target.x, slide), y: mix(from.y, target.y, slide) }
        : target;
      if (!exit || !box)
        box = {
          ...at,
          width: prior ? mix(prior.width, width, slide) : width,
          height: prior ? mix(prior.height, height, slide) : height,
        };
      const p = dropPose(eye, box, box.width, box.height, progress, t, still);
      joinBead(join, { x: eye.x, y: eye.y + 18 }, p, p.width / 2);
      join.style.opacity = String(p.opacity);
      const alpha = still
        ? p.opacity * clamp((now - started) / 150)
        : p.opacity;
      drop.style.cssText =
        "transform:translate3d(" +
        (p.x - p.width / 2) +
        "px," +
        (p.y - p.height / 2) +
        "px,0);width:" +
        p.width +
        "px;height:" +
        p.height +
        "px;border-radius:" +
        p.radius +
        "px;--pigment:" +
        p.ink +
        ";--shadow:" +
        step(0.32, 0.99, progress) +
        ";opacity:" +
        alpha;
      const x = Math.round(at.x - width / 2),
        y = Math.round(at.y - height / 2);
      paper.style.transform = "translate3d(" + x + "px," + y + "px,0)";
      paper.style.opacity = String(
        p.text * alpha * (resizing ? step(0.85, 1, slide) : 1),
      );
      if (exit ? t < 1 : progress < 1 || slide < 1 || alpha < 1)
        raf = requestAnimationFrame(tick);
      else if (exit) {
        visible = false;
        previous = at = undefined;
        box = undefined;
        progress = 0;
        emit("replyHidden");
      } else hit(x, y, width, height);
    };
    tick(begin);
  }
  const resize = new ResizeObserver(() => {
    if (!closing) render();
  });
  let closing = false;
  resize.observe(paper);
  return {
    update(s: OverlayState, layout?: ReplySpace) {
      if (!s.detail?.text || !layout) return;
      geometry = layout;
      if (!visible || closing) {
        started = performance.now();
        visible = true;
        closing = false;
        at = undefined;
        box = undefined;
        progress = 0;
        hit();
      }
      view.update(s);
      render();
    },
    exit() {
      if (!visible) {
        emit("replyHidden");
        return;
      }
      if (!closing) {
        closing = true;
        render(true);
      }
    },
    destroy() {
      cancelAnimationFrame(raf);
      resize.disconnect();
      view.destroy();
    },
  };
}
