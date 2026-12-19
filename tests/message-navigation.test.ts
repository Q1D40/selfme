import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  UserInput,
  WorkItem,
} from "../packages/contracts/src/contracts.ts";
import {
  followReading,
  markStep,
  messageTime,
  navigationEntries,
  navigationStatus,
  readingOwners,
  replyExcerpt,
} from "../apps/studio/src/message-navigation.ts";

function user(id: string, runId: string, values: Partial<UserInput> = {}) {
  const input: UserInput = {
    id,
    runId,
    kind: "goal",
    revision: 1,
    text: id,
    delivery: "delivered",
    createdAt: "2026-01-01",
    ...values,
  };
  return {
    kind: "user" as const,
    navigable: input.kind !== "answer",
    input,
    taskStatus: "running" as const,
  };
}
function agent(
  runId: string,
  text: string,
  details = "{}",
  type = "agentMessage",
) {
  const item: WorkItem = {
    id: text,
    runId,
    text,
    type,
    status: "completed",
    turnId: "turn",
    createdAt: "2026-01-01",
    command: null,
    cwd: null,
    exitCode: null,
    details,
    truncated: false,
    totalLength: text.length,
  };
  return { kind: "agent" as const, item };
}

test("one mark per visible request with the last public reply, never a queued or unrelated answer", () => {
  const folded = agent("a", "process");
  const entries = navigationEntries(
    [
      user("goal", "a"),
      agent("a", "working"),
      user("b", "b"),
      agent("a", "first answer"),
      user("control", "a", { kind: "answer" }),
      user("follow-up", "a", { kind: "supplement" }),
      user("queued", "a", { delivery: "queued" }),
      agent("b", "different", "{}", "discussionReply"),
      user("clarification", "a", { kind: "supplement" }),
      agent("a", "second answer"),
      folded,
      agent("a", "private", JSON.stringify({ computerNote: true })),
      user("paused", "c"),
    ],
    new Set([folded.item]),
  );
  assert.deepEqual(
    entries.map(({ input, reply }) => [input.id, reply?.text]),
    [
      ["goal", "first answer"],
      ["b", "different"],
      ["follow-up", "second answer"],
      ["queued", undefined],
      ["clarification", "second answer"],
      ["paused", ""],
    ],
  );
  assert.equal(navigationStatus(entries[3]), "已排队");
  assert.equal(
    navigationStatus({
      ...entries[3],
      input: {
        ...entries[3].input,
        runningMessageState: "queue-blocked",
        permissionChangedWhileQueued: true,
      },
    }),
    "权限已变化，等待确认",
  );
  assert.equal(
    navigationStatus({
      ...entries[3],
      input: {
        ...entries[3].input,
        runningMessageState: "adjustment-unconfirmed",
      },
    }),
    "未确认是否送达",
  );
  assert.equal(navigationStatus({ ...entries[5], status: "paused" }), "已暂停");
  assert.equal(
    navigationStatus({ ...entries[5], status: "failed" }),
    "任务失败",
  );
});
test("published expert replies are visible until the coordinating reply arrives", () => {
  const role = { id: "review", name: "Reviewer" };
  const events = [
    user("a", "r"),
    {
      kind: "expert-reply" as const,
      owner: { id: "r" },
      role,
      text: "An expert review",
    },
  ];
  assert.deepEqual(navigationEntries(events, new Set())[0].reply, {
    text: "An expert review",
    expert: role,
  });
  assert.deepEqual(
    navigationEntries([...events, agent("r", "Conclusion")], new Set())[0]
      .reply,
    { text: "Conclusion" },
  );
  assert.equal(
    replyExcerpt(
      '## **Conclusion**\n- [link](https://example.org) and `text`\n:codex-file-citation{path="/internal"}',
    ),
    "Conclusion link and text",
  );
  assert.ok(replyExcerpt("Some words ".repeat(500)).length <= 420);
});
test("message times use local calendar days, including yesterday across years", () => {
  const now = new Date(2026, 0, 1, 17, 50);
  assert.equal(messageTime(now.toISOString(), "zh-CN", now), "17:50");
  const last = new Date(2025, 11, 31, 9, 3);
  assert.equal(messageTime(last.toISOString(), "zh-CN", now), "昨天 09:03");
  assert.equal(messageTime(last.toISOString(), "en", now), "Yesterday 09:03");
  assert.match(
    messageTime(new Date(2025, 10, 2).toISOString(), "en", now),
    /2025/,
  );
  assert.equal(messageTime("invalid", "en", now), "");
});
test("the reading range associates long answers, expert output and activity with the delivered prompt", () => {
  const block = (navigationRun?: string, navigationInput?: string) => ({
    dataset: { navigationRun, navigationInput },
  });
  const blocks = [
    block(),
    block("one", "a"),
    block("one"),
    block(undefined, "queued"),
    block("one"),
    block("two", "b"),
    block("one"),
    block("two"),
    block("two", "adjusted"),
    block("two"),
    block(),
    block("unknown"),
  ];
  const owner = readingOwners(blocks);
  assert.deepEqual(
    blocks.map((node) => owner.get(node)),
    [
      undefined,
      "a",
      "a",
      "queued",
      "a",
      "b",
      "a",
      "b",
      "adjusted",
      "adjusted",
      "adjusted",
      undefined,
    ],
  );
  assert.deepEqual(
    new Set(blocks.slice(5, 8).map((node) => owner.get(node))),
    new Set(["a", "b"]),
  );
});

test("the rail keeps all visible turns in range and spends only spare rows on margins", () => {
  assert.equal(followReading(45, 120, 10, 0, 52), 44 * markStep);
  assert.equal(followReading(45, 120, 10, 70 * markStep, 54), 45 * markStep);
  assert.equal(followReading(45, 120, 10, 0, 64), 45 * markStep);
  assert.equal(followReading(117, 120, 10, 0, 119), 110 * markStep);
});

test("reading follows either edge without skipping a message or moving in the middle", () => {
  assert.equal(followReading(15, 20, 50, 100), 0);
  assert.equal(followReading(0, 120, 50, 100), 0);
  assert.equal(followReading(49, 120, 50, 0), 10 * markStep);
  assert.equal(followReading(119, 120, 50, 0), 70 * markStep);
  assert.equal(followReading(32, 120, 50, 10 * markStep), 10 * markStep);
  assert.equal(followReading(70, 120, 50, 70 * markStep), 60 * markStep);
  for (const capacity of [3, 14, 32, 70]) {
    let offset = 0;
    for (let i = 0; i < 4096; i++) {
      offset = followReading(i, 4096, capacity, offset);
      assert.ok(
        i * markStep >= offset && i * markStep < offset + capacity * markStep,
      );
    }
  }
});
