import assert from "node:assert/strict";
import test from "node:test";
import { WorkAwake } from "../apps/desktop/src/work-awake.ts";
import type { ComputerUseView } from "../packages/contracts/src/computer-use.ts";
import type { MemoryDreamView } from "../packages/contracts/src/memory-dream.ts";
import type { ProjectOutlineSummary } from "../packages/contracts/src/product-outline.ts";
import type { PendingPrompt } from "../packages/contracts/src/contracts.ts";
import { AGENT_TOOL_IDS } from "../packages/contracts/src/ui-services.ts";
import { testRun, testSnapshot } from "./fixtures/tasks.ts";

const system = "prevent-app-suspension";
const display = "prevent-display-sleep";
const snapshot = testSnapshot();

function powerRequests() {
  const holds = new Map<number, string>();
  let next = 0;
  const awake = new WorkAwake({
    start(kind) {
      holds.set(next, kind);
      return next++;
    },
    stop(id) {
      assert.ok(holds.delete(id), `orphaned sleep request ${id}`);
      return true;
    },
  });
  return { awake, holds };
}

test("every CLI uses the same system request while work can advance", () => {
  const { awake, holds } = powerRequests();
  for (const toolId of AGENT_TOOL_IDS)
    awake.update({
      ...snapshot,
      runs: [testRun({ toolId, status: "running" })],
    });
  assert.deepEqual([...holds], [[0, system]]);
  awake.update(null);
  awake.update(null);
  assert.equal(holds.size, 0);
});

test("ordinary work across all CLIs holds display power when keep-screen-on is enabled", () => {
  const { awake, holds } = powerRequests();
  const working = { ...snapshot, runs: [testRun({ status: "running" })] };
  for (const toolId of AGENT_TOOL_IDS) {
    working.runs[0].toolId = toolId;
    awake.update(working, { keepDisplayAwake: true });
  }
  assert.deepEqual(
    [...holds],
    [
      [0, system],
      [1, display],
    ],
  );
  awake.update(working, { desktopUnavailable: true, keepDisplayAwake: true });
  assert.deepEqual([...holds], [[0, system]]);
  awake.update(working, { keepDisplayAwake: true });
  assert.deepEqual(
    [...holds],
    [
      [0, system],
      [2, display],
    ],
  );
  awake.update(working, { keepDisplayAwake: false });
  assert.deepEqual([...holds], [[0, system]]);
  working.runs[0].status = "completed";
  awake.update(working, { keepDisplayAwake: true });
  assert.equal(holds.size, 0);
});

test("display preference works independently when lock continuation is off", () => {
  const { awake, holds } = powerRequests();
  const working = { ...snapshot, runs: [testRun({ status: "running" })] };
  const disabled = { continueTasksWhenLocked: false };
  awake.update(working, disabled);
  assert.equal(holds.size, 0);
  awake.update(working, { ...disabled, keepDisplayAwake: true });
  assert.deepEqual(
    [...holds],
    [
      [0, system],
      [1, display],
    ],
  );
  working.runs[0].status = "pausing";
  awake.update(working, {
    ...disabled,
    desktopUnavailable: true,
    keepDisplayAwake: true,
  });
  assert.deepEqual([...holds], [[0, system]]);
  working.runs[0].status = "paused";
  awake.update(working, {
    ...disabled,
    desktopUnavailable: true,
    keepDisplayAwake: true,
  });
  assert.equal(holds.size, 0);
});

test("parallel work retains the request until the last run actually pauses or finishes", () => {
  const { awake, holds } = powerRequests();
  const parent = testRun({ status: "running" });
  const child = testRun({ id: "child", status: "starting" });
  const update = () =>
    awake.update({ ...snapshot, runs: [parent], agentRuns: [child] });
  update();
  parent.status = "completed";
  child.status = "pausing";
  update();
  assert.deepEqual([...holds], [[0, system]]);
  child.status = "paused";
  update();
  assert.equal(holds.size, 0);
  child.status = "running";
  update();
  assert.deepEqual([...holds], [[1, system]]);
  child.status = "failed";
  update();
  assert.equal(holds.size, 0);
});

test("queued, historical and blocking requests do not keep an otherwise idle machine awake", () => {
  const { awake, holds } = powerRequests();
  const prompt: PendingPrompt = {
    id: "prompt",
    turnId: "turn",
    kind: "input",
    title: "Question",
    detail: "Choose",
    revision: 1,
  };
  const waiting = testRun({ status: "running", prompts: [prompt] });
  awake.update({
    ...snapshot,
    runs: [
      waiting,
      testRun({ status: "starting", waitingForRunId: "earlier" }),
      testRun({ status: "recoverable" }),
      testRun({ status: "awaiting_input" }),
      testRun({ status: "completed" }),
      testRun({ status: "failed" }),
    ],
  });
  assert.equal(holds.size, 0);
  prompt.blocking = false;
  awake.update({ ...snapshot, runs: [waiting] });
  assert.deepEqual([...holds], [[0, system]]);
  prompt.blocking = true;
  awake.update({ ...snapshot, runs: [waiting] });
  assert.equal(holds.size, 0);
});

test("the selected authorized computer session requests display power only while its owner can work", () => {
  const { awake, holds } = powerRequests();
  const owner = testRun({ id: "desktop", status: "running" });
  const other = testRun({ id: "other", status: "running" });
  const session: NonNullable<ComputerUseView["session"]> = {
    id: "window-session",
    runId: owner.id,
    application: "Fixture",
    revision: 1,
    state: "confirm",
    windows: [],
    access: "control",
    window: { id: "window", application: "Fixture", title: "Fixture" },
  };
  const computerUse: ComputerUseView = {
    platform: "darwin",
    permissions: { screen: "granted", input: "granted" },
    session,
    pointer: null,
  };
  const update = (runs = [owner, other]) =>
    awake.update({ ...snapshot, runs, computerUse });
  update([owner]);
  assert.equal(holds.size, 0);
  update();
  assert.deepEqual([...holds], [[0, system]]);
  session.state = "active";
  update();
  assert.deepEqual(
    [...holds],
    [
      [0, system],
      [1, display],
    ],
  );
  owner.status = "pausing";
  update();
  assert.deepEqual([...holds], [[0, system]]);
  owner.status = "running";
  session.state = "resuming";
  session.reason = "Waiting for focus";
  update([owner]);
  assert.equal(holds.size, 0);
  session.state = "active";
  computerUse.permissions.input = "required";
  update();
  assert.deepEqual([...holds.values()], [system]);
  session.access = "observe";
  update();
  assert.deepEqual([...holds.values()], [system, display]);
  update([other]);
  assert.deepEqual([...holds.values()], [system]);
  update([]);
  assert.equal(holds.size, 0);
  update([owner]);
  assert.deepEqual([...holds.values()], [system, display]);
  awake.update(null);
  assert.equal(holds.size, 0);
});

test("lock drops display power immediately and a stale unlock snapshot cannot re-enable it", () => {
  const { awake, holds } = powerRequests();
  const owner = testRun({ id: "desktop", status: "running" });
  const other = testRun({ id: "other", status: "running" });
  const computerUse: ComputerUseView = {
    platform: "darwin",
    permissions: { screen: "granted", input: "granted" },
    session: {
      id: "session",
      runId: owner.id,
      application: "Fixture",
      revision: 1,
      state: "active",
      windows: [],
      access: "control",
      window: { id: "window", application: "Fixture", title: "Fixture" },
    },
    pointer: null,
  };
  const working = { ...snapshot, runs: [owner, other], computerUse };
  awake.update(working);
  assert.deepEqual(
    [...holds],
    [
      [0, system],
      [1, display],
    ],
  );
  awake.update(working, { desktopUnavailable: true });
  assert.deepEqual([...holds], [[0, system]]);
  awake.update({
    ...working,
    computerUse: { ...computerUse, screenLocked: true },
  });
  assert.deepEqual([...holds], [[0, system]]);
  owner.status = "paused";
  awake.update({ ...working, computerUse: { ...computerUse, session: null } });
  assert.deepEqual([...holds], [[0, system]]);
  other.status = "completed";
  awake.update(working);
  assert.equal(holds.size, 0);
});

test("live outline and memory jobs hold system power until they wait or finish", () => {
  const { awake, holds } = powerRequests();
  const run = testRun();
  const outline: ProjectOutlineSummary = {
    projectId: run.projectId,
    revision: 1,
    status: "updating",
    currentVersion: "2",
    snapshotVersion: "1",
    groupCount: 1,
    featureCount: 2,
    error: "",
    updatedAt: run.updatedAt,
  };
  const dream: MemoryDreamView = {
    enabled: true,
    revision: 1,
    history: [],
    blockedReason: "",
    project: { id: run.projectId, name: "Example" },
    job: {
      id: "job",
      projectId: run.projectId,
      projectName: "Example",
      toolId: "kimi",
      status: "running",
      phase: "reading",
      reason: "",
      startedAt: run.createdAt,
      finishedAt: null,
      effects: [],
    },
  };
  assert.ok(dream.job);
  awake.update({ ...snapshot, productOutlines: [outline], memoryDream: dream });
  outline.status = "ready";
  awake.update({ ...snapshot, productOutlines: [outline], memoryDream: dream });
  assert.deepEqual([...holds], [[0, system]]);
  dream.job.status = "waiting";
  awake.update({ ...snapshot, productOutlines: [outline], memoryDream: dream });
  assert.equal(holds.size, 0);
});
