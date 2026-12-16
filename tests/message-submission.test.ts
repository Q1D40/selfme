import test from "node:test";
import assert from "node:assert/strict";
import {
  beginSubmission,
  finishSubmission,
  failSubmission,
  restoreSubmission,
  submissionReceipt,
  type MessageSubmission,
} from "../apps/studio/src/message-submission.ts";
import {
  initializeDrafts,
  type ConversationDrafts,
} from "../apps/studio/src/conversation-drafts.ts";
import type { Snapshot } from "../packages/contracts/src/contracts.ts";

const key = "draft:test";
const pending: MessageSubmission = {
  command: {
    type: "conversation.start",
    projectId: null,
    toolId: "codex",
    text: "第一条消息",
    commandId: "11111111-1111-4111-8111-111111111111",
  },
  draftText: "第一条消息",
  attachments: ["/a.png"],
  state: "sending",
};
const original: ConversationDrafts = {
  [key]: {
    text: pending.draftText,
    attachments: pending.attachments,
    projectId: null,
  },
};

test("pending input clears the composer immediately but preserves exact command, text and attachments", () => {
  const next = beginSubmission(original, key, pending);
  assert.equal(next[key].text, "");
  assert.deepEqual(next[key].attachments, []);
  assert.deepEqual(next[key].submission, pending);
  assert.equal(original[key].text, pending.draftText);
  assert.equal(
    beginSubmission(next, key, {
      ...pending,
      command: { ...pending.command, commandId: "duplicate" },
    }),
    next,
  );
});

test("an accepted first send preserves identical later typing and newly added attachments", () => {
  const next = beginSubmission(original, key, pending);
  next[key] = {
    ...next[key],
    text: pending.draftText,
    attachments: ["/later.png"],
  };
  const accepted = finishSubmission(
    next,
    key,
    "conversation:saved",
    pending.command.commandId,
  );
  assert.equal(accepted["conversation:saved"].text, pending.draftText);
  assert.deepEqual(accepted["conversation:saved"].attachments, ["/later.png"]);
  assert.equal(accepted["conversation:saved"].submission, undefined);
  assert.equal(accepted[key].text, "");
  assert.equal(
    finishSubmission(
      accepted,
      key,
      "conversation:saved",
      pending.command.commandId,
    ),
    accepted,
  );
});

test("a failed send restores its original draft without inventing an acceptance", () => {
  const failed = failSubmission(
    beginSubmission(original, key, pending),
    key,
    "11111111-1111-4111-8111-111111111111",
    "cannot connect",
    false,
  );
  assert.equal(failed[key].submission!.state, "failed");
  const restored = restoreSubmission(failed, key);
  assert.equal(restored[key].text, pending.draftText);
  assert.deepEqual(restored[key].attachments, pending.attachments);
  assert.equal(restored[key].pendingId, "11111111-1111-4111-8111-111111111111");
  assert.equal(restored[key].submission, undefined);
});

test("late failures never overwrite newer typing or another request's pending message", () => {
  const next = beginSubmission(original, key, pending);
  next[key] = { ...next[key], text: "继续写的下一条" };
  const failed = failSubmission(
    next,
    key,
    "11111111-1111-4111-8111-111111111111",
    "request timeout",
  );
  assert.equal(failed[key].submission!.state, "unconfirmed");
  assert.equal(restoreSubmission(failed, key), failed);
  assert.equal(failed[key].text, "继续写的下一条");
  assert.deepEqual(failed[key].submission!.command, pending.command);
  assert.equal(failSubmission(failed, key, "another-id", "error"), failed);
});

test("reload preserves both drafts and an exact retry, never automatically resubmits unknown work", () => {
  const queued = beginSubmission(original, key, pending);
  queued[key] = { ...queued[key], text: "后续未发送" };
  const loaded = initializeDrafts(JSON.parse(JSON.stringify(queued)), {
    projectId: null,
    currentKey: key,
  });
  assert.equal(loaded.drafts[key].text, "后续未发送");
  assert.equal(loaded.drafts[key].submission!.state, "unconfirmed");
  assert.deepEqual(loaded.drafts[key].submission!.command, pending.command);
  const corrupted = initializeDrafts(
    {
      [key]: {
        text: "safe",
        submission: {
          ...pending,
          command: { type: "project.archive", projectId: "p", commandId: "x" },
        },
      },
    },
    { projectId: null, currentKey: key },
  );
  assert.equal(corrupted.drafts[key].submission, undefined);
  assert.equal(corrupted.drafts[key].text, "safe");
});

test("the real input receipt reconciles a late acknowledgement, without using arbitrary history", () => {
  const snapshot = {
    runs: [
      {
        id: "run-1",
        conversationId: "saved",
        inputs: [{ id: "11111111-1111-4111-8111-111111111111" }],
      },
    ],
  } as Snapshot;
  const result = submissionReceipt(snapshot, pending)!;
  assert.equal(result.runId, "run-1");
  assert.equal(result.conversationId, "saved");
  assert.equal(
    submissionReceipt(snapshot, {
      ...pending,
      command: {
        type: "conversation.message",
        conversationId: "other",
        text: "第一条消息",
        commandId: "11111111-1111-4111-8111-111111111111",
      },
    }),
    null,
  );
  assert.equal(
    submissionReceipt(snapshot, {
      ...pending,
      command: { ...pending.command, commandId: "not-sent" },
    }),
    null,
  );
});

test("opening and editing the newly accepted conversation before the reply preserves both drafts", () => {
  const next = beginSubmission(original, key, pending);
  next[key].text = "发送后在原位置写的内容";
  next["conversation:saved"] = {
    text: "在刚保存的对话中写的内容",
    attachments: ["/new.png"],
  };
  const result = finishSubmission(
    next,
    key,
    "conversation:saved",
    "11111111-1111-4111-8111-111111111111",
  );
  assert.equal(result[key].text, next[key].text);
  assert.equal(result[key].submission, undefined);
  assert.deepEqual(result["conversation:saved"], next["conversation:saved"]);
});

test("workbench materials survive pending/retry and never enter the following message", () => {
  const material = {
    kind: "file" as const,
    path: "/tmp/selected.md",
    label: "selected.md",
  };
  const command = {
    ...pending.command,
    type: "conversation.start" as const,
    workbenchId: "bid-preparation",
    sampleMaterials: [material],
  };
  const source = {
    [key]: {
      text: pending.draftText,
      projectId: null,
      workbenchId: command.workbenchId,
      sampleMaterials: [material],
    },
  };
  const held = beginSubmission(source, key, { ...pending, command });
  assert.equal(held[key].sampleMaterials, undefined);
  const persisted = initializeDrafts(JSON.parse(JSON.stringify(held)), {
    currentKey: key,
    projectId: null,
  }).drafts;
  assert.deepEqual(persisted[key].submission?.command, command);
  assert.deepEqual(restoreSubmission(persisted, key)[key].sampleMaterials, [
    material,
  ]);
  const newer = {
    ...persisted,
    [key]: { ...persisted[key], attachments: ["/mine.md"] },
  };
  assert.equal(restoreSubmission(newer, key), newer);
  const accepted = finishSubmission(
    persisted,
    key,
    "conversation:accepted",
    command.commandId,
  );
  assert.equal(accepted["conversation:accepted"].sampleMaterials, undefined);
});
