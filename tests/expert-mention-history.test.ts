import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { recentMentionedExpertIds } from "../packages/contracts/src/agent-roles.ts";
import type { UserInput } from "../packages/contracts/src/contracts.ts";
import { Store } from "../packages/engine/src/store.ts";

const start = "2026-12-01T00:00:00.000Z";

function input(id: string, minute: number, ...roles: string[]): UserInput {
  const tokens = roles.map((role) => "@" + role);
  let offset = 0;
  return {
    id,
    runId: "task",
    kind: "goal",
    revision: 1,
    delivery: "delivered",
    createdAt: new Date(Date.parse(start) + minute * 60000).toISOString(),
    text: tokens.join(" "),
    roleMentions: roles.map((roleId, index) => {
      const start = offset;
      const end = start + tokens[index].length;
      offset = end + 1;
      return { roleId, start, end };
    }),
  };
}

test("recent expert mentions use actual delivered addresses from this conversation in message order", () => {
  const runs = [
    {
      id: "task",
      conversationId: "chat",
      inputs: [
        input("first", 1, "documentation", "review"),
        input("last", 3, "review", "analysis", "review", "assistant"),
        { ...input("queued", 4, "planning"), delivery: "queued" as const },
        {
          ...input("plain", 5),
          text: "Ask @research about this",
          expertRoleId: "research",
        },
      ],
    },
    {
      id: "older-task",
      conversationId: "chat",
      inputs: [input("middle", 2, "architecture")],
    },
    {
      id: "delegated",
      conversationId: "chat",
      agent: {
        id: "sub",
        rootRunId: "task",
        access: "read" as const,
      },
      inputs: [input("assistant-instruction", 6, "research")],
    },
    { id: "another-chat", inputs: [input("other", 7, "verification")] },
  ];
  assert.deepEqual(recentMentionedExpertIds(runs, "chat"), [
    "review",
    "analysis",
    "architecture",
    "documentation",
  ]);
  assert.deepEqual(recentMentionedExpertIds(runs, "another-chat"), [
    "verification",
  ]);
  assert.deepEqual(recentMentionedExpertIds(runs), []);
});

test("reopening the store retains delivered mentions from failed tasks; a waiting input joins only on delivery", (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "selfme-mentions-"));
  const file = path.join(directory, "state.sqlite");
  let store = new Store(file);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.putProject({
    id: "project",
    name: "Project",
    path: directory,
    createdAt: start,
  });
  store.putRun({
    id: "task",
    projectId: "project",
    conversationId: "chat",
    revision: 1,
    status: "failed",
    goal: "investigate",
    threadId: null,
    turnId: null,
    createdAt: start,
    updatedAt: start,
    summary: "",
    error: "execution failed",
    continuationCount: 0,
    emptyContinuations: 0,
    question: null,
    prompts: [],
    handoff: null,
  });
  store.putInput(input("first", 0, "review"));
  const pending = input("follow-up", 2, "analysis");
  store.putInput({ ...pending, kind: "supplement", delivery: "queued" });
  store.close();
  store = new Store(file);
  assert.deepEqual(recentMentionedExpertIds(store.views(), "chat"), ["review"]);
  store.putInput({ ...pending, kind: "supplement", delivery: "delivered" });
  assert.deepEqual(recentMentionedExpertIds(store.views(), "chat"), [
    "analysis",
    "review",
  ]);
});
