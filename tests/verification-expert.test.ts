import assert from "node:assert/strict";
import test from "node:test";
import {
  agentRoles,
  builtinExpertName,
  changeAgentRoles,
  expertCardSummary,
  historicalRoleIdentity,
  isBuiltinExpert,
  isCustomExpert,
  namedExperts,
  resolveAgentRole,
  roleDisplayName,
  roleNameAliases,
  type AgentRole,
  type AgentRoles,
} from "../packages/contracts/src/agent-roles.ts";
import { coreCommandSchema } from "../packages/contracts/src/contracts.ts";
import { translateAppText } from "../packages/contracts/src/localization.ts";

const original = agentRoles(null);
const addedIds = [
  "visual-design",
  "creative-planning",
  "workflow-improvement",
] as const;
const addedPresets = addedIds.map((id) =>
  original.experts.find((role) => role.builtin === id)!,
);
const previousPresets = original.experts.filter(
  (role) => !addedPresets.includes(role),
);
const isBuiltinVerification = (role: AgentRole) =>
  role.builtin === "verification";
const verifier = original.experts.find(isBuiltinVerification)!;
const personal = {
  id: "my-verification",
  name: "验收专家副本",
  instructions: "只复验移动端的阅读流程",
  summary: "检查移动端阅读体验。",
  tool: "kimi",
} as const;
const clone = (current: AgentRoles, role = personal) =>
  changeAgentRoles(current, {
    type: "role.clone",
    sourceRoleId: verifier.id,
    expectedRevision: current.revision,
    role,
  });

test("only the tool and model are editable on the verification original", () => {
  const revision = original.revision;
  const switched = changeAgentRoles(original, {
    type: "role.save",
    role: { ...verifier, tool: "kimi" },
    expectedRevision: revision,
  });
  assert.deepEqual(switched.experts.find(isBuiltinVerification), {
    ...verifier,
    tool: "kimi",
  });
  assert.equal(
    resolveAgentRole(
      agentRoles(switched).experts.find(isBuiltinVerification)!,
      "claude",
    ).toolId,
    "kimi",
  );
  const pinned = changeAgentRoles(switched, {
    type: "role.save",
    role: { ...verifier, tool: "kimi", model: "pinned" },
    expectedRevision: switched.revision,
  });
  assert.equal(
    agentRoles(pinned).experts.find(isBuiltinVerification)?.model,
    "pinned",
  );
  const reset = changeAgentRoles(pinned, {
    type: "role.save",
    role: { ...verifier, tool: "inherit" },
    expectedRevision: pinned.revision,
  });
  assert.deepEqual(reset.experts.find(isBuiltinVerification), verifier);
  assert.equal(
    resolveAgentRole(reset.experts.find(isBuiltinVerification)!, "claude")
      .toolId,
    "claude",
  );
  assert.deepEqual(
    switched.experts.filter((role) => !role.builtin),
    original.experts.filter((role) => !role.builtin),
  );
  for (const role of [
    { ...verifier, name: "改名" },
    { ...verifier, summary: "改职责" },
    { ...verifier, instructions: "改指令" },
    { ...verifier, builtin: undefined },
    { ...personal, id: verifier.id },
  ])
    assert.throws(
      () =>
        changeAgentRoles(original, {
          type: "role.save",
          role,
          expectedRevision: revision,
        }),
      /受保护/,
    );
  assert.throws(
    () =>
      changeAgentRoles(original, {
        type: "role.remove",
        roleId: verifier.id,
        expectedRevision: revision,
      }),
    /受保护/,
  );
  assert.throws(
    () =>
      changeAgentRoles(original, {
        type: "role.save",
        role: { ...personal, sourceRoleId: "verification" },
        expectedRevision: revision,
      }),
    /来源无效/,
  );
  assert.throws(
    () =>
      changeAgentRoles(original, {
        type: "role.save",
        role: { ...verifier, id: "other" },
        expectedRevision: revision,
      }),
    /来源无效/,
  );
  assert.throws(
    () =>
      changeAgentRoles(original, {
        type: "role.clone",
        sourceRoleId: "missing",
        role: personal,
        expectedRevision: revision,
      }),
    /可复制/,
  );
  assert.throws(() =>
    coreCommandSchema.parse({
      type: "role.clone",
      sourceRoleId: verifier.id,
      role: { ...personal, builtin: "verification" },
      expectedRevision: revision,
    }),
  );
  assert.throws(() =>
    coreCommandSchema.parse({
      type: "role.clone",
      sourceRoleId: verifier.id,
      role: { ...personal, methodId: "untrusted" },
      expectedRevision: revision,
    }),
  );
  for (const command of [
    {
      type: "role.clone",
      sourceRoleId: verifier.id,
      expectedRevision: revision,
      role: { ...personal, summary: " " },
    },
    {
      type: "role.save",
      expectedRevision: revision,
      role: { ...personal, summary: "" },
    },
  ] as const) {
    assert.throws(() => changeAgentRoles(original, command), {
      message: "请填写专家职责。",
    });
  }
  const current = clone(original);
  assert.throws(() => clone(current), /标识已被使用/);
  assert.throws(
    () =>
      changeAgentRoles(original, {
        type: "role.clone",
        sourceRoleId: verifier.id,
        expectedRevision: revision,
        role: { ...personal, name: translateAppText(verifier.name, "en") },
      }),
    /已有相同名称/,
  );
  assert.throws(
    () =>
      changeAgentRoles(current, {
        type: "role.clone",
        sourceRoleId: verifier.id,
        expectedRevision: revision,
        role: { ...personal, id: "another" },
      }),
    /角色配置已经变化/,
  );
  assert.deepEqual(current.experts.find(isBuiltinVerification), verifier);
  assert.equal(original.experts.length + 1, current.experts.length);
});

test("copies and new executions retain the exact authored instructions, summary and tool", () => {
  const current = clone(original);
  const copy = current.experts.find((role) => role.id === personal.id)!;
  assert.equal(copy.sourceRoleId, "verification");
  assert.equal(isBuiltinVerification(copy), false);
  assert.equal(expertCardSummary(copy), personal.summary);
  assert.notEqual(
    translateAppText(expertCardSummary(verifier), "en"),
    expertCardSummary(verifier),
  );
  const started = resolveAgentRole(copy, "codex");
  assert.equal(started.toolId, "kimi");
  assert.equal(started.instructions, personal.instructions);
  assert.ok(!("workMethod" in started));
  assert.equal(started.summary, personal.summary);
  const builtInRun = resolveAgentRole(verifier, "codex");
  assert.equal(builtInRun.instructions, verifier.instructions);
  assert.equal(builtInRun.workMethod, undefined);
  const edited = changeAgentRoles(current, {
    type: "role.save",
    expectedRevision: current.revision,
    role: {
      id: copy.id,
      name: "自己的专家",
      summary: "核对文件",
      instructions: "按我的办法工作",
      tool: "claude",
    },
  });
  const updated = edited.experts.find((role) => role.id === personal.id)!;
  assert.equal(updated.sourceRoleId, "verification");
  const later = resolveAgentRole(updated, "codex");
  assert.equal(later.workMethod, undefined);
  assert.equal(later.toolId, "claude");
  const reopened = agentRoles(JSON.parse(JSON.stringify(edited)));
  assert.deepEqual(
    reopened.experts.find((role) => role.id === copy.id),
    updated,
  );
  assert.equal(later.instructions, "按我的办法工作");
  assert.equal(started.instructions, personal.instructions);
  assert.equal(expertCardSummary(updated), "核对文件");
  assert.deepEqual(reopened.experts.find(isBuiltinVerification), verifier);
  const removed = changeAgentRoles(edited, {
    type: "role.remove",
    expectedRevision: edited.revision,
    roleId: copy.id,
  });
  assert.deepEqual(removed.experts, original.experts);
  assert.deepEqual(removed.assistant, original.assistant);
});

const oldDuty = "独立复验目标和受影响的既有行为，给出实际证据及可重现的问题。";
function legacy(experts: AgentRole[]) {
  return {
    ...original,
    catalogVersion: 2,
    revision: 9,
    experts: experts.map(({ builtin, summary, sourceRoleId, ...role }) => {
      const current = original.experts.find(
        (preset) => preset.builtin === builtin,
      );
      if (current && current.instructions === role.instructions)
        return {
          ...role,
          instructions: builtin === "verification" ? oldDuty : current.summary!,
        };
      return role;
    }),
  };
}

test("upgrading older catalogs preserves removals, edits, names, role IDs and revision", () => {
  const unchanged = agentRoles(legacy(previousPresets));
  assert.deepEqual(unchanged.experts, original.experts);
  const otherExperts = previousPresets.filter(
    (role) => role.id !== verifier.id,
  );
  const deleted = agentRoles(legacy(otherExperts));
  assert.deepEqual(deleted.experts, [...otherExperts, ...addedPresets]);
  const custom = {
    ...verifier,
    name: "我的专家",
    instructions: "验证我选择的内容",
    tool: "kimi",
  } as const;
  const migrated = agentRoles(legacy([custom, ...otherExperts]));
  const preserved = migrated.experts.find((role) => role.id === verifier.id)!;
  assert.equal(migrated.revision, 9);
  assert.equal(preserved.sourceRoleId, "verification");
  assert.equal(isBuiltinVerification(preserved), false);
  assert.match(preserved.instructions, /已有测试通过、实现者自述/);
  assert.equal(preserved.tool, custom.tool);
  assert.ok(preserved.instructions.startsWith(custom.instructions + "\n\n"));
  assert.equal(preserved.summary, custom.instructions);
  assert.equal(preserved.name, custom.name);
  assert.equal(
    migrated.experts.find(isBuiltinVerification)?.name,
    verifier.name,
  );
  assert.deepEqual(
    migrated.experts.filter(
      (role) => role.builtin && role.builtin !== "verification",
    ),
    [...otherExperts, ...addedPresets],
  );
  assert.deepEqual(
    agentRoles(JSON.parse(JSON.stringify(migrated))),
    JSON.parse(JSON.stringify(migrated)),
  );
  assert.throws(
    () =>
      changeAgentRoles(migrated, {
        type: "role.remove",
        roleId: migrated.experts.find(isBuiltinVerification)!.id,
        expectedRevision: migrated.revision,
      }),
    /受保护/,
  );

  const collisions = agentRoles(
    legacy([
      { ...verifier, tool: "claude", instructions: "只验交付文件" },
      { ...personal, name: "验收专家（内置）", id: "selfme-verification" },
    ]),
  ).experts;
  assert.equal(new Set(collisions.map((role) => role.id)).size, 6);
  assert.equal(new Set(collisions.map((role) => role.name)).size, 6);
  assert.equal(collisions[0].name, verifier.name);
  assert.ok(collisions.find(isBuiltinVerification));

  // Catalog v1 had just the three original roles; add v2's new ones exactly
  // once, while honoring a previously removed research role and a CLI preference.
  const v1 = agentRoles({
    ...legacy([{ ...verifier, tool: "claude" }]),
    catalogVersion: 1,
  });
  assert.equal(v1.experts.length, 13);
  assert.ok(
    v1.experts.every(
      (r) => r.builtin !== "research" && r.builtin !== "implementation",
    ),
  );
  assert.deepEqual(v1.experts.find(isBuiltinVerification), {
    ...verifier,
    tool: "claude",
  });
  assert.ok(v1.experts.every(isBuiltinExpert));
  assert.deepEqual(
    agentRoles(JSON.parse(JSON.stringify(v1))),
    JSON.parse(JSON.stringify(v1)),
  );
});

test("catalog v3 copies migrate the old optional method exactly once and preserve the full editable brief", () => {
  const longBrief = "核".repeat(2400);
  const copies = [
    {
      ...personal,
      name: "带方法",
      sourceRoleId: "verification",
      instructions: longBrief,
      summary: undefined,
      methodId: "verification",
    },
    {
      ...personal,
      id: "duty-only",
      name: "已停用方法",
      sourceRoleId: "verification",
      instructions: "仅验证日期",
      summary: undefined,
    },
  ];
  const old = {
    ...original,
    catalogVersion: 3,
    experts: [
      {
        ...verifier,
        instructions: oldDuty,
        methodId: "verification",
        summary: undefined,
      },
      ...copies,
    ],
  };
  const current = agentRoles(old);
  const [builtIn, attached, detached] = current.experts;
  assert.deepEqual(builtIn, verifier);
  assert.equal(current.catalogVersion, 6);
  assert.ok(attached.instructions.startsWith(longBrief + "\n\n"));
  assert.match(attached.instructions, /证据足以回答就收尾/);
  assert.equal(attached.summary?.length, 240);
  assert.ok(attached.summary?.endsWith("…"));
  assert.equal(detached.instructions, copies[1].instructions);
  assert.equal(detached.summary, copies[1].instructions);
  assert.ok(current.experts.every((role) => !("methodId" in role)));
  assert.deepEqual(
    agentRoles(JSON.parse(JSON.stringify(current))).experts,
    current.experts,
  );
  assert.deepEqual(
    agentRoles({ ...old, experts: copies }).experts,
    current.experts.slice(1),
  );
  assert.deepEqual(
    agentRoles({
      ...current,
      experts: [
        { ...builtIn, instructions: "先前发布的内置指令", tool: "kimi" },
        attached,
        detached,
      ],
    }).experts,
    [{ ...verifier, tool: "kimi" }, attached, detached],
  );
});

test("every pre-v6 catalog gains the three new originals once without claiming old personal roles or mentions", () => {
  const tr = (text: string) => translateAppText(text, "en");
  const [visual, creative, workflow] = addedPresets;
  const existing: AgentRole[] = [
    { ...personal, id: visual.id, name: visual.name },
    { ...personal, id: creative.id, name: tr(creative.name), tool: "qwen" },
    { ...personal, id: workflow.id, name: "文件", tool: "claude" },
    {
      ...personal,
      id: "selfme-visual-design",
      name: tr(visual.name) + " (built-in)",
    },
  ];
  for (const catalogVersion of [0, 1, 2, 3, 4, 5]) {
    const retained = { ...verifier, tool: "kimi" } as const;
    const stored = [
      catalogVersion === 5 ? retained : legacy([retained]).experts[0],
      ...existing,
    ];
    const upgraded = agentRoles({
      ...original,
      revision: 17,
      catalogVersion,
      experts: stored,
    });
    assert.equal(upgraded.catalogVersion, 6);
    assert.equal(upgraded.revision, 17);
    assert.deepEqual(upgraded.experts.slice(0, stored.length), [
      retained,
      ...existing,
    ]);
    assert.ok(upgraded.experts.every((role) => role.builtin !== "research"));
    assert.deepEqual(
      upgraded.experts.slice(-3).map((role) => role.builtin),
      addedIds,
    );
    assert.deepEqual(
      agentRoles(JSON.parse(JSON.stringify(upgraded))),
      upgraded,
    );
    for (const entry of existing) {
      const role = upgraded.experts.find((role) => role.id === entry.id)!;
      assert.ok(isCustomExpert(role));
      assert.equal(
        roleDisplayName(resolveAgentRole(role, "codex"), tr, upgraded.experts),
        entry.name,
      );
      assert.deepEqual(namedExperts(upgraded.experts, entry.name), [role]);
    }
    const [newVisual, newCreative, newWorkflow] = upgraded.experts.slice(-3);
    assert.deepEqual(
      [newVisual.id, newVisual.name],
      ["selfme-visual-design-2", visual.name + "（内置 2）"],
    );
    assert.deepEqual(
      [newCreative.id, newCreative.name],
      ["selfme-creative-planning", creative.name + "（内置）"],
    );
    assert.deepEqual(
      [newWorkflow.id, newWorkflow.name],
      ["selfme-workflow-improvement", workflow.name],
    );
    for (const preset of [newVisual, newCreative, newWorkflow]) {
      assert.deepEqual(
        namedExperts(upgraded.experts, roleDisplayName(preset, tr)),
        [preset],
      );
      assert.equal(resolveAgentRole(preset, "codex").builtin, preset.builtin);
    }
    const edited = changeAgentRoles(upgraded, {
      type: "role.save",
      expectedRevision: 17,
      role: { ...existing[2], instructions: "仍按自己的要求工作。" },
    });
    const removed = changeAgentRoles(edited, {
      type: "role.remove",
      expectedRevision: 18,
      roleId: workflow.id,
    });
    assert.ok(removed.experts.some((role) => role.builtin === workflow.id));
    assert.equal(
      roleDisplayName({ id: workflow.id, name: "文件" }, tr, removed.experts),
      "文件",
    );
  }
  // An old snapshot can outlive a personal role removed before the upgrade,
  // leaving its ID available to the new catalog.
  const upgraded = agentRoles({ ...original, catalogVersion: 5, experts: [] });
  assert.deepEqual(upgraded.experts, addedPresets);
  for (const role of addedPresets) {
    const oldPersonalRole = { id: role.id, name: "文件" };
    assert.equal(
      roleDisplayName(oldPersonalRole, tr, upgraded.experts),
      "文件",
    );
    assert.deepEqual(
      roleNameAliases(historicalRoleIdentity(oldPersonalRole, role)),
      ["文件"],
    );
    assert.deepEqual(roleNameAliases(historicalRoleIdentity(role, role)), [
      role.name,
      tr(role.name),
    ]);
  }
});

test("natural-language addressing distinguishes the copy from its template", () => {
  const all = clone(original).experts;
  assert.deepEqual(
    namedExperts(all, "请验收专家副本检查").map((role) => role.id),
    [personal.id],
  );
  assert.deepEqual(
    namedExperts(all, "请验收专家副本检查，然后由验收专家复核").map(
      (role) => role.id,
    ),
    [verifier.id, personal.id],
  );
  assert.deepEqual(
    namedExperts(all, "验收专家副本检查", true).map((role) => role.id),
    [personal.id],
  );
  assert.deepEqual(namedExperts(all, "这次不用检查"), []);
});

test("a copy's own name survives locale changes, renaming, and removal from the catalog", () => {
  const toEnglish = (text: string) => translateAppText(text, "en");
  const current = changeAgentRoles(original, {
    type: "role.clone",
    sourceRoleId: verifier.id,
    expectedRevision: original.revision,
    role: { ...personal, name: "文件" },
  });
  const copy = current.experts.find((role) => role.id === personal.id)!;
  const captured = resolveAgentRole(copy, "codex");
  assert.notEqual(toEnglish(copy.name), copy.name);
  assert.equal(roleDisplayName(copy, toEnglish), "文件");
  assert.equal(roleDisplayName(captured, toEnglish, []), "文件");
  assert.deepEqual(namedExperts(current.experts, "让文件检查一下"), [copy]);
  assert.deepEqual(namedExperts(current.experts, toEnglish(copy.name)), []);
  assert.equal(roleDisplayName(verifier, toEnglish), "Verification expert");
  const renamed = changeAgentRoles(current, {
    type: "role.save",
    expectedRevision: current.revision,
    role: { ...copy, name: "新名称" },
  });
  assert.equal(roleDisplayName(captured, toEnglish, renamed.experts), "文件");
  const olderSnapshot = { id: copy.id, name: "文件" };
  assert.equal(
    roleDisplayName(olderSnapshot, toEnglish, renamed.experts),
    "文件",
  );
});

test("a directly created expert keeps its authored name, introduction and execution instructions independently", () => {
  const tr = (text: string) => translateAppText(text, "en");
  const input = {
    id: "reading-guide",
    name: "文件",
    summary: "最近使用",
    instructions: "按页核对首次阅读步骤。\n请给出页码。",
    tool: "kimi",
  } as const;
  const created = changeAgentRoles(original, {
    type: "role.save",
    expectedRevision: 0,
    role: input,
  });
  const role = agentRoles(JSON.parse(JSON.stringify(created))).experts.find(
    (expert) => expert.id === input.id,
  )!;
  assert.deepEqual(role, input);
  assert.ok(isCustomExpert(role));
  assert.equal(isCustomExpert(original.assistant), false);
  assert.ok(original.experts.every((expert) => !isCustomExpert(expert)));
  assert.notEqual(tr(input.name), input.name);
  assert.equal(roleDisplayName(role, tr), input.name);
  assert.equal(expertCardSummary(role), input.summary);
  assert.deepEqual(namedExperts(created.experts, tr(input.name)), []);
  assert.deepEqual(namedExperts(created.experts, input.name), [role]);
  const snapshot = resolveAgentRole(role, "codex");
  const updated = changeAgentRoles(created, {
    type: "role.save",
    expectedRevision: 1,
    role: {
      ...role,
      name: "笔记",
      summary: "整理步骤",
      instructions: "逐条核对",
      tool: "inherit",
    },
  });
  const current = updated.experts.at(-1)!;
  assert.equal(resolveAgentRole(current, "claude").toolId, "claude");
  assert.equal(snapshot.instructions, input.instructions);
  assert.equal(snapshot.toolId, input.tool);
  const removed = changeAgentRoles(updated, {
    type: "role.remove",
    expectedRevision: 2,
    roleId: current.id,
  });
  assert.deepEqual(removed.experts, original.experts);
  assert.equal(roleDisplayName(snapshot, tr, removed.experts), input.name);
  for (const update of [
    { summary: " " },
    { instructions: "" },
    { name: tr(original.experts[0].name) },
  ]) {
    assert.throws(() =>
      changeAgentRoles(created, {
        type: "role.save",
        expectedRevision: 1,
        role: { ...role, ...update },
      }),
    );
  }
});

test("legacy custom roles receive a short introduction while retaining full instructions and their own identity", () => {
  const duty = "字".repeat(238) + "🚀继续\n第二行也要保留。";
  const legacyRole = {
    id: "long-reviewer",
    name: "文件",
    instructions: duty,
    tool: "inherit",
  } as const;
  const earlier = { ...original, experts: [verifier, legacyRole], revision: 8 };
  const upgraded = agentRoles(earlier);
  const custom = upgraded.experts.at(-1)!;
  assert.equal(custom.instructions, duty);
  assert.equal(custom.summary, "字".repeat(238) + "…");
  assert.equal(upgraded.revision, earlier.revision);
  assert.deepEqual(agentRoles(JSON.parse(JSON.stringify(upgraded))), upgraded);
  const fromOldClient = changeAgentRoles(original, {
    type: "role.save",
    expectedRevision: 0,
    role: legacyRole,
  });
  assert.deepEqual(fromOldClient.experts.at(-1), custom);
  const edited = changeAgentRoles(upgraded, {
    type: "role.save",
    expectedRevision: 8,
    role: { ...custom, summary: "自己填写的职责" },
  });
  const oldUpdate = changeAgentRoles(edited, {
    type: "role.save",
    expectedRevision: 9,
    role: { ...legacyRole, instructions: "仅使用新指令" },
  });
  assert.equal(oldUpdate.experts.at(-1)?.summary, "自己填写的职责");
  assert.equal(oldUpdate.experts.at(-1)?.instructions, "仅使用新指令");
});

test("every catalog preset has an independent, protected original and freely editable copies", () => {
  assert.equal(original.experts.length, 15);
  assert.deepEqual(
    original.experts.slice(-3).map((role) => role.builtin),
    addedIds,
  );
  const duties = new Set<string>(),
    instructions = new Set<string>();
  for (const preset of original.experts) {
    assert.ok(isBuiltinExpert(preset));
    assert.equal(preset.builtin, preset.id);
    assert.equal(builtinExpertName(preset.builtin!), preset.name);
    assert.ok(
      preset.summary && preset.instructions.length > preset.summary.length,
    );
    duties.add(preset.summary);
    instructions.add(preset.instructions);
    const current = changeAgentRoles(original, {
      type: "role.save",
      expectedRevision: 0,
      role: { ...preset, tool: "kimi" },
    });
    const template = current.experts.find((role) => role.id === preset.id)!;
    assert.deepEqual(template, { ...preset, tool: "kimi" });
    assert.throws(
      () =>
        changeAgentRoles(current, {
          type: "role.remove",
          expectedRevision: 1,
          roleId: template.id,
        }),
      /受保护/,
    );
    for (const edit of [
      { name: "篡改" },
      { summary: "篡改" },
      { instructions: "篡改" },
      { builtin: undefined },
    ]) {
      assert.throws(
        () =>
          changeAgentRoles(current, {
            type: "role.save",
            expectedRevision: 1,
            role: { ...template, ...edit },
          }),
        /受保护/,
      );
    }
    const first = changeAgentRoles(current, {
      type: "role.clone",
      expectedRevision: 1,
      sourceRoleId: template.id,
      role: {
        id: "first-copy",
        name: "我的" + template.name,
        summary: template.summary,
        instructions: template.instructions,
        tool: template.tool,
      },
    });
    const fork = first.experts.at(-1)!;
    assert.equal(fork.sourceRoleId, template.builtin);
    const second = changeAgentRoles(first, {
      type: "role.clone",
      expectedRevision: 2,
      sourceRoleId: fork.id,
      role: {
        id: "second-copy",
        name: "自选角色",
        summary: "用户职责",
        instructions: "我的具体做法。",
        tool: "qwen",
      },
    });
    const person = agentRoles(JSON.parse(JSON.stringify(second))).experts.at(
      -1,
    )!;
    assert.equal(person.sourceRoleId, template.builtin);
    assert.ok(isCustomExpert(person));
    assert.deepEqual(resolveAgentRole(person, "codex"), {
      id: person.id,
      name: "自选角色",
      summary: "用户职责",
      instructions: "我的具体做法。",
      toolId: "qwen",
      sourceRoleId: template.builtin,
    });
    assert.deepEqual(
      second.experts.find((role) => role.id === preset.id),
      template,
    );
  }
  assert.equal(duties.size, 15);
  assert.equal(instructions.size, 15);
});

test("v4 retains edited preset identities and English mentions, deleted roles, collision-safe originals and CLI-only preferences", () => {
  const tr = (text: string) => translateAppText(text, "en");
  const research = original.experts.find((r) => r.id === "research")!;
  const unmodified = original.experts.find((r) => r.id === "architecture")!;
  const renamed = original.experts.find((r) => r.id === "implementation")!;
  const foreignName = tr(research.name) + " (built-in)";
  const writable = {
    id: research.id,
    name: research.name,
    instructions: "沿老项目的调研口径工作。",
    tool: "kimi",
  } as const;
  const source = {
    ...original,
    catalogVersion: 4,
    revision: 12,
    experts: [
      writable,
      {
        id: unmodified.id,
        name: unmodified.name,
        instructions: unmodified.summary!,
        tool: "claude",
      },
      {
        id: renamed.id,
        name: "定制交付",
        instructions: renamed.summary!,
        tool: "inherit",
      },
      {
        id: "selfme-research",
        name: foreignName,
        instructions: "已有个人指令",
        tool: "inherit",
      },
    ],
  };
  const migrated = agentRoles(source);
  assert.equal(migrated.revision, 12);
  assert.equal(migrated.experts.length, 9);
  assert.deepEqual(
    migrated.experts.find((r) => r.id === unmodified.id),
    { ...unmodified, tool: "claude" },
  );
  assert.deepEqual(
    migrated.experts.filter(
      (r) => r.id === "documentation" || r.builtin === "documentation",
    ),
    [],
  );
  const personal = migrated.experts.find((r) => r.id === research.id)!;
  const standard = migrated.experts.find((r) => r.builtin === "research")!;
  assert.equal(personal.instructions, writable.instructions);
  assert.equal(personal.name, writable.name);
  assert.equal(personal.sourceRoleId, "research");
  assert.equal(personal.tool, "kimi");
  assert.equal(personal.legacyAlias, tr(research.name));
  assert.equal(standard.id, "selfme-research-2");
  assert.equal(standard.name, research.name + "（内置 2）");
  assert.equal(
    roleDisplayName(standard, tr),
    tr(research.name) + " (built-in 2)",
  );
  assert.equal(
    roleDisplayName(resolveAgentRole(standard, "codex"), tr, []),
    tr(research.name) + " (built-in 2)",
  );
  const oldSnapshot = {
    id: writable.id,
    name: writable.name,
    instructions: writable.instructions,
    toolId: writable.tool,
  };
  assert.equal(
    roleDisplayName(oldSnapshot, tr, migrated.experts),
    writable.name,
  );
  assert.equal(oldSnapshot.instructions, writable.instructions);
  assert.deepEqual(namedExperts(migrated.experts, tr(research.name)), [
    personal,
  ]);
  assert.deepEqual(
    namedExperts(migrated.experts, roleDisplayName(standard, tr)),
    [standard],
  );
  assert.deepEqual(
    migrated.experts.find((r) => r.id === renamed.id)?.sourceRoleId,
    "implementation",
  );
  assert.deepEqual(
    agentRoles(JSON.parse(JSON.stringify(migrated))),
    JSON.parse(JSON.stringify(migrated)),
  );
  const aliasedCopy = changeAgentRoles(migrated, {
    type: "role.clone",
    sourceRoleId: standard.id,
    expectedRevision: 12,
    role: { ...writable, id: "copy-from-alias", name: "复制", summary: "职责" },
  });
  assert.equal(aliasedCopy.experts.at(-1)?.sourceRoleId, "research");
  const updated = changeAgentRoles(aliasedCopy, {
    type: "role.save",
    expectedRevision: 13,
    role: { ...personal, name: "自己取的名字" },
  });
  assert.equal(
    updated.experts.find((r) => r.id === personal.id)?.legacyAlias,
    undefined,
  );
  assert.deepEqual(namedExperts(updated.experts, tr(research.name)), []);
});
