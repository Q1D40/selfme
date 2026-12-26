import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  addAnotherExpert,
  agentRoles,
  changeAgentRoles,
  changeRoleToolDefaults,
  expertDefaultTuning,
  roleTuningSchema,
} from "../packages/contracts/src/agent-roles.ts";
import {
  rendererCommandSchema,
  type Conversation,
} from "../packages/contracts/src/contracts.ts";
import { creationContentSchema } from "../packages/contracts/src/creation-drafts.ts";
import {
  resolveRoutedExpert,
  routeExpertMessage,
  updateExpertBindings,
  withoutExpertMembers,
} from "../packages/contracts/src/expert-membership.ts";
import { roleToolDefaults } from "../packages/contracts/src/tool-model-options.ts";

test("role tuning accepts native values and uses omission for inherited fields", () => {
  const conversationId = randomUUID();
  const tuning = { effort: "off", speed: "default" };
  const experts = {
    expertToolOverrides: { research: "codex" },
    expertTuningOverrides: { research: { effort: "high" } },
  };
  for (const command of [
    { type: "role.expert-default", expectedRevision: 0, tool: "codex", tuning },
    {
      type: "conversation.role-tool",
      conversationId,
      roleId: "assistant",
      tool: "codex",
      tuning,
    },
    {
      type: "conversation.experts.add",
      conversationId,
      roleIds: ["research"],
      ...experts,
    },
    {
      type: "conversation.start",
      commandId: randomUUID(),
      text: "Check",
      toolOverride: "codex",
      tuningOverride: tuning,
      expertIds: ["research"],
      ...experts,
    },
  ])
    assert.deepEqual(rendererCommandSchema.parse(command), command);
  for (const invalid of [
    { effort: "inherit" },
    { speed: " inherit " },
    { effort: "not valid" },
    { speed: "x".repeat(81) },
    { model: "unexpected" },
  ])
    assert.equal(roleTuningSchema.safeParse(invalid).success, false);
});

test("assistant tuning follows the selected CLI and expert defaults can opt out and reset", () => {
  const initial = agentRoles(null);
  const { roles } = changeRoleToolDefaults(initial, "codex", {
    type: "role.save",
    expectedRevision: initial.revision,
    role: { ...initial.assistant, tool: "codex", tuning: { effort: "high" } },
  });
  const roster = { expertIds: ["research"] };
  const inherited = routeExpertMessage(roles, roster, "codex", "codex");
  assert.deepEqual(inherited.assistantTuning, { effort: "high" });
  assert.deepEqual(inherited.expertTunings, { research: { effort: "high" } });
  assert.equal(
    routeExpertMessage(roles, roster, "codex", "kimi").assistantTuning,
    undefined,
  );
  const separate = changeAgentRoles(roles, {
    type: "role.expert-default",
    expectedRevision: roles.revision,
    tool: "claude",
    tuning: { speed: "fast" },
  });
  assert.deepEqual(expertDefaultTuning(agentRoles(separate)), {
    speed: "fast",
  });
  const reset = changeAgentRoles(separate, {
    type: "role.expert-default",
    expectedRevision: separate.revision,
    tool: "inherit",
    tuning: separate.expertDefaultTuning,
  });
  assert.equal(reset.expertDefaultTuning, undefined);
  assert.deepEqual(expertDefaultTuning(reset), { effort: "high" });
});

test("a built-in expert and its copy retain independent tuning across reloads", () => {
  const original = agentRoles(null);
  const research = original.experts.find((role) => role.id === "research")!;
  const pinned = agentRoles(
    changeAgentRoles(original, {
      type: "role.save",
      expectedRevision: original.revision,
      role: {
        ...research,
        tool: "codex",
        model: "full",
        tuning: { effort: "low" },
      },
    }),
  );
  const { tool, model, tuning, instructions, summary } = pinned.experts.find(
    (role) => role.id === research.id,
  )!;
  const draft = {
    kind: "expert",
    name: "Copy",
    tool,
    model,
    tuning,
    instructions,
    summary,
  };
  assert.deepEqual(creationContentSchema.parse(draft), draft);
  const cloned = agentRoles(
    changeAgentRoles(pinned, {
      type: "role.clone",
      expectedRevision: pinned.revision,
      sourceRoleId: research.id,
      role: {
        id: "copy",
        name: "Copy",
        tool,
        model,
        tuning,
        instructions,
        summary,
      },
    }),
  );
  const cleared = changeAgentRoles(cloned, {
    type: "role.save",
    expectedRevision: cloned.revision,
    role: { ...research, tool: "kimi" },
  });
  const route = routeExpertMessage(
    cleared,
    { expertIds: [research.id, "copy"] },
    "codex",
    "codex",
  );
  assert.deepEqual(route.expertTools, { research: "kimi", copy: "codex" });
  assert.deepEqual(route.expertModels, { copy: "full" });
  assert.deepEqual(route.expertTunings, { copy: { effort: "low" } });
});

test("queued member tuning stays frozen, including omitted pins, while later members use live settings", () => {
  const roles = agentRoles(null);
  const second = "member-" + randomUUID();
  const members = addAnotherExpert(
    roles,
    { expertIds: ["research"] },
    "research",
    second,
  )!;
  const chat: Conversation = {
    id: randomUUID(),
    title: "Task",
    projectId: null,
    threadId: null,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    ...members,
    toolOverride: "codex",
    tuningOverride: { speed: "priority" },
    ...updateExpertBindings({}, { [second]: "codex" }, undefined, {
      [second]: { effort: "low" },
    }),
  };
  const sent = routeExpertMessage(roles, chat, "codex", "codex");
  chat.tuningOverride!.speed = "default";
  chat.expertTuningOverrides![second].effort = "high";
  assert.deepEqual(sent.assistantTuning, { speed: "priority" });
  assert.deepEqual(sent.expertTunings, { [second]: { effort: "low" } });
  const later = {
    ...chat,
    expertIds: [...members.expertIds, "verification"],
    ...updateExpertBindings(
      chat,
      { research: "codex", verification: "claude" },
      undefined,
      {
        research: { effort: "high" },
        verification: { speed: "fast" },
      },
    ),
  };
  const resolve = (id: string) =>
    resolveRoutedExpert(roles, later, "codex", id, sent);
  assert.equal(resolve("research").tuning, undefined);
  assert.deepEqual(resolve(second).tuning, { effort: "low" });
  assert.deepEqual(resolve("verification").tuning, { speed: "fast" });
  const removed = withoutExpertMembers(later, [second]);
  assert.deepEqual(removed.expertTuningOverrides, {
    research: { effort: "high" },
    verification: { speed: "fast" },
  });
  assert.deepEqual(
    updateExpertBindings(removed, { verification: "inherit", research: "kimi" })
      .expertTuningOverrides,
    undefined,
  );
});

test("automatic fields ignore obsolete CLI-specific overrides", () => {
  const defaults = Object.freeze({
    model: "inherit",
    effort: "high",
    speed: "priority",
  });
  const view = {
    defaults,
    effective: { model: "full" },
    models: [
      {
        value: "full",
        label: "Full",
        efforts: [
          { value: "high", label: "High" },
          { value: "low", label: "Low" },
        ],
        speeds: [
          { value: "default", label: "Standard" },
          { value: "priority", label: "Fast" },
        ],
      },
      {
        value: "small",
        label: "Small",
        aliases: ["mini"],
        efforts: [{ value: "low", label: "Low" }],
      },
    ],
  };
  assert.deepEqual(roleToolDefaults(view, undefined, { effort: "low" }), {
    model: "inherit",
    speed: "inherit",
    effort: "low",
  });
  assert.deepEqual(roleToolDefaults(view, undefined, { speed: "default" }), {
    model: "inherit",
    effort: "inherit",
    speed: "default",
  });
  assert.deepEqual(
    roleToolDefaults(view, "mini", { effort: "low", speed: "priority" }),
    {
      model: "small",
      effort: "low",
      speed: "inherit",
    },
  );
  assert.throws(
    () => roleToolDefaults(view, "missing", { effort: "low" }),
    /未列出/,
  );
});
