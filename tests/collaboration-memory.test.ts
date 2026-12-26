import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { Run } from "../packages/contracts/src/contracts.ts";
import type {
  ContextSource,
  ContextUpdate,
} from "../packages/contracts/src/project-context.ts";
import { actionEvidence } from "../packages/engine/src/action-loop.ts";
import { MemoryDreamService } from "../packages/engine/src/memory-dream.ts";
import { PersonalMemory } from "../packages/engine/src/personal-memory.ts";
import { ProjectContextService } from "../packages/engine/src/project-context.ts";
import { memorySource } from "../packages/engine/src/project-memory.ts";
import { Store } from "../packages/engine/src/store.ts";

function setup(t: TestContext, maxSources = 80) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const context = new ProjectContextService(store);
  const personal = new PersonalMemory(store);
  const projectId = randomUUID(),
    createdAt = new Date().toISOString();
  store.putProject({
    id: projectId,
    name: "Review",
    path: "/review",
    createdAt,
  });
  const run = (parent?: Run) => {
    const id = randomUUID();
    store.putRun({
      id,
      projectId,
      createdAt,
      updatedAt: createdAt,
      status: "running",
      revision: 1,
      goal: "核对预览",
      threadId: randomUUID(),
      turnId: randomUUID(),
      summary: "",
      error: null,
      continuationCount: 0,
      emptyContinuations: 0,
      question: null,
      prompts: [],
      handoff: null,
      toolId: "codex",
      ...(parent && {
        conversationId: parent.conversationId,
        agent: { id: randomUUID(), rootRunId: parent.id, access: "read" },
      }),
    });
    return store.run(id);
  };
  const root = run(),
    child = run(root),
    other = run();
  const input = (r: Run, text: string): ContextSource => {
    const id = randomUUID();
    store.putInput({
      id,
      runId: r.id,
      kind: "goal",
      text,
      delivery: "delivered",
      revision: 1,
      createdAt: new Date().toISOString(),
    });
    return { id, type: "input", runId: r.id, quote: text };
  };
  const item = (r: Run, text: string, details = {}): ContextSource => {
    const id = randomUUID();
    store.putItem(
      r.id,
      r.turnId!,
      { id, type: "mcpToolCall", text, ...details },
      true,
    );
    return { id, type: "item", runId: r.id, quote: text };
  };
  const remember = (
    source: ContextSource,
    patch: Partial<ContextUpdate> = {},
  ) => {
    const run = store.run(source.runId);
    store.putRun({ ...run, turnId: randomUUID() });
    context.propose(run.id, {
      basisProjectRevision: store.projectContext(projectId).revision,
      basisRunRevision: run.revision,
      decision: null,
      updates: [
        {
          kind: "decision",
          topic: source.quote,
          body: source.quote,
          scope: "project",
          targetId: null,
          targetVersion: null,
          source,
          ...patch,
        },
      ],
    });
    return context.applyPending(run.id, run.revision).records[0];
  };
  const dream = new MemoryDreamService(
    store,
    context,
    {
      launch: async (job) => {
        dream.attach(job.id, "dream", "turn", job.attempts);
      },
      interrupt: async () => {},
      busy: () => false,
      publish() {},
      tool: () => "codex",
    },
    { maxSources },
  );
  const start = async () => {
    for (const r of store.runs()) store.putRun({ ...r, status: "completed" });
    await dream.start(projectId);
    return dream.current()!;
  };
  return {
    store,
    projectId,
    context,
    personal,
    root,
    child,
    other,
    input,
    item,
    remember,
    dream,
    start,
  };
}

test("delegated goals, agent replies and quoted mail cannot stand in for user confirmation", async (t) => {
  const {
    store,
    projectId,
    root,
    child,
    other,
    input,
    item,
    context,
    remember,
    start,
  } = setup(t);
  const assigned = input(child, "代办任务指定临时格式");
  const checked = item(child, "实际读到三列", { type: "commandExecution" });
  assert.equal(
    actionEvidence(store, child.id, checked, child.turnId!).type,
    "commandExecution",
  );
  assert.equal(memorySource(store, checked), null);
  assert.throws(() => remember(assigned), /受托/);
  const suggestion = item(root, "成员建议使用临时格式", {
    type: "agentMessage",
  });
  assert.throws(() => remember(suggestion, { kind: "proposal" }), /意见/);
  const confirmed = "我确认保留预览";
  const response = input(root, suggestion.quote + confirmed);
  store.putInput({
    ...store.input(response.id)!,
    references: [
      {
        start: 0,
        end: suggestion.quote.length,
        source: { kind: "message", id: suggestion.id, label: suggestion.quote },
      },
    ],
  });
  assert.throws(
    () => remember({ ...response, quote: suggestion.quote }),
    /引用/,
  );
  const record = remember({ ...response, quote: confirmed });

  // A pre-upgrade record without a source hash must still have a valid author.
  const state = store.projectContext(projectId);
  state.records.push({
    ...record,
    id: randomUUID(),
    source: assigned,
    body: assigned.quote,
    sourceHash: undefined,
  });
  store.putProjectContext(state);
  assert.deepEqual(
    context.read(other.id).records.map((r) => r.body),
    [confirmed],
  );
  assert.deepEqual(
    context
      .read(other.id, { ids: null, limit: 40, offset: 0, history: true })
      .records.map((r) => r.body),
    [confirmed],
  );
  assert.deepEqual(
    context
      .views()
      .find((v) => v.conversationId === other.id)!
      .memoryHistory!.map((r) => r.body),
    [confirmed],
  );
  const publicCheck = item(root, "预览通过", { type: "commandExecution" });
  const job = await start();
  assert.deepEqual(
    job.sources.map((s) => s.id),
    [publicCheck.id],
  );
  assert.deepEqual(job.refs, [{ id: record.id, version: 1 }]);
});

test("wrapped collaboration receipts and native child messages stay out of evidence and the bounded dream window", async (t) => {
  const { store, projectId, root, item, remember, dream, start } = setup(t, 1);
  const observed = item(root, "真实网页预览", {
    type: "dynamicToolCall",
    tool: "selfme_browser",
    source: "selfme.browser",
  });
  assert.equal(
    actionEvidence(store, root.id, observed).type,
    "dynamicToolCall",
  );
  const name = "selfme_b89c1131c2e459f3__selfme_agent_message";
  for (const details of [
    { tool: name },
    { tool: "mcp__" + name, server: "selfme_b89c1131c2e459f3" },
    { tool: "selfme_agents_delegate", server: "selfme_b89c1131c2e459f3" },
    { tool: "use_tool", arguments: { tool_name: name, tool_input: {} } },
    { native: { _meta: { "kimi-code": { toolName: "mcp__" + name } } } },
    {
      tool: "run_code",
      arguments: { code: "return tools.selfme_agents_state({})" },
    },
    {
      native: { sessionId: "child", parentSessionId: "root", text: "成员观点" },
    },
  ]) {
    const receipt = item(root, "协作内部回执", details);
    assert.equal(memorySource(store, receipt), null);
    assert.throws(() => actionEvidence(store, root.id, receipt), /内核/);
    assert.throws(() => remember(receipt, { kind: "finding" }), /内部/);
  }
  const job = await start();
  assert.deepEqual(
    job.sources.map((s) => s.id),
    [observed.id],
  );
  dream.stage(job.id, job.turnId!, {
    basis: job.basis,
    lessons: [],
    merges: [],
    forgets: [],
  });
  dream.finish(job.id, job.turnId!);
  item(root, "协作结果提交", {
    tool: "mcp__selfme_b89c1131c2e459f3__selfme_agent_result",
  });
  await assert.rejects(dream.start(projectId), /没有新增材料/);
  const external = item(root, "来自其他服务器", {
    tool: "selfme_custom_read",
    server: "elsewhere",
  });
  assert.equal(actionEvidence(store, root.id, external).type, "mcpToolCall");
  await dream.start(projectId);
  assert.deepEqual(
    dream.current()!.sources.map((s) => s.id),
    [external.id],
  );
});

test("project dreams skip local, proposed, superseded and retired material and recheck the conversation scope before use", async (t) => {
  const { store, root, input, item, context, remember, dream, start } =
    setup(t);
  remember(input(root, "本对话专用格式"), { scope: "conversation" });
  const proposal = remember(input(root, "未确认的替代方案"), {
    kind: "proposal",
  });
  const proof = item(root, "预览成功", { type: "commandExecution" });
  assert.throws(
    () =>
      remember(proof, {
        kind: "finding",
        basedOn: [{ id: proposal.id, version: 1 }],
      }),
    /未经确认/,
  );
  const first = remember(input(root, "旧版排序"));
  const latest = remember(input(root, "新版排序"), {
    targetId: first.id,
    targetVersion: 1,
    topic: first.topic,
  });
  const withdrawn = remember(input(root, "限时格式"), { topic: "格式" });
  const source = input(root, "撤回限时格式");
  store.putRun({ ...root, turnId: randomUUID() });
  context.propose(root.id, {
    basisProjectRevision: store.projectContext(root.projectId).revision,
    basisRunRevision: 1,
    updates: [],
    decision: null,
    retirements: [
      {
        targetId: withdrawn.id,
        targetVersion: 1,
        reason: source.quote,
        source,
      },
    ],
  });
  context.applyPending(root.id, 1);
  const job = await start();
  assert.deepEqual(job.refs, [{ id: latest.id, version: 2 }]);
  assert.deepEqual(
    new Set(job.sources.map((s) => s.id)),
    new Set([latest.source.id, proof.id]),
  );
  assert.doesNotMatch(
    JSON.stringify(dream.read(job.id, null)),
    /限时格式|未确认的替代方案|本对话专用格式/,
  );
  dream.stage(job.id, job.turnId!, {
    basis: job.basis,
    merges: [],
    forgets: [],
    lessons: [
      {
        targetId: null,
        targetVersion: null,
        topic: "校验预览",
        body: "先核对是否预览成功",
        applicability: "本机预览",
        basedOn: [],
        sources: [proof],
      },
    ],
  });
  store.putConversation({
    ...store.conversation(root.conversationId!),
    executionEpoch: 1,
  });
  assert.throws(() => dream.read(job.id, null), /材料已变化/);
  assert.throws(() => dream.textMaterial(job.id), /材料已变化/);
  assert.throws(() => dream.finish(job.id, job.turnId!), /材料已变化/);
  assert.ok(
    !store
      .projectContext(root.projectId)
      .records.some((r) => r.kind === "experience"),
  );
});

test("only unchanged user inputs from authorized conversations can support personal preferences", async (t) => {
  const { store, root, child, other, personal, input, dream, start } = setup(t);
  personal.change({
    type: "memory.personal.change",
    commandId: randomUUID(),
    expectedRevision: 0,
    change: { action: "configure", mode: "auto" },
  });
  const text = "比较方案先说明维护成本";
  const first = input(root, "请记住" + text),
    synthetic = input(child, text);
  const firstInput = store.input(first.id)!,
    delegated = store.input(synthetic.id)!;
  assert.equal(personal.turn(child, [delegated], delegated), undefined);
  const turn = personal.turn(root, [firstInput, delegated], firstInput)!;
  assert.deepEqual(turn.data.inputIds, [first.id]);
  store.putInput({ ...firstInput, revision: 2 });
  store.putRun({ ...root, revision: 2 });
  assert.throws(
    () =>
      personal.accept(root, turn.grant, {
        action: "remember",
        area: "comparison",
        inputId: first.id,
        text,
      }),
    /当前/,
  );
  const second = input(other, text);
  const job = await start();
  assert.deepEqual(
    new Set(job.personal!.inputIds),
    new Set([first.id, second.id]),
  );
  dream.stage(job.id, job.turnId!, {
    basis: job.basis,
    lessons: [],
    merges: [],
    forgets: [],
    preferences: [
      { area: "comparison", text, inputIds: [first.id, second.id] },
    ],
  });
  store.putConversation({
    ...store.conversation(other.conversationId!),
    archivedAt: new Date().toISOString(),
  });
  dream.finish(job.id, job.turnId!);
  const archived = store.input(second.id)!;
  assert.equal(personal.turn(other, [archived], archived), undefined);
  assert.deepEqual(personal.view().entries, []);
});
