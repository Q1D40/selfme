import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../packages/engine/src/store.ts";
import { ProjectContextService } from "../packages/engine/src/project-context.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import {
  rendererCommandSchema,
  type Run,
  type UserInput,
} from "../packages/contracts/src/contracts.ts";
import {
  contextProposeSchema,
  contextReadSchema,
  type ContextChange,
  type ContextProposal,
  type ContextUpdate,
} from "../packages/contracts/src/project-context.ts";

const stamp = "2026-11-01T00:00:00.000Z";
function run(projectId: string, conversationId?: string): Run {
  return {
    id: randomUUID(),
    projectId,
    conversationId,
    goal: "讨论笔记应用",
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
  };
}
function setup() {
  const store = new Store(":memory:"),
    projectId = randomUUID();
  store.putProject({
    id: projectId,
    name: "Pocket Notes",
    path: "/notes",
    createdAt: stamp,
  });
  const a = run(projectId),
    b = run(projectId);
  store.putRun(a);
  store.putRun(b);
  const service = new ProjectContextService(store);
  return { store, service, projectId, a: store.run(a.id), b: store.run(b.id) };
}
function input(
  store: Store,
  value: Run,
  text: string,
  delivery: UserInput["delivery"] = "delivered",
): UserInput {
  const record: UserInput = {
    id: randomUUID(),
    runId: value.id,
    text,
    kind: "supplement",
    revision: value.revision,
    delivery,
    createdAt: stamp,
  };
  store.putInput(record);
  return record;
}
function update(
  origin: UserInput,
  body = origin.text,
  change: Partial<ContextUpdate> = {},
): ContextUpdate {
  return {
    targetId: null,
    targetVersion: null,
    kind: "decision",
    scope: "project",
    topic: "首版范围",
    body,
    source: {
      runId: origin.runId,
      type: "input",
      id: origin.id,
      quote: origin.text,
    },
    ...change,
  };
}
function payload(
  store: Store,
  value: Run,
  updates: ContextUpdate[],
  decision: ContextProposal["decision"] = null,
): ContextProposal {
  return {
    basisProjectRevision: store.projectContext(value.projectId).revision,
    basisRunRevision: store.run(value.id).revision,
    updates,
    decision,
  };
}
function complete(store: Store, service: ProjectContextService, value: Run) {
  return service.applyPending(value.id, store.run(value.id).revision);
}
function choice(): ContextProposal["decision"] {
  const change: ContextChange = {
    targetId: null,
    targetVersion: null,
    kind: "decision",
    scope: "project",
    topic: "更新方式",
    body: "只读取公开发行信息检查版本，笔记内容不上传。",
  };
  return {
    title: "Pocket Notes 是否可以联网检查新版本？",
    options: [
      {
        id: "allow",
        label: "允许检查版本",
        description: "只访问公开发行信息，不上传笔记。",
        updates: [change],
      },
      {
        id: "explore",
        label: "只讨论",
        description: "暂不改变项目约定。",
        updates: [],
      },
    ],
  };
}

test("schema4迁移为每个旧Run建立稳定Conversation，保留原生线程并允许多Run承接同一容器", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "selfme-context-migrate-")),
    filename = path.join(dir, "state.sqlite"),
    projectId = randomUUID(),
    original = run(projectId);
  delete original.conversationId;
  const old = new DatabaseSync(filename);
  old.exec(
    "CREATE TABLE projects(id TEXT PRIMARY KEY,path TEXT NOT NULL UNIQUE,data TEXT NOT NULL);CREATE TABLE runs(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,data TEXT NOT NULL,updated_at TEXT NOT NULL);PRAGMA user_version=1;",
  );
  old.prepare("INSERT INTO projects VALUES(?,?,?)").run(
    projectId,
    "/notes",
    JSON.stringify({
      id: projectId,
      name: "Pocket Notes",
      path: "/notes",
      createdAt: stamp,
    }),
  );
  old
    .prepare("INSERT INTO runs VALUES(?,?,?,?)")
    .run(original.id, projectId, JSON.stringify(original), stamp);
  old.close();
  let store = new Store(filename);
  try {
    assert.equal(
      (
        store.db.prepare("PRAGMA user_version").get() as {
          user_version: number;
        }
      ).user_version,
      12,
    );
    assert.equal(store.run(original.id).conversationId, original.id);
    assert.equal(store.conversation(original.id).threadId, original.threadId);
    assert.equal(store.conversations().length, 1);
    const next = run(projectId, original.id);
    next.threadId = original.threadId;
    store.putRun(next);
    assert.deepEqual(
      store.runsByConversation(original.id).map((r) => r.id),
      [original.id, next.id],
    );
    store.close();
    store = new Store(filename);
    assert.equal(store.conversations().length, 1);
    assert.equal(store.run(next.id).conversationId, original.id);
    assert.equal(store.conversation(original.id).threadId, original.threadId);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("提案只是暂存，完成后才登记带来源的版本；同一调用和精确相同记录不重复应用", () => {
  const { store, service, a } = setup();
  try {
    const origin = input(store, a, "首版笔记离线，内容留在本机。"),
      proposed = payload(store, a, [update(origin)]),
      first = service.propose(a.id, proposed);
    assert.equal(store.projectContext(a.projectId).revision, 0);
    assert.equal(service.propose(a.id, proposed).duplicate, true);
    assert.equal(service.read(a.id).records.length, 0);
    const result = complete(store, service, a);
    assert.equal(result.applied, true);
    assert.equal(result.revision, 1);
    assert.equal(result.records[0].state, "active");
    assert.deepEqual(result.records[0].source, update(origin).source);
    assert.equal(complete(store, service, a).applied, false);
    assert.equal(service.propose(a.id, proposed).id, first.id);
    const current = store.run(a.id);
    current.turnId = randomUUID();
    store.putRun(current);
    service.propose(a.id, payload(store, a, [update(origin)]));
    const duplicate = complete(store, service, a);
    assert.equal(duplicate.records.length, 0);
    assert.equal(duplicate.revision, 1);
    assert.equal(store.projectContext(a.projectId).records.length, 1);
  } finally {
    store.close();
  }
});

test("同turn多个提案累积不同记录，重试去重，同target或decision冲突拒绝且保留已暂存内容", () => {
  const { store, service, a } = setup();
  try {
    const one = input(store, a, "笔记保持离线。"),
      two = input(store, a, "导出保留Markdown。"),
      first = payload(store, a, [update(one)]),
      second = payload(store, a, [update(two, two.text, { topic: "导出" })]);
    service.propose(a.id, first);
    assert.equal(service.propose(a.id, second).updateCount, 2);
    assert.equal(service.propose(a.id, first).updateCount, 2);
    assert.equal(complete(store, service, a).records.length, 2);
    const target = service.read(a.id).records[0],
      active = store.run(a.id);
    active.turnId = randomUUID();
    store.putRun(active);
    const changed = update(one, "首版不包含云同步。", {
      targetId: target.id,
      targetVersion: target.version,
    });
    service.propose(a.id, payload(store, a, [changed], choice()));
    const before = store.pendingContext(a.id);
    assert.throws(
      () =>
        service.propose(
          a.id,
          payload(store, a, [{ ...changed, body: "首版包含云同步。" }]),
        ),
      /不同更新/,
    );
    assert.deepEqual(store.pendingContext(a.id), before);
    const another = choice()!;
    another.title = "另一个问题";
    assert.throws(
      () => service.propose(a.id, payload(store, a, [], another)),
      /不同待决定问题/,
    );
    assert.deepEqual(store.pendingContext(a.id), before);
  } finally {
    store.close();
  }
});

test("同项目并发按项目revision拒绝过期提交，旧记录版本和来源保留", () => {
  const { store, service, a, b } = setup();
  try {
    const origin = input(store, a, "笔记留本机。"),
      other = input(store, b, "不上传笔记内容。");
    service.propose(a.id, payload(store, a, [update(origin)]));
    service.propose(b.id, payload(store, b, [update(other)]));
    complete(store, service, a);
    const stale = complete(store, service, b);
    assert.equal(stale.applied, false);
    assert.ok(stale.rejected);
    assert.equal(store.pendingContext(b.id), null);
    assert.equal(service.read(a.id).records.length, 1);
    const previous = service.read(a.id).records[0],
      next = input(store, a, "允许只检查公开版本信息。");
    const active = store.run(a.id);
    active.turnId = randomUUID();
    store.putRun(active);
    service.propose(
      a.id,
      payload(store, a, [
        update(next, next.text, {
          targetId: previous.id,
          targetVersion: previous.version,
        }),
      ]),
    );
    const revised = complete(store, service, a).records[0];
    assert.equal(revised.id, previous.id);
    assert.equal(revised.version, 2);
    assert.deepEqual(revised.supersedes, { id: previous.id, version: 1 });
    assert.deepEqual(store.projectContext(a.projectId).records[0], previous);
    assert.throws(
      () =>
        service.propose(b.id, {
          ...payload(store, b, [update(other)]),
          basisProjectRevision: 0,
        }),
      /项目记录已更新/,
    );
  } finally {
    store.close();
  }
});

test("输入修订、暂停、失败和显式丢弃会使提案失效，下一轮没有新提案不能应用旧内容", () => {
  for (const status of ["paused", "failed", "recoverable"] as const) {
    const { store, service, a } = setup();
    try {
      const origin = input(store, a, "不联网。");
      service.propose(a.id, payload(store, a, [update(origin)]));
      const current = store.run(a.id);
      current.status = status;
      store.putRun(current);
      assert.equal(complete(store, service, a).discarded, true);
      assert.equal(store.pendingContext(a.id), null);
      current.status = "running";
      current.turnId = randomUUID();
      store.putRun(current);
      assert.equal(complete(store, service, a).applied, false);
      service.propose(a.id, payload(store, a, [update(origin)]));
      service.discardPending(a.id);
      assert.equal(complete(store, service, a).applied, false);
    } finally {
      store.close();
    }
  }
  const { store, service, a } = setup();
  try {
    const origin = input(store, a, "暂不改变范围。");
    service.propose(a.id, payload(store, a, [update(origin)]));
    const current = store.run(a.id);
    current.revision++;
    store.putRun(current);
    assert.equal(complete(store, service, a).discarded, true);
    assert.equal(service.read(a.id).revision, 0);
    current.status = "completed";
    store.putRun(current);
    assert.throws(
      () => service.propose(a.id, payload(store, a, [update(origin)])),
      /没有正在接收提案/,
    );
  } finally {
    store.close();
  }
});

test("精确摘录只证明出处：未送达、其他run、伪quote、助手决定和非工具finding均拒绝", () => {
  const { store, service, a, b } = setup();
  try {
    const queued = input(store, a, "只是草稿方向。", "queued"),
      delivered = input(store, a, "也许联网，我还没决定。"),
      foreign = input(store, b, "另一个对话的内容。");
    for (const candidate of [
      update(queued),
      update(foreign),
      update(delivered, "错误摘录", {
        source: { ...update(delivered).source, quote: "不存在的原文" },
      }),
      update(delivered, "声称已核对", { kind: "finding" }),
    ])
      assert.throws(() =>
        service.propose(a.id, payload(store, a, [candidate])),
      );
    store.putItem(
      a.id,
      a.turnId!,
      { id: "assistant", type: "agentMessage", text: "我认为用户同意联网。" },
      true,
    );
    const assistant = {
      runId: a.id,
      type: "item" as const,
      id: "assistant",
      quote: "我认为用户同意联网。",
    };
    assert.throws(
      () =>
        service.propose(
          a.id,
          payload(store, a, [
            update(delivered, "同意联网", { source: assistant }),
          ]),
        ),
      /必须引用用户/,
    );
    assert.throws(
      () =>
        service.propose(
          a.id,
          payload(store, a, [
            update(delivered, "已核对", { kind: "finding", source: assistant }),
          ]),
        ),
      /不是工具核对/,
    );
    service.propose(
      a.id,
      payload(store, a, [
        update(delivered, delivered.text, { kind: "proposal" }),
      ]),
    );
    assert.equal(complete(store, service, a).records[0].state, "tentative");
    store.putItem(
      a.id,
      a.turnId!,
      {
        id: "check",
        type: "commandExecution",
        aggregatedOutput: "network disabled: test passed",
        command: "test-network",
      },
      true,
    );
    service.propose(
      a.id,
      payload(store, a, [
        {
          ...update(delivered),
          kind: "finding",
          topic: "网络核对",
          body: "本次检查输出表明测试通过。",
          source: {
            runId: a.id,
            type: "item",
            id: "check",
            quote: "network disabled: test passed",
          },
        },
      ]),
    );
    assert.equal(complete(store, service, a).records[0].kind, "finding");
  } finally {
    store.close();
  }
});

test("conversation作用域只归当前对话，不能被其他对话读取或改写，原生thread不随背景迁移", () => {
  const { store, service, a, b } = setup();
  try {
    const origin = input(store, a, "这段只比较图标风格。");
    service.propose(
      a.id,
      payload(store, a, [
        update(origin, origin.text, {
          scope: "conversation",
          kind: "proposal",
        }),
      ]),
    );
    const local = complete(store, service, a).records[0];
    assert.equal(local.conversationId, a.conversationId);
    assert.equal(service.read(b.id).records.length, 0);
    assert.throws(
      () => service.read(b.id, { ids: [local.id], offset: 0, limit: 10 }),
      /不适用于/,
    );
    const other = input(store, b, "不要改另一个对话。");
    assert.throws(
      () =>
        service.propose(
          b.id,
          payload(store, b, [
            update(other, other.text, {
              targetId: local.id,
              targetVersion: local.version,
              scope: "conversation",
            }),
          ]),
        ),
      /局部记录/,
    );
    assert.equal(service.bundle(b.id).snapshots.length, 0);
    assert.notEqual(
      store.conversation(a.conversationId!).threadId,
      store.conversation(b.conversationId!).threadId,
    );
  } finally {
    store.close();
  }
});

test("decision只在显式选择后形成项目变更，暂缓保留，生成用户输入且嵌套事务可原子回滚", () => {
  const { store, service, a } = setup();
  try {
    store.putItem(
      a.id,
      "old-turn",
      { id: "old-answer", type: "agentMessage", text: "旧回答" },
      true,
    );
    service.propose(a.id, payload(store, a, [], choice()));
    store.putItem(
      a.id,
      a.turnId!,
      { id: "new-answer", type: "agentMessage", text: "需要明确联网边界。" },
      true,
    );
    const applied = complete(store, service, a);
    assert.equal(applied.revision, 0);
    assert.equal(applied.records.length, 0);
    const decision = applied.decision!;
    assert.equal(decision.messageId, "new-answer");
    const waiting = store.run(a.id);
    waiting.status = "awaiting_input";
    waiting.turnId = null;
    store.putRun(waiting);
    service.defer(a.id, decision.id, 0);
    assert.equal(service.read(a.id).revision, 0);
    assert.equal(service.read(a.id).decisions[0].status, "deferred");
    const inputId = randomUUID();
    assert.throws(
      () =>
        store.transaction(() => {
          service.resolve(a.id, decision.id, 0, "allow", inputId);
          throw new Error("receipt write failed");
        }),
      /receipt/,
    );
    assert.equal(store.input(inputId), null);
    assert.equal(store.run(a.id).revision, 1);
    assert.equal(service.read(a.id).decisions[0].status, "deferred");
    const result = service.resolve(a.id, decision.id, 0, "allow", inputId);
    assert.equal(result.applied, true);
    assert.equal(result.records[0].source.id, inputId);
    assert.equal(store.input(inputId)?.kind, "answer");
    assert.equal(store.input(inputId)?.delivery, "queued");
    assert.equal(store.run(a.id).revision, 2);
    assert.equal(
      service.resolve(a.id, decision.id, 0, "allow", randomUUID()).applied,
      false,
    );
    assert.throws(
      () => service.resolve(a.id, decision.id, 0, "explore", randomUUID()),
      /不能用另一选项/,
    );
  } finally {
    store.close();
  }
});

test("只讨论分支记录选择但不制造项目事实；缺少本turn最终消息时不挂到旧回复", () => {
  const { store, service, a } = setup();
  try {
    store.putItem(
      a.id,
      "older",
      { id: "older-answer", type: "agentMessage", text: "旧消息" },
      true,
    );
    service.propose(a.id, payload(store, a, [], choice()));
    const decision = complete(store, service, a).decision!;
    assert.equal(decision.messageId, null);
    const waiting = store.run(a.id);
    waiting.turnId = null;
    waiting.status = "awaiting_input";
    store.putRun(waiting);
    const result = service.resolve(
      a.id,
      decision.id,
      0,
      "explore",
      randomUUID(),
    );
    assert.equal(result.revision, 0);
    assert.equal(result.records.length, 0);
    assert.equal(result.decision?.status, "resolved");
    assert.equal(store.inputs(a.id).length, 1);
    assert.equal(service.read(a.id).records.length, 0);
  } finally {
    store.close();
  }
});

test("项目或输入已变时旧选择不能应用，原生permission的回答不是项目确认输入", () => {
  const { store, service, a, b } = setup();
  try {
    service.propose(a.id, payload(store, a, [], choice()));
    const decision = complete(store, service, a).decision!;
    const waiting = store.run(a.id);
    waiting.turnId = null;
    waiting.status = "awaiting_input";
    store.putRun(waiting);
    const origin = input(store, b, "版本检查也不联网。");
    service.propose(b.id, payload(store, b, [update(origin)]));
    complete(store, service, b);
    assert.equal(service.read(a.id).decisions[0].status, "stale");
    assert.throws(
      () => service.resolve(a.id, decision.id, 0, "allow", randomUUID()),
      /版本或输入已变化/,
    );
    assert.equal(store.inputs(a.id).length, 0);
    assert.throws(
      () =>
        service.propose(
          b.id,
          payload(store, b, [
            update(origin, "伪造原生权限回答", {
              source: {
                runId: b.id,
                type: "input",
                id: randomUUID(),
                quote: "acceptForSession",
              },
            }),
          ]),
        ),
      /来源输入不存在/,
    );
  } finally {
    store.close();
  }
});

test("交付记录区分queued与uncertain，收到真实turn回执才delivered；重放同回执幂等", () => {
  const { store, service, a, b } = setup();
  try {
    input(store, b, "内容留本机的保存方式怎么做？");
    service.deliver(service.bundle(b.id).bundleId, randomUUID());
    const origin = input(store, a, "内容留本机。");
    service.propose(
      a.id,
      payload(store, a, [
        update(origin),
        update(origin, "葡萄牙语欢迎页使用插画。", {
          kind: "proposal",
          topic: "欢迎页插画",
        }),
      ]),
    );
    complete(store, service, a);
    const bundle = service.bundle(b.id);
    assert.equal(bundle.state, "queued");
    assert.equal(
      service.views().find((v) => v.conversationId === b.conversationId)!
        .changes.length,
      1,
    );
    service.uncertain(bundle.bundleId);
    assert.equal(store.contextBundle(bundle.bundleId).state, "uncertain");
    assert.equal(
      service.views().find((v) => v.conversationId === b.conversationId)!
        .changes.length,
      1,
    );
    const turn = randomUUID();
    service.deliver(bundle.bundleId, turn);
    const sequence = store.sequence();
    service.deliver(bundle.bundleId, turn);
    service.uncertain(bundle.bundleId);
    assert.equal(store.sequence(), sequence);
    assert.equal(
      service.views().find((v) => v.conversationId === b.conversationId)!
        .changes.length,
      0,
    );
    assert.throws(
      () => service.deliver(bundle.bundleId, randomUUID()),
      /另一个执行回合/,
    );
    for (let i = 0; i < 14; i++) service.bundle(b.id);
    assert.equal(
      service.views().find((v) => v.conversationId === b.conversationId)!
        .bundles.length,
      16,
    );
  } finally {
    store.close();
  }
});

test("上下文预算不静默省略有效决定，其他记录分页可取且省略项不冒称已交付", () => {
  const { store, service, a, b } = setup();
  try {
    const origin = input(store, a, "内容留本机。");
    const updates = [
      update(origin),
      ...Array.from({ length: 8 }, (_, i) =>
        update(origin, `第${i}个候选设计。`, {
          kind: "proposal",
          topic: `设计-${i}`,
        }),
      ),
    ];
    service.propose(a.id, payload(store, a, updates));
    complete(store, service, a);
    assert.throws(
      () => service.bundle(b.id, { maxCharacters: 1 }),
      /不能静默省略/,
    );
    const bundle = service.bundle(b.id, {
      maxRecords: 1,
      maxCharacters: 24000,
    });
    assert.equal(bundle.refs.length, 1);
    assert.equal(bundle.snapshots[0].kind, "decision");
    assert.equal(bundle.omittedCount, 8);
    assert.equal(bundle.truncated, true);
    assert.ok(bundle.notice);
    service.deliver(bundle.bundleId, randomUUID());
    assert.equal(
      service.views().find((v) => v.conversationId === b.conversationId)!
        .changes.length,
      0,
    );
    const page = service.read(b.id, { ids: null, offset: 0, limit: 5 });
    assert.equal(page.count, 9);
    assert.equal(page.hasMore, true);
    assert.equal(
      service.read(b.id, { ids: null, offset: 5, limit: 5 }).records.length,
      4,
    );
    bundle.snapshots[0].body = "外部副本修改";
    assert.notEqual(service.read(b.id).records[0].body, "外部副本修改");
  } finally {
    store.close();
  }
});

test("删除对话后仅保存已确认的项目约定，旧来源只保留已存摘录，撤销可接回原文", async () => {
  const { store, service, a, b } = setup();
  let runtime: Runtime | undefined;
  try {
    const origin = input(store, a, "请在本机保存学习记录。");
    store.putItem(
      a.id,
      a.turnId!,
      {
        id: "check-import",
        type: "commandExecution",
        status: "completed",
        text: "CSV 导入测试通过。",
      },
      true,
    );
    service.propose(
      a.id,
      payload(store, a, [
        update(origin),
        update(origin, "CSV 导入测试通过。", {
          topic: "CSV 导入",
          kind: "finding",
          source: {
            runId: a.id,
            type: "item",
            id: "check-import",
            quote: "CSV 导入测试通过。",
          },
        }),
      ]),
    );
    const {
      records: [agreement, finding],
    } = complete(store, service, a);
    const delivered = service.bundle(b.id);
    service.deliver(delivered.bundleId, b.turnId!);
    store.putRun({ ...store.run(a.id), status: "completed", turnId: null });
    runtime = new Runtime(store);
    const app = runtime;
    const archive = await app.command({
      type: "conversation.archive",
      conversationId: a.conversationId!,
      archived: true,
      commandId: randomUUID(),
    });
    assert.equal(
      archive.snapshot.conversations.find((c) => c.id === a.conversationId)
        ?.archivedAt != null,
      true,
    );
    assert.equal(
      (await app.command({ type: "run.items", runId: a.id })).items?.[0].id,
      "check-import",
    );
    const removed = await app.command({
      type: "conversation.delete",
      conversationId: a.conversationId!,
      commandId: randomUUID(),
    });
    const view = removed.snapshot.projectContexts.find(
      (c) => c.conversationId === b.conversationId,
    )!;
    assert.deepEqual(
      view.records.map((r) => r.id),
      [agreement.id],
    );
    assert.deepEqual(view.deletedSourceRunIds, [a.id]);
    assert.equal(view.records[0].source.quote, origin.text);
    assert.equal(
      view.changes.find((r) => r.id === finding.id)?.memoryStatus,
      "outdated",
    );
    const delta = service.bundle(b.id, { knownRefs: delivered.refs });
    assert.deepEqual(delta.retainedRefs, [{ id: agreement.id, version: 1 }]);
    assert.deepEqual(delta.invalidatedRefs, [{ id: finding.id, version: 1 }]);
    await assert.rejects(
      app.command({ type: "run.items", runId: a.id }),
      /来源对话已删除/,
    );
    await assert.rejects(
      app.command({ type: "item.read", runId: a.id, itemId: "check-import" }),
      /来源对话已删除/,
    );
    const restored = await app.command({
      type: "conversation.restore",
      conversationId: a.conversationId!,
      commandId: randomUUID(),
    });
    const restoredView = restored.snapshot.projectContexts.find(
      (c) => c.conversationId === b.conversationId,
    )!;
    assert.ok(restoredView.revision > view.revision);
    assert.equal(restoredView.deletedSourceRunIds, undefined);
    assert.equal(restoredView.records.length, 2);
    assert.equal(
      (
        await app.command({
          type: "item.read",
          runId: a.id,
          itemId: "check-import",
        })
      ).item?.text,
      "CSV 导入测试通过。",
    );
  } finally {
    if (runtime) await runtime.close();
    else store.close();
  }
});

test("严格工具和renderer命令schema保留版本边界，不接受隐式授权字段或无依据finding选项", () => {
  const projectId = randomUUID(),
    runId = randomUUID(),
    commandId = randomUUID(),
    decisionId = randomUUID();
  assert.equal(
    rendererCommandSchema.safeParse({
      type: "conversation.start",
      projectId,
      text: "讨论",
      commandId,
    }).success,
    true,
  );
  assert.equal(
    rendererCommandSchema.safeParse({
      type: "context.resolve",
      runId,
      decisionId,
      expectedRevision: 0,
      optionId: "allow",
      commandId,
    }).success,
    true,
  );
  assert.equal(
    rendererCommandSchema.safeParse({
      type: "context.resolve",
      runId,
      decisionId,
      expectedRevision: 0,
      optionId: "allow",
      commandId,
      nativeApproval: "accept",
    }).success,
    false,
  );
  assert.equal(
    contextReadSchema.safeParse({ ids: null, offset: 0, limit: 101 }).success,
    false,
  );
  const decision = choice()!;
  decision.options[0].updates[0].kind = "finding";
  assert.equal(
    contextProposeSchema.safeParse({
      basisProjectRevision: 0,
      basisRunRevision: 1,
      updates: [],
      decision,
    }).success,
    false,
  );
});
