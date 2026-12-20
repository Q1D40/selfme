import { PersonalMemory } from "../packages/engine/src/personal-memory.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Store } from "../packages/engine/src/store.ts";
import { MemoryDreamService } from "../packages/engine/src/memory-dream.ts";
import { ProjectContextService } from "../packages/engine/src/project-context.ts";
import {
  memorySource,
  memoryBoundary,
} from "../packages/engine/src/project-memory.ts";
import type { Run } from "../packages/contracts/src/contracts.ts";
import type {
  DreamJob,
  DreamReport,
} from "../packages/contracts/src/memory-dream.ts";

function setup(filename = ":memory:") {
  const store = new Store(filename),
    projectId = randomUUID(),
    stamp = "2026-11-14T00:00:00.000Z";
  store.putProject({
    id: projectId,
    name: "Notes",
    path: "/notes",
    createdAt: stamp,
  });
  const r: Run = {
    id: randomUUID(),
    projectId,
    goal: "核对导入",
    revision: 1,
    status: "completed",
    threadId: null,
    turnId: null,
    createdAt: stamp,
    updatedAt: stamp,
    summary: "已核对",
    error: null,
    continuationCount: 0,
    emptyContinuations: 0,
    question: null,
    prompts: [],
    handoff: null,
    toolId: "codex",
  };
  store.putRun(r);
  const run = store.run(r.id),
    context = new ProjectContextService(store);
  let time = 1000,
    busy = false,
    pendingProject = false;
  const launches: DreamJob[] = [],
    interrupts: DreamJob[] = [];
  const service = new MemoryDreamService(
    store,
    context,
    {
      launch: async (j) => {
        launches.push(j);
        service.attach(
          j.id,
          "dream-" + launches.length,
          "turn-" + launches.length,
          j.attempts,
        );
      },
      interrupt: async (j) => {
        interrupts.push(j);
      },
      publish() {},
      busy: (id) => busy || (!!id && pendingProject),
      tool: () => "codex",
    },
    { idleMs: 30, cooldownMs: 100 },
    () => time,
  );
  const addItem = (
    text = "实际预览显示了 CSV 列名和示例行。",
    type = "commandExecution",
    tool?: string,
  ) => {
    const id = randomUUID();
    store.putItem(
      run.id,
      "source-turn",
      { id, type, text, ...(tool ? { tool } : {}) },
      true,
    );
    return id;
  };
  for (let i = 0; i < 7; i++)
    addItem(`核对 ${i}：实际预览显示了 CSV 列名和示例行。`);
  const empty = (): DreamReport => {
    const state = service.read(service.current()!.id, null);
    assert.ok("basis" in state && state.basis);
    return { basis: state.basis, lessons: [], merges: [], forgets: [] };
  };
  const lesson = (): DreamReport => {
    const state = service.read(service.current()!.id, null);
    assert.ok("basis" in state && state.basis && state.sources);
    const source = state.sources.find((s) => s.type === "item")!;
    return {
      basis: state.basis,
      lessons: [
        {
          targetId: null,
          targetVersion: null,
          topic: "导入预览",
          body: "导入前预览列名和示例行。",
          applicability: "本机小型 CSV 文件，其他格式和大文件另行核对。",
          basedOn: [],
          sources: [
            {
              runId: source.runId,
              type: source.type,
              id: source.id,
              quote: source.quote,
            },
          ],
        },
      ],
      merges: [],
      forgets: [],
    };
  };
  return {
    store,
    service,
    context,
    run,
    projectId,
    launches,
    interrupts,
    addItem,
    empty,
    lesson,
    advance(n: number) {
      time += n;
    },
    busy(v: boolean) {
      busy = v;
    },
    pending(v: boolean) {
      pendingProject = v;
    },
  };
}

test("dreaming waits for idle, gives foreground priority, limits repeat work and is not triggered by its own bookkeeping", async () => {
  const e = setup();
  try {
    await e.service.tick();
    assert.equal(e.launches.length, 0);
    e.advance(31);
    e.busy(true);
    await e.service.tick();
    assert.equal(e.launches.length, 0);
    e.busy(false);
    await e.service.tick();
    assert.equal(e.launches.length, 1);
    const job = e.service.current()!;
    e.service.stage(job.id, job.turnId!, e.empty());
    e.service.finish(job.id, job.turnId!);
    e.advance(500);
    await e.service.tick();
    assert.equal(e.launches.length, 1);
    e.addItem("项目记录回执", "mcpToolCall", "selfme_context_read");
    await e.service.tick();
    assert.equal(e.launches.length, 1);
    e.addItem("新的实际核对结果。");
    await e.service.tick();
    assert.equal(e.launches.length, 2);
  } finally {
    e.store.close();
  }
});

test("an underfilled or cooling project does not block another eligible project's automatic consolidation", async () => {
  const e = setup();
  try {
    const other = randomUUID(),
      otherRun = randomUUID(),
      stamp = "2026-11-14T00:01:00.000Z";
    e.store.putProject({
      id: other,
      name: "Other",
      path: "/other",
      createdAt: stamp,
    });
    e.store.putRun({
      ...e.run,
      id: otherRun,
      conversationId: otherRun,
      projectId: other,
      updatedAt: stamp,
    });
    e.store.putItem(
      otherRun,
      "other-turn",
      {
        id: randomUUID(),
        type: "commandExecution",
        text: "另一项目的一项实际观察。",
      },
      true,
    );
    e.advance(31);
    await e.service.tick();
    assert.equal(e.service.current()?.projectId, e.projectId);
    const job = e.service.current()!;
    e.service.stage(job.id, job.turnId!, e.empty());
    e.service.finish(job.id, job.turnId!);
    e.store.putRun({ ...e.run, updatedAt: "2026-11-14T00:02:00.000Z" });
    e.addItem("本项目又有新材料，但仍在冷却中。");
    for (let n = 0; n < 6; n++)
      e.store.putItem(
        otherRun,
        "other-turn",
        {
          id: randomUUID(),
          type: "commandExecution",
          text: `另一项目实际观察 ${n}。`,
        },
        true,
      );
    await e.service.tick();
    assert.equal(e.service.current()?.projectId, other);
  } finally {
    e.store.close();
  }
});

test("waiting for a user's existing project question preserves the background task instead of failing or resuming it", async () => {
  const e = setup();
  try {
    await e.service.start(e.projectId);
    const job = e.service.current()!;
    e.service.foreground();
    e.advance(31);
    e.pending(true);
    await e.service.tick();
    assert.equal(e.service.current()?.status, "waiting");
    assert.equal(e.service.view().history.length, 0);
    e.pending(false);
    await e.service.tick();
    assert.equal(e.service.current()?.id, job.id);
    assert.equal(e.service.current()?.status, "running");
  } finally {
    e.store.close();
  }
});

test("a normal successful native completion atomically commits a conditional, sourced experience without creating a conversation or user input", async () => {
  const e = setup();
  try {
    const conversations = e.store.conversations().length,
      inputs = e.store.inputs(e.run.id).length;
    await e.service.start(e.projectId);
    const job = e.service.current()!,
      report = e.lesson();
    e.service.stage(job.id, job.turnId!, report);
    assert.equal(e.store.projectContext(e.projectId).revision, 0);
    e.service.finish(job.id, job.turnId!);
    const memory = e.context.read(e.run.id).records[0];
    assert.equal(memory.kind, "experience");
    assert.ok(memory.applicability);
    assert.equal(memory.evidence?.length, 1);
    assert.equal(e.store.conversations().length, conversations);
    assert.equal(e.store.inputs(e.run.id).length, inputs);
    assert.equal(e.service.view().history[0].effects[0].action, "learned");
    assert.equal(e.service.view().job, null);
  } finally {
    e.store.close();
  }
});

test("native dynamic read activities can support experience while internal bookkeeping remains excluded", async () => {
  const e = setup();
  try {
    const id = e.addItem(
      "实际 Read 返回 CSV 的 BOM 处理与列名测试定义。",
      "dynamicToolCall",
      "Read",
    );
    const internal = e.addItem(
      "内部记忆读取回执。",
      "dynamicToolCall",
      "selfme_context_read",
    );
    await e.service.start(e.projectId);
    const job = e.service.current()!,
      catalog = e.service.read(job.id, null);
    assert.ok("sources" in catalog && catalog.sources);
    const source = catalog.sources.find((s) => s.id === id)!;
    assert.ok(source);
    assert.ok(!catalog.sources.some((s) => s.id === internal));
    const report = e.lesson();
    report.lessons[0].sources = [
      {
        runId: source.runId,
        type: source.type,
        id: source.id,
        quote: source.quote,
      },
    ];
    e.service.stage(job.id, job.turnId!, report);
    e.service.finish(job.id, job.turnId!);
    assert.equal(e.context.read(e.run.id).records[0].evidence?.[0].id, id);
  } finally {
    e.store.close();
  }
});

test("foreground preemption discards pending candidates; stale turns and failed old attempts cannot complete a resumed dream", async () => {
  const e = setup();
  try {
    await e.service.start(e.projectId);
    const old = e.service.current()!;
    e.service.stage(old.id, old.turnId!, e.lesson());
    e.service.foreground();
    assert.equal(e.service.current()?.status, "waiting");
    assert.equal(e.interrupts.length, 1);
    assert.throws(() => e.service.finish(old.id, old.turnId!), /不再运行/);
    assert.equal(e.store.projectContext(e.projectId).revision, 0);
    e.advance(31);
    await e.service.tick();
    const resumed = e.service.current()!;
    assert.notEqual(resumed.turnId, old.turnId);
    assert.equal(resumed.staged, null);
    e.service.fail(old.id, "旧请求迟到失败", old.attempts);
    assert.equal(e.service.current()?.status, "running");
    assert.throws(
      () => e.service.attach(old.id, "old-thread", "old-turn", old.attempts),
      /暂停或结束/,
    );
  } finally {
    e.store.close();
  }
});

test("manual pause persists, automatic off stays off, and completed work is not replayed after restart", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "selfme-dream-state-"),
  );
  const e = setup(path.join(directory, "state.sqlite"));
  try {
    await e.service.start(e.projectId);
    const job = e.service.current()!;
    e.service.pause(job.id);
    e.advance(500);
    await e.service.tick();
    assert.equal(e.launches.length, 1);
    e.service.configure(false, e.service.view().revision);
    e.store.close();
    const reopened = new Store(path.join(directory, "state.sqlite"));
    try {
      const service = new MemoryDreamService(
        reopened,
        new ProjectContextService(reopened),
        {
          launch: async () => assert.fail("paused work restarted"),
          interrupt: async () => {},
          publish() {},
          busy: () => false,
          tool: () => "codex",
        },
        { idleMs: 0 },
      );
      await service.tick();
      assert.equal(service.view().enabled, false);
      assert.equal(service.current()?.status, "paused");
      assert.equal(service.current()?.staged, null);
    } finally {
      reopened.close();
    }
  } finally {
    try {
      e.store.close();
    } catch {}
    await rm(directory, { recursive: true, force: true });
  }
});

test("a changed source, stale project revision, cross-project evidence or a private conversation record cannot become a background lesson", async () => {
  for (const scenario of ["changed", "revision", "cross", "private"] as const) {
    const e = setup();
    try {
      await e.service.start(e.projectId);
      const job = e.service.current()!,
        report = e.lesson();
      if (scenario === "changed") {
        const source = report.lessons[0].sources[0];
        e.store.putItem(
          source.runId,
          "source-turn",
          { id: source.id, type: "commandExecution", text: "证据已更正。" },
          true,
        );
      }
      if (scenario === "revision") {
        const state = e.store.projectContext(e.projectId);
        state.revision++;
        e.store.putProjectContext(state);
      }
      if (scenario === "cross")
        report.lessons[0].sources[0].runId = randomUUID();
      if (scenario === "private")
        report.lessons[0].basedOn = [{ id: randomUUID(), version: 1 }];
      assert.throws(() => e.service.stage(job.id, job.turnId!, report));
      assert.equal(e.context.read(e.run.id).records.length, 0);
    } finally {
      e.store.close();
    }
  }
});

test("empty results finish quietly, invalid plans are returned for correction, and a failed transaction cannot partially publish memories", async () => {
  const e = setup();
  try {
    await e.service.start(e.projectId);
    const job = e.service.current()!,
      report = e.lesson();
    report.lessons[0].targetId = randomUUID();
    report.lessons[0].targetVersion = 1;
    assert.throws(
      () => e.service.stage(job.id, job.turnId!, report),
      /记忆已变化/,
    );
    e.service.stage(job.id, job.turnId!, e.lesson());
    e.store.db.exec(
      "CREATE TRIGGER dream_abort BEFORE INSERT ON project_contexts BEGIN SELECT RAISE(ABORT,'memory write failed'); END;",
    );
    assert.throws(
      () => e.service.finish(job.id, job.turnId!),
      /memory write failed/,
    );
    assert.equal(e.store.projectContext(e.projectId).records.length, 0);
    assert.equal(e.service.current()?.status, "running");
    e.store.db.exec("DROP TRIGGER dream_abort;");
    e.service.stage(job.id, job.turnId!, e.empty());
    e.service.finish(job.id, job.turnId!);
    assert.equal(e.service.view().history[0].effects.length, 0);
  } finally {
    e.store.close();
  }
});

test("background cannot restore an explicitly forgotten experience even under a fresh source", async () => {
  const e = setup();
  try {
    await e.service.start(e.projectId);
    let job = e.service.current()!;
    e.service.stage(job.id, job.turnId!, e.lesson());
    e.service.finish(job.id, job.turnId!);
    const record = e.context.read(e.run.id).records[0],
      run = e.store.run(e.run.id);
    run.status = "running";
    run.turnId = "user-turn";
    e.store.putRun(run);
    const inputId = randomUUID();
    e.store.putInput({
      id: inputId,
      runId: run.id,
      text: "这条经验不用了。",
      delivery: "delivered",
      kind: "supplement",
      revision: 1,
      createdAt: new Date().toISOString(),
    });
    e.context.propose(run.id, {
      basisProjectRevision: 1,
      basisRunRevision: 1,
      updates: [],
      decision: null,
      retirements: [
        {
          targetId: record.id,
          targetVersion: record.version,
          reason: "用户明确不用了",
          source: {
            runId: run.id,
            type: "input",
            id: inputId,
            quote: "这条经验不用了。",
          },
        },
      ],
    });
    e.context.applyPending(run.id, 1);
    run.status = "completed";
    e.store.putRun(run);
    e.addItem("另一份新数据也显示了列名。");
    await e.service.start(e.projectId);
    job = e.service.current()!;
    assert.throws(
      () => e.service.stage(job.id, job.turnId!, e.lesson()),
      /明确遗忘/,
    );
  } finally {
    e.store.close();
  }
});

test("archiving a waiting project ends its dream without restarting execution", async () => {
  const e = setup();
  try {
    await e.service.start(e.projectId);
    e.service.foreground();
    const p = e.store.project(e.projectId);
    p.archivedAt = new Date().toISOString();
    e.store.putProject(p);
    await e.service.tick();
    assert.equal(e.service.current(), null);
    assert.equal(e.service.view().history[0].status, "failed");
    assert.equal(e.launches.length, 1);
  } finally {
    e.store.close();
  }
});

test("identical non-decision memories merge without losing their history; actual new evidence can retire an obsolete experience", async () => {
  const e = setup();
  try {
    await e.service.start(e.projectId);
    let job = e.service.current()!;
    e.service.stage(job.id, job.turnId!, e.lesson());
    e.service.finish(job.id, job.turnId!);
    let state = e.store.projectContext(e.projectId),
      original = state.records[0];
    const duplicate = { ...structuredClone(original), id: randomUUID() };
    state.records.push(duplicate);
    state.revision++;
    e.store.putProjectContext(state);
    e.addItem("新一轮核对仍支持当前的小文件预览方式。");
    await e.service.start(e.projectId);
    job = e.service.current()!;
    const report = e.empty();
    report.merges = [
      {
        keep: { id: original.id, version: original.version },
        duplicate: { id: duplicate.id, version: duplicate.version },
      },
    ];
    e.service.stage(job.id, job.turnId!, report);
    e.service.finish(job.id, job.turnId!);
    assert.equal(e.context.read(e.run.id).records.length, 1);
    assert.equal(e.service.view().history[0].effects[0].action, "merged");
    const freshId = e.addItem("大文件实测需要分块预览，旧方式不再适用。");
    await e.service.start(e.projectId);
    job = e.service.current()!;
    const next = e.empty();
    next.forgets = [
      {
        target: { id: original.id, version: original.version },
        reason: "新的实际核对发现已不适用。",
        sources: [
          {
            runId: e.run.id,
            type: "item",
            id: freshId,
            quote: "大文件实测需要分块预览，旧方式不再适用。",
          },
        ],
      },
    ];
    e.service.stage(job.id, job.turnId!, next);
    e.service.finish(job.id, job.turnId!);
    assert.equal(e.context.read(e.run.id).records.length, 0);
    assert.equal(e.service.view().history[0].effects[0].action, "forgotten");
    assert.equal(
      e.store
        .projectContext(e.projectId)
        .records.filter((r) => r.id === original.id).length,
      2,
    );
  } finally {
    e.store.close();
  }
});

test("equal wording with different evidence is not treated as a lossless duplicate", async () => {
  const e = setup();
  try {
    await e.service.start(e.projectId);
    let job = e.service.current()!;
    e.service.stage(job.id, job.turnId!, e.lesson());
    e.service.finish(job.id, job.turnId!);
    const state = e.store.projectContext(e.projectId),
      original = state.records[0];
    const source = {
      runId: e.run.id,
      type: "item" as const,
      id: e.addItem("另一份独立的实际观察。"),
      quote: "另一份独立的实际观察。",
    };
    const duplicate = {
      ...structuredClone(original),
      id: randomUUID(),
      source,
      sourceHash: memorySource(e.store, source)!.hash,
      evidence: [{ ...source, hash: memorySource(e.store, source)!.hash }],
    };
    state.records.push(duplicate);
    state.revision++;
    e.store.putProjectContext(state);
    await e.service.start(e.projectId);
    job = e.service.current()!;
    const report = e.empty();
    report.merges = [
      {
        keep: { id: original.id, version: 1 },
        duplicate: { id: duplicate.id, version: 1 },
      },
    ];
    assert.throws(
      () => e.service.stage(job.id, job.turnId!, report),
      /无损合并/,
    );
    assert.equal(e.context.read(e.run.id).records.length, 2);
  } finally {
    e.store.close();
  }
});

test("background never merges or forgets confirmed user decisions, and all supporting evidence is checked on subsequent retrieval", async () => {
  const e = setup();
  try {
    const source = {
      runId: e.run.id,
      type: "item" as const,
      id: e.addItem("真实核对输出。"),
      quote: "真实核对输出。",
    };
    const state = e.store.projectContext(e.projectId),
      stamp = new Date().toISOString();
    const record = {
      id: randomUUID(),
      version: 1,
      revision: 1,
      projectId: e.projectId,
      conversationId: null,
      kind: "decision" as const,
      state: "active" as const,
      scope: "project" as const,
      topic: "保持本机",
      body: "保持本机",
      source,
      sourceBoundary: memoryBoundary(e.store),
      supersedes: null,
      createdAt: stamp,
    };
    state.records.push(record, { ...record, id: randomUUID() });
    state.revision++;
    e.store.putProjectContext(state);
    await e.service.start(e.projectId);
    const job = e.service.current()!,
      report = e.empty();
    report.merges = [
      {
        keep: { id: record.id, version: 1 },
        duplicate: { id: state.records[1].id, version: 1 },
      },
    ];
    assert.throws(
      () => e.service.stage(job.id, job.turnId!, report),
      /无损合并/,
    );
    report.merges = [];
    report.forgets = [
      {
        target: { id: record.id, version: 1 },
        reason: "模型想忘掉",
        sources: [source],
      },
    ];
    assert.throws(
      () => e.service.stage(job.id, job.turnId!, report),
      /用户决定/,
    );
    const lesson = e.lesson();
    e.service.stage(job.id, job.turnId!, lesson);
    e.service.finish(job.id, job.turnId!);
    const learned = e.context
      .read(e.run.id)
      .records.find((r) => r.kind === "experience")!;
    const proof = learned.evidence![0];
    assert.equal(proof.hash, memorySource(e.store, proof)!.hash);
    e.store.putItem(
      proof.runId,
      "source-turn",
      { id: proof.id, type: "commandExecution", text: "实际结果被更正。" },
      true,
    );
    assert.ok(
      !e.context.read(e.run.id).records.some((r) => r.id === learned.id),
    );
  } finally {
    e.store.close();
  }
});

test("dreaming can corroborate a repeated preference only from new completed user turns while auto is enabled", async (t) => {
  const e = setup();
  t.after(() => e.store.close());
  const personal = new PersonalMemory(e.store);
  const mode = (mode: "off" | "explicit" | "auto") =>
    personal.change({
      type: "memory.personal.change",
      change: { action: "configure", mode },
      commandId: randomUUID(),
      expectedRevision: personal.view().revision,
    });
  const text = "比较方案先说明维护成本";
  const add = (message: string) => {
    const run = { ...e.run, id: randomUUID(), conversationId: randomUUID() };
    e.store.putRun(run);
    const id = randomUUID();
    e.store.putInput({
      id,
      runId: run.id,
      text: message,
      kind: "goal",
      revision: 1,
      delivery: "delivered",
      createdAt: new Date().toISOString(),
    });
    return id;
  };
  const old = add(text);
  mode("auto");
  const first = add(text + "，再说风险。");
  const second = add("还是按惯例，" + text + "。");
  const stage = async (ids: string[]) => {
    await e.service.start(e.projectId);
    const job = e.service.current()!;
    const material = e.service.textMaterial(job.id);
    assert.ok(!material.personalInputIds?.includes(old));
    const report = e.empty();
    report.preferences = [{ area: "comparison", text, inputIds: ids }];
    e.service.stage(job.id, job.turnId!, report, material);
    assert.equal(e.service.current()?.staged?.preferences, undefined);
    assert.equal(personal.view().entries.length, 0);
    return job;
  };
  const one = await stage([old, first]);
  e.service.finish(one.id, one.turnId!);
  assert.equal(personal.view().entries.length, 0);
  e.addItem("另一次核对");
  const two = await stage([first, second]);
  mode("off");
  e.service.finish(two.id, two.turnId!);
  assert.equal(personal.view().entries.length, 0);
  mode("auto");
  const third = add(text + "，然后说时效。");
  const fourth = add("照旧，" + text + "。");
  const three = await stage([third, fourth]);
  const result = e.service.finish(three.id, three.turnId!);
  assert.equal(result.personalCount, 1);
  assert.equal(personal.view().entries[0].text, text);
  assert.equal(personal.view().entries[0].source, "learned");
  assert.equal(e.store.projectContext(e.projectId).records.length, 0);
  assert.doesNotMatch(
    JSON.stringify(e.service.view().history),
    /比较方案先说明维护成本/,
  );
  personal.change({
    type: "memory.personal.change",
    commandId: randomUUID(),
    expectedRevision: personal.view().revision,
    change: { action: "clear" },
  });
  e.addItem("复查");
  const four = await stage([third, fourth]);
  e.service.finish(four.id, four.turnId!);
  assert.deepEqual(personal.view().entries, []);
  mode("explicit");
  const five = await stage([add(text), add(text)]);
  assert.equal(five.personal, undefined);
  e.service.finish(five.id, five.turnId!);
  assert.deepEqual(personal.view().entries, []);
});
