import test from "node:test";
import assert from "node:assert/strict";
import {
  COMPASS_QUOTES,
  COMPASS_STORAGE_KEY,
  consumeCompass,
  createCompassRepository,
  initialCompassState,
  readCompassState,
  type CompassLocks,
  type CompassStorage,
} from "../apps/studio/src/compass-model.ts";

function storage(): CompassStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}
test("the common quote repository retains all 64 approved lines and four directions", () => {
  assert.equal(COMPASS_QUOTES.length, 64);
  assert.deepEqual(
    [...new Set(COMPASS_QUOTES.map((quote) => quote.direction))],
    ["encouragement", "judgment", "focus", "verification"],
  );
});
test("a complete fallback cycle uses every line once, including across reloads, without boundary repetition", () => {
  let state = initialCompassState(() => 0),
    last = "";
  for (let cycle = 0; cycle < 3; cycle++) {
    const ids = new Set<string>();
    for (let index = 0; index < 64; index++) {
      const before = JSON.stringify(state);
      const result = consumeCompass(state, () => 0);
      assert.equal(
        JSON.stringify(state),
        before,
        "consumption does not mutate the caller's snapshot",
      );
      assert.notEqual(result.quote.id, last);
      assert.equal(ids.has(result.quote.id), false);
      ids.add(result.quote.id);
      last = result.quote.id;
      state = readCompassState(JSON.stringify(result.state))!;
      assert.ok(state);
    }
    assert.equal(ids.size, 64);
    assert.equal(state.remaining.length, 0);
    assert.equal(state.cycle, cycle + 1);
  }
});
test("reconstructing the repository resumes the persisted remaining contents, not a fresh deck", async () => {
  const disk = storage();
  const first = await createCompassRepository({
    storage: disk,
    random: () => 0,
  }).claim();
  const written = readCompassState(disk.getItem(COMPASS_STORAGE_KEY))!;
  assert.equal(written.remaining.length, 63);
  assert.equal(written.used, true);
  assert.equal(
    written.remaining.some((quote) => quote.id === first.id),
    false,
  );
  const reloaded = createCompassRepository({
    storage: disk,
    random: () => 0.9,
  });
  const second = await reloaded.claim();
  assert.equal(second.id, written.remaining.at(-1)!.id);
  assert.equal(
    readCompassState(disk.getItem(COMPASS_STORAGE_KEY))!.remaining.length,
    62,
  );
});
test("origin-wide locks serialize competing windows' claims against the same persisted pool", async () => {
  const disk = storage();
  let tail = Promise.resolve();
  const locks: CompassLocks = {
    request<T>(_name: string, callback: () => T | Promise<T>): Promise<T> {
      const operation = tail.then(callback);
      tail = operation.then(
        () => {},
        () => {},
      );
      return operation;
    },
  };
  const windows = Array.from({ length: 5 }, () =>
    createCompassRepository({ storage: disk, locks, random: () => 0 }),
  );
  const claimed = await Promise.all(
    Array.from({ length: 40 }, (_, index) =>
      windows[index % windows.length].claim(),
    ),
  );
  assert.equal(new Set(claimed.map((quote) => quote.id)).size, 40);
  assert.equal(
    readCompassState(disk.getItem(COMPASS_STORAGE_KEY))!.remaining.length,
    24,
  );
});
test("storage and lock failures retain a usable session queue without resetting it each time", async () => {
  const broken: CompassStorage = {
    getItem() {
      throw new Error("denied");
    },
    setItem() {
      throw new Error("full");
    },
  };
  const locks: CompassLocks = {
    async request() {
      throw new Error("unavailable");
    },
  };
  const repository = createCompassRepository({
    storage: broken,
    locks,
    random: () => 0,
  });
  const claimed = await Promise.all(
    Array.from({ length: 64 }, () => repository.claim()),
  );
  assert.equal(new Set(claimed.map((quote) => quote.id)).size, 64);
  // A quota/write error may leave an old valid value readable; do not replay it.
  const stale = JSON.stringify(initialCompassState(() => 0));
  const readonly: CompassStorage = {
    getItem() {
      return stale;
    },
    setItem() {
      throw new Error("quota");
    },
  };
  const readonlyRepository = createCompassRepository({
    storage: readonly,
    random: () => 0,
  });
  const unchanged = await Promise.all(
    Array.from({ length: 10 }, () => readonlyRepository.claim()),
  );
  assert.equal(new Set(unchanged.map((quote) => quote.id)).size, 10);
});
test("corrupted content or progress is rejected, and opening recovers a valid local fallback", async () => {
  const initial = initialCompassState(() => 0);
  for (const malformed of [
    "invalid",
    JSON.stringify({ ...initial, schema: 2 }),
    JSON.stringify({ ...initial, cycle: Number.MAX_SAFE_INTEGER + 1 }),
    JSON.stringify({
      ...initial,
      remaining: [{ ...initial.remaining[0], text: "untrusted replacement" }],
    }),
    JSON.stringify({
      ...initial,
      remaining: [initial.remaining[0], initial.remaining[0]],
    }),
    JSON.stringify({ ...initial, used: true }),
  ])
    assert.equal(readCompassState(malformed), null);
  const disk = storage();
  disk.setItem(COMPASS_STORAGE_KEY, "invalid");
  const quote = await createCompassRepository({
    storage: disk,
    random: () => 0,
  }).claim();
  assert.ok(COMPASS_QUOTES.some((known) => known.id === quote.id));
  assert.ok(readCompassState(disk.getItem(COMPASS_STORAGE_KEY)));
});
