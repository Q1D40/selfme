import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  changeWorkbenches,
  readCustomWorkbenches,
  resolveWorkbenchBinding,
  restoreDraftSampleMaterials,
  taskWorkbenchMembers,
  type WorkbenchSampleMaterial,
  type CustomWorkbench,
} from "../packages/contracts/src/workbenches.ts";
import {
  bidDraftSampleMaterials,
  bidReviewSampleMaterials,
} from "../packages/contracts/src/professional-workbench-catalog.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

test("workbench copies retain their own fields across edits, removal of the source and application restarts", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "selfme-workbench-"));
  const filename = path.join(directory, "core.sqlite");
  let runtime = new Runtime(new Store(filename));
  try {
    assert.deepEqual(runtime.snapshot().workbenches, {
      revision: 0,
      items: [],
    });
    const roles = runtime.snapshot().agentRoles;
    const original: CustomWorkbench = {
      id: randomUUID(),
      title: "客户周报",
      description: "先汇总本周成果，再列出待确认事项。",
      category: null,
      materials: "",
      deliverables: "",
      exampleTask: "",
    };
    const bidCopy: CustomWorkbench = {
      ...original,
      id: randomUUID(),
      sourceId: "bid-preparation",
      title: "内部投标手册",
      category: "content",
      materials: "招标文件",
      deliverables: "逐条响应表",
      exampleTask: "核对附件。",
    };
    const create = (workbench: CustomWorkbench, expectedRevision: number) =>
      runtime.command({
        type: "workbench.create",
        workbench,
        expectedRevision,
      });
    const update = (workbench: CustomWorkbench, expectedRevision: number) =>
      runtime.command({
        type: "workbench.update",
        workbench,
        expectedRevision,
      });
    const remove = (id: string, expectedRevision: number) =>
      runtime.command({ type: "workbench.remove", id, expectedRevision });
    await create(original, 0);
    await create(bidCopy, 1);
    const nested = {
      ...bidCopy,
      id: randomUUID(),
      title: "市政标书",
      sourceId: bidCopy.id,
    };
    await create(nested, 2);
    const updated = {
      ...bidCopy,
      category: null,
      materials: "公司资料\n资格证明",
    };
    await update(updated, 3);
    await assert.rejects(update(bidCopy, 3), /目录已更新/);
    await assert.rejects(
      update({ ...updated, sourceId: original.id }, 4),
      /副本的来源/,
    );
    await assert.rejects(
      create({ ...original, id: randomUUID(), title: "ＢＩＤ preparation" }, 4),
      /相同名称/,
    );
    await assert.rejects(
      create({ ...original, id: randomUUID(), title: "客户周报" }, 4),
      /相同名称/,
    );
    await assert.rejects(
      create(
        { ...original, id: randomUUID(), sourceId: "missing", title: "另一个" },
        4,
      ),
      /找不到要复制/,
    );
    await assert.rejects(update({ ...original, id: "bid-preparation" }, 4));
    await assert.rejects(remove("bid-preparation", 4));
    await remove(bidCopy.id, 4);
    const bid = resolveWorkbenchBinding("bid-preparation", undefined, roles)!;
    const independent = {
      ...nested,
      sourceId: "bid-preparation",
      workflow: bid.workflow,
      composition: structuredClone({
        instructions: bid.composition.instructions,
        skills: [...bid.composition.skills],
        experts: [...bid.composition.experts],
      }),
      sampleMaterials: [...bidDraftSampleMaterials],
    };
    const saved = {
      ...original,
      composition: {
        instructions: { "zh-CN": "", en: "" },
        skills: [],
        experts: [],
      },
      sampleMaterials: [],
    };
    assert.deepEqual(runtime.snapshot().workbenches, {
      revision: 5,
      items: [saved, independent],
    });
    await runtime.close();
    runtime = new Runtime(new Store(filename));
    assert.deepEqual(runtime.snapshot().workbenches, {
      revision: 5,
      items: [saved, independent],
    });
    await assert.rejects(update(updated, 5), /已被移除/);
    await update({ ...independent, description: "自定义委托" }, 5);
    assert.deepEqual(runtime.snapshot().agentRoles, roles);
    assert.deepEqual(runtime.snapshot().runs, []);
  } finally {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("bid composition follows canonical expert identity after a legacy role was customized", () => {
  const roles = {
    experts: [
      { id: "materials", builtin: "materials" as const },
      { id: "verification" },
      { id: "selfme-verification", builtin: "verification" as const },
    ],
  };
  const binding = resolveWorkbenchBinding("bid-preparation", undefined, roles)!;
  assert.deepEqual(
    binding.composition.experts.map((part) => part.id),
    ["materials", "selfme-verification"],
  );
  assert.deepEqual(
    resolveWorkbenchBinding("bid-preparation", undefined, {
      experts: [{ id: "verification" }],
    })?.composition.experts,
    [],
  );
  assert.deepEqual(
    resolveWorkbenchBinding("rea", undefined, roles)?.composition.experts.map(
      (e) => e.id,
    ),
    ["selfme-verification"],
  );
});

test("version 9 workbench copies are materialized with the current role identities and edited copies stay independent", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "selfme-legacy-workbench-"),
  );
  const filename = path.join(directory, "core.sqlite");
  const legacy = {
    id: randomUUID(),
    sourceId: "bid-preparation",
    title: "投标组",
    description: "内部复核",
    category: null,
    materials: "",
    deliverables: "",
    exampleTask: "检查第二章。",
  };
  const db = new Store(filename);
  db.putPreference("workbenches.v1", { revision: 4, items: [legacy] });
  db.db.exec("PRAGMA user_version=9");
  db.close();
  const migrated = new Store(filename);
  try {
    const entry = migrated.workbenches().items[0];
    assert.deepEqual(migrated.preference("workbenches.v1"), {
      revision: 4,
      items: [entry],
    });
    assert.equal(entry.exampleTask, legacy.exampleTask);
    assert.equal(entry.composition?.skills.length, 2);
    assert.deepEqual(entry.sampleMaterials, [...bidDraftSampleMaterials]);
    const composition = {
      instructions: { "zh-CN": "只核对报价", en: "Compare prices" },
      experts: [],
      skills: [],
    };
    migrated.changeWorkbenches({
      type: "workbench.update",
      expectedRevision: 4,
      workbench: { ...entry, composition, sampleMaterials: [] },
    });
    const child = {
      ...legacy,
      title: "报价复核",
      sourceId: entry.id,
      id: randomUUID(),
    };
    migrated.changeWorkbenches({
      type: "workbench.create",
      expectedRevision: 5,
      workbench: child,
    });
    migrated.changeWorkbenches({
      type: "workbench.update",
      expectedRevision: 6,
      workbench: entry,
    });
    migrated.changeWorkbenches({
      type: "workbench.remove",
      id: entry.id,
      expectedRevision: 7,
    });
    const binding = resolveWorkbenchBinding(
      child.id,
      migrated.workbenches(),
      migrated.agentRoles(),
    )!;
    assert.deepEqual(binding.composition, composition);
    assert.deepEqual(binding.sampleMaterials, []);
    assert.equal(binding.exampleTask["zh-CN"], child.exampleTask);
  } finally {
    migrated.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("version 10 moves bilingual member notes into one editable instruction and keeps accepted conversation snapshots independent", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "selfme-workbench-instructions-"),
  );
  const file = path.join(directory, "state.sqlite");
  let store = new Store(file);
  try {
    const id = randomUUID(),
      conversationId = randomUUID(),
      projectId = randomUUID();
    const stamp = new Date().toISOString();
    const builtin = resolveWorkbenchBinding("bid-preparation")!;
    const skill = {
      id: "custom:quotation",
      purpose: {
        "zh-CN": "使用内部单价表。",
        en: "Use our internal price list.",
      },
    };
    const expert = {
      id: "verification",
      purpose: { "zh-CN": "签字栏逐项核对。", en: "Check every signature." },
    };
    const composition = {
      coordination: { "zh-CN": "保留原件。", en: "Keep the originals." },
      experts: [expert],
      skills: [skill],
    };
    const entry = {
      id,
      title: "内部采购",
      description: "对照标书",
      category: null,
      materials: "",
      deliverables: "",
      exampleTask: "",
      sourceId: "bid-preparation",
      composition,
      sampleMaterials: [],
    };
    store.putPreference("capabilities", {
      custom: [{ id: skill.id, name: "地区报价" }],
    });
    store.putPreference("workbenches.v1", { revision: 3, items: [entry] });
    store.putProject({
      id: projectId,
      path: directory,
      name: "采购",
      createdAt: stamp,
    });
    const history = {
      id: conversationId,
      projectId,
      title: "原委托",
      threadId: null,
      createdAt: stamp,
      updatedAt: stamp,
      displayNumber: 1,
      workbench: {
        ...builtin,
        id,
        composition: {
          ...composition,
          coordination: {
            "zh-CN": "按第一版记录。",
            en: "Use the first draft.",
          },
        },
      },
    };
    store.db
      .prepare(
        "INSERT INTO conversations(id,project_id,data,updated_at) VALUES(?,?,?,?)",
      )
      .run(conversationId, projectId, JSON.stringify(history), stamp);
    store.db.exec("PRAGMA user_version=10");
    store.close();
    store = new Store(file);
    const saved = store.workbenches().items[0];
    const migrated = saved.composition!;
    assert.equal(
      migrated.instructions["zh-CN"],
      "保留原件。\n\n地区报价 — 使用内部单价表。\n\n验收专家 — 签字栏逐项核对。",
    );
    assert.match(
      migrated.instructions.en,
      /^Keep the originals\.[\s\S]*Use our internal price list\.[\s\S]*Check every signature\.$/,
    );
    assert.deepEqual(migrated.skills, [{ id: skill.id }]);
    assert.deepEqual(migrated.experts, [{ id: expert.id }]);
    const accepted = store.conversation(conversationId).workbench!.composition;
    assert.match(accepted.instructions["zh-CN"], /^按第一版记录。/);
    assert.doesNotMatch(accepted.instructions.en, /Keep the originals/);
    const cleared = {
      instructions: { "zh-CN": "", en: "" },
      skills: [],
      experts: [],
    };
    store.changeWorkbenches({
      type: "workbench.update",
      workbench: { ...saved, composition: cleared },
      expectedRevision: 3,
    });
    const second = {
      ...saved,
      id: randomUUID(),
      title: "空白副本",
      sourceId: saved.id,
      composition: undefined,
    };
    store.changeWorkbenches({
      type: "workbench.create",
      workbench: second,
      expectedRevision: 4,
    });
    store.close();
    store = new Store(file);
    for (const item of store.workbenches().items)
      assert.deepEqual(item.composition, cleared);
    assert.deepEqual(
      store.conversation(conversationId).workbench!.composition,
      accepted,
    );
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("an existing long instruction survives migration, editing and copy without increasing the limit for new workbenches", () => {
  const base = {
    id: randomUUID(),
    title: "全量复核",
    description: "核对各项要求",
    category: null,
    materials: "",
    deliverables: "",
    exampleTask: "",
    sampleMaterials: [],
  };
  const notes = [1, 2, 3, 4].map((n) => ({
    id: "skill-" + n,
    purpose: { "zh-CN": "核".repeat(1700), en: "Check " + n },
  }));
  const original = readCustomWorkbenches({
    revision: 1,
    items: [
      {
        ...base,
        composition: {
          coordination: { "zh-CN": "逐项复核", en: "Check each" },
          skills: notes,
          experts: [],
        },
      },
    ],
  });
  const migrated = original.items[0].composition!;
  const text = migrated.instructions["zh-CN"].slice(0, -1);
  assert.ok(text.length > 6000);
  assert.deepEqual(readCustomWorkbenches(original), original);
  const edited = {
    ...base,
    composition: { ...migrated, instructions: { "zh-CN": text, en: text } },
  };
  const updated = changeWorkbenches(original, {
    type: "workbench.update",
    expectedRevision: 1,
    workbench: edited,
  });
  const copy = {
    ...edited,
    id: randomUUID(),
    sourceId: base.id,
    title: "复核副本",
  };
  assert.deepEqual(
    changeWorkbenches(updated, {
      type: "workbench.create",
      expectedRevision: 2,
      workbench: copy,
    }).items[1].composition,
    edited.composition,
  );
  assert.throws(
    () =>
      changeWorkbenches(updated, {
        type: "workbench.create",
        expectedRevision: 2,
        workbench: { ...copy, sourceId: undefined },
      }),
    /工作指令过长/,
  );
});

test("only a selected retired sample in a built-in bid draft migrates to the original exhibits", () => {
  const retired: WorkbenchSampleMaterial = {
    kind: "resource",
    skillId: "bid-response-review",
    label: "虚构采购材料",
    path: "resources/capabilities/plugins/documents/references/bid-review-case.md",
  };
  const local: WorkbenchSampleMaterial = {
    kind: "file",
    label: "bid-review-case.md",
    path: "/files/bid-review-case.md",
  };
  assert.deepEqual(restoreDraftSampleMaterials("bid-preparation", []), []);
  assert.deepEqual(restoreDraftSampleMaterials("bid-preparation", [local]), [
    local,
  ]);
  assert.deepEqual(restoreDraftSampleMaterials("custom-copy", [retired]), [
    retired,
  ]);
  assert.deepEqual(
    restoreDraftSampleMaterials("bid-preparation", [
      local,
      retired,
      bidReviewSampleMaterials[0],
    ]),
    [local, ...bidReviewSampleMaterials],
  );
});

test("an existing bid conversation adopts the full template for future work while queued and historical tasks keep their brief", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "selfme-frozen-bid-"));
  const file = path.join(folder, "core.sqlite");
  const old = new Store(file),
    time = new Date().toISOString();
  const id = randomUUID(),
    projectId = randomUUID(),
    runId = randomUUID(),
    queuedId = randomUUID();
  old.putProject({
    id: projectId,
    name: "沿用",
    path: folder,
    createdAt: time,
  });
  const legacy = {
    ...resolveWorkbenchBinding("bid-preparation")!,
    workflow: undefined,
    description: { "zh-CN": "原复核委托", en: "Original review brief" },
  };
  old.putConversation({
    id,
    projectId,
    title: "旧对话",
    cwd: folder,
    workbench: legacy,
    threadId: null,
    createdAt: time,
    updatedAt: time,
  });
  const historic = {
    id: runId,
    projectId,
    conversationId: id,
    cwd: folder,
    threadId: null,
    turnId: null,
    status: "completed",
    summary: "历史委托",
    updatedAt: time,
    createdAt: time,
    revision: 1,
    prompts: [],
  };
  old.db
    .prepare("INSERT INTO runs(id,project_id,data,updated_at) VALUES(?,?,?,?)")
    .run(runId, projectId, JSON.stringify(historic), time);
  old.putPendingRunningMessage({
    id: queuedId,
    afterRunId: runId,
    text: "复核原稿",
    draft: { text: "复核原稿" },
    createdAt: time,
    state: "queued",
  });
  old.db.exec("PRAGMA user_version=11");
  old.close();
  const store = new Store(file),
    runtime = new Runtime(store);
  try {
    assert.equal(store.conversation(id).workbench?.workflow?.length, 6);
    assert.deepEqual(store.conversation(id).expertIds, [
      "materials",
      "verification",
    ]);
    assert.deepEqual(
      taskWorkbenchMembers(store.conversation(id), store.run(runId)),
      [],
    );
    assert.equal(store.run(runId).workbench?.workflow, undefined);
    assert.equal(
      store.run(runId).workbench?.description.en,
      "Original review brief",
    );
    const pending = store
      .pendingRunningMessages()
      .find((m) => m.id === queuedId)!;
    assert.equal(
      pending.routing?.workbench?.description.en,
      "Original review brief",
    );
    assert.equal(pending.routing?.workbench?.workflow, undefined);
    assert.deepEqual(pending.routing?.expertTools, {});
  } finally {
    await runtime.close();
    await rm(folder, { recursive: true, force: true });
  }
});
