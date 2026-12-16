import { actionEvidence } from "../packages/engine/src/action-loop.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Store } from "../packages/engine/src/store.ts";
import { ProjectContextService } from "../packages/engine/src/project-context.ts";
import { ContextEngineeringService } from "../packages/engine/src/context-engineering.ts";
import {
  memorySource,
  memorySourcePolicy,
} from "../packages/engine/src/project-memory.ts";
import type { Run } from "../packages/contracts/src/contracts.ts";
import type {
  ContextProposal,
  ContextSource,
  ContextUpdate,
  ProjectContextRecord,
} from "../packages/contracts/src/project-context.ts";

const stamp = "2026-11-14T00:00:00.000Z";
function setup(file = ":memory:") {
  const store = new Store(file),
    projectId = randomUUID();
  store.putProject({
    id: projectId,
    name: "Notes",
    path: "/notes",
    createdAt: stamp,
  });
  const a = makeRun(store, projectId),
    b = makeRun(store, projectId);
  return { store, service: new ProjectContextService(store), projectId, a, b };
}
function makeRun(store: Store, projectId: string): Run {
  const r: Run = {
    id: randomUUID(),
    projectId,
    goal: "讨论保存方式",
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
    toolId: "codex",
  };
  store.putRun(r);
  return store.run(r.id);
}
function input(store: Store, r: Run, text: string): ContextSource {
  const id = randomUUID();
  store.putInput({
    id,
    runId: r.id,
    text,
    kind: "supplement",
    delivery: "delivered",
    revision: store.run(r.id).revision,
    createdAt: stamp,
  });
  return { runId: r.id, id, type: "input", quote: text };
}
function evidence(
  store: Store,
  r: Run,
  text = "实际核对 CSV 导入成功。",
  type = "commandExecution",
  status = "completed",
): ContextSource {
  const id = randomUUID();
  store.putItem(r.id, r.turnId!, { id, type, text, status }, true);
  return { runId: r.id, id, type: "item", quote: text };
}
function update(
  source: ContextSource,
  rest: Partial<ContextUpdate> = {},
): ContextUpdate {
  return {
    targetId: null,
    targetVersion: null,
    kind: "decision",
    scope: "project",
    topic: "导入格式",
    body: source.quote,
    source,
    ...rest,
  };
}
function commit(
  store: Store,
  service: ProjectContextService,
  r: Run,
  changes: ContextUpdate[],
  rest: Partial<ContextProposal> = {},
) {
  const active = store.run(r.id);
  active.turnId = randomUUID();
  store.putRun(active);
  service.propose(r.id, {
    basisProjectRevision: store.projectContext(r.projectId).revision,
    basisRunRevision: active.revision,
    updates: changes,
    decision: null,
    ...rest,
  });
  return service.applyPending(r.id, active.revision);
}
function stop(
  store: Store,
  service: ProjectContextService,
  r: Run,
  record: ProjectContextRecord,
  reason = "这条不再适用。",
) {
  return commit(store, service, r, [], {
    retirements: [
      {
        targetId: record.id,
        targetVersion: record.version,
        reason,
        source: input(store, r, reason),
      },
    ],
  });
}

test("project memory survives a core restart, a different CLI and a new conversation without leaking into other projects", async () => {
  const dir = await mkdtemp(
      path.join(os.tmpdir(), "selfme-memory-persistence-"),
    ),
    filename = path.join(dir, "state.sqlite");
  let { store, service, projectId, a, b } = setup(filename);
  try {
    commit(store, service, a, [update(input(store, a, "保留 CSV 导入。"))]);
    commit(store, service, a, [
      update(input(store, a, "本次只讨论批量导入。"), {
        kind: "proposal",
        scope: "conversation",
        topic: "局部探索",
      }),
    ]);
    store.close();
    store = new Store(filename);
    service = new ProjectContextService(store);
    const switched = store.run(b.id);
    switched.toolId = "claude";
    switched.threadId = "claude:new-native-session";
    store.putRun(switched);
    const records = service.bundle(b.id).snapshots;
    assert.equal(records.length, 1);
    assert.equal(records[0].body, "保留 CSV 导入。");
    const p2 = randomUUID();
    store.putProject({
      id: p2,
      name: "Other",
      path: "/other",
      createdAt: stamp,
    });
    assert.equal(service.read(makeRun(store, p2).id).records.length, 0);
    assert.equal(store.conversation(a.conversationId!).projectId, projectId);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("experience keeps its conditions and evidence and cannot masquerade as a confirmed decision or verified universal fact", () => {
  const { store, service, a } = setup();
  try {
    const source = evidence(store, a),
      lesson = update(source, {
        kind: "experience",
        topic: "导入经验",
        body: "小文件可先使用同步解析。",
      });
    assert.throws(() => commit(store, service, a, [lesson]), /适用条件/);
    const result = commit(store, service, a, [
      { ...lesson, applicability: "仅限本机、少量 CSV 行；大文件需重新评估。" },
    ]);
    assert.equal(result.records[0].kind, "experience");
    assert.ok(service.read(a.id).records[0].applicability?.includes("大文件"));
    assert.throws(
      () => commit(store, service, a, [{ ...lesson, kind: "decision" }]),
      /用户原始输入/,
    );
    const narration = evidence(store, a, "我认为已经成功。", "agentMessage");
    assert.throws(
      () =>
        commit(store, service, a, [
          update(narration, { kind: "experience", applicability: "小文件" }),
        ]),
      /实际活动/,
    );
  } finally {
    store.close();
  }
});

test("replacement keeps versions, invalidates delivered references and prevents the old source being saved under a different title", () => {
  const { store, service, a, b } = setup();
  try {
    const oldSource = input(store, a, "保留 CSV 导入。"),
      first = commit(store, service, a, [update(oldSource)]).records[0];
    const oldBundle = service.bundle(b.id);
    service.deliver(oldBundle.bundleId, "native-first");
    const fresh = input(store, a, "改为 JSON 导入。"),
      next = commit(store, service, a, [
        update(fresh, { targetId: first.id, targetVersion: first.version }),
      ]).records[0];
    const bundle = service.bundle(b.id, { knownRefs: oldBundle.refs });
    assert.equal(bundle.snapshots[0].body, "改为 JSON 导入。");
    assert.deepEqual(bundle.invalidatedRefs, [{ id: first.id, version: 1 }]);
    assert.equal(next.version, 2);
    assert.throws(
      () =>
        commit(store, service, a, [
          update(oldSource, {
            topic: "换个名字重建",
            body: "仍然要使用 CSV。",
          }),
        ]),
      /旧出处/,
    );
    const history = service.read(a.id, {
      ids: [first.id],
      offset: 0,
      limit: 10,
      history: true,
    });
    assert.deepEqual(
      history.records.map((r) => r.memoryStatus),
      ["current", "superseded"],
    );
  } finally {
    store.close();
  }
});

test("a stop is committed only on success, keeps its source and cannot be revived by renaming, replaying or using an earlier unreferenced input", () => {
  const { store, service, a, b } = setup();
  try {
    const old = input(store, a, "保留 CSV。"),
      unused = input(store, a, "同样保留 CSV 格式。"),
      first = commit(store, service, a, [update(old)]).records[0];
    const stopped = stop(store, service, a, first, "不再把 CSV 作为默认约束。")
      .records[0];
    assert.equal(stopped.state, "retired");
    assert.equal(stopped.version, 2);
    assert.equal(service.read(b.id).records.length, 0);
    assert.equal(
      memorySourcePolicy(
        store,
        store.projectContext(a.projectId),
        old,
        a.conversationId!,
      ).use,
      "historical-only",
    );
    assert.throws(
      () =>
        commit(store, service, a, [update(old, { topic: "旧约定的新名称" })]),
      /旧出处/,
    );
    assert.throws(
      () =>
        commit(store, service, a, [
          update(unused, {
            targetId: stopped.id,
            targetVersion: stopped.version,
          }),
        ]),
      /停用后/,
    );
    assert.equal(
      service.read(a.id, {
        ids: [first.id],
        offset: 0,
        limit: 10,
        history: true,
      }).records[0].retirement?.reason,
      "不再把 CSV 作为默认约束。",
    );
    const restored = commit(store, service, a, [
      update(input(store, a, "现在明确恢复 CSV 要求。"), {
        targetId: stopped.id,
        targetVersion: stopped.version,
      }),
    ]).records[0];
    assert.equal(restored.version, 3);
    assert.equal(restored.state, "active");
    assert.equal(service.read(b.id).records.length, 1);
  } finally {
    store.close();
  }
});

test("dependent experience stops transitively when its premise changes and never silently retargets the new premise", () => {
  const { store, service, a } = setup();
  try {
    const parent = commit(store, service, a, [
      update(input(store, a, "仅支持小型 CSV 文件。")),
    ]).records[0];
    const one = commit(store, service, a, [
      update(evidence(store, a), {
        kind: "experience",
        topic: "解析方式",
        applicability: "小型 CSV",
        basedOn: [{ id: parent.id, version: parent.version }],
      }),
    ]).records[0];
    const two = commit(store, service, a, [
      update(evidence(store, a, "小文件同步预览可用。"), {
        kind: "experience",
        topic: "预览方式",
        applicability: "同步解析已适用",
        basedOn: [{ id: one.id, version: one.version }],
      }),
    ]).records[0];
    const result = commit(store, service, a, [
      update(input(store, a, "需要支持超大 JSON 文件。"), {
        targetId: parent.id,
        targetVersion: parent.version,
      }),
    ]);
    assert.equal(result.records.length, 3);
    assert.deepEqual(
      service.read(a.id).records.map((r) => r.id),
      [parent.id],
    );
    const retired = service
      .read(a.id, {
        ids: [one.id, two.id],
        offset: 0,
        limit: 10,
        history: true,
      })
      .records.filter((r) => r.state === "retired");
    assert.equal(retired.length, 2);
    assert.ok(retired.every((r) => r.retirement?.cause === "dependency"));
  } finally {
    store.close();
  }
});

test("memory dependencies reject other conversations, other projects, stale versions and cyclic self-references", () => {
  const { store, service, a, b } = setup();
  try {
    const local = commit(store, service, a, [
      update(input(store, a, "局部想法"), {
        kind: "proposal",
        scope: "conversation",
      }),
    ]).records[0];
    const source = input(store, b, "另一个对话"),
      change = update(source, {
        kind: "proposal",
        basedOn: [{ id: local.id, version: local.version }],
      });
    assert.throws(() => commit(store, service, b, [change]), /作用范围/);
    assert.throws(
      () =>
        commit(store, service, a, [
          update(input(store, a, "项目想法"), {
            kind: "proposal",
            basedOn: [{ id: local.id, version: 1 }],
          }),
        ]),
      /作用范围/,
    );
    assert.throws(
      () =>
        commit(store, service, a, [
          update(input(store, a, "循环"), {
            targetId: local.id,
            targetVersion: 1,
            kind: "proposal",
            scope: "conversation",
            basedOn: [{ id: local.id, version: 1 }],
          }),
        ]),
      /循环/,
    );
  } finally {
    store.close();
  }
});

test("changed public evidence invalidates fact and dependent retrieval; stale or failed writes cannot partially retire records", () => {
  const { store, service, a } = setup();
  try {
    const source = evidence(store, a),
      fact = commit(store, service, a, [update(source, { kind: "finding" })])
        .records[0];
    store.putItem(
      a.id,
      a.turnId!,
      {
        id: source.id,
        type: "commandExecution",
        text: "实际证据已经更正，结果未知。",
        status: "completed",
      },
      true,
    );
    assert.equal(service.read(a.id).records.length, 0);
    assert.equal(
      service.read(a.id, {
        ids: [fact.id],
        offset: 0,
        limit: 10,
        history: true,
      }).records[0].memoryStatus,
      "outdated",
    );
    const decision = commit(store, service, a, [
      update(input(store, a, "新增明确约定")),
    ]).records.find((r) => r.kind === "decision")!;
    const retirement = {
      targetId: decision.id,
      targetVersion: decision.version,
      source: input(store, a, "撤销这条"),
      reason: "撤销这条",
    };
    const active = store.run(a.id);
    active.turnId = randomUUID();
    store.putRun(active);
    service.propose(a.id, {
      basisProjectRevision: store.projectContext(a.projectId).revision,
      basisRunRevision: active.revision,
      updates: [],
      retirements: [retirement],
      decision: null,
    });
    active.status = "failed";
    store.putRun(active);
    assert.ok(service.applyPending(a.id, active.revision).discarded);
    assert.ok(service.read(a.id).records.some((r) => r.id === decision.id));
  } finally {
    store.close();
  }
});

test("retirement cannot replace user confirmation with a tool, reuse old evidence or cross a private scope", () => {
  const { store, service, a, b } = setup();
  try {
    const source = input(store, a, "保持离线"),
      r = commit(store, service, a, [update(source)]).records[0];
    const retirement = {
      targetId: r.id,
      targetVersion: r.version,
      source: evidence(store, a),
      reason: "模型想改",
    };
    assert.throws(
      () => commit(store, service, a, [], { retirements: [retirement] }),
      /用户原始输入/,
    );
    assert.throws(
      () =>
        commit(store, service, a, [], {
          retirements: [{ ...retirement, source }],
        }),
      /新要求/,
    );
    const local = commit(store, service, a, [
      update(input(store, a, "本地讨论"), {
        kind: "proposal",
        scope: "conversation",
        topic: "局部",
      }),
    ]).records[0];
    assert.throws(() => stop(store, service, b, local), /其他对话/);
    assert.throws(
      () =>
        commit(
          store,
          service,
          a,
          [
            update(input(store, a, "改变约定"), {
              targetId: r.id,
              targetVersion: r.version,
            }),
          ],
          { retirements: [{ ...retirement, source: input(store, a, "停止") }] },
        ),
      /同时更新和停用/,
    );
  } finally {
    store.close();
  }
});

test("stopped sources cannot reappear through a semantic checkpoint, extractive fallback or automatic old-input replay", () => {
  const { store, service, a } = setup();
  try {
    const continuity = new ContextEngineeringService(store, {
      checkpointSources: 1,
    });
    const source = input(store, a, "保留 CSV 导入。"),
      r = commit(store, service, a, [update(source)]).records[0];
    let active = store.run(a.id),
      maintenance = continuity.maintenance(a.id);
    continuity.stage(a.id, active.turnId!, {
      basis: maintenance.basis,
      basisRunRevision: active.revision,
      basisProjectRevision: maintenance.basisProjectRevision,
      notes: [{ kind: "next", text: "以后保留 CSV。", sources: [source] }],
    });
    continuity.complete(a.id, active.turnId!, true);
    stop(store, service, a, r, "不再要求 CSV 格式。");
    active = store.run(a.id);
    maintenance = continuity.maintenance(a.id);
    assert.throws(
      () =>
        continuity.stage(a.id, active.turnId!, {
          basis: maintenance.basis,
          basisRunRevision: active.revision,
          basisProjectRevision: maintenance.basisProjectRevision,
          notes: [{ kind: "next", text: "依然保留 CSV。", sources: [source] }],
        }),
      /旧记忆出处/,
    );
    input(store, a, "继续检查当前状态。");
    continuity.complete(a.id, active.turnId!, true);
    const bundle = service.bundle(a.id),
      frame = continuity.compose(
        a.id,
        active.threadId!,
        { goal: "检查当前状态", previousSummary: "保留 CSV" },
        bundle,
        "",
      );
    const text = frame.text;
    assert.doesNotMatch(
      text,
      /以后保留 CSV|依然保留 CSV|"previousSummary":"保留 CSV"/,
    );
    const data = JSON.parse(text.slice(text.indexOf("{")));
    assert.ok(data.userInputs.every((i: { id: string }) => i.id !== source.id));
    assert.equal(data.projectMemory.changes[0].status, "retired");
    assert.equal(
      continuity
        .history(a.id, { offset: 0, limit: 20 })
        .sources.find((s) => s.id === source.id)?.memory.use,
      "historical-only",
    );
    assert.equal(store.input(source.id)?.text, source.quote);
  } finally {
    store.close();
  }
});

test("confirmed rules do not expire with age and duplicate retellings do not produce another project memory", () => {
  const { store, service, a, b } = setup();
  try {
    const r = commit(store, service, a, [update(input(store, a, "保留 CSV。"))])
      .records[0];
    const state = store.projectContext(a.projectId);
    state.records[0].createdAt = "2000-01-01T00:00:00.000Z";
    store.putProjectContext(state);
    const repeated = commit(store, service, b, [
      update(input(store, b, "保留 CSV。")),
    ]);
    assert.equal(repeated.records.length, 0);
    assert.equal(service.read(b.id).records[0].id, r.id);
  } finally {
    store.close();
  }
});

test("a handoff after compaction carries a revised agreement and drops the superseded checkpoint note", () => {
  const { store, service, a } = setup();
  try {
    const continuity = new ContextEngineeringService(store, {
      checkpointSources: 1,
    });
    const original = input(store, a, "文案和交互都要先讨论。");
    const agreement = commit(store, service, a, [
      update(original, { topic: "修改前确认" }),
    ]).records[0];
    const run = store.run(a.id);
    const maintenance = continuity.maintenance(run.id);
    continuity.stage(run.id, run.turnId!, {
      basis: maintenance.basis,
      basisRunRevision: run.revision,
      basisProjectRevision: maintenance.basisProjectRevision,
      notes: [{ kind: "next", text: original.quote, sources: [original] }],
    });
    continuity.complete(run.id, run.turnId!, true);
    const revised = input(store, a, "可以直接修正错别字。交互改动仍需我确认。");
    commit(store, service, a, [
      update(revised, {
        topic: agreement.topic,
        targetId: agreement.id,
        targetVersion: agreement.version,
      }),
    ]);
    continuity.observe(run.id, run.threadId!, "item/completed", {
      item: { type: "contextCompaction", id: "compaction-after-change" },
    });

    // Leave the original run intact, just as a new message does at the normal entry point.
    for (const [toolId, threadId] of [
      ["codex", run.threadId!],
      ["kimi", "kimi:new-session"],
    ] as const) {
      const followUp = {
        ...run,
        id: randomUUID(),
        toolId,
        threadId,
        turnId: null,
      };
      store.putRun(followUp);
      const frame = continuity.compose(
        followUp.id,
        threadId,
        { goal: "接着聊。" },
        service.bundle(followUp.id),
        "",
      );
      assert.ok(frame.text.includes(revised.quote));
      assert.ok(!frame.text.includes(original.quote));
    }
    assert.equal(store.input(original.id)?.text, original.quote);
  } finally {
    store.close();
  }
});

test("a tool cannot demote a confirmed decision and one batch cannot create contradictory same-topic memories", () => {
  const { store, service, a } = setup();
  try {
    const r = commit(store, service, a, [
      update(input(store, a, "保持本机保存。")),
    ]).records[0];
    assert.throws(
      () =>
        commit(store, service, a, [
          update(evidence(store, a), {
            targetId: r.id,
            targetVersion: r.version,
            kind: "finding",
          }),
        ]),
      /不能改成其他记录类型/,
    );
    const first = update(input(store, a, "先考虑方式 A。"), {
      kind: "proposal",
      topic: "候选方法",
    });
    const second = update(input(store, a, "先考虑方式 B。"), {
      kind: "proposal",
      topic: "候选方法",
    });
    assert.throws(() => commit(store, service, a, [first, second]), /同一主题/);
    assert.equal(store.projectContext(a.projectId).revision, 1);
  } finally {
    store.close();
  }
});

test("stopping one clause preserves an independent requirement from the same user message", () => {
  const { store, service, a, b } = setup();
  try {
    const source = input(store, a, "保留 CSV 导入。内容留在本机。"),
      csv = { ...source, quote: "保留 CSV 导入。" },
      local = { ...source, quote: "内容留在本机。" };
    const records = commit(store, service, a, [
      update(csv),
      update(local, { topic: "保存位置" }),
    ]).records;
    stop(store, service, a, records[0], "不再要求 CSV。本机保存不变。");
    assert.deepEqual(
      service.read(b.id).records.map((r) => r.topic),
      ["保存位置"],
    );
    assert.equal(
      memorySourcePolicy(
        store,
        store.projectContext(a.projectId),
        local,
        a.conversationId!,
      ).use,
      "available",
    );
    assert.equal(
      memorySourcePolicy(
        store,
        store.projectContext(a.projectId),
        csv,
        a.conversationId!,
      ).use,
      "historical-only",
    );
  } finally {
    store.close();
  }
});

test("actual owned browser observations remain quotable evidence while management tools cannot self-certify", () => {
  const f = setup();
  try {
    const id = "selfme-browser:actual",
      text = '- status "Saved: 1"';
    f.store.putItem(
      f.a.id,
      f.a.turnId!,
      {
        id,
        type: "dynamicToolCall",
        status: "completed",
        tool: "selfme_browser",
        source: "selfme.browser",
        text,
      },
      true,
    );
    const source: ContextSource = {
      runId: f.a.id,
      type: "item",
      id,
      quote: text,
    };
    assert.ok(memorySource(f.store, source)?.text.includes(text));
    assert.equal(
      actionEvidence(f.store, f.a.id, source).type,
      "dynamicToolCall",
    );
    commit(f.store, f.service, f.a, [
      update(source, {
        kind: "finding",
        scope: "conversation",
        topic: "实际保存结果",
      }),
    ]);
    assert.equal(
      f.store.projectContext(f.projectId).records.at(-1)?.body,
      text,
    );
    for (const tool of [
      "selfme_context_propose",
      "mcp__selfme__selfme_context_checkpoint",
      "selfme__selfme_context_propose",
    ]) {
      f.store.putItem(
        f.a.id,
        f.a.turnId!,
        {
          id: "maintenance",
          type: "dynamicToolCall",
          status: "completed",
          tool,
          text,
        },
        true,
      );
      assert.equal(
        memorySource(f.store, { ...source, id: "maintenance" }),
        null,
      );
    }
    for (const receipt of [
      { id: "native-compaction", type: "contextCompaction" },
      {
        id: "saved-checkpoint",
        type: "contextCompaction",
        source: "selfme.checkpoint",
      },
    ]) {
      f.store.putItem(
        f.a.id,
        f.a.turnId!,
        { ...receipt, status: "completed", text },
        true,
      );
      const citation = { ...source, id: receipt.id };
      assert.equal(memorySource(f.store, citation), null);
      assert.throws(
        () =>
          commit(f.store, f.service, f.a, [
            update(citation, { kind: "proposal", topic: "后续工作" }),
          ]),
        /维护工具/,
      );
    }
  } finally {
    f.store.close();
  }
});
