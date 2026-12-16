import assert from "node:assert/strict";
import test from "node:test";
import { insertVoiceText } from "../apps/studio/src/voice-draft.ts";
import {
  composerTextLimit,
  validVoiceAudio,
  voiceMaxBytes,
} from "../packages/contracts/src/voice-input.ts";

test("dictation at a caret preserves the mention and its identity", () => {
  const draft = {
    text: "Ask @Reviewer",
    roleMentions: [{ roleId: "reviewer", start: 4, end: 13 }],
  };
  const insertion = insertVoiceText(
    draft,
    { text: draft.text, caret: 9 },
    "about the draft",
  );
  assert.equal(insertion?.draft.text, "Ask @Reviewer about the draft");
  assert.deepEqual(insertion?.draft.roleMentions, draft.roleMentions);
});

test("dictation arriving after edits keeps the latest text, references and attachments", () => {
  const draft = {
    text: "First, review the revised notes.",
    attachments: ["/project/notes.md"],
    workbenchId: "workbench",
    pendingId: "old-send",
  };
  const insertion = insertVoiceText(
    draft,
    { text: "Review the notes.", caret: 0 },
    "Then outline the next steps.",
  );
  assert.equal(
    insertion?.draft.text,
    "First, review the revised notes. Then outline the next steps.",
  );
  assert.deepEqual(insertion?.draft.attachments, draft.attachments);
  assert.equal(insertion?.draft.workbenchId, "workbench");
  assert.equal(insertion?.draft.pendingId, undefined);
});

test("dictation observes the normal input and audio size limits", () => {
  const text = "字".repeat(composerTextLimit);
  assert.equal(
    insertVoiceText({ text }, { text, caret: text.length }, "新内容"),
    null,
  );
  assert.equal(validVoiceAudio(new Uint8Array(0)), false);
  assert.equal(validVoiceAudio(new Uint8Array(3)), false);
  assert.equal(validVoiceAudio(new Uint8Array(voiceMaxBytes + 2)), false);
  assert.equal(validVoiceAudio(new Uint8Array(voiceMaxBytes)), true);
});
