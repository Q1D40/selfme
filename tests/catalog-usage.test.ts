import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  brokenUses,
  catalogUses,
  type UsageScope,
} from "../packages/contracts/src/catalog-usage.ts";
import type { Conversation } from "../packages/contracts/src/contracts.ts";
import {
  resolveWorkbenchBinding,
  type CustomWorkbench,
} from "../packages/contracts/src/workbenches.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

const conversation = (title: string): Conversation => ({
  id: randomUUID(),
  projectId: null,
  title,
  threadId: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

test("current workbench bindings survive template edits, deduplicate expert aliases, and respect local CLI choices", () => {
  const expert = "specialist",
    bench = randomUUID();
  const first = {
    ...conversation("项目复核"),
    expertIds: [expert, "alias"],
    expertMembers: { alias: { expertId: expert, alias: "复核乙" } },
    expertToolOverrides: { alias: "kimi" as const },
  };
  const template: CustomWorkbench = {
    id: bench,
    title: "月末复核",
    description: "月末数字核对",
    category: null,
    materials: "",
    deliverables: "",
    exampleTask: "",
    composition: {
      instructions: { "zh-CN": "先比价", en: "Check quotes" },
      skills: [{ id: "old" }],
      experts: [{ id: expert }],
    },
  };
  const workbench = resolveWorkbenchBinding(bench, {
    revision: 1,
    items: [template],
  })!;
  const scope = {
    conversations: [
      { ...first, workbench },
      {
        ...first,
        id: "archived",
        archivedAt: first.createdAt,
        expertIds: ["alias"],
      },
      { ...first, id: "deleted", deletedAt: first.updatedAt, workbench },
    ],
    workbenches: {
      revision: 2,
      items: [
        {
          ...template,
          composition: { ...template.composition!, skills: [{ id: "new" }] },
        },
      ],
    },
  };
  const uses = (
    kind: "expert" | "workbench" | "skill",
    id: string,
    toolOnly = false,
  ) => catalogUses(scope, { kind, id, toolOnly }).map((row) => row.id);
  assert.deepEqual(uses("expert", expert), [bench, first.id, "archived"]);
  assert.deepEqual(uses("expert", expert, true), [bench, first.id]);
  assert.deepEqual(uses("workbench", bench), [first.id]);
  assert.deepEqual(uses("skill", "old"), [first.id]);
  assert.deepEqual(uses("skill", "new"), [bench]);
});

test("active and queued inputs count once, ended adjustments and past mentions never block removal", () => {
  const chat = conversation("工作中");
  const input = {
    delivery: "delivered" as const,
    references: [
      {
        start: 0,
        end: 3,
        source: { kind: "plugin" as const, id: "p", label: "P" },
      },
    ],
  };
  const scope: UsageScope = {
    conversations: [chat],
    runs: [
      {
        id: "active",
        status: "paused",
        conversationId: chat.id,
        turnId: "now",
        inputs: [input, input],
      },
      {
        id: "old",
        status: "completed",
        turnId: null,
        conversationId: chat.id,
        inputs: [input, { delivery: "queued", queuedSkillIds: ["p:second"] }],
      },
      {
        id: "ended",
        status: "ended",
        turnId: null,
        conversationId: chat.id,
        inputs: [
          {
            ...input,
            delivery: "queued",
            runningMessageState: "adjustment-ended",
            queuedSkillIds: ["other"],
          },
        ],
      },
    ],
  };
  const uses = catalogUses(scope, { kind: "plugin", id: "p" });
  assert.equal(uses.length, 1);
  assert.deepEqual(uses[0].references, ["p", "p:second"]);
  assert.deepEqual(brokenUses(uses, "p", new Set(["p:second"])), []);
  assert.deepEqual(brokenUses(uses, "p", new Set())[0].references, [
    "p:second",
  ]);
  assert.deepEqual(catalogUses(scope, { kind: "skill", id: "other" }), []);
  assert.deepEqual(
    catalogUses(
      {
        ...scope,
        runs: [
          {
            id: "done",
            status: "completed",
            turnId: null,
            conversationId: chat.id,
            inputs: [input],
          },
        ],
      },
      { kind: "plugin", id: "p" },
    ),
    [],
  );
});

test("late references protect standalone skills without blocking plugin reordering, rename or unlink", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "selfme-usage-"));
  const rt = new Runtime(new Store(path.join(dir, "test.sqlite")));
  const c = rt.capabilities;
  const open = async (id?: string) => {
    const editor = (
      await rt.command({
        type: "capabilities.editor.open",
        kind: "plugin",
        mode: id ? "edit" : "new",
        ...(id ? { source: { kind: "entry", id } } : {}),
      })
    ).capabilityEditor!;
    assert.equal(editor.content.kind, "plugin");
    const base = editor.content;
    return {
      base,
      save: async (patch: Partial<typeof base>) =>
        (
          await rt.command({
            type: "capabilities.editor.save",
            id: editor.id,
            content: { ...base, ...patch },
          })
        ).capabilityEntryId!,
    };
  };
  try {
    const child = (slug: string) => ({
      directory: "skills/" + slug,
      definition: {
        kind: "skill" as const,
        slug,
        name: slug,
        summary: "用途",
        instructions: "先检查原件。",
        files: [],
      },
    });
    const a = child("proof-a"),
      b = child("proof-b");
    const owner = await (
      await open()
    ).save({ name: "初审插件", summary: "初审用途", bundledSkills: [a, b] });
    const original = c.get(owner);
    const [first, key] = original.skillRefs!;
    const editing = await open(owner);
    const linked = await (
      await open()
    ).save({ name: "复审插件", summary: "复审用途", skillIds: [key] });
    const remove = () => c.change(key, "remove-custom", c.snapshot().revision);
    const revision = c.snapshot().revision;
    assert.throws(remove, /初审插件/);
    assert.equal(c.snapshot().revision, revision);
    assert.equal(c.get(owner).source!.location, original.source!.location);
    await editing.save({ skillIds: [key, first] });
    const skill = (
      await rt.command({
        type: "capabilities.editor.open",
        kind: "skill",
        mode: "edit",
        source: { kind: "entry", id: key },
      })
    ).capabilityEditor!;
    assert.equal(skill.content.kind, "skill");
    await rt.command({
      type: "capabilities.editor.save",
      id: skill.id,
      content: {
        ...skill.content,
        name: "新名称",
        instructions: "核对新版本。",
      },
    });
    assert.equal(c.get(owner).components![0], key);
    assert.match(c.load(c.get(linked).skillRefs![0]).content, /核对新版本/);
    const manifest = path.join(
      c.get(linked).source!.location,
      "selfme-plugin.json",
    );
    const raw = await readFile(manifest, "utf8");
    await writeFile(
      manifest,
      JSON.stringify({ ...JSON.parse(raw), skillRefs: ["lost"] }),
    );
    assert.equal(c.availability(linked).label, "引用的技能已失效");
    assert.equal(
      c.snapshot().entries.find((e) => e.id === linked)?.availability.available,
      false,
    );
    await writeFile(manifest, raw);
    const template: CustomWorkbench = {
      id: randomUUID(),
      title: "报价复核",
      category: null,
      description: "复核报价",
      materials: "",
      deliverables: "",
      exampleTask: "",
      composition: {
        instructions: { "zh-CN": "核对", en: "Review" },
        skills: [{ id: key }],
        experts: [],
      },
    };
    await rt.command({
      type: "workbench.create",
      workbench: template,
      expectedRevision: 0,
    });
    const workbench = resolveWorkbenchBinding(
      template.id,
      rt.store.workbenches(),
    )!;
    const chat = {
      ...conversation("报价对话"),
      workbench,
      scopeId: randomUUID(),
    };
    rt.store.putProject({
      id: chat.scopeId,
      path: dir,
      name: "独立执行",
      createdAt: chat.createdAt,
      internal: true,
    });
    rt.store.putConversation(chat);
    assert.deepEqual(
      catalogUses(rt.snapshot(), { kind: "skill", id: key }).map(
        (use) => use.id,
      ),
      [template.id, owner, linked, chat.id],
    );
    assert.deepEqual(
      catalogUses(rt.snapshot(), { kind: "plugin", id: owner }),
      [],
    );
    await (await open(owner)).save({ skillIds: [first] });
    c.change(owner, "remove-custom", c.snapshot().revision);
    assert.equal(c.get(first).name, "proof-a");
    await (await open(linked)).save({ skillIds: ["product-writing"] });
    assert.throws(remove, /报价复核/);
    await rt.command({
      type: "workbench.remove",
      id: template.id,
      expectedRevision: 1,
    });
    assert.throws(remove, /报价对话/);
    rt.store.putConversation({ ...chat, workbench: undefined });
    remove();
    assert.throws(() => c.get(key), /已不存在/);
    await assert.rejects(
      rt.command({
        type: "workbench.create",
        workbench: template,
        expectedRevision: 2,
      }),
      /技能不可用/,
    );
    assert.equal(c.availability(linked).available, true);
  } finally {
    await rt.close();
    await rm(dir, { recursive: true, force: true });
  }
});
