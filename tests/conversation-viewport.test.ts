import test from "node:test";
import assert from "node:assert/strict";
import * as V from "../packages/contracts/src/conversation-viewport.ts";

const metrics = { viewportHeight: 600, naturalHeight: 800, turnTop: 640 };
function anchored() {
  const state = V.create();
  V.sent(state, "latest-input");
  V.layout(state, metrics);
  return state;
}

test("a short answer keeps the submitted input 24px from the top across redraws", () => {
  const state = anchored();
  for (let count = 0; count < 50; count++) {
    assert.deepEqual(V.layout(state, metrics), { top: 616, spare: 416 });
    assert.equal(state.mode, "turn");
    assert.equal(state.turn, "latest-input");
    assert.equal(metrics.turnTop - state.scrollTop, 24);
  }
});

test("short reply growth consumes spare and overflowing output follows the real bottom", () => {
  const state = anchored();
  for (const [naturalHeight, spare] of [
    [800, 416],
    [1000, 216],
    [1216, 0],
  ]) {
    assert.deepEqual(V.layout(state, { ...metrics, naturalHeight }), {
      top: 616,
      spare,
    });
  }
  assert.deepEqual(V.layout(state, { ...metrics, naturalHeight: 1800 }), {
    top: 1200,
    spare: 0,
  });
  assert.equal(state.mode, "bottom");
  assert.equal(state.turn, "");
  assert.deepEqual(V.layout(state, { ...metrics, naturalHeight: 2400 }), {
    top: 1800,
    spare: 0,
  });
});

test("manual upward reading reclaims only the offscreen tail and cannot regrow it", () => {
  const state = anchored();
  V.manual(state);
  for (const [scrollTop, spare] of [
    [500, 300],
    [450, 250],
    [300, 100],
    [200, 0],
    [120, 0],
  ]) {
    assert.deepEqual(V.layout(state, { ...metrics, scrollTop }), {
      top: scrollTop,
      spare,
    });
    const maximum = metrics.naturalHeight + spare - metrics.viewportHeight;
    assert.equal(V.layout(state, { ...metrics, scrollTop: 900 }).top, maximum);
    // Return to the reader's chosen position before continuing upward.
    V.layout(state, { ...metrics, scrollTop });
  }
  for (let count = 0; count < 20; count++) {
    assert.deepEqual(V.layout(state, { ...metrics, scrollTop: 616 }), {
      top: 200,
      spare: 0,
    });
  }
});

test("manual downward reading and later streaming never return to turn anchoring", () => {
  const state = anchored();
  V.manual(state);
  assert.equal(state.turn, "");
  for (const [naturalHeight, scrollTop, spare] of [
    [1200, 650, 50],
    [1800, 1000, 0],
    [2200, 1000, 0],
  ]) {
    assert.deepEqual(
      V.layout(state, { ...metrics, naturalHeight, scrollTop }),
      {
        top: scrollTop,
        spare,
      },
    );
    assert.equal(state.mode, "manual");
  }
});

test("jumping to latest removes spare; a subsequent send starts a separate gap", () => {
  const state = anchored();
  V.bottom(state);
  assert.deepEqual(V.layout(state, { ...metrics, naturalHeight: 1600 }), {
    top: 1000,
    spare: 0,
  });
  V.sent(state, "next-input");
  assert.equal(state.scrollTop, 1000);
  assert.deepEqual(
    V.layout(state, {
      viewportHeight: 600,
      naturalHeight: 1900,
      turnTop: 1600,
    }),
    { top: 1576, spare: 276 },
  );
});

test("a missing input anchor and hidden viewport preserve the pending turn", () => {
  const state = V.create();
  state.scrollTop = 120;
  V.sent(state, "not-mounted");
  for (const turnTop of [null, undefined, NaN, Infinity, "640"]) {
    assert.deepEqual(
      V.layout(state, { viewportHeight: 600, naturalHeight: 1000, turnTop }),
      { top: 120, spare: 0 },
    );
  }
  const before = structuredClone(state);
  for (const viewportHeight of [0, -1, NaN, Infinity, undefined, "500"]) {
    assert.deepEqual(
      V.layout(state, { viewportHeight, naturalHeight: 0, turnTop: 0 }),
      { top: 120, spare: 0 },
    );
    assert.deepEqual(state, before);
  }
  assert.deepEqual(V.layout(state, metrics), { top: 616, spare: 416 });
});

test("switching away does not mix saved reading modes, spare, or anchors", () => {
  const first = anchored();
  const second = V.create();
  const firstBefore = structuredClone(first);
  V.manual(second);
  V.layout(second, {
    viewportHeight: 300,
    naturalHeight: 900,
    scrollTop: 80,
  });
  assert.deepEqual(first, firstBefore);
  V.bottom(second);
  V.layout(second, { viewportHeight: 500, naturalHeight: 1200 });
  assert.deepEqual(first, firstBefore);
  assert.deepEqual(V.layout(first, metrics), { top: 616, spare: 416 });
  assert.equal(second.scrollTop, 700);
});

test("viewport resizes keep the same input offset and recompute only necessary spare", () => {
  const state = anchored();
  assert.deepEqual(V.layout(state, { ...metrics, viewportHeight: 400 }), {
    top: 616,
    spare: 216,
  });
  assert.deepEqual(V.layout(state, { ...metrics, viewportHeight: 800 }), {
    top: 616,
    spare: 616,
  });
  V.manual(state);
  V.layout(state, { ...metrics, viewportHeight: 400, scrollTop: 300 });
  assert.equal(state.spare, 0);
  V.layout(state, { ...metrics, viewportHeight: 800 });
  assert.equal(
    state.spare,
    0,
    "resizing after manual reading cannot regrow spare",
  );
});

test("typing geometry preserves a bottom reader without disabling subsequent output following", () => {
  const state = V.bottom(V.create());
  V.layout(state, { viewportHeight: 600, naturalHeight: 3000 });
  for (const viewportHeight of [577, 553, 530, 517]) {
    assert.deepEqual(
      V.layout(state, {
        viewportHeight,
        naturalHeight: 3000,
        scrollTop: 2400,
        preservePosition: true,
      }),
      { top: 2400, spare: 0 },
    );
    assert.equal(state.mode, "bottom");
  }
  assert.deepEqual(
    V.layout(state, { viewportHeight: 517, naturalHeight: 3040 }),
    { top: 2523, spare: 0 },
    "genuine new output still follows after typing",
  );
});

test("composer shrink keeps the reading position until new output or an explicit jump", () => {
  const state = V.bottom(V.create());
  V.layout(state, { viewportHeight: 500, naturalHeight: 3000 });
  state.spare += 100; // The DOM adapter reserves space before native scroll clamping.
  assert.deepEqual(
    V.layout(state, {
      viewportHeight: 600,
      naturalHeight: 3000,
      scrollTop: 2500,
      preservePosition: true,
    }),
    { top: 2500, spare: 100 },
  );
  assert.equal(state.mode, "bottom");
  V.bottom(state);
  assert.deepEqual(
    V.layout(state, { viewportHeight: 600, naturalHeight: 3000 }),
    { top: 2400, spare: 0 },
  );
});

test("composer geometry retains a turn anchor and does not resurrect reclaimed manual space", () => {
  const state = anchored();
  assert.deepEqual(
    V.layout(state, {
      ...metrics,
      viewportHeight: 500,
      preservePosition: true,
    }),
    { top: 616, spare: 316 },
  );
  assert.equal(state.mode, "turn");
  assert.equal(state.turn, "latest-input");
  V.manual(state);
  V.layout(state, { ...metrics, scrollTop: 120 });
  assert.deepEqual(
    V.layout(state, {
      ...metrics,
      viewportHeight: 800,
      preservePosition: true,
    }),
    { top: 0, spare: 0 },
  );
  assert.equal(state.mode, "manual");
});

test("invalid and extremely large geometry never produces negative or infinite scroll", () => {
  const state = V.create();
  V.sent(state, "input");
  assert.deepEqual(
    V.layout(state, {
      viewportHeight: 100,
      naturalHeight: -50,
      turnTop: -10,
      gap: -24,
    }),
    { top: 0, spare: 100 },
  );
  assert.deepEqual(
    V.layout(state, {
      viewportHeight: 100,
      naturalHeight: NaN,
      turnTop: 100,
      gap: Infinity,
    }),
    { top: 76, spare: 176 },
  );
  const extreme = V.layout(state, {
    viewportHeight: Number.MAX_VALUE,
    naturalHeight: 0,
    turnTop: Number.MAX_VALUE,
  });
  assert.equal(Number.isFinite(extreme.top), true);
  assert.equal(Number.isFinite(extreme.spare), true);
  V.bottom(state);
  assert.deepEqual(
    V.layout(state, { viewportHeight: 600, naturalHeight: -1 }),
    {
      top: 0,
      spare: 0,
    },
  );
});

test("invalid and extreme geometry never poisons future manual and bottom navigation", () => {
  const values = [
    -1,
    0,
    12,
    600,
    Number.MAX_VALUE,
    NaN,
    Infinity,
    null,
    undefined,
    "600",
  ];
  const state = V.create();
  for (let n = 0; n < 1000; n++) {
    if (n % 13 === 0) V.sent(state, `input-${n}`);
    else if (n % 7 === 0) V.manual(state);
    else if (n % 17 === 0) V.bottom(state);
    const result = V.layout(state, {
      viewportHeight: values[n % values.length],
      naturalHeight: values[(n * 3) % values.length],
      turnTop: values[(n * 7) % values.length],
      gap: values[(n * 11) % values.length],
    });
    assert.ok(Number.isFinite(result.top) && result.top >= 0);
    assert.ok(Number.isFinite(result.spare) && result.spare >= 0);
  }
  V.bottom(state);
  assert.deepEqual(
    V.layout(state, { viewportHeight: 600, naturalHeight: 300 }),
    { top: 0, spare: 0 },
  );
});
