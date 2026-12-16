import { test } from "node:test";
import assert from "node:assert/strict";
import { OutlineRenderQueue } from "../apps/studio/src/outline-render-queue.ts";

test("progress and loading updates retain the mounted content and focused input identity", () => {
  const queue = new OutlineRenderQueue();
  let builds = 0,
    patches = 0;
  let input: { value: string; focused: boolean };
  const rebuild = () => {
    builds++;
    input = { value: "", focused: false };
  };
  queue.request("notes:revision1:updating", rebuild, () => patches++);
  const original = input!;
  original.value = "需求发现";
  original.focused = true;
  for (let tick = 0; tick < 12; tick++)
    queue.request("notes:revision1:updating", rebuild, () => patches++);
  assert.equal(builds, 1);
  assert.equal(patches, 12);
  assert.equal(input!, original);
  assert.equal(input!.value, "需求发现");
  assert.equal(input!.focused, true);
});

test("an actual content update waits for composition and reads the final committed Chinese text", () => {
  const queue = new OutlineRenderQueue(),
    rendered: string[] = [];
  const input = { value: "" };
  queue.request(
    "revision1",
    () => rendered.push("initial"),
    () => {},
  );
  queue.beginComposition();
  input.value = "需";
  queue.request(
    "revision2",
    () => rendered.push(input.value + ":old-result"),
    () => {},
  );
  input.value = "需求";
  queue.request(
    "revision3",
    () => rendered.push(input.value + ":latest-result"),
    () => {},
  );
  assert.deepEqual(rendered, ["initial"]);
  // compositionend schedules the flush after the browser's final input event.
  input.value = "需求发现";
  queue.finishComposition();
  assert.deepEqual(rendered, ["initial", "需求发现:latest-result"]);
  queue.finishComposition();
  assert.equal(rendered.length, 2);
});

test("returning to current content discards an obsolete deferred replacement", () => {
  const queue = new OutlineRenderQueue(),
    rendered: string[] = [];
  queue.request(
    "current",
    () => rendered.push("current"),
    () => {},
  );
  queue.beginComposition();
  queue.request(
    "temporary",
    () => rendered.push("obsolete"),
    () => {},
  );
  queue.request(
    "current",
    () => rendered.push("duplicate"),
    () => {},
  );
  queue.finishComposition();
  assert.deepEqual(rendered, ["current"]);
});

test("explicit project navigation clears pending composition work from the previous project", () => {
  const queue = new OutlineRenderQueue(),
    rendered: string[] = [];
  queue.request(
    "project-a",
    () => rendered.push("a"),
    () => {},
  );
  queue.beginComposition();
  queue.request(
    "project-a:updated",
    () => rendered.push("old-a"),
    () => {},
  );
  queue.reset();
  queue.request(
    "project-b",
    () => rendered.push("b"),
    () => {},
  );
  queue.finishComposition();
  assert.deepEqual(rendered, ["a", "b"]);
});
