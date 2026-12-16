import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivityDisclosure } from "../apps/studio/src/ConversationActivity.tsx";
import {
  selectReadingAnchor,
  restoreReadingAnchor,
  readingScrollDisposition,
  createNativeReadingIntent,
  readingAnchorTargets,
  type ReadingAnchorCandidate,
} from "../apps/studio/src/reading-anchor.ts";
import * as Viewport from "../packages/contracts/src/conversation-viewport.ts";

const candidate = (
  id: string,
  top: number,
  bottom: number,
  parentId: string | null = null,
): ReadingAnchorCandidate => ({ id, top, bottom, parentId });

test("reading inside an expanded action anchors the action rather than its enclosing assistant", () => {
  const selection = selectReadingAnchor(
    [
      candidate("assistant", -400, 1200),
      candidate("earlier-action", -200, -15, "assistant"),
      candidate("reading-action", -15, 220, "assistant"),
      candidate("later-action", 230, 600, "assistant"),
    ],
    0,
    500,
  );
  assert.deepEqual(selection, { id: "reading-action", offset: -15 });
});

test("growth before the inspected action preserves its screen position even when the assistant top stays fixed", () => {
  const viewportTop = 100,
    initialScroll = 600,
    initialActionContentTop = 608;
  const reader = selectReadingAnchor(
    [
      candidate("assistant", -100, 1800),
      candidate("action", 108, 360, "assistant"),
    ],
    viewportTop,
    500,
  )!;
  assert.equal(reader.id, "action");
  const state = Viewport.create();
  Viewport.manual(state);
  state.scrollTop = initialScroll;
  for (const precedingGrowth of [20, 65, 120, 240]) {
    const nodeTop =
      viewportTop + initialActionContentTop + precedingGrowth - state.scrollTop;
    const requested = restoreReadingAnchor(
      reader,
      nodeTop,
      viewportTop,
      state.scrollTop,
    );
    const result = Viewport.layout(state, {
      viewportHeight: 500,
      naturalHeight: 2400 + precedingGrowth,
      scrollTop: requested,
    });
    assert.equal(
      viewportTop + initialActionContentTop + precedingGrowth - result.top,
      108,
    );
    assert.equal(state.mode, "manual");
  }
});

test("the clicked summary offset can be retained before its hidden action children mount", () => {
  const summary = { id: "assistant", offset: 180 };
  // The summary itself is visible at click time; opening can mount children
  // and later streamed text above it can grow independently of the assistant.
  assert.equal(restoreReadingAnchor(summary, 280, 100, 600), 600);
  assert.equal(restoreReadingAnchor(summary, 340, 100, 600), 660);
  assert.equal(restoreReadingAnchor(summary, 340, 100, 660), 720);
});

test("a visible message paragraph remains the anchor while all action rows are still below it", () => {
  assert.deepEqual(
    selectReadingAnchor(
      [
        candidate("assistant", -10, 900),
        candidate("later-action", 260, 500, "assistant"),
      ],
      0,
      500,
    ),
    { id: "assistant", offset: -10 },
  );
});

test("hidden, zero-height and offscreen actions cannot replace the visible reading point", () => {
  assert.deepEqual(
    selectReadingAnchor(
      [
        candidate("hidden-action", 0, 0, "assistant"),
        candidate("past-action", -500, -1, "assistant"),
        candidate("future-action", 600, 800, "assistant"),
        candidate("assistant", -100, 900),
      ],
      0,
      500,
    ),
    { id: "assistant", offset: -100 },
  );
  assert.equal(selectReadingAnchor([candidate("a", 0, 100)], 0, 0), null);
});

test("the nearest next record is used in a true gap and nested descendants win shared geometry", () => {
  assert.deepEqual(
    selectReadingAnchor(
      [
        candidate("past", -100, -5),
        candidate("next", 30, 200),
        candidate("later", 220, 400),
      ],
      0,
      500,
    ),
    { id: "next", offset: 30 },
  );
  assert.deepEqual(
    selectReadingAnchor(
      [
        candidate("outer", -100, 700),
        candidate("middle", -20, 500, "outer"),
        candidate("inner", -20, 500, "middle"),
      ],
      0,
      500,
    ),
    { id: "inner", offset: -20 },
  );
});

test("unrelated messages, invalid geometry and parent cycles do not break selection or restoration", () => {
  assert.deepEqual(
    selectReadingAnchor(
      [
        candidate("old", -300, -10),
        candidate("current", -5, 100),
        candidate("next", 150, 300),
        candidate("invalid", Number.NaN, 500),
      ],
      0,
      500,
    ),
    { id: "current", offset: -5 },
  );
  assert.doesNotThrow(() =>
    selectReadingAnchor(
      [candidate("a", 0, 100, "b"), candidate("b", 0, 100, "a")],
      0,
      500,
    ),
  );
  assert.equal(
    restoreReadingAnchor({ id: "a", offset: 5 }, Number.NaN, 0, 120),
    120,
  );
});

test("a collapsed or zero-height prior reader preserves scroll position instead of using a zero rectangle", () => {
  const prior = { id: "action", offset: -120 };
  assert.equal(restoreReadingAnchor(prior, 0, 100, 640, 0), 640);
  assert.equal(restoreReadingAnchor(prior, 80, 100, 640, 80), 640);
  assert.equal(restoreReadingAnchor(prior, 80, 100, 640, Number.NaN), 640);
  assert.deepEqual(
    selectReadingAnchor(
      [
        candidate("assistant", -60, 600),
        candidate("action", 0, 0, "assistant"),
      ],
      0,
      500,
    ),
    { id: "assistant", offset: -60 },
  );
});

test("a pending activity summary can anchor without a public message id and retain its position on either toggle", () => {
  const pendingSummary = { id: "", offset: 170 };
  // Capture before opening when children have no visible geometry yet.
  const before = restoreReadingAnchor(pendingSummary, 270, 100, 500, 294);
  assert.equal(before, 500);
  const afterEarlierGrowth = restoreReadingAnchor(
    pendingSummary,
    330,
    100,
    before,
    354,
  );
  assert.equal(afterEarlierGrowth, 560);
  // Capturing that same visible parent summary before closing does not use the
  // now-hidden child's zero rect, and closing children below it changes no top.
  assert.equal(
    restoreReadingAnchor(pendingSummary, 270, 100, afterEarlierGrowth, 294),
    560,
  );
});

test("own fractional clamp events are inert but an equal-position native wheel still reclaims once", () => {
  // Native max-scroll rounding can reduce a requested top by 0.5px. That
  // programmatic scroll must not trigger layout -> spare shrink -> scroll.
  for (const moved of [0, -0.5, 0.5])
    assert.equal(readingScrollDisposition(moved, false, false), "none");
  assert.equal(readingScrollDisposition(0, false, true), "read");
  assert.equal(readingScrollDisposition(-20, false, true), "read");
  assert.equal(readingScrollDisposition(20, false, false), "read");
});

test("geometry-driven scrolling keeps the saved action offset until layout compensates upstream growth", () => {
  assert.equal(readingScrollDisposition(0, true, false), "layout");
  assert.equal(readingScrollDisposition(-30, true, false), "layout");
  const reader = { id: "summary", offset: 180 };
  const viewportTop = 45;
  let scrollTop = 40;
  for (let growth = 40; growth <= 800; growth += 40) {
    // Public paragraphs grow in the same assistant; an own scroll event can
    // arrive before ResizeObserver. Never recapture the already-shifted offset.
    const action = readingScrollDisposition(0, true, false);
    assert.equal(action, "layout");
    const nodeTop = viewportTop + reader.offset + growth + 40 - scrollTop;
    scrollTop = restoreReadingAnchor(reader, nodeTop, viewportTop, scrollTop);
    assert.equal(viewportTop + reader.offset + growth + 40 - scrollTop, 225);
    assert.equal(reader.offset, 180);
  }
});

test("native reading intent expires after its input frame and is consumed by only one scroll event", () => {
  let sequence = 0;
  const frames = new Map<number, () => void>();
  const intent = createNativeReadingIntent(
    (callback) => {
      frames.set(++sequence, callback);
      return sequence;
    },
    (frame) => {
      frames.delete(frame);
    },
  );
  intent.arm();
  assert.equal(intent.peek(), true);
  assert.equal(intent.take(), true);
  assert.equal(intent.take(), false);
  assert.equal(frames.size, 0);
  intent.arm();
  // Home at the boundary and a scrollbar click can produce no scroll event.
  const callback = [...frames.values()][0];
  frames.clear();
  callback();
  assert.equal(intent.peek(), false);
  assert.equal(readingScrollDisposition(0, true, intent.take()), "layout");
  intent.arm();
  intent.clear(); // sent, jump-to-bottom, disclosure and detach clear input.
  assert.equal(intent.peek(), false);
  assert.equal(frames.size, 0);
});

test("disclosure summary identity survives updated labels, pane remounts, and nested records", () => {
  const render = (storageKey: string, label: string) =>
    renderToStaticMarkup(
      createElement(ActivityDisclosure, {
        storageKey,
        label,
        children: () => "body",
      }),
    );
  const key = JSON.stringify(["conversation", "group", "run/turn"]);
  const original = render(key, "正在检查");
  const updated = render(key, "执行中 · 2 项操作");
  const restored = render(key, "检查完成");
  const identity = (markup: string) =>
    markup.match(/<summary id="([^"]+)"/)![1];
  assert.equal(identity(original), identity(updated));
  assert.equal(identity(updated), identity(restored));
  assert.match(original, /data-reading-anchor="true"/);
  assert.notEqual(
    identity(original),
    identity(render(key + ":output", "命令输出")),
  );
});

test("an unidentified summary falls back to its owner's own coordinate after unmount, never the summary offset", () => {
  const summary = {
    id: "",
    offset: 180,
    fallback: { id: "assistant", offset: -120 },
  };
  const targets = readingAnchorTargets(summary);
  assert.deepEqual(targets, [{ id: "assistant", offset: -120 }]);
  assert.equal(restoreReadingAnchor(targets[0], -20, 100, 500, 600), 500);
  assert.equal(readingAnchorTargets({ id: "", offset: 180 }).length, 0);
  const stable = { ...summary, id: "activity-summary" };
  assert.deepEqual(
    readingAnchorTargets(stable).map(({ id, offset }) => ({ id, offset })),
    [
      { id: "activity-summary", offset: 180 },
      { id: "assistant", offset: -120 },
    ],
  );
});

test("held scrollbar or pan input survives frame expiry without treating stationary own writes as user input", () => {
  const frames = new Map<number, () => void>();
  let id = 0;
  const intent = createNativeReadingIntent(
    (callback) => {
      frames.set(++id, callback);
      return id;
    },
    (frame) => {
      frames.delete(frame);
    },
  );
  intent.arm();
  intent.begin();
  for (const callback of frames.values()) callback();
  frames.clear();
  assert.equal(intent.peek(), true);
  for (const moved of [40, 25, -18]) {
    assert.equal(
      readingScrollDisposition(moved, true, intent.take(moved)),
      "read",
    );
    assert.equal(readingScrollDisposition(0, false, intent.take(0)), "none");
    assert.equal(
      readingScrollDisposition(-0.5, false, intent.take(-0.5)),
      "none",
    );
  }
  intent.end();
  assert.equal(intent.take(0), true); // A final release scroll can already be saved.
  assert.equal(intent.take(50), false);
  intent.begin();
  intent.clear(); // scrollend, blur and detach terminate inertial/pointer intent.
  assert.equal(readingScrollDisposition(50, true, intent.take(50)), "layout");
});
