import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkItem } from "../packages/contracts/src/contracts.ts";
import {
  nativeCollaboration,
  isNativeCollaboration,
} from "../apps/studio/src/native-collaboration-model.ts";
import { ConversationActivity } from "../apps/studio/src/ConversationActivity.tsx";
import { sourceAnchor } from "../apps/studio/src/source-navigation.ts";

function item(
  id: string,
  type: string,
  data: unknown,
  overrides: Partial<WorkItem> = {},
): WorkItem {
  return {
    id,
    type,
    runId: "run",
    turnId: "turn",
    status: "completed",
    text: "",
    details: JSON.stringify(data),
    command: null,
    cwd: null,
    exitCode: null,
    createdAt: "2026-11-14T00:00:00Z",
    totalLength: 0,
    truncated: false,
    ...overrides,
  };
}
const start = (n: number) =>
  item(`start-${n}`, "subAgentActivity", {
    kind: "started",
    agentThreadId: "child-" + n,
    agentPath: "/root/task_" + n,
    startedAtMs: 1000 + n * 100,
    completedAtMs: 1000 + n * 100,
    status: "completed",
  });
const end = (n: number) =>
  item(`end-${n}`, "subAgentActivity", {
    kind: "completed",
    agentThreadId: "child-" + n,
    agentPath: "/root/task_" + n,
    startedAtMs: 21000 + n * 100,
    completedAtMs: 21000 + n * 100,
    status: "completed",
  });
const wait = (n: number) =>
  item(`wait-${n}`, "collabAgentToolCall", {
    tool: "wait",
    receiverThreadIds: [],
    agentsStates: {},
    startedAtMs: 1000,
    completedAtMs: 8000,
  });

test("nine Codex receipts describe three tasks, preserving unassigned waits and every source", () => {
  const input = [
    start(0),
    start(1),
    start(2),
    wait(0),
    end(0),
    wait(1),
    end(1),
    wait(2),
    end(2),
  ];
  const view = nativeCollaboration(input, "completed");
  assert.equal(view.tasks.length, 3);
  assert.deepEqual(
    view.tasks.map((t) => [t.label, t.status, t.durationMs, t.events.length]),
    [0, 1, 2].map((n) => ["task_" + n, "completed", 20000, 2]),
  );
  assert.deepEqual(
    view.coordination.map((i) => i.id),
    ["wait-0", "wait-1", "wait-2"],
  );
  assert.deepEqual(
    [...view.tasks.flatMap((t) => t.events), ...view.coordination]
      .map((i) => i.id)
      .sort(),
    input.map((i) => i.id).sort(),
  );
});

test("completed acknowledgements never complete a task or invent an acknowledgement duration", () => {
  const view = nativeCollaboration([start(0)], "running");
  assert.equal(view.tasks[0].status, "inProgress");
  assert.equal(view.tasks[0].durationMs, null);
  assert.equal(view.tasks[0].result, "");
  assert.equal(
    nativeCollaboration([start(0)], "completed").tasks[0].status,
    "unconfirmed",
  );
  const missing = nativeCollaboration([end(0)], "completed").tasks[0];
  assert.equal(missing.status, "completed");
  assert.equal(missing.durationMs, null);
});

test("an explicitly later native restart stays active when an older completion arrives late", () => {
  const again = item("start-again", "subAgentActivity", {
    kind: "started",
    agentThreadId: "child-0",
    startedAtMs: 25000,
    completedAtMs: 25000,
  });
  const late = item("old-end", "subAgentActivity", {
    kind: "completed",
    agentThreadId: "child-0",
    completedAtMs: 21000,
  });
  const view = nativeCollaboration([start(0), end(0), again, late], "running");
  assert.equal(view.tasks.length, 1);
  assert.equal(view.tasks[0].events.length, 4);
  assert.equal(view.tasks[0].status, "inProgress");
  assert.equal(view.tasks[0].durationMs, null);
});

test("task identities never cross run or turn boundaries, nor merge by equal task paths", () => {
  const a = start(0),
    b = { ...start(1), details: a.details },
    c = { ...a, runId: "other" },
    d = { ...a, turnId: "other" };
  // b uses the same explicit child identity and therefore is the same task in this turn.
  assert.equal(nativeCollaboration([a, b, c, d]).tasks.length, 3);
  const samePath = item("separate", "subAgentActivity", {
    kind: "started",
    agentThreadId: "separate",
    agentPath: "/root/task_0",
  });
  assert.equal(nativeCollaboration([a, samePath]).tasks.length, 2);
});

test("unknown identities remain coordination records, and incomplete results stay unknown", () => {
  const anonymous = item("anonymous", "subAgentActivity", {
    kind: "completed",
    agentPath: "/root/repeated",
  });
  const failed = item("failed", "subAgentActivity", {
    kind: "failed",
    agentThreadId: "child-1",
    error: { message: "Unavailable" },
  });
  const view = nativeCollaboration(
    [start(0), start(1), failed, anonymous],
    "paused",
  );
  assert.deepEqual(
    view.tasks.map((t) => [t.status, t.result]),
    [
      ["unconfirmed", ""],
      ["failed", "Unavailable"],
    ],
  );
  assert.deepEqual(view.coordination, [anonymous]);
});

test("explicitly addressed wait state can update a known task without manufacturing another task", () => {
  const addressed = item("wait-result", "collabAgentToolCall", {
    tool: "wait",
    receiverThreadIds: ["child-0"],
    agentsStates: {
      "child-0": { status: "completed", message: "Done" },
      unaddressed: { status: "completed", message: "Do not attach" },
    },
    completedAtMs: 9000,
  });
  const view = nativeCollaboration([start(0), addressed]);
  assert.equal(view.tasks.length, 1);
  assert.equal(view.tasks[0].result, "Done");
  assert.equal(view.tasks[0].durationMs, 8000);
  assert.equal(view.coordination.length, 1);
});

test("stale task and wait receipts cannot replace a restart or a later failure", () => {
  const restart = item("restart", "subAgentActivity", {
    kind: "started",
    agentThreadId: "child-0",
    startedAtMs: 25000,
  });
  const failure = item("failure", "subAgentActivity", {
    kind: "failed",
    agentThreadId: "child-0",
    completedAtMs: 27000,
    error: { message: "Second attempt failed" },
  });
  const stale = (status: string) =>
    item("wait-" + status, "collabAgentToolCall", {
      tool: "wait",
      receiverThreadIds: ["child-0"],
      agentsStates: { "child-0": { status, message: "Old snapshot" } },
      completedAtMs: 22000,
    });
  const old = [end(0), stale("completed"), stale("running")];
  for (const events of [
    [start(0), ...old, restart],
    [start(0), restart, ...old],
    [restart, ...old, start(0)],
  ]) {
    const view = nativeCollaboration(events, "running");
    assert.equal(view.tasks.length, 1);
    assert.equal(view.coordination.length, 2);
    assert.equal(view.tasks[0].events.length, 3);
    assert.equal(view.tasks[0].status, "inProgress");
    assert.equal(view.tasks[0].result, "");
    assert.equal(view.tasks[0].durationMs, null);
  }
  for (const events of [
    [start(0), ...old, restart, failure],
    [start(0), failure, restart, ...old],
    [failure, ...old, start(0), restart],
  ]) {
    const [task] = nativeCollaboration(events, "completed").tasks;
    assert.equal(task.status, "failed");
    assert.equal(task.result, "Second attempt failed");
    assert.equal(task.durationMs, 2000);
  }
  const [task] = nativeCollaboration([start(0), failure, end(0)]).tasks;
  assert.equal(task.status, "failed");
  assert.equal(task.durationMs, 26000);
});

test("an early addressed result joins a known task, never an unobserved peer", () => {
  const early = item("early", "collabAgentToolCall", {
    tool: "wait",
    receiverThreadIds: ["child-0", "other"],
    agentsStates: {
      "child-0": { status: "failed", message: "No match" },
      other: { status: "completed", message: "Different task" },
    },
    completedAtMs: 24000,
  });
  for (const events of [
    [early, end(0), start(0)],
    [start(0), end(0), early],
  ]) {
    const view = nativeCollaboration(events, "completed");
    assert.equal(view.tasks.length, 1);
    assert.equal(view.tasks[0].status, "failed");
    assert.equal(view.tasks[0].result, "No match");
    assert.equal(view.tasks[0].durationMs, 23000);
    assert.deepEqual(view.coordination, [early]);
  }
});

test("a later wait confirming the same state preserves the actual result and end time", () => {
  const done = { ...end(0), text: "Original report" };
  const snapshot = item("wait-again", "collabAgentToolCall", {
    tool: "wait",
    receiverThreadIds: ["child-0"],
    agentsStates: { "child-0": { status: "completed" } },
    completedAtMs: 30000,
  });
  const [task] = nativeCollaboration([start(0), done, snapshot]).tasks;
  assert.equal(task.status, "completed");
  assert.equal(task.result, done.text);
  assert.equal(task.durationMs, 20000);
});

test("linked tool callbacks retain the newest terminal result and duration", () => {
  const call = (id: string, status: string, result: string, end?: number) =>
    item(
      id,
      "dynamicToolCall",
      {
        tool: "Agent",
        native: { tool_use_id: "job" },
        startedAtMs: 500,
        completedAtMs: end,
        result,
      },
      { status },
    );
  const failure = call("failure", "failed", "Unavailable", 9800);
  const obsolete = call("old", "completed", "Earlier result", 6500);
  const progress = call("progress", "inProgress", "Earlier progress");
  for (const events of [
    [failure, obsolete, progress],
    [progress, obsolete, failure],
  ]) {
    const [task] = nativeCollaboration(events, "completed").tasks;
    assert.equal(task.status, "failed");
    assert.equal(task.result, "Unavailable");
    assert.equal(task.durationMs, 9300);
    assert.deepEqual(task.events, events);
  }
});

test("Qwen ACP updates are one call per task with nested source text and no fabricated duration", () => {
  const raw = {
    server: "Qwen Code",
    tool: "核对搜索",
    arguments: { description: "核对搜索", prompt: "检查中文" },
    native: { toolCallId: "call", _meta: { qwen: { toolName: "Agent" } } },
  };
  const running = item("call", "mcpToolCall", raw, { status: "inProgress" });
  const done = item("call", "mcpToolCall", {
    ...raw,
    result: {
      content: [
        { type: "content", content: { type: "text", text: "中文检索已核对" } },
      ],
    },
  });
  assert.ok(isNativeCollaboration(running));
  const view = nativeCollaboration([running, done]);
  assert.equal(view.tasks.length, 1);
  assert.equal(view.tasks[0].events.length, 1);
  assert.equal(view.tasks[0].label, "核对搜索");
  assert.equal(view.tasks[0].result, "中文检索已核对");
  assert.equal(view.tasks[0].durationMs, null);
  const late = nativeCollaboration([done, running], "completed");
  assert.equal(late.tasks[0].status, "completed");
  assert.equal(late.tasks[0].result, "中文检索已核对");
  assert.deepEqual(late.tasks[0].events, [done]);
  assert.ok(
    !isNativeCollaboration(
      item("foreign", "mcpToolCall", {
        server: "unknown-service",
        tool: "Task",
      }),
    ),
  );
});

test("updates to a single receipt respect explicit time and permit a real restart", () => {
  const call = (status: string, startedAtMs: number, completedAtMs?: number) =>
    item(
      "single",
      "dynamicToolCall",
      {
        tool: "Task",
        startedAtMs,
        completedAtMs,
        result: status,
      },
      { status },
    );
  const old = call("completed", 1000, 2100);
  const failed = call("failed", 3100, 4200);
  const restart = call("inProgress", 5000);
  for (const events of [
    [old, failed],
    [failed, old],
  ]) {
    const [task] = nativeCollaboration(events).tasks;
    assert.equal(task.status, "failed");
    assert.deepEqual(task.events, [failed]);
    assert.equal(task.durationMs, 1100);
  }
  const [task] = nativeCollaboration([failed, restart, old]).tasks;
  assert.equal(task.status, "inProgress");
  assert.equal(task.durationMs, null);
  assert.deepEqual(task.events, [restart]);
});

test("Claude task callbacks join the original Agent call only through explicit native links", () => {
  const call = item("agent-call", "dynamicToolCall", {
    tool: "Agent",
    arguments: { description: "Check behavior", prompt: "Read only" },
    result: "Checked",
    native: { tool: "Agent" },
  });
  const notification = item("claude-task:task-a", "dynamicToolCall", {
    tool: "Agent",
    native: {
      task_id: "task-a",
      tool_use_id: "agent-call",
      subtype: "task_notification",
      summary: "Checked",
    },
  });
  const view = nativeCollaboration([call, notification]);
  assert.equal(view.tasks.length, 1);
  assert.equal(view.tasks[0].events.length, 2);
  assert.equal(view.tasks[0].result, "Checked");
  const unlinked = item("unlinked", "dynamicToolCall", {
    tool: "Agent",
    native: { task_id: "other", subtype: "task_notification" },
  });
  assert.equal(
    nativeCollaboration([call, notification, unlinked]).tasks.length,
    2,
  );
});

test("DeepSeek native session updates retain child identity without requiring Codex event fields", () => {
  const raw = {
    source: "dsh.sdk",
    nativeSessionId: "child-dsh",
    result: "已核对",
  };
  const update = item("dsh-child:child-dsh", "subAgentActivity", raw);
  const view = nativeCollaboration([update]);
  assert.equal(view.tasks.length, 1);
  assert.equal(view.tasks[0].identity, "child-dsh");
  assert.equal(view.tasks[0].status, "completed");
  assert.equal(view.tasks[0].durationMs, null);
  assert.equal(view.tasks[0].result, "已核对");
});

test("native render retains all source anchors, reveals requested task, and has no false zero duration or SelfMe controls", () => {
  const items = [start(0), end(0), wait(0)];
  const html = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "native-test",
      groupId: "native-group",
      items,
      native: true,
      origin: "Codex",
      status: "completed",
      sourceTarget: {
        conversationId: "native-test",
        runId: "run",
        type: "item",
        id: "end-0",
        requestId: 7,
      },
    }),
  );
  assert.match(html, /Codex/);
  assert.match(html, /子智能体 · 1 项已完成/);
  assert.match(html, /1 次等待/);
  assert.match(html, /class="native-task-path">\/root\/task_0/);
  assert.match(html, /原生记录未附结果正文/);
  for (const i of items.filter((i) => i.type === "subAgentActivity"))
    assert.ok(
      html.includes(sourceAnchor({ runId: i.runId, type: "item", id: i.id })),
    );
  assert.match(html, /source-message-hit/);
  assert.match(html, /20 秒/);
  assert.doesNotMatch(html, /0 毫秒|补充这项工作|暂停这项工作/);
  const waitHtml = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "native-test-2",
      groupId: "native-group",
      items,
      native: true,
      origin: "Codex",
      status: "completed",
      sourceTarget: {
        conversationId: "native-test-2",
        runId: "run",
        type: "item",
        id: "wait-0",
        requestId: 8,
      },
    }),
  );
  assert.ok(
    waitHtml.includes(
      sourceAnchor({ runId: "run", type: "item", id: "wait-0" }),
    ),
  );
});

test("addressed follow-ups stay with their turn and are not additional tasks or evidence of acceptance", () => {
  const send = item("send", "collabAgentToolCall", {
    tool: "sendInput",
    receiverThreadIds: ["child-0", "child-0", "child-1", "missing"],
    prompt: "Check both versions.",
  });
  const view = nativeCollaboration(
    [
      send,
      { ...send, status: "completed" },
      { ...send, id: "failed", status: "failed" },
      item("rejected", "collabAgentToolCall", {
        tool: "send_input",
        receiverThreadIds: ["child-0"],
        prompt: "Rejected",
        error: { message: "unavailable" },
      }),
      start(0),
      start(1),
      { ...start(0), turnId: "different" },
      { ...start(1), runId: "other" },
      wait(0),
    ],
    "completed",
  );
  assert.equal(view.sends, 1);
  assert.equal(view.waits, 1);
  assert.equal(view.coordination.length, 4);
  assert.deepEqual(
    view.tasks.map((t) => t.followUps),
    [
      [{ id: "send", prompt: "Check both versions." }],
      [{ id: "send", prompt: "Check both versions." }],
      [],
      [],
    ],
  );
  assert.deepEqual(
    view.tasks.map((t) => t.status),
    Array(4).fill("unconfirmed"),
  );
});

test("native disclosures distinguish missing terminal receipts and render only explicit metadata as text", () => {
  const items = [
    start(0),
    end(0),
    item("absent", "subAgentActivity", {
      kind: "started",
      agentThreadId: "child-no-end",
      title: "No path",
    }),
    item("failed", "subAgentActivity", {
      kind: "failed",
      agentThreadId: "child-fail",
      error: { message: "failed" },
    }),
    item("follow", "collabAgentToolCall", {
      tool: "send_input",
      receiverThreadIds: ["child-no-end"],
      prompt: "<button>input</button>",
    }),
    wait(0),
    wait(1),
  ];
  const html = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "native-mixed",
      groupId: "native-mixed-group",
      items,
      native: true,
      origin: "Codex",
      status: "completed",
      sourceTarget: {
        conversationId: "native-mixed",
        runId: "run",
        type: "item",
        id: "absent",
        requestId: 2,
      },
    }),
  );
  assert.match(html, /子智能体 · 1 项已完成 · 1 项失败 · 1 项状态待确认/);
  assert.match(html, /尚未收到子任务的结束状态。/);
  assert.match(html, /1 次补充 · 2 次等待/);
  assert.match(html, /补充要求/);
  assert.match(html, /&lt;button&gt;input&lt;\/button&gt;/);
  assert.doesNotMatch(
    html,
    /class="native-task-path"|<button>input|已采纳|已读/,
  );
});
