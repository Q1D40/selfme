import { z } from "zod";

const id = z.string().uuid();
export const discussionScopeSchema = z
  .object({ kind: z.enum(["project", "conversation"]), id })
  .strict();
export type DiscussionScope = z.infer<typeof discussionScopeSchema>;
export const discussionFocusSchema = z.object({ noteId: id }).strict();
export type DiscussionFocus = z.infer<typeof discussionFocusSchema>;

export interface DiscussionReference {
  runId: string;
  type: "input" | "item";
  id: string;
}

export interface DiscussionDecision {
  summary?: string;
  needsImplementation: boolean;
  source?: DiscussionReference;
}

export interface DiscussionImplementation {
  summary: string;
  at: string;
  source?: DiscussionReference;
}

export interface DiscussionNote {
  id: string;
  scope: DiscussionScope;
  title: string;
  source: {
    conversationId: string;
    runId: string;
    inputId: string;
    text: string;
  };
  discussedAt: string | null;
  revision?: number;
  decision?: DiscussionDecision;
  implementation?: DiscussionImplementation;
}

export const discussionStatusLabels = {
  pending: "待讨论",
  discussed: "已讨论",
  "awaiting implementation": "待落实",
  implemented: "已落实",
} as const;

export function discussionNoteStatus(
  note: DiscussionNote,
): keyof typeof discussionStatusLabels {
  if (note.implementation) return "implemented";
  if (!note.discussedAt) return "pending";
  return note.decision?.needsImplementation
    ? "awaiting implementation"
    : "discussed";
}

export function discussionPlainText(text: string): string {
  return text.replace(/[\\\x60*_{}\[\]<>#!|~&]/gu, "\\$&");
}

export function discussionStatusReply(
  note: DiscussionNote,
  language: "zh-CN" | "en",
  explain = false,
): string {
  const status = discussionNoteStatus(note);
  const title = discussionPlainText(note.title);
  if (language === "en") {
    const replies = {
      pending: `“${title}” is still on the pending discussion list.`,
      discussed: `Discussion of “${title}” has ended.`,
      "awaiting implementation": `Discussion of “${title}” has ended. Implementation is pending.`,
      implemented: `“${title}” is implemented.`,
    };
    return (
      replies[status] +
      (explain && status !== "pending"
        ? " See Discussion history for the record."
        : "")
    );
  }
  const replies = {
    pending: `「${title}」仍在待讨论清单里。`,
    discussed: `「${title}」已结束讨论。`,
    "awaiting implementation": `「${title}」已结束讨论，待落实。`,
    implemented: `「${title}」已落实。`,
  };
  if (!explain || status === "pending") return replies[status];
  if (status === "discussed")
    return `「${title}」已从待讨论移出，可在「讨论记录」中查看。`;
  return replies[status] + "可在「讨论记录」中查看。";
}

export function discussionScopeKey(value: DiscussionScope): string {
  return value.kind + ":" + value.id;
}

export function discussionScopeOf(conversation: {
  id: string;
  projectId: string | null;
}): DiscussionScope {
  return conversation.projectId
    ? { kind: "project", id: conversation.projectId }
    : { kind: "conversation", id: conversation.id };
}

export function scopedDiscussionNotes(
  notes: readonly DiscussionNote[],
  scope: DiscussionScope,
): DiscussionNote[] {
  const key = discussionScopeKey(scope);
  return notes.filter((note) => discussionScopeKey(note.scope) === key);
}

const fields = { scope: discussionScopeSchema, noteId: id, commandId: id };
export const discussionCommands = [
  z
    .object({
      type: z.literal("discussion.set-discussed"),
      ...fields,
      discussed: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("discussion.move"),
      ...fields,
      beforeId: id.nullable(),
    })
    .strict(),
] as const;
export type DiscussionCommand = z.infer<(typeof discussionCommands)[number]>;

/** The caller supplies the current, authorized notes for this scope. */
export function changeDiscussionNotes(
  notes: readonly DiscussionNote[],
  command: DiscussionCommand,
  at: string,
): readonly DiscussionNote[] {
  const note = notes.find((item) => item.id === command.noteId);
  if (!note) throw Error("这条待讨论事项已不可用。");
  if (command.type === "discussion.set-discussed") {
    if (command.discussed === !!note.discussedAt) return notes;
    return notes.map((item) =>
      item === note
        ? {
            ...item,
            discussedAt: command.discussed ? at : null,
            revision: (item.revision ?? 0) + 1,
            decision: command.discussed ? item.decision : undefined,
            implementation: command.discussed ? item.implementation : undefined,
          }
        : item,
    );
  }
  if (note.discussedAt) throw Error("先把这条事项移回待讨论。");
  const pending = notes.filter((item) => !item.discussedAt && item !== note);
  const index = command.beforeId
    ? pending.findIndex((item) => item.id === command.beforeId)
    : pending.length;
  if (index < 0) throw Error("清单顺序已变化，请重新调整。");
  pending.splice(index, 0, note);
  let cursor = 0;
  return notes.map((item) => (item.discussedAt ? item : pending[cursor++]));
}
