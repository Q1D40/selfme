import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LOCAL_ATTACHMENTS_HEADER,
  type UserInput,
} from "../packages/contracts/src/contracts.ts";
import {
  appendMessageDraft,
  inputBody,
  messageReference,
} from "../apps/studio/src/message-actions.ts";

const origin = { runId: "run", conversationId: "chat", id: "input" };
const input: UserInput = {
  runId: "run",
  id: "input",
  createdAt: "",
  kind: "goal",
  text:
    "@甲 看材料" +
    LOCAL_ATTACHMENTS_HEADER +
    '- "/tmp/input.pdf"\n- "/tmp/x.csv"',
  roleMentions: [{ roleId: "alpha", start: 0, end: 2 }],
  revision: 0,
  delivery: "delivered",
};
test("copy uses the full message without the local transport envelope; attachment-only messages use names", () => {
  assert.equal(inputBody(input), "@甲 看材料");
  assert.equal(
    inputBody({ ...input, text: input.text.slice(6) }),
    "input.pdf · x.csv",
  );
  const text = "one\ntwo\n" + "文".repeat(2001);
  assert.equal(inputBody({ ...input, text }), text);
  const ref = messageReference(origin, text);
  assert.equal(ref.excerpt?.length, 2000);
  assert.equal(ref.label.length, 48);
  assert.equal(ref.label.includes("\n"), false);
  assert.equal(ref.runId, "run");
  assert.equal(ref.id, "input");
  assert.equal(
    messageReference(origin, "x".repeat(1998) + "😀ab").excerpt,
    "x".repeat(1998) + "…",
  );
});
test("editing a new copy keeps references, attachments, offset mentions, and the current permissions", () => {
  const source = messageReference(origin, "测试");
  const draft = {
    text: "新草稿",
    attachments: ["/tmp/input.pdf"],
    references: [{ start: 0, end: 3, source }],
    permissionMode: "inherited" as const,
  };
  const next = appendMessageDraft(
    draft,
    { ...input, references: [{ start: 3, end: 6, source }] },
    ["alpha"],
  );
  assert.equal(next.text, "新草稿\n\n@甲 看材料");
  assert.deepEqual(next.roleMentions, [{ roleId: "alpha", start: 5, end: 7 }]);
  assert.deepEqual(next.references, [
    ...draft.references,
    { start: 8, end: 11, source },
  ]);
  assert.deepEqual(next.attachments, ["/tmp/input.pdf", "/tmp/x.csv"]);
  assert.deepEqual(draft.attachments, ["/tmp/input.pdf"]);
  assert.equal(next.permissionMode, draft.permissionMode);
  assert.equal(
    appendMessageDraft({ text: "" }, input, []).roleMentions?.length,
    0,
  );
  assert.throws(
    () => appendMessageDraft({ text: "sent", pendingId: "p" }, input, []),
    /发送/,
  );
  assert.throws(
    () => appendMessageDraft({ text: "a".repeat(24000) }, input, []),
    /过多/,
  );
});
