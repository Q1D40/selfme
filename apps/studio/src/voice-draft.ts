import { composerTextLimit } from "../../../packages/contracts/src/voice-input.ts";
import type { ConversationDraft } from "./conversation-drafts.ts";
import { editRoleMentions } from "./role-mentions.tsx";

export function insertVoiceText(
  draft: ConversationDraft,
  origin: { text: string; caret: number },
  transcript: string,
) {
  const at = draft.text === origin.text ? origin.caret : draft.text.length;
  const protectedText = [
    ...(draft.roleMentions ?? []),
    ...(draft.references ?? []),
  ];
  const caret = protectedText.reduce(
    (position, mark) =>
      position > mark.start && position < mark.end ? mark.end : position,
    at,
  );
  const before = draft.text.slice(0, caret);
  const after = draft.text.slice(caret);
  const needsSpace = (left: string, right: string) =>
    /[\p{L}\p{N}.,!?)]$/u.test(left) &&
    /^[\p{L}\p{N}(@]/u.test(right) &&
    (/[a-z\d.,!?)]$/i.test(left) || /^[a-z\d(]/i.test(right));
  const text = transcript.trim();
  const inserted =
    (needsSpace(before, text) ? " " : "") +
    text +
    (needsSpace(text, after) ? " " : "");
  const nextText = before + inserted + after;
  if (nextText.length > composerTextLimit) return null;
  const nextCaret = before.length + inserted.length;
  return {
    caret: nextCaret,
    draft: {
      ...draft,
      text: nextText,
      roleMentions: editRoleMentions(
        draft.text,
        nextText,
        draft.roleMentions,
        nextCaret,
      ),
      references: editRoleMentions(
        draft.text,
        nextText,
        draft.references,
        nextCaret,
      ),
      pendingId: undefined,
      pendingText: undefined,
    },
  };
}
