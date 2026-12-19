import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RunView, WorkItem } from "../packages/contracts/src/contracts.ts";
import {
  resolveSource,
  sourceAnchor,
  SourceRequests,
} from "../apps/studio/src/source-navigation.ts";
import { ConversationActivity } from "../apps/studio/src/ConversationActivity.tsx";

const run = { id: "run", inputs: [{ id: "decision" }] } as RunView;
test("published expert progress is anchored to its public message without opening a private child run", async () => {
  const root = {
    ...run,
    collaboration: {
      messages: [{ id: "event", publicAt: "now", publicUpdate: "check" }],
    },
  } as RunView;
  const source = {
    type: "item" as const,
    runId: root.id,
    id: "expert-update:event",
  };
  const notRead = async () => {
    throw Error("unexpected read");
  };
  assert.deepEqual(await resolveSource(source, root, [], notRead, notRead), {});
  await assert.rejects(
    resolveSource(source, run, [], async () => [], notRead),
    /无法读取/,
  );
});
const item = (id: string, runId = "run"): WorkItem => ({
  id,
  runId,
  turnId: "turn",
  type: "commandExecution",
  status: "completed",
  text: "done",
  command: "node <<'JS'\nconst a = 1;\nconsole.log(a);\nJS",
  cwd: "/project",
  exitCode: 0,
  details: "{}",
  createdAt: "now",
  totalLength: 4,
  truncated: false,
});
const source = { runId: "run", type: "item" as const, id: "command" };
const unexpected = async (): Promise<never> => {
  throw new Error("unexpected read");
};

test("every identical click gets a new request and obsolete reads cannot navigate", () => {
  const requests = new SourceRequests();
  const first = requests.begin();
  const second = requests.begin();
  assert.notEqual(first, second);
  assert.equal(requests.current(first), false);
  assert.equal(requests.current(second), true);
  requests.cancel();
  assert.equal(requests.current(second), false);
});

test("source lookup reads paginated history then only its matching full original", async () => {
  const calls: string[] = [];
  const command = {
    ...item("command"),
    truncated: true,
    text: "do",
    totalLength: 4,
  };
  const result = await resolveSource(
    source,
    run,
    [item("later")],
    async (runId) => {
      calls.push(runId);
      return [item("foreign", "other"), command, item("later")];
    },
    async (value) => {
      calls.push(value.id);
      return { ...value, text: "done", truncated: false };
    },
  );
  assert.deepEqual(calls, ["run", "command"]);
  assert.equal(result.history?.length, 3);
  assert.equal(result.item?.id, "command");
  assert.equal(result.item?.text, "done");
});

test("loaded sources do not issue another read; input references must exist in their own run", async () => {
  const original = item("command");
  assert.equal(
    (await resolveSource(source, run, [original], unexpected, unexpected)).item,
    original,
  );
  assert.deepEqual(
    await resolveSource(
      { ...source, type: "input", id: "decision" },
      run,
      [],
      unexpected,
      unexpected,
    ),
    {},
  );
  await assert.rejects(
    resolveSource(
      { ...source, type: "input", id: "missing" },
      run,
      [],
      unexpected,
      unexpected,
    ),
    /原始输入/,
  );
  await assert.rejects(
    resolveSource(
      { ...source, runId: "other" },
      run,
      [],
      unexpected,
      unexpected,
    ),
    /不一致/,
  );
});

test("missing, foreign and failed original reads never guess a nearby record", async () => {
  await assert.rejects(
    resolveSource(
      source,
      run,
      [item("command", "other")],
      async () => [item("next"), item("command", "other")],
      unexpected,
    ),
    /原始记录/,
  );
  await assert.rejects(
    resolveSource(
      source,
      run,
      [],
      async () => {
        throw new Error("read unavailable");
      },
      unexpected,
    ),
    /read unavailable/,
  );
  await assert.rejects(
    resolveSource(
      source,
      run,
      [{ ...item("command"), truncated: true }],
      unexpected,
      async () => item("wrong"),
    ),
    /不一致/,
  );
});

test("command source expands its group, command body and highlight in the first render", () => {
  const markup = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "conversation",
      groupId: "group",
      items: [item("command")],
      sourceTarget: {
        ...source,
        conversationId: "conversation",
        requestId: 1,
        revealOutput: true,
      },
    }),
  );
  assert.match(markup, /class="conversation-activity"[^>]*open=""/);
  assert.match(
    markup,
    /class="activity-disclosure activity-command-details"[^>]*open=""/,
  );
  assert.match(markup, /activity-row source-message-hit/);
  assert.match(markup, /aria-label="完整命令，只读"/);
  assert.match(
    markup,
    /class="activity-disclosure activity-output-details"[^>]*open=""/,
  );
  assert.ok(markup.includes(sourceAnchor(source)));
  const otherRun = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "conversation",
      groupId: "other-group",
      items: [item("command", "other")],
      sourceTarget: { ...source, conversationId: "conversation", requestId: 2 },
    }),
  );
  assert.doesNotMatch(otherRun, /source-message-hit|open=""/);
});

test("a source inside project records opens that nested record group", () => {
  const tool = {
    ...item("record"),
    type: "dynamicToolCall",
    command: null,
    details: JSON.stringify({ tool: "selfme_context_read", success: true }),
  };
  const markup = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "conversation",
      groupId: "mixed",
      items: [item("command"), tool],
      sourceTarget: {
        runId: "run",
        type: "item",
        id: "record",
        conversationId: "conversation",
        requestId: 3,
      },
    }),
  );
  assert.match(
    markup,
    /class="activity-disclosure activity-project-records"[^>]*open=""/,
  );
  assert.match(markup, /id="message-run-item-record"/);
});
