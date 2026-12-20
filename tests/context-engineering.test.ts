import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Store } from "../packages/engine/src/store.ts";
import { ProjectContextService } from "../packages/engine/src/project-context.ts";
import {
  ContextEngineeringService,
  estimateContextTokens,
} from "../packages/engine/src/context-engineering.ts";
import type { Run, UserInput } from "../packages/contracts/src/contracts.ts";
import type { ContextCheckpointReport } from "../packages/contracts/src/context-engineering.ts";
import type { ProjectContextRecord } from "../packages/contracts/src/project-context.ts";

function setup(
  policy: ConstructorParameters<typeof ContextEngineeringService>[1] = {},
) {
  const store = new Store(":memory:"),
    projectId = randomUUID(),
    stamp = new Date().toISOString();
  store.putProject({
    id: projectId,
    name: "Atlas",
    path: "/atlas",
    createdAt: stamp,
  });
  const create = (extra: Partial<Run> = {}) => {
    const value: Run = {
      id: randomUUID(),
      projectId,
      goal: "改进中文搜索",
      revision: 1,
      status: "running",
      threadId: randomUUID(),
      turnId: randomUUID(),
      createdAt: stamp,
      updatedAt: stamp,
      summary: "",
      error: null,
      continuationCount: 0,
      emptyContinuations: 0,
      question: null,
      prompts: [],
      handoff: null,
      ...extra,
    };
    store.putRun(value);
    return store.run(value.id);
  };
  const a = create(),
    engine = new ContextEngineeringService(store, policy),
    project = new ProjectContextService(store);
  const input = (
    run = a,
    text = "保留原有存储格式。",
    delivery: UserInput["delivery"] = "delivered",
  ) => {
    const row: UserInput = {
      id: randomUUID(),
      runId: run.id,
      text,
      kind: "supplement",
      revision: run.revision,
      delivery,
      createdAt: new Date().toISOString(),
    };
    store.putInput(row);
    return row;
  };
  const record = (
    kind: ProjectContextRecord["kind"] = "decision",
    body = "保留原有存储格式。",
    topic = "存储约束",
  ) => {
    const origin = input(),
      value: ProjectContextRecord = {
        id: randomUUID(),
        version: 1,
        revision: 1,
        projectId,
        conversationId: null,
        kind,
        state: kind === "decision" ? "active" : "tentative",
        scope: "project",
        topic,
        body,
        source: {
          runId: a.id,
          type: "input",
          id: origin.id,
          quote: origin.text,
        },
        supersedes: null,
        createdAt: stamp,
      };
    const state = store.projectContext(projectId);
    state.revision++;
    state.records.push(value);
    store.putProjectContext(state);
    return value;
  };
  const pack = (
    run = a,
    threadId = run.threadId!,
    extra: Record<string, unknown> = {},
    rebuild = false,
    overhead = "SelfMe rules and tools",
  ) => {
    const bundle = project.bundle(run.id, {
      query: run.goal,
      knownRefs: engine.known(run.id, threadId, rebuild),
      previousRefs: engine.seen(run.id, threadId),
    });
    const frame = engine.compose(
      run.id,
      threadId,
      {
        goal: run.goal,
        revision: run.revision,
        workingDirectory: "/atlas",
        ...extra,
      },
      bundle,
      overhead,
      rebuild,
    );
    return {
      ...frame,
      data: JSON.parse(frame.text.slice(frame.text.indexOf("{"))),
      bundle,
    };
  };
  const report = (): ContextCheckpointReport => {
    const state = engine.maintenance(a.id),
      first = engine.history(a.id, { offset: 0, limit: 1 }).sources[0];
    return {
      basis: state.basis,
      basisRunRevision: state.basisRunRevision,
      basisProjectRevision: state.basisProjectRevision,
      notes: [
        {
          kind: "unresolved",
          text: "仍需核对中文输入与原有存储格式。",
          sources: [
            {
              runId: first.runId,
              type: first.type,
              id: first.id,
              quote: first.text.slice(0, 120),
            },
          ],
        },
      ],
    };
  };
  return { store, a, engine, project, create, input, record, pack, report };
}

function exchange(
  f: ReturnType<typeof setup>,
  text: string,
  answer: string,
  extra: Partial<Run> = {},
) {
  const run = f.create({
    conversationId: f.a.conversationId,
    toolId: "codex",
    status: "completed",
    ...extra,
  });
  const input = f.input(run, text);
  const itemId = randomUUID();
  f.store.putItem(
    run.id,
    run.turnId!,
    {
      id: itemId,
      type: "agentMessage",
      text: answer,
      status: "completed",
    },
    true,
  );
  return { run, input, itemId };
}

test("a crowded CLI handoff protects the recent exchange ahead of old project context and checkpoints", () => {
  const f = setup();
  try {
    f.record();
    for (let n = 0; n < 25; n++)
      exchange(f, `旧项目调查${n}`, "学校教学系统的历史背景。".repeat(100));
    const recent = exchange(
      f,
      "并行讲三个笑话，先不要开发项目。",
      "三个笑话任务已结束，可以再来一轮。",
    );
    const receiver = f.create({
      conversationId: f.a.conversationId,
      toolId: "qwen",
    });
    f.input(receiver, "再并发三个任务看看", "queued");
    const overhead = "fixed instructions and tool schemas ".repeat(2200);
    const packed = f.pack(receiver, "qwen:new", {}, false, overhead);
    assert.ok(
      packed.data.conversationHistory.messages.some(
        (m: { id: string; text: string }) =>
          m.id === recent.input.id && m.text === recent.input.text,
      ),
    );
    assert.ok(
      packed.data.conversationHistory.messages.some(
        (m: { id: string; text: string }) =>
          m.id === recent.itemId && m.text.includes("三个笑话"),
      ),
    );
    assert.ok(packed.data.conversationHistory.omittedMessages > 0);
    assert.ok(
      estimateContextTokens(packed.text) + estimateContextTokens(overhead) <=
        32000,
    );
    assert.ok(
      !packed.data.contextContinuity.omitted.includes("conversationHistory"),
    );
  } finally {
    f.store.close();
  }
});

test("an existing native session receives intervening public exchanges and advances their cursor only on receipt", () => {
  const f = setup();
  try {
    f.input(f.a);
    const initial = f.pack();
    f.engine.deliver(initial.frameId, "initial");
    const foreign = exchange(
      f,
      "接下来只做笑话演示。",
      "好，继续三个笑话任务。",
      { toolId: "qwen", threadId: "qwen:other" },
    );
    const next = f.pack();
    assert.equal(next.data.contextContinuity.mode, "incremental");
    assert.ok(
      next.data.conversationHistory.messages.some(
        (m: { id: string }) => m.id === foreign.input.id,
      ),
    );
    f.engine.uncertain(next.frameId);
    const retry = f.pack();
    assert.ok(
      retry.data.conversationHistory.messages.some(
        (m: { id: string }) => m.id === foreign.itemId,
      ),
    );
    f.engine.deliver(retry.frameId, "received");
    assert.equal(f.pack().data.conversationHistory, undefined);
    f.engine.observe(f.a.id, f.a.threadId!, "agent/contextCompacted", {
      id: "new-generation",
    });
    assert.ok(
      f
        .pack()
        .data.conversationHistory.messages.some(
          (m: { id: string }) => m.id === foreign.input.id,
        ),
    );
  } finally {
    f.store.close();
  }
});

test("long public replies keep marked head and tail excerpts instead of dropping the entire recent turn", () => {
  const f = setup({ maxTokens: 4000, maxCharacters: 14000 });
  try {
    const long = exchange(
      f,
      "先做对话演示，不开发项目。",
      "开头说明：只演示笑话。" +
        "很长的过程。😀".repeat(10000) +
        "结尾约定：下次仍是三个笑话。",
    );
    const receiver = f.create({
      conversationId: f.a.conversationId,
      toolId: "qwen",
    });
    f.input(receiver, "再来一轮", "queued");
    const packed = f.pack(receiver, "qwen:new");
    const message = packed.data.conversationHistory.messages.find(
      (m: { id: string }) => m.id === long.itemId,
    );
    assert.match(message.text, /开头说明/);
    assert.match(message.text, /结尾约定/);
    assert.ok(message.excerpt.omittedCharacters > 0);
    assert.ok(
      !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
        message.text,
      ),
    );
    assert.ok(
      estimateContextTokens(packed.text) +
        estimateContextTokens("SelfMe rules and tools") <=
        4000,
    );
    assert.equal(
      f.store.item(long.run.id, long.itemId).text.includes("结尾约定"),
      true,
    );
  } finally {
    f.store.close();
  }
});

test("recent user turns survive a flood of assistant progress chunks and all omissions stay measurable", () => {
  const f = setup({ maxTokens: 8000 });
  try {
    const first = exchange(
      f,
      "暗号是松塔，演示三个笑话。",
      "按松塔演示，不开发项目。",
    );
    const second = exchange(f, "主题改成企鹅，暗号不变。", "好的，企鹅主题。");
    for (let i = 0; i < 100; i++)
      f.store.putItem(
        second.run.id,
        second.run.turnId!,
        {
          id: `progress-${i}`,
          type: "agentMessage",
          text: `演示进展${i}：` + "补充说明。".repeat(20),
          status: "completed",
        },
        true,
      );
    const receiver = f.create({
      conversationId: f.a.conversationId,
      toolId: "qwen",
    });
    f.input(receiver, "再来三个", "queued");
    const packet = f.pack(receiver, "qwen:new");
    const history = packet.data.conversationHistory;
    assert.ok(
      history.messages.some((m: { id: string }) => m.id === first.input.id),
    );
    assert.ok(
      history.messages.some((m: { id: string }) => m.id === first.itemId),
    );
    assert.ok(
      history.messages.some((m: { id: string }) => m.id === second.input.id),
    );
    assert.equal(history.messages.length + history.omittedMessages, 104);
    assert.ok(history.messages.length <= 84);
    const frame = f.store.preference("context.frame." + packet.frameId) as {
      conversationHistory: {
        provided: number;
        omitted: number;
        excerpted: number;
      };
    };
    assert.equal(frame.conversationHistory.provided, history.messages.length);
    assert.equal(frame.conversationHistory.omitted, history.omittedMessages);
    assert.equal(
      frame.conversationHistory.excerpted,
      history.excerptedMessages,
    );
  } finally {
    f.store.close();
  }
});

test("the protected bridge survives an oversized current instruction without making optional history unbounded", () => {
  const f = setup({ maxTokens: 2000 });
  try {
    const recent = exchange(f, "下一轮仍然演示笑话。", "记住松塔这个暗号。");
    const receiver = f.create({
      conversationId: f.a.conversationId,
      toolId: "qwen",
    });
    const current = f.input(receiver, "本轮完整指令".repeat(3000), "queued");
    const packet = f.pack(receiver, "qwen:new");
    assert.equal(packet.data.userInputs[0].text, current.text);
    assert.equal(packet.data.contextContinuity.automaticBudgetExpanded, true);
    assert.ok(
      packet.data.conversationHistory.messages.some(
        (m: { id: string }) => m.id === recent.itemId,
      ),
    );
    assert.ok(JSON.stringify(packet.data.conversationHistory).length < 10000);
  } finally {
    f.store.close();
  }
});

test("public handoffs exclude other conversations, private agents, hidden reasoning, unsent input and stopped memory sources", () => {
  const f = setup();
  try {
    const visible = exchange(f, "当前是在聊笑话。", "这是公开回复。");
    const privateRun = exchange(f, "PRIVATE_AGENT", "PRIVATE_AGENT_ANSWER", {
      agent: { id: randomUUID(), rootRunId: f.a.id, access: "read" },
    });
    exchange(f, "OTHER_CONVERSATION", "OTHER_CONVERSATION_ANSWER", {
      conversationId: randomUUID(),
    });
    f.input(visible.run, "UNSENT_INPUT", "queued");
    f.store.putItem(
      visible.run.id,
      visible.run.turnId!,
      {
        id: "hidden",
        type: "reasoning",
        text: "HIDDEN_REASONING",
        status: "completed",
      },
      true,
    );
    f.store.putItem(
      visible.run.id,
      visible.run.turnId!,
      {
        id: "tool",
        type: "commandExecution",
        text: "RAW_TOOL",
        status: "completed",
      },
      true,
    );
    const record = f.record();
    const state = f.store.projectContext(f.a.projectId);
    state.revision++;
    state.records.push({
      ...record,
      version: 2,
      revision: state.revision,
      state: "retired",
    });
    f.store.putProjectContext(state);
    const receiver = f.create({
      conversationId: f.a.conversationId,
      toolId: "qwen",
    });
    f.input(receiver, "继续演示", "queued");
    const packet = f.pack(receiver, "qwen:new");
    const history = JSON.stringify(packet.data.conversationHistory);
    assert.match(history, /公开回复/);
    for (const excluded of [
      "PRIVATE_AGENT",
      "OTHER_CONVERSATION",
      "UNSENT_INPUT",
      "HIDDEN_REASONING",
      "RAW_TOOL",
      record.source.id,
    ])
      assert.ok(!history.includes(excluded), excluded);
    assert.equal(f.pack(privateRun.run).data.conversationHistory, undefined);
  } finally {
    f.store.close();
  }
});

test("scope changes preserve only this conversation's own historical speech, marked as historical rather than current authority", () => {
  const f = setup();
  try {
    const old = exchange(f, "旧归属下的交流。", "旧归属回复。", {
      executionEpoch: 0,
    });
    const current = f.pack(f.a).data.conversationHistory;
    assert.equal(
      current.messages.find((m: { id: string }) => m.id === old.input.id)
        .historicalScope,
      false,
    );
    f.store.putConversation({
      ...f.store.conversation(f.a.conversationId!),
      executionEpoch: 1,
    });
    const receiver = f.create({
      conversationId: f.a.conversationId,
      executionEpoch: 1,
    });
    f.input(receiver, "新归属继续讨论", "queued");
    const history = f.pack(receiver).data.conversationHistory;
    assert.ok(
      history.messages.some(
        (m: { id: string; historicalScope: boolean }) =>
          m.id === old.input.id && m.historicalScope,
      ),
    );
    assert.match(history.notice, /不是当前文件事实/);
  } finally {
    f.store.close();
  }
});

test("incremental delivery requires the native receipt; invalidated project versions explicitly supersede retained context", () => {
  const f = setup();
  try {
    const record = f.record(),
      first = f.pack();
    assert.equal(first.bundle.snapshots.length, 1);
    assert.deepEqual(f.engine.known(f.a.id, f.a.threadId!), []);
    f.engine.deliver(first.frameId, "native-turn");
    f.engine.deliver(first.frameId, "native-turn");
    assert.throws(
      () => f.engine.deliver(first.frameId, "different-turn"),
      /回执/,
    );
    const second = f.pack();
    assert.equal(second.bundle.mode, "delta");
    assert.equal(second.bundle.snapshots.length, 0);
    assert.deepEqual(second.bundle.retainedRefs, [
      { id: record.id, version: 1 },
    ]);
    const state = f.store.projectContext(f.a.projectId);
    state.revision++;
    state.records.push({
      ...record,
      version: 2,
      revision: state.revision,
      body: "改为新格式，保留导入兼容。",
    });
    f.store.putProjectContext(state);
    const changed = f.pack();
    assert.equal(changed.bundle.snapshots[0].version, 2);
    assert.deepEqual(changed.bundle.invalidatedRefs, [
      { id: record.id, version: 1 },
    ]);
    f.engine.deliver(changed.frameId, "new-version");
    assert.deepEqual(f.engine.known(f.a.id, f.a.threadId!), [
      { id: record.id, version: 2 },
    ]);
    state.revision++;
    state.records.push({
      ...record,
      version: 3,
      revision: state.revision,
      state: "retired",
    });
    f.store.putProjectContext(state);
    const retired = f.pack();
    assert.deepEqual(retired.bundle.invalidatedRefs, [
      { id: record.id, version: 2 },
    ]);
    f.engine.deliver(retired.frameId, "retired");
    assert.deepEqual(f.engine.known(f.a.id, f.a.threadId!), []);
  } finally {
    f.store.close();
  }
});

test("native compaction is idempotent, forces rehydration, and an earlier in-flight receipt cannot restore invalidated knowledge", () => {
  const f = setup();
  try {
    f.record();
    const first = f.pack();
    f.engine.deliver(first.frameId, "before");
    const inFlight = f.pack();
    const event = {
      item: { id: "compact-1", type: "contextCompaction" },
      turnId: "compact-turn",
    };
    f.engine.observe(f.a.id, f.a.threadId!, "item/started", event);
    assert.equal(f.engine.known(f.a.id, f.a.threadId!).length, 1);
    f.engine.observe(f.a.id, f.a.threadId!, "item/completed", event);
    f.engine.observe(f.a.id, f.a.threadId!, "item/completed", event);
    f.engine.deliver(inFlight.frameId, "late-receipt");
    assert.equal(f.engine.known(f.a.id, f.a.threadId!).length, 0);
    const next = f.pack();
    assert.equal(next.bundle.snapshots.length, 1);
    assert.equal(next.data.contextContinuity.mode, "rehydrate");
    assert.equal(
      next.data.contextContinuity.generation,
      first.data.contextContinuity.generation + 1,
    );
    f.engine.deliver(next.frameId, "after");
    assert.equal(f.engine.known(f.a.id, f.a.threadId!).length, 1);
  } finally {
    f.store.close();
  }
});

test("unknown dispatch, other native sessions and a core restart never inherit a delivered-context cursor", () => {
  const f = setup();
  try {
    f.record();
    const unknown = f.pack();
    f.engine.uncertain(unknown.frameId);
    f.engine.deliver(unknown.frameId, "late");
    assert.equal(f.engine.known(f.a.id, f.a.threadId!).length, 0);
    const sent = f.pack();
    f.engine.deliver(sent.frameId, "known");
    assert.equal(
      f.pack(f.a, "claude:" + randomUUID()).data.contextContinuity.mode,
      "rehydrate",
    );
    const reopened = new ContextEngineeringService(f.store);
    assert.equal(reopened.known(f.a.id, f.a.threadId!).length, 0);
    assert.equal(f.store.inputs(f.a.id).length, 1);
  } finally {
    f.store.close();
  }
});

test("a unified envelope budget keeps queued instructions and active constraints intact while optional history remains retrievable", () => {
  const f = setup({ maxTokens: 6000, maxCharacters: 17000 });
  try {
    f.record();
    for (let i = 0; i < 90; i++)
      f.input(f.a, `历史${i}：` + "调查与临时想法，尚未确认。".repeat(16));
    const last = f.input(f.a, "只修复中文输入，不改变数据格式。", "queued");
    const packed = f.pack(f.a, f.a.threadId!, {
      conversationHistory: { messages: ["历史".repeat(50000)] },
      projectDiscoveries: { findings: ["可选建议".repeat(30000)] },
    });
    assert.ok(
      estimateContextTokens(packed.text) +
        estimateContextTokens("SelfMe rules and tools") <=
        6000,
    );
    assert.ok(packed.text.length + "SelfMe rules and tools".length <= 17000);
    assert.ok(
      packed.data.userInputs.some(
        (i: { id: string; text: string }) =>
          i.id === last.id && i.text === last.text,
      ),
    );
    assert.equal(packed.bundle.snapshots[0].body, "保留原有存储格式。");
    assert.ok(packed.data.olderInputs > 0);
    assert.ok(packed.data.contextContinuity.omitted.length > 0);
    const page = f.engine.history(f.a.id, { offset: 40, limit: 10 });
    assert.equal(page.sources.length, 10);
    assert.ok(page.nextOffset);
    assert.equal(page.total, 91);
    assert.equal(f.store.input(last.id)?.text, last.text);
  } finally {
    f.store.close();
  }
});

test("long current instructions stay complete and bypass automatic prefetch targets instead of reducing native CLI capacity", () => {
  const f = setup({ maxTokens: 2000 });
  try {
    const original = f.input(f.a, "必须保留的当前要求".repeat(3000), "queued");
    const packet = f.pack(f.a, f.a.threadId!, {
      conversationHistory: { messages: ["可选历史".repeat(20000)] },
    });
    assert.equal(
      packet.data.userInputs.find((i: { id: string }) => i.id === original.id)
        .text,
      original.text,
    );
    assert.equal(packet.data.contextContinuity.automaticBudgetExpanded, true);
    assert.equal(packet.data.conversationHistory, undefined);
    assert.equal(f.store.input(original.id)?.text, original.text);
    assert.deepEqual(f.engine.known(f.a.id, f.a.threadId!), []);
  } finally {
    f.store.close();
  }
});

test("large decision sets expose explicit unread references rather than blocking the CLI or pretending they were delivered", () => {
  const f = setup();
  try {
    const required = f.record(
      "decision",
      "必须保留的约束".repeat(500),
      "需要取回的完整约束",
    );
    const bundle = f.project.bundle(f.a.id, {
      maxCharacters: 800,
      allowDecisionReferences: true,
    });
    assert.equal(bundle.snapshots.length, 0);
    assert.equal(bundle.refs.length, 0);
    assert.equal(bundle.unloadedDecisionsCount, 1);
    assert.deepEqual(bundle.unloadedDecisionRefs, [
      { id: required.id, version: 1, topic: required.topic },
    ]);
    assert.match(bundle.notice, /有效决定/);
    assert.equal(
      f.project.read(f.a.id, { ids: [required.id], offset: 0, limit: 1 })
        .records[0].body,
      required.body,
    );
    assert.equal(f.engine.known(f.a.id, f.a.threadId!).length, 0);
  } finally {
    f.store.close();
  }
});

test("Chinese and English task relevance ranks candidates without dropping protected decisions", () => {
  const f = setup();
  try {
    const constraint = f.record(),
      irrelevant = f.record("proposal", "换一下配色和字体。", "视觉样式"),
      relevant = f.record(
        "proposal",
        "中文搜索应当核对输入法组合状态。",
        "中文搜索",
      );
    const bundle = f.project.bundle(f.a.id, {
      maxRecords: 2,
      query: "中文搜索输入法",
    });
    assert.equal(bundle.snapshots[0].id, constraint.id);
    assert.equal(bundle.snapshots[1].id, relevant.id);
    assert.ok(!bundle.refs.some((r) => r.id === irrelevant.id));
    assert.equal(
      f.project.read(f.a.id, {
        ids: null,
        offset: 0,
        limit: 1,
        query: "配色字体",
      }).records[0].id,
      irrelevant.id,
    );
  } finally {
    f.store.close();
  }
});

test("a semantic checkpoint commits only after successful completion and remains a historical aid rather than a project decision", () => {
  const f = setup({ checkpointSources: 2 });
  try {
    f.input();
    f.input(f.a, "需要核对中文输入。");
    const before = structuredClone(f.store.projectContext(f.a.projectId)),
      report = f.report();
    f.engine.stage(f.a.id, f.a.turnId!, report);
    assert.ok(
      f.store.items(f.a.id).every((item) => item.type !== "contextCompaction"),
    );
    assert.equal(
      f.pack(f.a, "new-session").data.contextContinuity.summary,
      null,
    );
    f.engine.complete(f.a.id, f.a.turnId!, true);
    const checkpoint = f.pack(f.a, "new-session").data.contextContinuity
      .summary;
    assert.equal(checkpoint.kind, "semantic");
    assert.equal(checkpoint.historical, true);
    assert.equal(checkpoint.notes[0].text, report.notes[0].text);
    assert.deepEqual(f.store.projectContext(f.a.projectId), before);
    assert.equal(f.engine.maintenance(f.a.id).requested, false);
  } finally {
    f.store.close();
  }
});

test("failed, interrupted, stale or changed-source summaries cannot become accepted semantic context", () => {
  const f = setup({ checkpointSources: 2 });
  try {
    const source = f.input();
    f.engine.stage(f.a.id, f.a.turnId!, f.report());
    f.engine.complete(f.a.id, f.a.turnId!, false);
    assert.ok(
      f.store.items(f.a.id).every((item) => item.type !== "contextCompaction"),
    );
    assert.equal(f.pack(f.a, "other").data.contextContinuity.summary, null);
    const report = f.report();
    f.engine.stage(f.a.id, f.a.turnId!, report);
    f.store.putInput({ ...source, text: source.text + " 追加前提。" });
    f.engine.complete(f.a.id, f.a.turnId!, true);
    assert.notEqual(
      f.pack(f.a, "other").data.contextContinuity.summary?.kind,
      "semantic",
    );
    assert.throws(
      () => f.engine.stage(f.a.id, f.a.turnId!, report),
      /依据已变化/,
    );
    assert.throws(
      () => f.engine.stage(f.a.id, "another-turn", f.report()),
      /当前原生回合/,
    );
  } finally {
    f.store.close();
  }
});

test("automatic extractive fallback stays labelled and raw history survives; invalidated source notes disappear", () => {
  const f = setup({ checkpointSources: 2 });
  try {
    const a = f.input(),
      b = f.input(f.a, "尚未验证数据库迁移。");
    f.engine.complete(f.a.id, f.a.turnId!, true);
    const first = f.pack(f.a, "fresh").data.contextContinuity.summary;
    assert.equal(first.kind, "extractive");
    const saved = f.store
      .items(f.a.id)
      .filter((item) => item.type === "contextCompaction");
    assert.equal(saved.length, 1);
    assert.equal(saved[0].status, "completed");
    assert.equal(JSON.parse(saved[0].details).kind, "extractive");
    assert.equal(JSON.parse(saved[0].details).notes, undefined);
    assert.ok(
      first.notes.every((n: { text: string }) => n.text.includes("摘录")),
    );
    f.store.putInput({ ...b, text: "这条原始输入已变化。" });
    const next = f.pack(f.a, "fresh").data.contextContinuity.summary;
    assert.ok(
      !next.notes.some((n: { sources: { id: string }[] }) =>
        n.sources.some((s) => s.id === b.id),
      ),
    );
    assert.ok(
      next.notes.some((n: { sources: { id: string }[] }) =>
        n.sources.some((s) => s.id === a.id),
      ),
    );
    assert.equal(
      f.engine.history(f.a.id, { offset: 0, limit: 1, query: "数据库迁移" })
        .total,
      0,
    );
    assert.equal(f.store.input(a.id)?.text, a.text);
  } finally {
    f.store.close();
  }
});

test("history, checkpoint sources and receiver cursors are isolated by conversation, execution epoch and delegated agent", () => {
  const f = setup();
  try {
    const privateInput = f.input(),
      other = f.create();
    f.input(other, "另一段对话的私有探索。");
    assert.equal(f.engine.history(other.id, { offset: 0, limit: 40 }).total, 1);
    const malicious = {
      ...f.engine.maintenance(other.id),
      notes: [
        {
          kind: "progress",
          text: "跨对话拷贝",
          sources: [
            {
              runId: f.a.id,
              type: "input",
              id: privateInput.id,
              quote: privateInput.text,
            },
          ],
        },
      ],
    };
    const { basis, basisRunRevision, basisProjectRevision, notes } = malicious;
    assert.throws(
      () =>
        f.engine.stage(other.id, other.turnId!, {
          basis,
          basisRunRevision,
          basisProjectRevision,
          notes,
        }),
      /出处/,
    );
    const child = f.create({
      conversationId: f.a.conversationId,
      agent: { id: randomUUID(), rootRunId: f.a.id, access: "read" },
    });
    f.input(child, "受托任务的私有输入。");
    assert.equal(f.engine.history(child.id, { offset: 0, limit: 40 }).total, 1);
    assert.equal(f.engine.history(f.a.id, { offset: 0, limit: 40 }).total, 1);
    const report = f.report();
    report.notes[0].sources[0].quote = "捏造的原文";
    assert.throws(() => f.engine.stage(f.a.id, f.a.turnId!, report), /出处/);
    f.store.putConversation({
      ...f.store.conversation(f.a.conversationId!),
      executionEpoch: 1,
    });
    const newEpoch = f.create({
      conversationId: f.a.conversationId,
      executionEpoch: 1,
    });
    assert.equal(
      f.engine.history(newEpoch.id, { offset: 0, limit: 40 }).total,
      0,
    );
  } finally {
    f.store.close();
  }
});

test("large histories page over original identities while checkpoint maintenance reads a bounded recent source window", () => {
  const f = setup({ checkpointSources: 2 });
  try {
    for (let i = 0; i < 360; i++) f.input(f.a, `记录 ${i} 原文。`);
    const state = f.engine.maintenance(f.a.id);
    assert.equal(state.sourceCount, 360);
    assert.ok(state.freshSources <= 160);
    const last = f.engine.history(f.a.id, { offset: 340, limit: 40 });
    assert.equal(last.sources.length, 20);
    assert.equal(last.nextOffset, null);
    f.engine.complete(f.a.id, f.a.turnId!, true);
    const packed = f.pack(f.a, "fresh");
    assert.ok(packed.data.contextContinuity.summary.omittedSources > 0);
    assert.equal(f.store.inputs(f.a.id).length, 360);
  } finally {
    f.store.close();
  }
});

test("opaque native lifecycles conservatively resend constraints and still invalidate retired versions", () => {
  const f = setup();
  try {
    const opaque = f.create({ toolId: "antigravity" });
    f.input(opaque, "核对现有项目。");
    const record = f.record(),
      first = f.pack(opaque);
    f.engine.deliver(first.frameId, "first");
    assert.equal(f.engine.known(opaque.id, opaque.threadId!).length, 0);
    const second = f.pack(opaque);
    assert.equal(second.data.contextContinuity.nativeLifecycle, "opaque");
    assert.equal(second.bundle.snapshots[0].id, record.id);
    const state = f.store.projectContext(f.a.projectId);
    state.revision++;
    state.records.push({ ...record, version: 2, state: "retired" });
    f.store.putProjectContext(state);
    const retired = f.pack(opaque);
    assert.deepEqual(retired.bundle.invalidatedRefs, [
      { id: record.id, version: 1 },
    ]);
  } finally {
    f.store.close();
  }
});

test("one acknowledged maintenance request does not trigger summarization on every subsequent ordinary message", () => {
  const f = setup({ checkpointSources: 3 });
  try {
    for (let i = 0; i < 3; i++) f.input(f.a, "初次调查记录 " + i);
    f.engine.complete(f.a.id, f.a.turnId!, true);
    assert.equal(f.engine.maintenance(f.a.id).requested, true);
    const delivered = f.pack();
    f.engine.deliver(delivered.frameId, "offered");
    assert.equal(f.engine.maintenance(f.a.id).requested, false);
    f.input(f.a, "普通补充，不足以触发新整理。");
    f.engine.complete(f.a.id, f.a.turnId!, true);
    assert.equal(f.engine.maintenance(f.a.id).requested, false);
    for (let i = 0; i < 2; i++) f.input(f.a, "新的调查结果 " + i);
    assert.equal(f.engine.maintenance(f.a.id).requested, true);
  } finally {
    f.store.close();
  }
});

test("source lookup includes real unknown tools, excludes hidden reasoning and SelfMe bookkeeping, and accepts a single Chinese search character", () => {
  const f = setup();
  try {
    f.input(f.a, "课程的原始要求。");
    f.store.putItem(
      f.a.id,
      f.a.turnId!,
      {
        id: "external-tool",
        type: "dynamicToolCall",
        tool: "custom_reader",
        text: "课程资料已读，尚未实现。",
        status: "completed",
      },
      true,
    );
    f.store.putItem(
      f.a.id,
      f.a.turnId!,
      {
        id: "internal-tool",
        type: "mcpToolCall",
        tool: "mcp__selfme__selfme_context_read",
        text: "课程内部查询。",
        status: "completed",
      },
      true,
    );
    f.store.putItem(
      f.a.id,
      f.a.turnId!,
      {
        id: "hidden",
        type: "reasoning",
        text: "课程隐藏推理",
        status: "completed",
      },
      true,
    );
    const history = f.engine.history(f.a.id, {
      offset: 0,
      limit: 40,
      query: "课",
    });
    assert.equal(history.total, 2);
    assert.ok(history.sources.some((s) => s.id === "external-tool"));
    assert.ok(
      !history.sources.some((s) => ["hidden", "internal-tool"].includes(s.id)),
    );
  } finally {
    f.store.close();
  }
});

test("a scope change after staging discards the checkpoint instead of committing an obsolete execution context", () => {
  const f = setup();
  try {
    f.input();
    f.engine.stage(f.a.id, f.a.turnId!, f.report());
    f.store.putConversation({
      ...f.store.conversation(f.a.conversationId!),
      executionEpoch: 1,
    });
    f.engine.complete(f.a.id, f.a.turnId!, true);
    assert.equal(
      f.store.db
        .prepare(
          "SELECT count(*) AS n FROM events WHERE kind='context.checkpoint.created'",
        )
        .get()!.n,
      0,
    );
  } finally {
    f.store.close();
  }
});

test("fixed tool-schema growth does not discard compact context that fits the expanded envelope", () => {
  const f = setup({
    maxTokens: 6000,
    maxCharacters: 20000,
    checkpointSources: 1,
  });
  try {
    f.record();
    f.engine.stage(f.a.id, f.a.turnId!, f.report());
    f.engine.complete(f.a.id, f.a.turnId!, true);
    const questions = [{ title: "第一版面向谁", answer: { text: "在线学习" } }];
    const actions = [
      { actionId: "current-action", status: "stale", canRebase: true },
    ];
    const packed = f.pack(
      f.a,
      "new-schema-session",
      { userQuestions: questions, outerActions: actions },
      true,
      "fixed tool schema ".repeat(2000),
    );
    assert.equal(packed.data.contextContinuity.automaticBudgetExpanded, true);
    assert.equal(packed.data.contextContinuity.summary.kind, "semantic");
    assert.deepEqual(packed.data.userQuestions, questions);
    assert.deepEqual(packed.data.outerActions, actions);
    assert.equal(packed.bundle.snapshots[0].body, "保留原有存储格式。");
  } finally {
    f.store.close();
  }
});

test("tool narration stays in raw history while a later answer transfers across CLI sessions", () => {
  const f = setup();
  try {
    const message =
      "Let me check the tool schema. I need to read the sourceVersion. ".repeat(
        12,
      );
    const first = exchange(f, "整理上周的结果。", message);
    f.store.putItem(
      first.run.id,
      first.run.turnId!,
      {
        id: "actual-answer",
        type: "agentMessage",
        text: "修订稿已备好，尚未保存。",
        status: "completed",
      },
      true,
    );
    const current = exchange(f, "Explain the tool schema.", message);
    const messages = f.pack(f.a, "another-cli").data.conversationHistory
      .messages;
    assert.ok(
      messages.some((entry: { id: string }) => entry.id === "actual-answer"),
    );
    assert.ok(
      messages.some((entry: { id: string }) => entry.id === current.itemId),
    );
    assert.ok(
      !messages.some((entry: { id: string }) => entry.id === first.itemId),
    );
    assert.equal(f.store.item(first.run.id, first.itemId).text, message);
  } finally {
    f.store.close();
  }
});

test("draft bridges never inflate maintenance, change its basis or displace actual evidence", () => {
  const f = setup();
  try {
    const input = f.input(f.a, "保留原工作台，增加新成员。");
    const before = f.engine.maintenance(f.a.id);
    const bridge = (i: number, code: string) =>
      f.store.putItem(
        f.a.id,
        f.a.turnId!,
        {
          type: "mcpToolCall",
          id: "wrapper-" + i,
          status: "completed",
          tool: "run_code",
          arguments: { code },
          native: { text: "unused protocol data".repeat(1200) },
        },
        true,
      );
    for (let i = 0; i < 35; i++) {
      const tool = [
        "creation",
        "context_read",
        "context_source",
        "context_checkpoint",
      ][i % 4];
      bridge(i, "return tools.mcp__selfme__selfme_" + tool + "({})");
    }
    const after = f.engine.maintenance(f.a.id);
    assert.equal(after.requested, false);
    assert.equal(before.basis, after.basis);
    const history = f.engine.history(f.a.id, { offset: 0, limit: 5 });
    assert.equal(history.total, 1);
    assert.equal(history.sources[0].id, input.id);
    bridge(40, "await tools.selfme_creation({}); await tools.read_file({});");
    const mixed = f.engine.maintenance(f.a.id);
    assert.notEqual(after.basis, mixed.basis);
    assert.equal(mixed.requested, false);
    assert.equal(f.engine.history(f.a.id, { offset: 0, limit: 5 }).total, 2);
  } finally {
    f.store.close();
  }
});

test("a current progress message cannot invalidate the exact excerpts offered for checkpointing", () => {
  const f = setup({ checkpointSources: 1 });
  try {
    const input = f.input(f.a, "核对材料以便继续撰写。");
    const state = f.engine.maintenance(f.a.id);
    assert.ok("excerpts" in state && state.excerpts.length);
    const source = state.excerpts[0];
    assert.equal(source.id, input.id);
    for (let i = 0; i < 3; i++)
      f.store.putItem(
        f.a.id,
        f.a.turnId!,
        {
          id: "note-" + i,
          type: "agentMessage",
          text: "正在核对记录 " + i,
          status: "completed",
        },
        true,
      );
    assert.equal(f.engine.maintenance(f.a.id).basis, state.basis);
    assert.equal(f.engine.maintenance(f.a.id).freshSources, 2);
    const report = {
      basis: state.basis,
      basisRunRevision: state.basisRunRevision,
      basisProjectRevision: state.basisProjectRevision,
      notes: [
        { kind: "unresolved", text: "还需核对材料。", sources: [source] },
      ],
    };
    assert.equal(f.engine.stage(f.a.id, f.a.turnId!, report).staged, true);
    f.input(f.a, "先不要继续。");
    assert.throws(
      () => f.engine.stage(f.a.id, f.a.turnId!, report),
      /依据已变化/,
    );
  } finally {
    f.store.close();
  }
});

test("revoking personal memory before dispatch leaves all other context intact", (t) => {
  const f = setup();
  t.after(() => f.store.close());
  const frame = f.pack(f.a, f.a.threadId!, {
    personalMemory: { entries: [{ text: "PERSONAL_SENTINEL" }] },
  });
  assert.match(frame.text, /PERSONAL_SENTINEL/);
  const stripped = frame.withoutPersonalMemory();
  assert.doesNotMatch(stripped, /personalMemory|PERSONAL_SENTINEL/);
  const { personalMemory, ...rest } = frame.data;
  assert.deepEqual(JSON.parse(stripped.slice(stripped.indexOf("{"))), rest);
});
