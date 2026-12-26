import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { Run, UserInput } from "../packages/contracts/src/contracts.ts";
import type {
  ContextSource,
  ProjectContextRecord,
} from "../packages/contracts/src/project-context.ts";
import { ContextEngineeringService } from "../packages/engine/src/context-engineering.ts";
import { ProjectContextService } from "../packages/engine/src/project-context.ts";
import { Store } from "../packages/engine/src/store.ts";

const page = { offset: 0, limit: 40 };
function setup(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const projectId = randomUUID(),
    stamp = new Date().toISOString();
  store.putProject({
    id: projectId,
    name: "Field survey",
    path: "/field",
    createdAt: stamp,
  });
  const engine = new ContextEngineeringService(store, { checkpointSources: 1 });
  const project = new ProjectContextService(store);
  function create(extra: Partial<Run> = {}) {
    const value: Run = {
      id: randomUUID(),
      projectId,
      revision: 1,
      goal: "Compare field reports",
      status: "running",
      toolId: "codex",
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
  }
  const lead = create();
  const worker = () =>
    create({
      conversationId: lead.id,
      agent: { id: randomUUID(), rootRunId: lead.id, access: "read" },
      toolId: "claude",
    });
  function input(
    run: Run,
    text: string,
    extra: Partial<UserInput> = {},
  ): ContextSource {
    const value: UserInput = {
      id: randomUUID(),
      runId: run.id,
      text,
      kind: "supplement",
      revision: 1,
      delivery: "delivered",
      createdAt: new Date().toISOString(),
      ...extra,
    };
    store.putInput(value);
    return { runId: run.id, type: "input", id: value.id, quote: text };
  }
  function item(run: Run, text: string, type = "agentMessage"): ContextSource {
    const id = randomUUID();
    store.putItem(
      run.id,
      run.turnId!,
      {
        id,
        type,
        text,
        status: "completed",
        native: { note: "PRIVATE_NATIVE" },
      },
      true,
    );
    return { runId: run.id, type: "item", id, quote: text };
  }
  function publish(run: Run, kind: string, summary: string) {
    const anchor = item(run, summary + " PRIVATE_DRAFT");
    const data = {
      id: run.agent!.id,
      executionRunId: run.id,
      rootRunId: lead.id,
      resultKind: kind,
      status: "completed",
      updatedAt: new Date().toISOString(),
      role: {
        id: randomUUID(),
        name: "Surveyor",
        instructions: "PRIVATE_ROLE",
        toolId: run.toolId,
      },
      replyItemId: anchor.id,
      result: { agentId: run.agent!.id, outcome: "succeeded", summary },
    };
    store.db
      .prepare("INSERT INTO harness_agents VALUES(?,?,?,?,?)")
      .run(data.id, lead.id, run.id, null, JSON.stringify(data));
    return { ...anchor, quote: summary };
  }
  function remember(
    source: ContextSource,
    scope: ProjectContextRecord["scope"] = "project",
  ) {
    const state = store.projectContext(projectId);
    const record: ProjectContextRecord = {
      id: randomUUID(),
      projectId,
      scope,
      conversationId: scope === "project" ? null : lead.id,
      source,
      kind: "decision",
      state: "active",
      topic: "Field protocol",
      body: source.quote,
      supersedes: null,
      version: 1,
      revision: ++state.revision,
      createdAt: stamp,
    };
    state.records.push(record);
    store.putProjectContext(state);
    return () => {
      const current = store.projectContext(projectId);
      current.records.push({
        ...record,
        state: "retired",
        version: 2,
        revision: ++current.revision,
      });
      store.putProjectContext(current);
    };
  }
  function pack(run: Run) {
    const frame = engine.compose(
      run.id,
      run.threadId!,
      { goal: run.goal },
      project.bundle(run.id),
      "",
    );
    return {
      ...frame,
      data: JSON.parse(frame.text.slice(frame.text.indexOf("{"))),
    };
  }
  function read(
    run: Run,
    { runId, id, type }: ContextSource,
    assigned: ContextSource[] = [],
    offset = 0,
    limit = 12000,
  ) {
    return engine.readSource(
      run.id,
      { runId, type, id, offset, limit },
      () => assigned,
    );
  }
  function stage(run: Run, source: ContextSource) {
    const { basis, basisRunRevision, basisProjectRevision } =
      engine.maintenance(run.id);
    return engine.stage(run.id, run.turnId!, {
      basis,
      basisRunRevision,
      basisProjectRevision,
      notes: [
        {
          kind: "progress",
          text: source.quote,
          sources: [source],
        },
      ],
    });
  }
  return {
    store,
    engine,
    create,
    lead,
    worker,
    input,
    item,
    publish,
    remember,
    pack,
    read,
    stage,
  };
}

test("a role handoff carries only accepted public replies through history, paging, compaction and checkpoints", (t) => {
  const f = setup(t),
    author = f.worker(),
    peer = f.worker();
  f.input(f.lead, "Send independent observations.");
  const direct = f.input(author, "PRIVATE_NOTE");
  const privateItem = f.item(author, "PRIVATE_PROGRESS");
  const privateDiscussion = f.publish(peer, "discussion", "PRIVATE_DEBATE");
  const publicReply = f.publish(author, "reply", "南坡 🌱 confirmed");
  const another = f.publish(f.worker(), "reply", "Second public opinion");
  const receiver = f.create({
    conversationId: f.lead.id,
    toolId: "codex",
    threadId: f.lead.threadId,
  });
  f.input(receiver, "Combine the notes", { delivery: "queued" });
  const history = f.engine.history(receiver.id, page);
  assert.equal(history.total, 3);
  assert.equal(
    f.engine.history(receiver.id, { ...page, query: "PRIVATE" }).total,
    0,
  );
  assert.equal(
    f.engine.history(receiver.id, { ...page, query: "南坡" }).total,
    1,
  );
  assert.equal(f.read(receiver, publicReply).text, publicReply.quote);
  assert.equal(f.read(receiver, publicReply).publishedOnly, true);
  assert.equal(f.read(receiver, publicReply).publishedTruncated, true);
  assert.ok(
    history.sources.some(
      (source) => source.id === publicReply.id && source.publishedTruncated,
    ),
  );
  const first = f.read(receiver, publicReply, [], 0, 4);
  assert.equal(first.text, "南坡 ");
  assert.equal(
    first.text + f.read(receiver, publicReply, [], first.nextOffset!).text,
    publicReply.quote,
  );
  for (const hidden of [direct, privateItem, privateDiscussion]) {
    assert.throws(() => f.read(receiver, hidden));
    assert.throws(() => f.stage(receiver, hidden));
  }
  assert.throws(() => f.read(peer, publicReply));
  assert.equal(f.read(author, direct).text, direct.quote);
  assert.equal(f.stage(receiver, publicReply).staged, true);
  f.engine.complete(receiver.id, receiver.turnId!, true);
  const full = f.pack(receiver);
  assert.match(full.text, /南坡/);
  assert.match(full.text, /Second public opinion/);
  assert.match(full.text, /Surveyor/);
  assert.doesNotMatch(full.text, /PRIVATE_/);
  assert.equal(
    full.data.contextContinuity.summary.notes[0].text,
    publicReply.quote,
  );
  assert.equal(
    full.data.conversationHistory.messages.find(
      (m: { id: string }) => m.id === another.id,
    ).toolId,
    "claude",
  );
  f.engine.deliver(full.frameId, receiver.turnId!);
  assert.equal(f.pack(receiver).data.conversationHistory, undefined);
  f.engine.observe(receiver.id, receiver.threadId!, "agent/contextCompacted", {
    id: "shorten",
  });
  assert.match(f.pack(receiver).text, /南坡/);
  f.store.db
    .prepare(
      "UPDATE harness_agents SET data=json_set(data,'$.status','stale') WHERE execution_run_id=?",
    )
    .run(author.id);
  assert.throws(() => f.read(receiver, publicReply));
  assert.doesNotMatch(f.pack(receiver).text, /南坡/);
});

test("delegated grants are exact citations, never adjacent text, other inputs, references or sibling material", (t) => {
  const f = setup(t),
    author = f.worker(),
    peer = f.worker();
  const original = f.input(f.lead, "PUBLIC_ORDER PRIVATE_BUDGET", {
    references: [
      {
        start: 0,
        end: 12,
        source: {
          kind: "message",
          id: "private",
          label: "INTERNAL_REFERENCE",
          excerpt: "PRIVATE_DOCUMENT",
        },
      },
    ],
  });
  const second = f.input(f.lead, "PRIVATE_OTHER");
  const grant = { ...original, quote: "PUBLIC_ORDER" };
  const directed = f.input(author, "PERSONAL_NOTE");
  assert.throws(() => f.read(author, original));
  const excerpt = f.read(author, original, [grant]);
  assert.equal(excerpt.text, grant.quote);
  assert.equal(excerpt.totalLength, grant.quote.length);
  assert.equal(excerpt.excerpt, true);
  assert.doesNotMatch(JSON.stringify(excerpt), /PRIVATE|INTERNAL/);
  assert.equal(f.read(author, original, [grant], grant.quote.length).text, "");
  assert.throws(() => f.read(author, second, [grant]));
  assert.throws(() => f.read(author, original, [{ ...grant, type: "item" }]));
  assert.throws(() => f.read(peer, directed, [grant]));
  assert.throws(() => f.read(f.lead, directed));
  assert.throws(() => f.stage(author, grant));
  assert.match(f.pack(author).text, /PERSONAL_NOTE/);
  assert.doesNotMatch(f.pack(peer).text, /PERSONAL_NOTE/);
  f.remember(grant)();
  assert.throws(() => f.read(author, original, [grant]));
  assert.equal(f.read(f.lead, original).memory.use, "historical-only");
  assert.equal(f.read(f.lead, original).references, undefined);
});

test("other conversations receive only cited project excerpts with a live source and never private context", (t) => {
  const f = setup(t),
    near = f.create();
  const original = f.input(f.lead, "Under canopy. PRIVATE_LOCATION");
  const local = f.input(f.lead, "PRIVATE_CONVERSATION");
  f.remember(local, "conversation");
  assert.throws(() => f.read(near, original));
  assert.throws(() => f.read(near, local));
  const stop = f.remember({ ...original, quote: "Under canopy." });
  f.remember({ ...original, quote: "PRIVATE_LOCATION" })();
  assert.equal(f.read(near, original).text, "Under canopy.");
  assert.equal(f.read(near, original).memory.use, "available");
  assert.equal(f.engine.history(near.id, page).total, 0);
  assert.throws(() => f.stage(near, original));
  stop();
  assert.throws(() => f.read(near, original));
  assert.equal(f.read(f.lead, original).memory.use, "historical-only");
  f.store.putConversation({
    ...f.store.conversation(f.lead.id),
    deletedAt: new Date().toISOString(),
  });
  assert.throws(() => f.read(f.lead, original), /已删除/);
  assert.throws(() => f.engine.history(f.lead.id, page), /已删除/);
});

test("withdrawing the latest goal removes it from replay and stale work cannot read the old project when moved", (t) => {
  const f = setup(t);
  const goal = f.input(f.lead, f.lead.goal, { kind: "goal" });
  const delivered = f.input(f.lead, "Visible exchange.");
  const last = f.input(f.lead, "WITHDRAWN_LAST");
  f.engine.complete(f.lead.id, f.lead.turnId!, true);
  f.remember(goal)();
  f.remember(last)();
  assert.doesNotMatch(
    f.pack(f.lead).text,
    /WITHDRAWN_LAST|Compare field reports/,
  );
  f.input(f.lead, "PENDING_ADJUSTMENT", {
    delivery: "queued",
    runningMessageState: "adjustment-unconfirmed",
  });
  f.input(f.lead, "CURRENT_ADJUSTMENT", {
    delivery: "queued",
    runningMessageState: "adjustment-waiting",
  });
  const prepared = f.pack(f.lead);
  assert.doesNotMatch(prepared.text, /PENDING_ADJUSTMENT/);
  assert.match(prepared.text, /CURRENT_ADJUSTMENT/);
  const projectId = randomUUID();
  f.store.putProject({
    id: projectId,
    name: "New project",
    path: "/valley",
    createdAt: new Date().toISOString(),
  });
  f.store.moveConversation({
    ...f.store.conversation(f.lead.id),
    projectId,
    scopeId: projectId,
    executionEpoch: 1,
  });
  const receiver = f.create({
    projectId,
    conversationId: f.lead.id,
    executionEpoch: 1,
    goal: "Review earlier work",
  });
  assert.throws(() => f.read(receiver, delivered), /不属于当前项目/);
  assert.throws(() => f.engine.history(f.lead.id, page), /作用域/);
  const handoff = f.pack(receiver);
  assert.doesNotMatch(
    handoff.text,
    /WITHDRAWN_LAST|Compare field reports|PENDING_ADJUSTMENT/,
  );
  assert.equal(
    handoff.data.conversationHistory.messages.find(
      (m: { id: string }) => m.id === delivered.id,
    ).historicalScope,
    true,
  );
});

test("direct identity lookup and checkpoint staging cannot bypass the history filters", (t) => {
  const f = setup(t);
  const discussion = f.create({
    conversationId: f.lead.id,
    localDiscussion: {
      scope: { kind: "conversation", id: f.lead.id },
      openList: true,
    },
  });
  const privateNote = f.input(discussion, "PRIVATE_LOCAL");
  const queued = f.input(f.lead, "NOT_RECEIVED", { delivery: "queued" });
  const hidden = f.item(f.lead, "HIDDEN", "reasoning");
  const draft = f.item(f.lead, "PRIVATE_NOTE", "discussionReply");
  const toolId = randomUUID();
  f.store.putItem(
    f.lead.id,
    f.lead.turnId!,
    {
      id: toolId,
      type: "dynamicToolCall",
      tool: "selfme_agent_message",
      status: "completed",
      text: "PRIVATE_TOOL",
    },
    true,
  );
  const tool: ContextSource = {
    type: "item",
    runId: f.lead.id,
    id: toolId,
    quote: "PRIVATE_TOOL",
  };
  for (const source of [privateNote, queued, hidden, draft, tool]) {
    assert.throws(() => f.read(f.lead, source));
    assert.throws(() => f.stage(f.lead, source));
  }
  const own = f.item(f.lead, "Confirmed");
  assert.equal(f.engine.history(f.lead.id, page).total, 1);
  assert.equal(f.read(f.lead, own).text, "Confirmed");
  assert.equal(f.stage(f.lead, own).staged, true);
});

test("a directed input cannot bypass mailbox delivery, cancellation or revocation on resume", (t) => {
  const f = setup(t),
    recipient = f.worker(),
    sibling = f.worker();
  const note = f.input(recipient, "HELD_IN_MAILBOX", { delivery: "queued" });
  f.input(recipient, "Ordinary queued input", { delivery: "queued" });
  const id = note.id + ":" + recipient.agent!.id;
  const mail = (state: string, text = note.quote, to = recipient.agent!.id) => {
    f.store.db
      .prepare(
        `INSERT INTO agent_messages VALUES(?,?,?)
      ON CONFLICT(id) DO UPDATE SET data=excluded.data`,
      )
      .run(
        id,
        f.lead.id,
        JSON.stringify({
          id,
          from: "user",
          key: note.id,
          to,
          sourceRunId: recipient.id,
          text,
          state,
        }),
      );
  };
  mail("queued");
  const absent = () => {
    assert.doesNotMatch(f.pack(recipient).text, /HELD_IN_MAILBOX/);
    assert.doesNotMatch(f.pack(sibling).text, /HELD_IN_MAILBOX/);
    assert.throws(() => f.read(recipient, note));
    assert.throws(() => f.stage(recipient, note));
    assert.equal(f.engine.history(recipient.id, page).total, 0);
  };
  absent();
  assert.match(f.pack(recipient).text, /Ordinary queued input/);
  f.store.putInput({ ...f.store.input(note.id)!, delivery: "delivered" });
  absent();
  mail("delivered");
  assert.equal(f.read(recipient, note).text, note.quote);
  assert.equal(f.engine.history(recipient.id, page).total, 1);
  assert.equal(f.stage(recipient, note).staged, true);
  f.engine.complete(recipient.id, recipient.turnId!, true);
  mail("acknowledged");
  assert.match(f.pack(recipient).text, /HELD_IN_MAILBOX/);
  mail("cancelled");
  absent();
  mail("delivered", "Changed");
  absent();
  mail("delivered", note.quote, sibling.agent!.id);
  absent();
  mail("delivered");
  f.remember(note)();
  assert.doesNotMatch(f.pack(recipient).text, /HELD_IN_MAILBOX/);
  assert.equal(f.read(recipient, note).memory.use, "historical-only");
});

test("legacy worker-only topics and reasons stay out of change notices and shared history", (t) => {
  const f = setup(t),
    privateTask = f.worker(),
    publicTask = f.create();
  const source = f.input(privateTask, "STAFF_NOTE");
  const stop = f.remember(source);
  const exposeLegacyRecord = () => {
    const state = f.store.projectContext(f.lead.projectId);
    const record = state.records.at(-1)!;
    record.topic = "PRIVATE_TOPIC";
    if (record.state === "retired")
      record.retirement = { reason: "PRIVATE_REASON", cause: "user" };
    f.store.putProjectContext(state);
    const query = { ids: null, offset: 0, limit: 40, history: true };
    assert.doesNotMatch(
      JSON.stringify(
        new ProjectContextService(f.store).read(publicTask.id, query),
      ),
      /PRIVATE_|STAFF_NOTE/,
    );
    assert.doesNotMatch(f.pack(publicTask).text, /PRIVATE_|STAFF_NOTE/);
  };
  exposeLegacyRecord();
  stop();
  exposeLegacyRecord();
});
