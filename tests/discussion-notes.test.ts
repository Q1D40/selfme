import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Run } from "../packages/contracts/src/contracts.ts";
import {
  discussionToolSchema,
  type DiscussionPlan,
} from "../packages/contracts/src/discussion-intent.ts";
import { DISCUSSION_TOOL } from "../packages/engine/src/discussion-intake.ts";
import { DiscussionNotes } from "../packages/engine/src/discussion-notes.ts";
import { Organization } from "../packages/engine/src/organization.ts";
import { Store } from "../packages/engine/src/store.ts";

test("the discussion tool has the MCP object input and keeps per-operation validation", () => {
  const tool = ToolSchema.parse(DISCUSSION_TOOL);
  assert.deepEqual(tool.inputSchema.required, ["operation"]);
  assert.ok(tool.inputSchema.properties?.operation);
  assert.ok(tool.inputSchema.properties?.plan);
  assert.deepEqual(discussionToolSchema.parse({ operation: "read" }), {
    operation: "read",
  });
  assert.equal(
    discussionToolSchema.safeParse({ operation: "apply" }).success,
    false,
  );
});

async function setup(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-discussions-"));
  let store = new Store(path.join(root, "data.sqlite"));
  let service = new DiscussionNotes(store, new Organization(store, root));
  const projectId = randomUUID(),
    other = randomUUID();
  for (const id of [projectId, other])
    store.putProject({
      id,
      name: id,
      path: root,
      createdAt: new Date().toISOString(),
    });
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  return {
    get store() {
      return store;
    },
    get service() {
      return service;
    },
    projectId,
    other,
    async start(
      text: string,
      actions: DiscussionPlan["actions"],
      id: string | null = projectId,
    ) {
      return service.acceptLocal(
        {
          type: "conversation.start",
          projectId: id,
          text,
          commandId: randomUUID(),
        },
        { mode: "discussion", quote: text, language: "zh-CN", actions },
        "codex",
        "fixture",
      );
    },
    async send(
      conversationId: string,
      text: string,
      actions: DiscussionPlan["actions"],
    ) {
      return service.acceptLocal(
        {
          type: "conversation.message",
          conversationId,
          text,
          commandId: randomUUID(),
        },
        { mode: "discussion", quote: text, language: "zh-CN", actions },
        "codex",
        "fixture",
      );
    },
    reopen() {
      store.close();
      store = new Store(path.join(root, "data.sqlite"));
      service = new DiscussionNotes(store, new Organization(store, root));
    },
  };
}

test("directly adding excerpts keeps the actual reply or input as source through reopen and status changes", async (t) => {
  const f = await setup(t);
  const a = await f.start("给我看一下讨论清单", [{ action: "list" }]);
  const input = f.store.inputs(a.runId)[0];
  const item = f.store
    .items(a.runId)
    .find((item) => item.type === "discussionReply")!;
  assert.ok(item);
  const scope = { kind: "project", id: f.projectId } as const;
  const cmd = {
    type: "discussion.add-selection" as const,
    commandId: randomUUID(),
    conversationId: a.conversationId,
    scope,
    source: { runId: a.runId, type: "item" as const, id: item.id },
    text: item.text.slice(0, 5),
  };
  f.service.addSelection(cmd, "selection");
  f.service.addSelection({ ...cmd, commandId: randomUUID() }, "duplicate");
  const original = {
    ...cmd,
    commandId: randomUUID(),
    source: { ...cmd.source, type: "input" as const, id: input.id },
    text: "讨论清单",
  };
  f.service.addSelection(original, "input");
  const notes = f.store.discussionNotes(scope);
  assert.equal(notes.length, 2);
  assert.equal(notes[0].source.text, cmd.text);
  assert.deepEqual(notes[0].source.selection, cmd.source);
  assert.equal(notes[1].source.text, original.text);
  assert.deepEqual(notes[1].source.selection, original.source);
  assert.throws(
    () =>
      f.service.addSelection(
        { ...cmd, commandId: randomUUID(), scope: { ...scope, id: f.other } },
        "foreign",
      ),
    /归属/,
  );
  f.service.change(
    {
      type: "discussion.set-discussed",
      commandId: randomUUID(),
      noteId: cmd.commandId,
      scope,
      discussed: true,
    },
    "settle",
  );
  f.reopen();
  const result = f.store
    .discussionNotes(scope)
    .find((n) => n.id === cmd.commandId)!;
  assert.ok(result.discussedAt);
  assert.deepEqual(result.source, notes[0].source);
  assert.equal(f.store.inputs(a.runId).length, 1);
  assert.equal(f.store.items(a.runId).length, 1);
});

test("expert updates can only be saved from their published conversation", async (t) => {
  const f = await setup(t);
  const { runId, conversationId } = await f.start("还有哪些事？", [
    { action: "list" },
  ]);
  const id = randomUUID();
  const command = {
    type: "discussion.add-selection" as const,
    commandId: randomUUID(),
    scope: { kind: "project" as const, id: f.projectId },
    conversationId,
    source: { type: "item" as const, id: "expert-update:" + id, runId },
    text: "验收边界",
  };
  const message = { publicUpdate: "确认验收边界", text: "private" };
  f.store.db
    .prepare("INSERT INTO agent_messages VALUES(?,?,?)")
    .run(id, runId, JSON.stringify(message));
  assert.throws(() => f.service.addSelection(command, "private"), /无法引用/);
  f.store.db
    .prepare("UPDATE agent_messages SET data=? WHERE id=?")
    .run(JSON.stringify({ ...message, publicAt: "2026-01-01" }), id);
  f.service.addSelection(command, "public");
  const [note] = f.store.discussionNotes();
  assert.equal(note.source.text, command.text);
  assert.deepEqual(note.source.selection, command.source);
  assert.doesNotMatch(JSON.stringify(note), /private/);
});

test("one natural message saves several notes with the real source, stable numbering, and a durable scoped history", async (t) => {
  const f = await setup(t);
  const text = "下次咱们再聊筛选和分享入口哈，这两桩都帮我留一下。";
  const a = await f.start(text, [
    { action: "save", title: "筛选" },
    { action: "save", title: "分享入口" },
  ]);
  const b = await f.start("另开一条，翻翻之前攒的事", [{ action: "list" }]);
  assert.ok(
    f.store.conversation(b.conversationId).manualOrder! <
      f.store.conversation(a.conversationId).manualOrder!,
  );
  const [first, second] = f.store.discussionNotes();
  assert.notEqual(first.id, second.id);
  assert.deepEqual(first.source, second.source);
  assert.equal(first.source.text, text);
  assert.equal(first.source.runId, a.runId);
  assert.match(f.store.run(b.runId).summary, /1\. 筛选\n2\. 分享入口/);

  const move = {
    type: "discussion.move" as const,
    scope: first.scope,
    noteId: second.id,
    beforeId: first.id,
    commandId: randomUUID(),
  };
  f.service.change(move, "reorder");
  await f.send(b.conversationId, "前面列表第一件定好了，之后照方案做", [
    {
      action: "settle",
      target: { by: "number", number: 1 },
      needsImplementation: true,
      summary: "保留上次筛选",
    },
  ]);
  assert.equal(
    f.store.discussionNotes().find((note) => note.id === first.id)?.decision
      ?.needsImplementation,
    true,
  );
  assert.equal(
    f.store.discussionNotes().find((note) => note.id === second.id)
      ?.discussedAt,
    null,
  );
  f.reopen();
  assert.deepEqual(
    f.store.discussionNotes().map((note) => note.id),
    [second.id, first.id],
  );
  const privateRun = await f.start(
    "请留个周末出门的提醒",
    [{ action: "save", title: "周末出门" }],
    null,
  );
  const loading = await f.send(privateRun.conversationId, "看看之前记的", [
    { action: "list" },
  ]);
  assert.doesNotMatch(f.store.run(loading.runId).summary, /筛选|分享/);
  f.store.moveConversation({
    ...f.store.conversation(a.conversationId),
    projectId: f.other,
    scopeId: f.other,
    executionEpoch: 1,
  });
  assert.equal(
    f.store.discussionNotes().find((note) => note.id === first.id)?.source.text,
    "",
  );
  assert.equal(
    f.store.discussionNotes({ kind: "project", id: f.other }).length,
    0,
  );
  assert.throws(
    () =>
      f.service.change(
        {
          ...move,
          beforeId: f.store
            .discussionNotes()
            .find((n) => n.title === "周末出门")!.id,
          commandId: randomUUID(),
        },
        "foreign",
      ),
    /顺序已变化|事项移回/,
  );
});

test("ending and explaining existing discussions reflect their saved status without replacing the original record", async (t) => {
  const f = await setup(t);
  const first = await f.start("先留下 A、B 和 C 三件事。", [
    { action: "save", title: "A 问题" },
    { action: "save", title: "B 问题" },
    { action: "save", title: "C 问题" },
  ]);
  const initial = f.store.discussionNotes();
  const [a, b, c] = initial.map(({ id }) => ({ by: "id" as const, id }));
  assert.match(f.store.run(first.runId).summary, /已记下「A 问题」/);
  const pending = await f.send(first.conversationId, "A 还在清单里吗？", [
    { action: "explain", target: a },
  ]);
  assert.equal(
    f.store.run(pending.runId).summary,
    "「A 问题」仍在待讨论清单里。",
  );
  assert.deepEqual(f.store.discussionNotes(), initial);

  const settled = await f.send(
    first.conversationId,
    "A 以后不讨论了。B 定了，接下来做新版。C 我已经落实了。",
    [
      { action: "settle", target: a, needsImplementation: false },
      {
        action: "settle",
        target: b,
        needsImplementation: true,
        summary: "做新版",
      },
      { action: "confirmImplementation", target: c, summary: "用户已完成 C" },
    ],
  );
  assert.equal(
    f.store.run(settled.runId).summary,
    [
      "「A 问题」已结束讨论。",
      "「B 问题」已结束讨论，待落实。",
      "「C 问题」已落实。",
    ].join("\n\n"),
  );
  const after = f.store.discussionNotes();
  assert.deepEqual(
    after.map(({ id, source }) => ({ id, source })),
    initial.map(({ id, source }) => ({ id, source })),
  );
  assert.equal(after[0].decision?.summary, undefined);
  assert.ok(after[0].decision?.source);
  assert.equal(after[1].decision?.summary, "做新版");
  assert.equal(after[2].implementation?.summary, "用户已完成 C");
  const owner = f.store.conversation(first.conversationId);
  const known = f.service.read(owner, initial[0].scope);
  assert.deepEqual(known.recentReceipt?.noteIds, [a.id, b.id, c.id]);
  assert.deepEqual(
    known.notes.map(({ status }) => status),
    ["discussed", "awaiting implementation", "implemented"],
  );
  f.reopen();
  const explained = await f.send(
    first.conversationId,
    "刚才三句各是什么意思？",
    [
      { action: "explain", target: a },
      { action: "explain", target: b },
      { action: "explain", target: c },
    ],
  );
  assert.equal(
    f.store.run(explained.runId).summary,
    [
      "「A 问题」已从待讨论移出，可在「讨论记录」中查看。",
      "「B 问题」已结束讨论，待落实。可在「讨论记录」中查看。",
      "「C 问题」已落实。可在「讨论记录」中查看。",
    ].join("\n\n"),
  );
  assert.deepEqual(f.store.discussionNotes(), after);
  const repeat = await f.send(first.conversationId, "B 和 C 就不再聊了。", [
    { action: "settle", target: b, needsImplementation: false },
    { action: "settle", target: c, needsImplementation: false },
  ]);
  assert.equal(
    f.store.run(repeat.runId).summary,
    "「B 问题」已结束讨论，待落实。\n\n「C 问题」已落实。",
  );
  assert.deepEqual(f.store.discussionNotes(), after);
});

test("mixed dialogue receipts are atomic, idempotent, and preserve the actual message after its queued work is withdrawn", async (t) => {
  const f = await setup(t);
  const a = await f.start("先留个想法，过几天看搜索布局", [
    { action: "save", title: "搜索布局" },
  ]);
  const owner = f.store.conversation(a.conversationId);
  const id = randomUUID();
  const text = "翻页问题顺手放后面再商量，现在先更新标题。";
  const draft = { text };
  f.store.putPendingRunningMessage({
    id,
    text,
    draft,
    afterRunId: a.runId,
    state: "queued",
    createdAt: new Date().toISOString(),
  });
  const source = { id, text, runId: a.runId };
  const plan = {
    mode: "mixed",
    language: "zh-CN",
    quote: text,
    actions: [{ action: "save", title: "翻页问题" }],
  } satisfies DiscussionPlan;
  const exchange = f.service.apply(owner, source, "discussion:" + id, plan);
  assert.deepEqual(
    f.service.apply(owner, source, "discussion:" + id, plan),
    exchange,
  );
  assert.equal(
    f.store.discussionNotes().filter((n) => n.title === "翻页问题").length,
    1,
  );
  assert.throws(
    () => f.service.apply(owner, { ...source, id: randomUUID() }, "t", plan),
    /明确请求/,
  );
  const otherId = randomUUID();
  f.store.putPendingRunningMessage({
    ...f.store.pendingRunningMessage(id)!,
    id: otherId,
  });
  assert.throws(
    () =>
      f.service.apply(owner, { ...source, id: otherId }, "t", {
        ...plan,
        quote: "wrong source",
      }),
    /准确原话/,
  );
  const pending = f.store.pendingRunningMessage(id)!;
  f.store.transaction(() => {
    f.service.preserveQueuedSource(owner, pending);
    f.store.deletePendingRunningMessage(id);
  });
  assert.equal(
    f.store.discussionNotes().find((n) => n.source.inputId === id)?.source.text,
    text,
  );
  assert.equal(
    f.store.discussionNotes().find((n) => n.source.inputId === id)?.source
      .runId,
    f.store.input(id)?.runId,
  );
});

test("version six discussion notes retain their order, source, and discussion status", async (t) => {
  const f = await setup(t);
  const first = await f.start("记一下导航层级", [
    { action: "save", title: "导航层级" },
  ]);
  await f.start("记一下回收站", [{ action: "save", title: "回收站" }]);
  const [navigation, archive] = f.store.discussionNotes();
  const discussedAt = "2026-10-10T09:00:00.000Z";
  f.store.db.exec(`
    CREATE TABLE legacy_discussion_notes (
      id TEXT PRIMARY KEY REFERENCES inputs(id),
      scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project','conversation')),
      scope_id TEXT NOT NULL,
      title TEXT NOT NULL,
      position INTEGER NOT NULL,
      discussed_at TEXT
    );
    INSERT INTO legacy_discussion_notes
    SELECT source_input_id,scope_kind,scope_id,title,position,discussed_at FROM discussion_notes;
    DROP TABLE discussion_notes;
    ALTER TABLE legacy_discussion_notes RENAME TO discussion_notes;
    DROP TABLE discussion_exchanges;
    PRAGMA user_version=6;
  `);
  f.store.db
    .prepare("UPDATE discussion_notes SET discussed_at=? WHERE id=?")
    .run(discussedAt, archive.source.inputId);

  f.reopen();

  const [open, settled] = f.store.discussionNotes();
  assert.equal(open.id, navigation.source.inputId);
  assert.equal(open.title, navigation.title);
  assert.equal(open.source.runId, first.runId);
  assert.equal(open.source.text, "记一下导航层级");
  assert.equal(settled.id, archive.source.inputId);
  assert.equal(settled.title, archive.title);
  assert.equal(settled.discussedAt, discussedAt);
});

test("discussed, awaiting implementation, and actual completion have independent evidence", async (t) => {
  const f = await setup(t);
  const a = await f.start("把导出的事留到下一轮", [
    { action: "save", title: "导出" },
  ]);
  const note = f.store.discussionNotes()[0];
  const { localDiscussion: _, ...previous } = f.store.run(a.runId);
  const inputId = randomUUID(),
    runId = randomUUID(),
    turnId = "turn-implementation";
  const text = "就照方案实现导出，做完检查";
  const now = new Date().toISOString();
  const work: Run = {
    ...previous,
    id: runId,
    goal: text,
    createdAt: now,
    status: "running",
    turnId,
    artifacts: [],
  };
  f.store.putRun(work);
  f.store.putInput({
    id: inputId,
    text,
    runId,
    kind: "goal",
    delivery: "delivered",
    revision: 1,
    createdAt: now,
  });
  const request = {
    operation: "linkImplementation",
    inputId,
    quote: text,
    target: { by: "id", id: note.id },
  } as const;
  const source = { id: inputId, runId, text };
  f.service.userApprovedAction(f.store.run(runId), request, source, turnId);
  assert.ok(f.store.discussionNotes()[0].discussedAt);
  assert.equal(
    f.store.discussionNotes()[0].decision?.needsImplementation,
    true,
  );

  const report = {
    operation: "reportImplementation",
    noteId: note.id,
    summary: "导出按方案实现并通过测试",
    resultItemIds: ["change"],
    verificationItemIds: ["verify"],
  } as const;
  f.service.userApprovedAction(
    f.store.run(runId),
    {
      ...report,
      resultItemIds: [...report.resultItemIds],
      verificationItemIds: [...report.verificationItemIds],
    },
    undefined,
    turnId,
  );
  const completed = { ...f.store.run(runId), status: "completed" as const };
  f.service.completeImplementation(completed);
  assert.equal(f.store.discussionNotes()[0].implementation, undefined);
  f.store.putItem(
    runId,
    turnId,
    { id: "change", type: "fileChange", status: "completed" },
    true,
  );
  f.store.putItem(
    runId,
    turnId,
    {
      id: "verify",
      type: "commandExecution",
      exitCode: 1,
      status: "completed",
    },
    true,
  );
  f.service.completeImplementation(completed);
  assert.equal(f.store.discussionNotes()[0].implementation, undefined);
  f.store.putItem(
    runId,
    turnId,
    {
      id: "verify",
      type: "commandExecution",
      exitCode: 0,
      status: "completed",
    },
    true,
  );
  f.service.completeImplementation(completed);
  assert.equal(
    f.store.discussionNotes()[0].implementation?.source?.id,
    "change",
  );
  f.reopen();
  assert.equal(
    f.store.discussionNotes()[0].implementation?.summary,
    report.summary,
  );
  f.service.change(
    {
      type: "discussion.set-discussed",
      scope: note.scope,
      noteId: note.id,
      discussed: false,
      commandId: randomUUID(),
    },
    "reopen",
  );
  f.service.completeImplementation(completed);
  assert.equal(f.store.discussionNotes()[0].discussedAt, null);
  assert.equal(f.store.discussionNotes()[0].implementation, undefined);
});
