import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Store } from "../packages/engine/src/store.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { collectConversationContext } from "../packages/engine/src/conversation-context.ts";
import { ContextEngineeringService } from "../packages/engine/src/context-engineering.ts";
import { PublicReplyStream } from "../packages/engine/src/public-reply.ts";
import { AGENT_TOOL_IDS } from "../packages/contracts/src/ui-services.ts";
import type {
  Project,
  Run,
  Conversation,
} from "../packages/contracts/src/contracts.ts";
import {
  archiveRecords,
  archiveMatches,
  archiveProjectMeta,
  archiveConversationHint,
} from "../apps/studio/src/archive-records.ts";
const stamp = "2026-11-01T01:02:03.004Z";
const project = (
  store: Store,
  name = "Archive Project",
  properties: Partial<Project> = {},
) => {
  const value: Project = {
    id: randomUUID(),
    name,
    path: "/project",
    directories: ["/project", "/second-peer"],
    createdAt: stamp,
    ...properties,
  };
  store.putProject(value);
  return store.project(value.id);
};
function conversationRun(
  store: Store,
  owner: Project,
  title = "发布计划",
  properties: Partial<Conversation> = {},
) {
  const id = randomUUID(),
    run: Run = {
      id: randomUUID(),
      conversationId: id,
      projectId: owner.id,
      goal: title,
      revision: 1,
      status: "completed",
      threadId: randomUUID(),
      turnId: "turn-one",
      createdAt: stamp,
      updatedAt: stamp,
      summary: "",
      error: null,
      continuationCount: 0,
      emptyContinuations: 0,
      question: null,
      prompts: [],
      handoff: null,
    };
  store.putRun(run);
  const conversation = { ...store.conversation(id), ...properties };
  store.putConversation(conversation);
  store.putInput({
    id: randomUUID(),
    runId: run.id,
    text: title,
    kind: "goal",
    revision: 1,
    delivery: "delivered",
    createdAt: stamp,
  });
  return { conversation: store.conversation(id), run };
}

test("完整SQLite搜索覆盖快照未载入及被截取的助手正文，结果保留确切出处", async () => {
  const store = new Store(":memory:"),
    owner = project(store),
    value = conversationRun(store, owner);
  let runtime: Runtime | undefined;
  try {
    store.putItem(
      value.run.id,
      "turn-one",
      {
        id: "earliest",
        type: "agentMessage",
        text: "早期原文含有蓝色按钮",
        status: "completed",
      },
      true,
    );
    for (let index = 0; index < 180; index++)
      store.putItem(
        value.run.id,
        "turn-one",
        {
          id: `later-${index}`,
          type: "agentMessage",
          text: "后续正常消息 " + index,
        },
        true,
      );
    const long = "前缀独特关键字" + "a".repeat(90000);
    store.putItem(
      value.run.id,
      "turn-one",
      { id: "long", type: "agentMessage", text: long },
      true,
    );
    assert.ok(!store.views()[0].items.some((item) => item.id === "earliest"));
    assert.ok(
      !store
        .views()[0]
        .items.find((item) => item.id === "long")!
        .text.includes("前缀独特关键字"),
    );
    const oldest = store.search("蓝色按钮", "content"),
      prefix = store.search("前缀独特关键字", "content");
    assert.equal(oldest.total, 1);
    assert.equal(prefix.total, 1);
    assert.ok(prefix.results[0].snippet!.includes("前缀独特关键字"));
    assert.deepEqual(oldest.results[0].message, {
      conversationId: value.conversation.id,
      runId: value.run.id,
      type: "item",
      id: "earliest",
    });
    const sequence = store.sequence();
    runtime = new Runtime(store);
    const reply = await runtime.command({
      type: "search",
      query: "蓝色按钮",
      filter: "content",
      offset: 0,
      limit: 60,
    });
    assert.equal(reply.search?.results[0].message?.id, "earliest");
    assert.equal(store.sequence(), sequence);
    await runtime.close();
  } finally {
    if (runtime) await runtime.close();
    else store.close();
  }
});

test("旧 Kimi 消息读出正文，搜索和接续上下文不会收录思考段", () => {
  const store = new Store(":memory:");
  try {
    const owner = project(store);
    const value = conversationRun(store, owner);
    const run = { ...value.run, toolId: "kimi" as const };
    store.putRun(run);
    const visible = "页面检查完成。";
    const original =
      "\n<thinking`move` inline-private " +
      "x".repeat(70000) +
      "</thinking>\n" +
      visible;
    store.putItem(
      run.id,
      run.turnId!,
      {
        id: "legacy-reply",
        type: "agentMessage",
        text: original,
      },
      true,
    );
    const ordinary = "```xml\n<thinking>Keep this example</thinking>\n```";
    store.putItem(
      run.id,
      run.turnId!,
      {
        id: "ordinary-reply",
        type: "agentMessage",
        text: ordinary,
      },
      true,
    );
    const legacy = store
      .views()[0]
      .items.find((item) => item.id === "legacy-reply")!;
    assert.equal(legacy.text, visible);
    assert.equal(legacy.truncated, false);
    assert.equal(legacy.totalLength, visible.length);
    assert.equal(store.item(run.id, "ordinary-reply").text, ordinary);
    assert.equal(store.item(run.id, "legacy-reply").text, visible);
    assert.equal(store.search("inline-private", "content").total, 0);
    assert.equal(
      store.search(visible, "content").results[0].message?.id,
      "legacy-reply",
    );
    const history = collectConversationContext(
      store,
      { ...run, id: randomUUID(), toolId: "codex" },
      "new-thread",
      true,
    );
    assert.equal(
      history?.messages.find((item) => item.id === "legacy-reply")?.head,
      visible,
    );
    assert.doesNotMatch(JSON.stringify(history), /inline-private/);
    assert.equal(
      store.db
        .prepare("SELECT text FROM items WHERE run_id=? AND id=?")
        .get(run.id, "legacy-reply")?.text,
      original,
    );
  } finally {
    store.close();
  }
});

test("all CLI replies hide a leading thought envelope in live and historical views", () => {
  const store = new Store(":memory:");
  try {
    const owner = project(store);
    const incomplete = "<thinking>\nprivate-thought-sentinel";
    const reply =
      "Here is the actual answer.\n```xml\n<thinking>Example</thinking>\n```";
    for (const toolId of AGENT_TOOL_IDS) {
      const { run } = conversationRun(store, owner);
      const turnId = run.turnId!;
      store.putRun({ ...run, toolId, summary: incomplete });
      store.putItem(
        run.id,
        turnId,
        { id: "unfinished", type: "agentMessage", text: incomplete },
        true,
      );
      assert.equal(store.item(run.id, "unfinished").text, "", toolId);
      assert.equal(store.run(run.id).summary, "", toolId);
      assert.equal(
        store.runsByConversation(run.conversationId!)[0].summary,
        "",
        toolId,
      );

      store.appendText(run.id, turnId, "stream", "agentMessage", "<thin");
      assert.equal(store.item(run.id, "stream").text, "", toolId);
      store.appendText(
        run.id,
        turnId,
        "stream",
        "agentMessage",
        "king>private-thought-sentinel",
      );
      assert.equal(store.item(run.id, "stream").text, "", toolId);
      store.appendText(
        run.id,
        turnId,
        "stream",
        "agentMessage",
        "</thinking>\n" + reply,
      );
      assert.equal(store.item(run.id, "stream").text, reply, toolId);
      store.putItem(
        run.id,
        turnId,
        {
          id: "stream",
          type: "agentMessage",
          text: "<think>private-thought-sentinel</think>\n" + reply,
        },
        true,
      );
      assert.equal(store.item(run.id, "stream").text, reply, toolId);
    }
    assert.equal(store.search("private-thought-sentinel", "content").total, 0);
    assert.equal(
      store.search("Here is the actual answer", "content").total,
      AGENT_TOOL_IDS.length,
    );
  } finally {
    store.close();
  }
});

test("malformed thinking and context summaries stay out of the chat, search and resumed context", () => {
  const store = new Store(":memory:");
  try {
    const owner = project(store);
    const malformed = "<thinkingCheck the page. private-glued-marker";
    const summary =
      "<conversation-history>private-context-summary</conversation-history>";
    const currentTask =
      "<current_task>private-resumption-summary</current_task>";
    const reply =
      "Search filters correctly.\n\n```xml\n<conversation-history>Example</conversation-history>\n```";
    for (const toolId of AGENT_TOOL_IDS) {
      const { run } = conversationRun(store, owner);
      const turnId = run.turnId!;
      store.putRun({ ...run, toolId, summary: currentTask });
      const write = (id: string, text: string) =>
        store.putItem(run.id, turnId, { id, type: "agentMessage", text }, true);

      write("internal-thinking", malformed);
      write("internal-context", summary);
      write("internal-task", currentTask);
      assert.equal(store.item(run.id, "internal-thinking").text, "", toolId);
      assert.equal(store.item(run.id, "internal-task").text, "", toolId);
      assert.deepEqual(
        store.finalReply(run.id, turnId),
        { text: "", internalOnly: true },
        toolId,
      );
      assert.equal(store.run(run.id).summary, "", toolId);
      assert.equal(store.run(run.id).status, "recoverable", toolId);
      assert.equal(
        store.views().find((view) => view.id === run.id)?.status,
        "recoverable",
        toolId,
      );
      assert.equal(
        JSON.parse(
          String(
            store.db.prepare("SELECT data FROM runs WHERE id=?").get(run.id)
              ?.data,
          ),
        ).status,
        "completed",
        toolId,
      );

      write(
        "complete-reply",
        malformed +
          "</thinking>\n" +
          summary +
          "\n" +
          currentTask +
          "\n\n" +
          reply,
      );
      assert.equal(store.item(run.id, "complete-reply").text, reply, toolId);
      assert.equal(store.finalReply(run.id, turnId).text, reply, toolId);
      assert.equal(
        store.db
          .prepare("SELECT text FROM items WHERE run_id=? AND id=?")
          .get(run.id, "internal-context")?.text,
        summary,
        toolId,
      );
      const context = collectConversationContext(
        store,
        { ...run, id: randomUUID() },
        "new-thread",
        true,
      );
      assert.ok(
        context?.messages.some((item) => item.head === reply),
        toolId,
      );
      assert.doesNotMatch(
        JSON.stringify(context),
        /private-glued-marker|private-context-summary|private-resumption-summary/,
      );
    }
    assert.equal(store.search("private-glued-marker", "content").total, 0);
    assert.equal(store.search("private-context-summary", "content").total, 0);
    assert.equal(
      store.search("private-resumption-summary", "content").total,
      0,
    );
    assert.equal(
      store.search("Search filters correctly", "content").total,
      AGENT_TOOL_IDS.length,
    );
  } finally {
    store.close();
  }
});

test("fragmented private envelopes never reach public deltas", () => {
  const stream = new PublicReplyStream();
  for (const chunk of [
    "<thin",
    "kingCheck",
    " the private work.</think",
    "ing>\n<conversation-hist",
    "ory>Internal context.</conversation-h",
    "istory>\n<cur",
    "rent_task>Internal next steps.</current_",
    "task>\n\n",
  ]) {
    assert.equal(stream.write(chunk), "");
    assert.equal(stream.endMessage(), "");
  }
  const reply = "The search test passed.";
  assert.equal(stream.write(reply), reply);
  assert.equal(stream.endMessage(true), "");

  assert.equal(stream.write("<thinking"), "");
  const element = '<thinkingPanel state="ready">Example</thinkingPanel>';
  assert.equal(
    [...element.slice("<thinking".length)]
      .map((char) => stream.write(char))
      .join(""),
    element,
  );
  assert.equal(stream.endMessage(true), "");

  assert.equal(stream.write("<conversation-hist"), "");
  assert.equal(stream.endMessage(true), "");
  assert.equal(stream.write("<thinkingStopped during private work."), "");
  assert.equal(stream.endMessage(true), "");
  assert.equal(stream.write(reply), reply);
});

test("unfinished answer envelopes are hidden while complete answers and plain English stay public", () => {
  const store = new Store(":memory:");
  const draft = "<final>Private contrast draft. Next, run the calculation.";
  const answer = "The notebook is ready to open.";
  try {
    const owner = project(store);
    for (const toolId of AGENT_TOOL_IDS) {
      const { run } = conversationRun(store, owner);
      store.putRun({ ...run, toolId });
      const write = (id: string, text: string) => {
        store.putItem(
          run.id,
          run.turnId!,
          { id, type: "agentMessage", text },
          true,
        );
        return store.item(run.id, id).text;
      };
      assert.equal(write("draft", draft), "", toolId);
      assert.deepEqual(store.finalReply(run.id, run.turnId!), {
        text: "",
        internalOnly: true,
      });
      store.putItem(
        run.id,
        run.turnId!,
        { id: "check", type: "commandExecution" },
        true,
      );
      assert.equal(
        write(
          "answer",
          "<thinking>Private</thinking>\n<final>\n" + answer + "</final>",
        ),
        answer,
      );
      assert.equal(
        write("plain", "A normal English explanation."),
        "A normal English explanation.",
      );
      const code = "```xml\n<final>Example\n```";
      assert.equal(write("code", code), code);
      assert.equal(
        store.db
          .prepare("SELECT text FROM items WHERE id='draft' AND run_id=?")
          .get(run.id)?.text,
        draft,
      );
    }
    assert.equal(store.search("Private contrast draft", "content").total, 0);
    assert.equal(store.search(answer, "content").total, AGENT_TOOL_IDS.length);
  } finally {
    store.close();
  }

  const stream = new PublicReplyStream();
  assert.equal(stream.write("<fi"), "");
  assert.equal(stream.write("nal>Private contrast draft."), "");
  assert.equal(stream.endMessage(), "");
  assert.equal(
    stream.write("A normal English explanation."),
    "A normal English explanation.",
  );
  assert.equal(stream.endMessage(), "");
  assert.equal(stream.write("<final>" + answer + "</fi"), "");
  assert.equal(stream.write("nal>"), "");
  assert.equal(stream.endMessage(true), answer);
});

test("browser completion controls stay out of live replies and historical context for every CLI", () => {
  const store = new Store(":memory:");
  try {
    const owner = project(store);
    const control = String.raw`::browser-complete{title="browser-control-sentinel \"安装核对\""}`;
    const answer = "已核对安装位置。";
    const normal = "这是一条普通回复。";
    for (const toolId of AGENT_TOOL_IDS) {
      const { run } = conversationRun(store, owner);
      const turnId = run.turnId!;
      const write = (id: string, text: string, type = "agentMessage") =>
        store.putItem(run.id, turnId, { id, text, type }, true);
      store.putRun({ ...run, toolId, summary: control + "\n" + normal });
      write("historical", answer + "\r\n  " + control + "\r\n" + normal);
      write("control-only", control);
      assert.equal(
        store.item(run.id, "historical").text,
        answer + "\r\n" + normal,
      );
      assert.equal(store.item(run.id, "control-only").text, "");
      assert.equal(store.run(run.id).summary, normal);

      for (const char of control) {
        store.appendText(run.id, turnId, "stream", "agentMessage", char);
        assert.equal(store.item(run.id, "stream").text, "", toolId);
      }
      store.appendText(run.id, turnId, "stream", "agentMessage", "\n" + answer);
      assert.equal(store.item(run.id, "stream").text, answer);
      const history = collectConversationContext(
        store,
        { ...run, id: randomUUID() },
        "new-thread",
        true,
      );
      assert.equal(
        history?.messages.find((item) => item.id === "historical")?.head,
        answer + "\r\n" + normal,
      );
      assert.doesNotMatch(
        JSON.stringify(history),
        /browser-control-sentinel|control-only/,
      );
      assert.ok(
        !new ContextEngineeringService(store)
          .history(run.id, { offset: 0, limit: 20 })
          .sources.some((source) => source.id === "control-only"),
      );
      assert.equal(
        store.db
          .prepare(
            "SELECT text FROM items WHERE run_id=? AND id='control-only'",
          )
          .get(run.id)?.text,
        control,
      );
    }
    assert.equal(store.search("browser-control-sentinel", "content").total, 0);

    const { run } = conversationRun(store, owner, control);
    const literal = [
      "先看示例",
      "````text",
      "```",
      control,
      "````",
      "~~~",
      control,
      "~~~",
      "> " + control,
      "    " + control,
      "\t" + control,
      "行内 " + control,
      "::other-directive",
      "::browser-complete{format=other}",
      "::browser-complete",
    ].join("\n");
    store.putItem(
      run.id,
      run.turnId!,
      { id: "example", type: "agentMessage", text: literal },
      true,
    );
    store.putItem(
      run.id,
      run.turnId!,
      { id: "user", type: "userMessage", text: control },
      true,
    );
    store.putItem(
      run.id,
      run.turnId!,
      { id: "tool", type: "commandExecution", text: control },
      true,
    );
    const items = store.views().find((view) => view.id === run.id)!.items;
    assert.equal(items.find((item) => item.id === "example")?.text, literal);
    assert.equal(items.find((item) => item.id === "user")?.text, control);
    assert.equal(items.find((item) => item.id === "tool")?.text, control);
    assert.deepEqual(
      store
        .search("browser-control-sentinel", "content")
        .results.map((result) => result.message?.type)
        .sort(),
      ["input", "item"],
    );
  } finally {
    store.close();
  }
});

test("provider tool markup is hidden from every CLI's replies, while following answers and code examples survive", () => {
  const store = new Store(":memory:");
  try {
    const owner = project(store);
    const tags =
      "</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>";
    const internal = "Unfinished query plan sentinel." + tags;
    const toolBlock =
      '<|DSML|tool_calls><|DSML|invoke name="fixture"></|DSML|invoke></|DSML|tool_calls>';
    const answer = "本次查到了最近浏览记录。";
    const example =
      "下面是一个代码示例。\n```xml\n" +
      toolBlock +
      "\n```\n内联 `" +
      toolBlock +
      "`。";
    for (const toolId of AGENT_TOOL_IDS) {
      const { run } = conversationRun(store, owner);
      const turnId = run.turnId!;
      store.putRun({ ...run, status: "completed", toolId, summary: internal });
      const write = (id: string, text: string) =>
        store.putItem(run.id, turnId, { id, type: "agentMessage", text }, true);
      write("example", example);
      write(
        "answer",
        "Try the tool." + toolBlock + "<｜end▁of▁sentence｜>\n" + answer,
      );
      write("historical", internal);
      assert.equal(store.item(run.id, "example").text, example);
      assert.equal(store.item(run.id, "answer").text, answer);
      assert.equal(store.item(run.id, "historical").text, "");
      assert.match(
        store.views().find((view) => view.id === run.id)!.error ?? "",
        /未返回可用答复/,
      );

      store.appendText(
        run.id,
        turnId,
        "stream",
        "agentMessage",
        "Working draft. ",
      );
      for (const char of tags) {
        store.appendText(run.id, turnId, "stream", "agentMessage", char);
        assert.doesNotMatch(store.item(run.id, "stream").text, /DSML/);
      }
      assert.equal(store.item(run.id, "stream").text, "");
      store.appendText(run.id, turnId, "stream", "agentMessage", "\n" + answer);
      assert.equal(store.item(run.id, "stream").text, answer);
    }
    assert.equal(
      store.search("Unfinished query plan sentinel", "content").total,
      0,
    );
  } finally {
    store.close();
  }
});

test("项目、对话、内容筛选按工作台规则，字面搜索支持中文及SQL特殊字符，分页不丢归档", () => {
  const store = new Store(":memory:");
  try {
    const owner = project(store, "Archived Tool", { archivedAt: stamp });
    const value = conversationRun(store, owner, "发布计划");
    for (let index = 0; index < 8; index++)
      store.putItem(
        value.run.id,
        "turn-one",
        {
          id: `literal-${index}`,
          type: "agentMessage",
          text: `蓝色按钮 literal%_ ${index}`,
        },
        true,
      );
    assert.equal(store.search("second-peer", "projects").total, 1);
    assert.equal(store.search("蓝色", "conversations").total, 0);
    assert.equal(store.search("发布 蓝色", "all").results[0].kind, "message");
    assert.equal(store.search("发布 蓝色", "content").total, 0);
    assert.equal(store.search("literal%_", "content").total, 8);
    const first = store.search("蓝色", "content", 0, 3),
      second = store.search("蓝色", "content", 3, 3),
      third = store.search("蓝色", "content", 6, 3);
    assert.equal(first.total, 8);
    assert.equal(first.nextOffset, 3);
    assert.equal(third.nextOffset, null);
    assert.equal(
      new Set(
        [...first.results, ...second.results, ...third.results].map(
          (hit) => hit.key,
        ),
      ).size,
      8,
    );
    assert.ok(
      [...first.results, ...second.results, ...third.results].every(
        (hit) => hit.archived,
      ),
    );
    assert.equal(
      store.search("发布", "conversations").results[0].kind,
      "conversation",
    );
    assert.equal(store.search("", "all").total, 0);
    assert.equal(store.search("蓝色", "content", 99, 3).total, 8);
    store.putConversation({ ...value.conversation, deletedAt: stamp });
    assert.equal(store.search("蓝色", "content").total, 0);
    store.putProject({ ...owner, removedAt: stamp });
    assert.equal(store.search("Archived Tool", "projects").total, 0);
  } finally {
    store.close();
  }
});

test("搜索重名使用稳定身份与真实交流摘要，不显示内部UUID", () => {
  const store = new Store(":memory:");
  try {
    const a = project(store, "Same"),
      b = project(store, "Same");
    const one = conversationRun(store, a, "Same title"),
      two = conversationRun(store, a, "Same title");
    const projects = store.search("Same", "projects").results;
    assert.ok(projects.every((hit) => /#\d+/.test(hit.meta)));
    assert.notEqual(projects[0].meta, projects[1].meta);
    const conversations = store.search("Same title", "conversations").results;
    assert.ok(conversations.every((hit) => /记录 #\d+/.test(hit.meta)));
    assert.notEqual(conversations[0].meta, conversations[1].meta);
    store.putInput({
      id: randomUUID(),
      runId: two.run.id,
      text: "使用真实独有的补充说明",
      kind: "supplement",
      revision: 1,
      delivery: "delivered",
      createdAt: stamp,
    });
    const hint = store
      .search("Same title", "conversations")
      .results.find((hit) => hit.conversationId === two.conversation.id)!;
    assert.ok(hint.meta.includes("真实独有"));
    assert.ok(!hint.meta.includes(one.conversation.id));
    assert.notEqual(a.displayNumber, b.displayNumber);
  } finally {
    store.close();
  }
});

test("schema3旧数据首次补全可见记录编号并持久化，独立scope与软删归档不消耗或回收可见项目编号", async () => {
  const directory = await mkdtemp(
      path.join(os.tmpdir(), "selfme-display-number-"),
    ),
    filename = path.join(directory, "state.sqlite");
  let store = new Store(filename);
  try {
    const first = project(store, "First"),
      hidden = project(store, "private", { internal: true }),
      second = project(store, "Second", { archivedAt: stamp });
    assert.equal(first.displayNumber, 1);
    assert.equal(hidden.displayNumber, undefined);
    assert.equal(second.displayNumber, 2);
    const a = conversationRun(store, first),
      b = conversationRun(store, second);
    store.putProject({ ...second, removedAt: stamp });
    store.putConversation({ ...b.conversation, deletedAt: stamp });
    const third = project(store, "Third");
    assert.equal(third.displayNumber, 3);
    const raw = store.project(first.id);
    delete raw.displayNumber;
    store.db
      .prepare("UPDATE projects SET data=? WHERE id=?")
      .run(JSON.stringify(raw), first.id);
    const rawConversation = store.conversation(a.conversation.id);
    delete rawConversation.displayNumber;
    store.db
      .prepare("UPDATE conversations SET data=? WHERE id=?")
      .run(JSON.stringify(rawConversation), a.conversation.id);
    store.close();
    store = new Store(filename);
    const stableProject = store.project(first.id).displayNumber,
      stableConversation = store.conversation(a.conversation.id).displayNumber;
    assert.ok(stableProject! > third.displayNumber!);
    assert.ok(stableConversation! > b.conversation.displayNumber!);
    store.close();
    store = new Store(filename);
    assert.equal(store.project(first.id).displayNumber, stableProject);
    assert.equal(
      store.conversation(a.conversation.id).displayNumber,
      stableConversation,
    );
    const next = conversationRun(store, third);
    assert.ok(next.conversation.displayNumber! > stableConversation!);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("归档项目内对话不重复进入对话分类，恢复项目后单独归档状态仍保留", () => {
  const stamp = "2026-11-01T01:02:03.004Z";
  const p: Project = {
    id: "p",
    name: "Archive",
    path: "/archive",
    directories: ["/archive"],
    createdAt: stamp,
    archivedAt: stamp,
    displayNumber: 1,
  };
  const plain: Conversation = {
    id: "plain",
    projectId: "p",
    title: "History",
    threadId: null,
    createdAt: stamp,
    updatedAt: stamp,
    displayNumber: 1,
  };
  const separately = {
    ...plain,
    id: "separate",
    archivedAt: stamp,
    displayNumber: 2,
  };
  const solo = {
    ...plain,
    id: "solo",
    projectId: null,
    archivedAt: stamp,
    displayNumber: 3,
  };
  let records = archiveRecords([p], [plain, separately, solo]);
  assert.equal(records.projects.length, 1);
  assert.equal(records.projects[0].conversations.length, 2);
  assert.equal(records.conversations.length, 1);
  records = archiveRecords(
    [{ ...p, archivedAt: null }],
    [plain, separately, solo],
  );
  assert.equal(records.projects.length, 0);
  assert.deepEqual(
    records.conversations.map((record) => record.conversation.id),
    ["separate", "solo"],
  );
  assert.ok(archiveMatches(["中文项目", "Nested conversation"], "中文 nested"));
  assert.ok(
    archiveProjectMeta(p, [
      p,
      { ...p, id: "other", displayNumber: 2 },
    ]).includes("#1"),
  );
  const sameState = { ...plain, id: "same", displayNumber: 4 };
  assert.equal(archiveConversationHint(plain, [plain, sameState]), "记录 #1");
});
