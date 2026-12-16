import assert from "node:assert/strict";
import { test } from "node:test";
import { testRun, testSnapshot } from "./fixtures/tasks.ts";
import {
  CompletionAlerts,
  completionAlertWindowMs,
} from "../packages/contracts/src/completion-alerts.ts";
import {
  conversationAttention,
  highestConversationAttention,
} from "../apps/studio/src/activity-bindings.ts";

function completionState() {
  const now = "2026-01-01T00:00:00Z";
  const project = {
    id: "project",
    name: "Example",
    path: "/project",
    createdAt: now,
  };
  const conversations = [
    "current",
    "other",
    "running",
    "pending",
    "failed",
  ].map((id) => ({
    id,
    projectId: project.id,
    title: id,
    threadId: null,
    createdAt: now,
    updatedAt: now,
  }));
  const runs = conversations.map(({ id, projectId }) =>
    testRun({
      conversationId: id,
      projectId,
      toolId: id === "other" ? "claude" : id === "running" ? "kimi" : "codex",
      status:
        id === "other" ? "completed" : id === "failed" ? "failed" : "running",
      prompts:
        id === "pending"
          ? [
              {
                id: "approval",
                kind: "command",
                title: "Check",
                detail: "Run checks",
                revision: 1,
                turnId: "turn",
              },
            ]
          : [],
    }),
  );
  const snapshot = testSnapshot({
    projects: [project],
    conversations,
    runs,
    conversationCompletions: {},
  });
  for (const run of runs) {
    if (run.status !== "completed" && run.status !== "failed") continue;
    snapshot.conversationCompletions![run.conversationId!] = {
      runId: run.id,
      turnId: run.turnId,
      sequence: ++snapshot.sequence,
    };
  }
  return snapshot;
}

test("new results sound once across tools, while stored results restore quietly", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const snapshot = completionState();
  const [current, other, running] = snapshot.conversations;
  const badge: number[] = [];
  let sounds = 0;
  let foreground: string | null = current.id;
  let enabled = true;
  const alerts = new CompletionAlerts({
    soundEnabled: () => enabled,
    foregroundConversation: () => foreground,
    playSound: () => sounds++,
    showBadge: (value) => badge.push(value),
  });
  function result(id: string) {
    const run = snapshot.runs.find((run) => run.conversationId === id)!;
    run.status = "completed";
    snapshot.conversationCompletions![id] = {
      runId: run.id,
      turnId: run.turnId,
      sequence: ++snapshot.sequence,
    };
    alerts.update(snapshot);
  }
  const flush = () => t.mock.timers.tick(completionAlertWindowMs);
  alerts.update(snapshot);
  flush();
  assert.deepEqual(badge, [1]);
  assert.equal(sounds, 0);

  result(current.id);
  flush();
  assert.equal(sounds, 0);

  result(other.id);
  assert.equal(alerts.unreadCount, 2);
  result(running.id);
  flush();
  alerts.update(snapshot);
  flush();
  assert.equal(sounds, 1);

  result(other.id);
  foreground = other.id;
  flush();
  assert.equal(sounds, 1);

  foreground = null;
  result(other.id);
  delete snapshot.conversationCompletions![other.id];
  snapshot.sequence++;
  alerts.update(snapshot);
  flush();
  assert.equal(sounds, 1);

  result(current.id);
  enabled = false;
  alerts.silence();
  flush();
  assert.equal(sounds, 1);

  for (const id of [current.id, running.id]) {
    delete snapshot.conversationCompletions![id];
    snapshot.sequence++;
    alerts.update(snapshot);
  }
  assert.deepEqual(badge, [1, 2, 3, 2, 1, 0]);
});

test("the app summarizes the highest unread or actionable state and ignores archives", () => {
  const snapshot = completionState();
  const [, other, , pending, failed] = snapshot.conversations;
  const state = () =>
    highestConversationAttention(conversationAttention(snapshot).values());
  assert.equal(state(), "pending");
  pending.archivedAt = pending.updatedAt;
  assert.equal(state(), "failed");
  const failure = snapshot.conversationCompletions![failed.id];
  assert.equal(
    highestConversationAttention(
      conversationAttention(snapshot, failure.sequence).values(),
    ),
    "completed",
  );
  delete snapshot.conversationCompletions![failed.id];
  assert.equal(state(), "completed");
  snapshot.projects[0].archivedAt = other.updatedAt;
  assert.equal(state(), undefined);
});
