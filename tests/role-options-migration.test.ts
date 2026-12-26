import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Store } from "../packages/engine/src/store.ts";
import { ToolSettingsService } from "../packages/engine/src/tool-settings.ts";
import { AGENT_TOOL_IDS } from "../packages/contracts/src/ui-services.ts";
import { routeExpertMessage } from "../packages/contracts/src/expert-membership.ts";
import { keepLocalToolInstallations } from "../packages/engine/src/backup-data.ts";

test("a tool preference moves once to binding owners and frozen deliveries, not their followers", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "selfme-options-"));
  const file = path.join(root, "selfme.db");
  let store = new Store(file);
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const now = new Date().toISOString();
  const projectId = randomUUID();
  const id = randomUUID();
  const runId = randomUUID();
  const pendingId = randomUUID();
  store.putProject({
    id: projectId,
    name: "Example",
    path: root,
    createdAt: now,
  });
  const roles = store.agentRoles();
  const fixed = roles.experts.find((e) => e.id === "research")!;
  fixed.tool = "claude";
  fixed.model = "chosen";
  fixed.tuning = { effort: "low" };
  roles.assistantConfigured = true;
  roles.assistant.tuning = { speed: "default" };
  roles.expertDefaultTool = "qwen";
  store.putPreference("agent.roles.v1", roles);
  for (const tool of AGENT_TOOL_IDS) {
    store.putPreference(
      tool === "codex" ? "tool-settings.v1" : "tool-settings.v1." + tool,
      {
        mode: "manual",
        path: path.join(root, tool),
        defaults: {
          model: tool + "-saved",
          effort: "high",
          speed: tool === "codex" ? "priority" : "inherit",
        },
      },
    );
  }
  const chat = {
    id,
    projectId,
    title: "Example",
    threadId: null,
    createdAt: now,
    updatedAt: now,
    expertIds: ["research", "verification"],
  };
  store.putConversation(chat);
  const pinned = randomUUID();
  store.putConversation({
    ...chat,
    id: pinned,
    toolOverride: "codex",
    tuningOverride: { effort: "persistent" },
    expertToolOverrides: { verification: "kimi" },
    archivedAt: now,
  });
  store.putRun({
    id: runId,
    projectId,
    goal: "Example",
    conversationId: id,
    revision: 0,
    status: "completed",
    threadId: null,
    turnId: null,
    createdAt: now,
    updatedAt: now,
    summary: "done",
    error: null,
    continuationCount: 0,
    emptyContinuations: 0,
    question: null,
    prompts: [],
    handoff: null,
  });
  const historical = store.run(runId);
  store.putPendingRunningMessage({
    id: pendingId,
    afterRunId: runId,
    state: "queued",
    text: "Queued",
    draft: { text: "Queued" },
    createdAt: now,
    routing: {
      assistantTool: "minimax",
      expertTools: { research: "grok", verification: "dsh" },
      expertModels: { verification: "custom" },
    },
  });
  store.close();
  store = new Store(file);
  const current = store.agentRoles();
  assert.equal(current.revision, roles.revision + 1);
  assert.equal(current.assistant.model, "codex-saved");
  assert.deepEqual(current.assistant.tuning, {
    effort: "high",
    speed: "default",
  });
  assert.equal(current.expertDefaultModel, "qwen-saved");
  assert.deepEqual(current.expertDefaultTuning, { effort: "high" });
  const routed = routeExpertMessage(
    current,
    store.conversation(id),
    "codex",
    "codex",
  );
  assert.equal(routed.assistantModel, "codex-saved");
  assert.deepEqual(routed.expertModels, {
    research: "chosen",
    verification: "qwen-saved",
  });
  assert.deepEqual(routed.expertTunings, {
    research: { effort: "low" },
    verification: { effort: "high" },
  });
  assert.equal(store.conversation(id).toolOverride, undefined);
  assert.equal(
    current.experts.find((e) => e.id === "verification")!.model,
    undefined,
  );
  const local = store.conversation(pinned);
  assert.equal(local.updatedAt, now);
  assert.equal(local.modelOverride, "codex-saved");
  assert.deepEqual(local.tuningOverride, {
    effort: "persistent",
    speed: "priority",
  });
  assert.deepEqual(local.expertModelOverrides, { verification: "kimi-saved" });
  assert.deepEqual(store.run(runId), historical);
  const queue = store.pendingRunningMessage(pendingId)!.routing!;
  assert.equal(queue.assistantModel, "minimax-saved");
  assert.deepEqual(queue.assistantTuning, { effort: "high" });
  assert.deepEqual(queue.expertModels, {
    research: "grok-saved",
    verification: "custom",
  });
  assert.deepEqual(queue.expertTunings, {
    research: { effort: "high" },
    verification: { effort: "high" },
  });
  for (const tool of AGENT_TOOL_IDS) {
    const settings = new ToolSettingsService(store, () => {}, tool);
    assert.equal(settings.executable(), path.join(root, tool));
    assert.deepEqual(settings.forRole(), {
      model: "inherit",
      effort: "inherit",
      speed: "inherit",
    });
    assert.equal("defaults" in settings.read(), false);
  }
  delete current.assistant.model;
  delete current.assistant.tuning;
  store.putPreference("agent.roles.v1", current);
  store.close();
  store = new Store(file);
  assert.deepEqual(store.agentRoles(), current);
  assert.deepEqual(store.pendingRunningMessage(pendingId)!.routing, queue);
});

test("restoring a legacy backup migrates the backup selection and keeps only the local executable", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "selfme-role-backup-"));
  const here = path.join(root, "here.db"),
    there = path.join(root, "there.db");
  const own = path.join(root, "codex");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of [here, there]) {
    const s = new Store(file);
    s.putPreference("tool-settings.v1", {
      mode: file === here ? "manual" : "auto",
      path: file === here ? own : "",
      defaults: {
        model: file === here ? "local" : "incoming",
        effort: "inherit",
        speed: "inherit",
      },
    });
    if (file === here)
      s.putPreference("tool-settings.v1.claude", {
        mode: "manual",
        path: path.join(root, "claude"),
        defaults: {
          model: "old-selection",
          effort: "inherit",
          speed: "inherit",
        },
      });
    s.close();
  }
  keepLocalToolInstallations(here, there);
  const restored = new Store(there);
  try {
    assert.deepEqual(restored.preference("tool-settings.v1"), {
      mode: "manual",
      path: own,
    });
    assert.deepEqual(restored.preference("tool-settings.v1.claude"), {
      mode: "manual",
      path: path.join(root, "claude"),
    });
    assert.equal(restored.agentRoles().assistant.model, "incoming");
  } finally {
    restored.close();
  }
});
