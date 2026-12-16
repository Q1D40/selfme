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
  assert.ok(
    !isNativeCollaboration(
      item("foreign", "mcpToolCall", {
        server: "unknown-service",
        tool: "Task",
      }),
    ),
  );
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
  assert.match(html, /协作结果 · 1\/1 项完成/);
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
