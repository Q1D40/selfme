import test from "node:test";
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import {
  browserPointerMarkup,
  awakenPointerScale,
  browserPointerMotion,
  pointerHotspot,
  selfmePointerSVG,
} from "../apps/studio/src/browser-pointer-visual.ts";
import {
  clearBrowserPointer,
  showBrowserPointer,
} from "../packages/engine/src/browser-pointer.ts";

const settle = async () => {
  for (let n = 0; n < 8; n++) await Promise.resolve();
};
test("Awaken enlarges the same pointer around the exact hot spot and has no idle sway", () => {
  const html = browserPointerMarkup(93, 45, true, false, undefined, {
    awaken: true,
  });
  assert.equal(awakenPointerScale, 1.75);
  assert.ok(html.includes(selfmePointerSVG));
  assert.match(html, /class="selfme-browser-pointer awaken"/);
  assert.match(html, /left:89px;top:41px/);
  assert.match(
    html,
    /\.selfme-browser-pointer\.awaken svg [^}]*left:-3px; top:-3px; width:38.5px; height:42px; animation:none/,
  );
  assert.doesNotMatch(
    browserPointerMarkup(93, 45, false),
    /class="selfme-browser-pointer awaken"/,
  );
});
function fixture() {
  const visible = new Set<number>(),
    frames: string[] = [],
    events: string[] = [];
  let beforeShow: (() => Promise<void>) | undefined;
  const page = {
    isClosed: () => false,
    screencast: {
      async showOverlay(html: string) {
        const id = frames.push(html);
        const wait = beforeShow;
        beforeShow = undefined;
        await wait?.();
        visible.add(id);
        events.push(`show:${id}`);
        return {
          async dispose() {
            visible.delete(id);
            events.push(`dispose:${id}`);
          },
        };
      },
    },
  } as unknown as Page;
  return {
    page,
    visible,
    frames,
    events,
    onNextShow: (wait: () => Promise<void>) => {
      beforeShow = wait;
    },
  };
}

test("continuing actions install before removing the old marker and stale callbacks cannot replace the new one", async () => {
  const f = fixture();
  try {
    const first = await showBrowserPointer(
      f.page,
      undefined,
      false,
      () => true,
      { point: { x: 20, y: 20 } },
    );
    const next = await showBrowserPointer(
      f.page,
      undefined,
      false,
      () => true,
      { point: { x: 100, y: 100 } },
    );
    assert.deepEqual(f.events.slice(0, 3), ["show:1", "show:2", "dispose:1"]);
    assert.match(
      f.frames[1],
      /class="selfme-browser-pointer continuing travelling aiming"/,
    );
    first(false);
    await settle();
    assert.deepEqual([...f.visible], [2]);
    next(true);
    await clearBrowserPointer(f.page);
    assert.equal(f.visible.size, 0);
  } finally {
    await clearBrowserPointer(f.page);
  }
});

test("a rapid third action continues from the visible position rather than the unfinished destination", async (t) => {
  const f = fixture();
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  try {
    await showBrowserPointer(f.page, undefined, false, () => true, {
      point: { x: 10, y: 10 },
    });
    await showBrowserPointer(f.page, undefined, false, () => true, {
      point: { x: 100, y: 100 },
    });
    clock = 90;
    await showBrowserPointer(f.page, undefined, false, () => true, {
      point: { x: 200, y: 200 },
      from: { x: 100, y: 100 },
    });
    const delta = Number(
      f.frames[2].match(/--selfme-pointer-dx:([^p]+)px/)?.[1],
    );
    assert.ok(
      delta > -130 && delta < -125,
      "the next marker jumped to the unfinished destination",
    );
  } finally {
    await clearBrowserPointer(f.page);
  }
});

test("pause cancels queued click feedback and a restarted marker never travels from a cleared position", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const f = fixture();
  try {
    const hover = await showBrowserPointer(
      f.page,
      undefined,
      false,
      () => true,
      { point: { x: 10, y: 10 } },
    );
    hover(true);
    const click = await showBrowserPointer(
      f.page,
      undefined,
      true,
      () => true,
      { point: { x: 100, y: 100 } },
    );
    click(true);
    await clearBrowserPointer(f.page);
    t.mock.timers.tick(20000);
    await settle();
    assert.equal(
      f.frames.length,
      2,
      "cancelled feedback rendered after the pause",
    );
    assert.equal(f.visible.size, 0);
    await showBrowserPointer(f.page, undefined, false, () => true, {
      point: { x: 40, y: 40 },
      from: { x: 100, y: 100 },
    });
    assert.doesNotMatch(
      f.frames[2],
      /class="selfme-browser-pointer (?:continuing|travelling)/,
    );
  } finally {
    await clearBrowserPointer(f.page);
  }
});

test("a late feedback overlay is disposed when the work is cancelled while it is being created", async () => {
  const f = fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    const done = await showBrowserPointer(f.page, undefined, true, () => true, {
      point: { x: 20, y: 20 },
    });
    f.onNextShow(() => gate);
    done(true);
    await settle();
    assert.equal(f.frames.length, 2);
    const cleared = clearBrowserPointer(f.page);
    release();
    await cleared;
    assert.equal(f.visible.size, 0);
  } finally {
    release();
    await clearBrowserPointer(f.page);
  }
});

test("active work keeps its marker across a long thinking interval, and failed replacement leaves no stale marker", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const f = fixture();
  try {
    await showBrowserPointer(f.page, undefined, false, () => true, {
      point: { x: 10, y: 10 },
    });
    t.mock.timers.tick(100);
    await showBrowserPointer(f.page, undefined, false, () => true, {
      point: { x: 40, y: 40 },
    });
    t.mock.timers.tick(90000);
    await settle();
    assert.deepEqual([...f.visible], [2]);
    f.onNextShow(async () => {
      throw Error("overlay unavailable");
    });
    await showBrowserPointer(f.page, undefined, false, () => true, {
      point: { x: 60, y: 60 },
    });
    assert.equal(f.visible.size, 0);
  } finally {
    await clearBrowserPointer(f.page);
  }
});

test("positionless actions preserve the real last position until the owning work stops", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const f = fixture();
  let active = true;
  try {
    const done = await showBrowserPointer(
      f.page,
      undefined,
      false,
      () => active,
      { point: { x: 25, y: 40 } },
    );
    done(true);
    const noPosition = await showBrowserPointer(
      f.page,
      undefined,
      false,
      () => active,
    );
    noPosition(true);
    t.mock.timers.tick(30000);
    await settle();
    assert.deepEqual([...f.visible], [1]);
    assert.equal(
      f.frames.length,
      1,
      "a non-mouse action invented a new position",
    );
    active = false;
    t.mock.timers.tick(50);
    await settle();
    assert.equal(f.visible.size, 0, "stopped work retained its marker");
  } finally {
    await clearBrowserPointer(f.page);
  }
});

test("an unresolved target clears the old indicator instead of indicating the wrong control", async () => {
  const f = fixture();
  try {
    await showBrowserPointer(f.page, undefined, false, () => true, {
      point: { x: 25, y: 40 },
    });
    const missing = { boundingBox: async () => null };
    await showBrowserPointer(
      f.page,
      missing as unknown as import("playwright-core").Locator,
      false,
      () => true,
    );
    assert.equal(f.visible.size, 0);
  } finally {
    await clearBrowserPointer(f.page);
  }
});

test("the shared pointer has one opaque face, a white rim and a stationary tip", () => {
  assert.equal(selfmePointerSVG.match(/<path\b/g)?.length, 1);
  assert.match(selfmePointerSVG, /fill="#151515" stroke="#FFFFFF"/);
  assert.doesNotMatch(selfmePointerSVG, /opacity|Gradient|<circle/);
  const { settle, idle, click } = browserPointerMotion;
  assert.ok(settle > click);
  const frame = browserPointerMarkup(35, 47, false, false, undefined, {
    phaseMs: settle + 3 * idle + 50,
  });
  assert.ok(
    frame.includes(
      `left:${35 - pointerHotspot}px;top:${47 - pointerHotspot}px`,
    ),
  );
  assert.ok(frame.includes(`--selfme-pointer-phase:-${settle + 50}ms`));
});

test("a drag starting at the current position holds steady until it finishes without showing a click", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const f = fixture();
  const point = { x: 14, y: 30 };
  try {
    const hover = await showBrowserPointer(
      f.page,
      undefined,
      false,
      () => true,
      { point },
    );
    hover(true);
    const drag = await showBrowserPointer(
      f.page,
      undefined,
      false,
      () => true,
      { point, aiming: true },
    );
    t.mock.timers.tick(4000);
    await settle();
    assert.match(
      f.frames.at(-1)!,
      /class="selfme-browser-pointer continuing aiming"/,
    );
    drag(true);
    await settle();
    assert.doesNotMatch(
      f.frames.at(-1)!,
      /class="[^"]*aiming|class="pointer-click"/,
    );
    assert.match(f.frames.at(-1)!, /--selfme-pointer-phase:0ms/);
    assert.deepEqual([...f.visible], [f.frames.length]);
  } finally {
    await clearBrowserPointer(f.page);
  }
});

test("movement and click feedback hold a neutral direction before resuming an upright idle swing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  const f = fixture();
  try {
    const first = await showBrowserPointer(
      f.page,
      undefined,
      false,
      () => true,
      { point: { x: 10, y: 10 } },
    );
    first(true);
    const moved = await showBrowserPointer(
      f.page,
      undefined,
      false,
      () => true,
      { point: { x: 100, y: 100 } },
    );
    moved(true);
    assert.match(f.frames.at(-1)!, /travelling aiming/);
    clock = 180;
    t.mock.timers.tick(180);
    await settle();
    assert.doesNotMatch(f.frames.at(-1)!, /class="[^"]*aiming/);
    assert.match(f.frames.at(-1)!, /--selfme-pointer-phase:0ms/);
    const clicked = await showBrowserPointer(
      f.page,
      undefined,
      true,
      () => true,
      { point: { x: 100, y: 100 } },
    );
    clicked(true);
    await settle();
    assert.match(f.frames.at(-1)!, /class="[^"]*aiming/);
    assert.match(f.frames.at(-1)!, /class="pointer-click"/);
    clock += 320;
    t.mock.timers.tick(320);
    await settle();
    assert.doesNotMatch(f.frames.at(-1)!, /class="[^"]*aiming/);
    assert.doesNotMatch(f.frames.at(-1)!, /class="pointer-click"/);
    assert.deepEqual([...f.visible], [f.frames.length]);
  } finally {
    await clearBrowserPointer(f.page);
  }
});
