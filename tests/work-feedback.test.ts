import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activityTurnStatus,
  quietProgressDeadline,
  workFeedback,
} from "../apps/studio/src/work-feedback.ts";
import type {
  Run,
  RunView,
  WorkItem,
} from "../packages/contracts/src/contracts.ts";
import { activityGroups } from "../apps/studio/src/activity-bindings.ts";

const run = {
  id: "work",
  status: "running",
  turnId: "second",
  prompts: [],
  question: null,
} as unknown as Run;
test("the quiet notice follows the active task and its own experts, not unrelated conversations", () => {
  const clock = Date.parse("2026-11-12T00:00:00Z");
  const timed = (secs: number, parent?: string) =>
    ({
      ...run,
      ...(parent && { id: "child", agent: { rootRunId: parent } }),
      activity: { lastEventAt: new Date(clock + secs * 1000).toISOString() },
    }) as RunView;
  const active = timed(0);
  assert.equal(quietProgressDeadline(active), clock + 90000);
  assert.equal(
    quietProgressDeadline({ ...active, status: "starting" }),
    clock + 90000,
  );
  assert.equal(
    quietProgressDeadline(active, [timed(60, "work"), timed(75, "other")]),
    clock + 150000,
  );
  assert.equal(
    quietProgressDeadline(timed(120), [timed(60, "work")]),
    clock + 210000,
  );
  assert.equal(
    quietProgressDeadline(active, [
      { ...timed(60, "work"), status: "awaiting_input" },
    ]),
    null,
  );
  assert.equal(
    quietProgressDeadline({
      ...active,
      activity: { ...active.activity, lastEventAt: "" },
    }),
    null,
  );
  for (const status of [
    "awaiting_input",
    "paused",
    "pausing",
    "failed",
    "ended",
    "completed",
  ] as const)
    assert.equal(quietProgressDeadline({ ...active, status }), null);
  for (const change of [
    { waitingForRunId: "other" },
    { pausedForScreenLock: true },
    { question: {} },
    { prompts: [{}] },
    { userQuestions: [{ mode: "blocking", status: "open" }] },
  ])
    assert.equal(
      quietProgressDeadline({ ...active, ...change } as RunView),
      null,
    );
  assert.equal(
    quietProgressDeadline({
      ...active,
      prompts: [{ blocking: false }],
      userQuestions: [{ mode: "async", status: "open" }],
    } as RunView),
    clock + 90000,
  );
});

const item = (
  id: string,
  type = "agentMessage",
  turnId = "first",
  status = "completed",
): WorkItem => ({
  id,
  type,
  turnId,
  status,
  runId: "work",
  text: type === "agentMessage" ? "进展" : "",
  command: null,
  cwd: null,
  exitCode: null,
  details: "{}",
  createdAt: "now",
  totalLength: 2,
  truncated: false,
});
test("continued reasoning keeps a single work marker beneath the latest public progress", () => {
  const items = [
    item("old"),
    item("progress", "agentMessage", "second"),
    item("reasoning", "reasoning", "second", "inProgress"),
  ];
  assert.deepEqual(workFeedback(run, items, true), {
    messageId: "progress",
    label: "正在继续工作",
  });
  assert.equal(workFeedback(run, [], true)?.messageId, null);
  assert.equal(
    workFeedback(run, [{ ...item("foreign"), runId: "other" }], true)
      ?.messageId,
    null,
  );
});
test("silent continuation places its work marker after the current operation group", () => {
  const items = [
    item("old-reply"),
    item("old-action", "commandExecution"),
    item("old-standalone-action", "commandExecution", "previous-resume"),
    item("new-action", "commandExecution", "second"),
    {
      ...item("unrelated-action", "commandExecution", "second"),
      runId: "other",
    },
  ];
  const groups = activityGroups(items);
  assert.equal(groups[0].messageId, "old-reply");
  const currentGroup = groups[2];
  assert.equal(currentGroup.turnId, run.turnId);
  assert.deepEqual(workFeedback(run, items, true, groups), {
    messageId: null,
    groupId: currentGroup.id,
    label: "正在继续工作",
  });
  assert.deepEqual(
    workFeedback(
      run,
      items.slice(0, 3),
      true,
      activityGroups(items.slice(0, 3)),
    ),
    { messageId: null, label: "正在继续工作" },
  );
});
test("connection feedback has no historical anchor while preparing a new turn", () => {
  const previous = [
    item("old-reply", "agentMessage", "second"),
    item("old-command", "commandExecution", "second", "inProgress"),
  ];
  assert.deepEqual(
    workFeedback(
      { ...run, status: "starting" },
      previous,
      true,
      activityGroups(previous),
    ),
    { messageId: null, label: "正在接入本机工具" },
  );
});
test("current visible actions supply their own feedback; completed and stale turn actions do not hide work", () => {
  const action = item("command", "commandExecution", "second", "inProgress");
  assert.equal(workFeedback(run, [action], true), null);
  assert.ok(workFeedback(run, [{ ...action, status: "completed" }], true));
  assert.ok(workFeedback(run, [{ ...action, turnId: "first" }], true));
  assert.equal(activityTurnStatus(run, "first"), "completed");
  assert.equal(activityTurnStatus(run, "second"), "running");
  assert.equal(activityTurnStatus(undefined, "first"), undefined);
});
test("no live feedback for paused, finished, archived, disconnected or blocking work", () => {
  for (const status of [
    "pausing",
    "paused",
    "completed",
    "failed",
    "recoverable",
    "awaiting_input",
  ] as const)
    assert.equal(workFeedback({ ...run, status }, [], true), null);
  assert.equal(workFeedback(run, [], false), null);
  assert.equal(
    workFeedback({ ...run, waitingForRunId: "another" }, [], true),
    null,
  );
  assert.equal(
    workFeedback({ ...run, question: {} as Run["question"] }, [], true),
    null,
  );
  assert.equal(
    workFeedback(
      { ...run, prompts: [{ blocking: true } as Run["prompts"][number]] },
      [],
      true,
    ),
    null,
  );
  assert.ok(
    workFeedback(
      { ...run, prompts: [{ blocking: false } as Run["prompts"][number]] },
      [],
      true,
    ),
  );
});
test("a managed running service is not mistaken for a still-executing command", () => {
  const service = {
    ...item("service", "commandExecution", "second", "inProgress"),
    details: JSON.stringify({
      service: {
        id: "preview",
        title: "Preview",
        url: "http://127.0.0.1:9999",
        state: "running",
      },
    }),
  };
  assert.ok(workFeedback(run, [service], true));
});

test("native task acknowledgement does not add duplicate background work animation", () => {
  const started = {
    ...item("native-start", "subAgentActivity", "second", "completed"),
    details: JSON.stringify({
      kind: "started",
      agentThreadId: "child",
      status: "completed",
    }),
  };
  assert.equal(workFeedback(run, [started], true), null);
  const completed = {
    ...item("native-end", "subAgentActivity", "second", "completed"),
    details: JSON.stringify({
      kind: "completed",
      agentThreadId: "child",
      status: "completed",
    }),
  };
  assert.ok(workFeedback(run, [started, completed], true));
  assert.ok(workFeedback(run, [{ ...started, turnId: "first" }], true));
});
