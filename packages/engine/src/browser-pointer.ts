import type { Locator, Page } from "playwright-core";
import {
  browserPointerMarkup,
  browserPointerMotion,
  browserPointerPosition,
} from "../../../apps/studio/src/browser-pointer-visual.ts";

type Overlay = Awaited<ReturnType<Page["screencast"]["showOverlay"]>>;
type Point = { x: number; y: number };
type PointerOwner = { startedAt: number; point: Point; clear(): Promise<void> };
const pointers = new WeakMap<Page, PointerOwner>();
export async function clearBrowserPointer(page: Page) {
  await pointers.get(page)?.clear();
}

/** One operation marker per granted page, separate from OS mouse input. */
export async function showBrowserPointer(
  page: Page,
  target: Locator | undefined,
  click: boolean,
  active: () => boolean,
  options: {
    point?: Point;
    from?: Point;
    aiming?: boolean;
    onPosition?: (point: Point) => void;
  } = {},
): Promise<(completed?: boolean) => void> {
  const previous = pointers.get(page);
  if (!active() || page.isClosed()) {
    await previous?.clear();
    return () => {};
  }
  const box = await target?.boundingBox().catch(() => null);
  if (!active() || page.isClosed()) {
    await previous?.clear();
    return () => {};
  }
  if (!box && !options.point) {
    // Keyboard, scrolling and navigation do not supply a new mouse position.
    // Keep the last real position; a genuinely lost target cannot be indicated.
    if (target) await previous?.clear();
    return (completed = false) => {
      if (!completed || !active() || page.isClosed()) void previous?.clear();
    };
  }
  const point = options.point ?? {
    x: box!.x + box!.width / 2,
    y: box!.y + box!.height / 2,
  };
  const previousPoint = previous?.point;
  const from =
    previousPoint &&
    Math.hypot(point.x - previousPoint.x, point.y - previousPoint.y) > 0.5
      ? previousPoint
      : undefined;
  const aiming = !!from || click || !!options.aiming;
  let startedAt = previous?.startedAt ?? performance.now();
  const markup = (
    clicked: boolean,
    leaving = false,
    origin?: Point,
    continuing = true,
    aiming = false,
    restartIdle = false,
  ) =>
    browserPointerMarkup(point.x, point.y, clicked, leaving, origin, {
      continuing,
      phaseMs: restartIdle ? 0 : Math.max(0, performance.now() - startedAt),
      aiming,
    });
  options.onPosition?.(point);
  let overlay: Overlay;
  try {
    // Install the continuing frame before removing the previous frame. Reusing
    // the idle clock avoids a flash and a rotation reset at every native action.
    overlay = await page.screencast.showOverlay(
      markup(false, false, from, !!previous, aiming),
    );
  } catch {
    await previous?.clear();
    return () => {};
  }
  const movingAt = performance.now();
  const arrivedAt = movingAt + (from ? browserPointerMotion.travel : 0);
  await previous?.clear();
  if (!active() || page.isClosed()) {
    await overlay.dispose().catch(() => {});
    return () => {};
  }
  let ending = false,
    closed = false;
  let pending: Promise<void> = Promise.resolve();
  let removal: NodeJS.Timeout | undefined;
  let feedback: NodeJS.Timeout | undefined;
  let clearing: Promise<void> | undefined;
  const owner: PointerOwner = {
    get startedAt() {
      return startedAt;
    },
    get point() {
      return from
        ? browserPointerPosition(from, point, performance.now() - movingAt)
        : point;
    },
    clear() {
      if (clearing) return clearing;
      closed = true;
      clearInterval(watch);
      clearTimeout(removal);
      clearTimeout(feedback);
      clearing = (async () => {
        await pending;
        await overlay.dispose().catch(() => {});
        if (pointers.get(page) === owner) pointers.delete(page);
      })();
      return clearing;
    },
  };
  pointers.set(page, owner);
  // The owning run, handoff and page lifetime decide visibility, not a short
  // inactivity deadline. Input still never waits for a visual transition.
  const watch = setInterval(() => {
    if (!active() || page.isClosed()) void owner.clear();
  }, 50);
  watch.unref();
  const replace = (
    clicked: boolean,
    leaving = false,
    aiming = false,
    restartIdle = false,
  ) => {
    pending = pending
      .then(async () => {
        if (closed || !active() || page.isClosed()) return;
        const next = await page.screencast.showOverlay(
          markup(clicked, leaving, undefined, true, aiming, restartIdle),
        );
        if (closed || !active() || page.isClosed()) {
          await next.dispose().catch(() => {});
          return;
        }
        const old = overlay;
        overlay = next;
        if (restartIdle) startedAt = performance.now();
        await old.dispose().catch(() => {});
        if (leaving && !closed) {
          clearTimeout(removal);
          removal = setTimeout(
            () => void owner.clear(),
            browserPointerMotion.leave + 20,
          );
          removal.unref();
        }
      })
      .catch(() => {});
    return pending;
  };
  return (completed = false) => {
    if (closed || ending) return;
    ending = true;
    if (completed && active() && !page.isClosed()) {
      // Feedback follows visual arrival, without delaying the actual click.
      // A new action, pause or handoff cancels any queued feedback.
      if (aiming) {
        const arrive = () => {
          if (closed || !active() || page.isClosed()) return;
          if (click) {
            void replace(true, false, true).then(() => {
              if (closed) return;
              feedback = setTimeout(
                () => void replace(false, false, false, true),
                browserPointerMotion.click,
              );
              feedback.unref();
            });
          } else void replace(false, false, false, true);
        };
        const remaining = arrivedAt - performance.now();
        if (remaining > 0) {
          feedback = setTimeout(arrive, remaining);
          feedback.unref();
        } else arrive();
      }
      return;
    }
    if (!active() || page.isClosed()) void owner.clear();
    else replace(false, true);
  };
}
