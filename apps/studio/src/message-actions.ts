import { workbenchSampleMaterialKey } from "../../../packages/contracts/src/workbenches.ts";
import type { UserInput } from "../../../packages/contracts/src/contracts.ts";
import {
  offsetComposerReferences,
  type ComposerReferenceSource,
} from "../../../packages/contracts/src/composer-references.ts";
import {
  attachmentName,
  splitComposerAttachments,
} from "./attachment-paths.ts";
import {
  addDraftAttachments,
  type ConversationDraft,
} from "./conversation-drafts.ts";

export function inputBody(input: UserInput) {
  const { text, paths } = splitComposerAttachments(input.text);
  return text.trim()
    ? text
    : [
        ...paths.map(attachmentName),
        ...(input.sampleMaterials ?? []).map((m) => m.label),
      ].join(" · ");
}

export function excerptText(text: string, limit: number) {
  const value = text.trim();
  return value.length <= limit
    ? value
    : value
        .slice(0, limit - 1)
        .replace(/[\uD800-\uDBFF]$/u, "")
        .trimEnd() + "…";
}

export function messageReference(
  origin: {
    id: string;
    runId: string;
    conversationId: string;
    projectId?: string | null;
  },
  text: string,
): ComposerReferenceSource {
  const excerpt = excerptText(text, 2000);
  return {
    kind: "message",
    id: origin.id,
    runId: origin.runId,
    conversationId: origin.conversationId,
    ...(origin.projectId ? { projectId: origin.projectId } : {}),
    excerpt,
    label: excerptText(excerpt.replace(/\s+/gu, " "), 48),
  };
}

/** Reuse only editable content. Never replay delivery, permissions, assignments or queue state. */
export function appendMessageDraft(
  current: ConversationDraft,
  input: UserInput,
  availableRoleIds: readonly string[],
): ConversationDraft {
  if (current.pendingId || current.submission)
    throw Error("消息正在发送，请稍后重试。");
  const { text: body, paths } = splitComposerAttachments(input.text);
  const prefix = current.text && body ? current.text + "\n\n" : current.text;
  const text = prefix + body;
  const references = [
    ...(current.references ?? []),
    ...(offsetComposerReferences(input.references, prefix.length) ?? []),
  ];
  const roleMentions = [
    ...(current.roleMentions ?? []),
    ...(input.roleMentions ?? [])
      .filter((mark) => availableRoleIds.includes(mark.roleId))
      .map((m) => ({
        ...m,
        start: m.start + prefix.length,
        end: m.end + prefix.length,
      })),
  ];
  if (text.length > 24000 || references.length > 64 || roleMentions.length > 64)
    throw Error("消息内容过多，请分开发送。");
  const draft = {
    ...current,
    text,
    roleMentions,
    references,
    pendingText: undefined,
    pendingId: undefined,
  };
  if (input.sampleMaterials?.length) {
    // Capability materials can only be restored in the workbench they belong to.
    draft.sampleMaterials = [
      ...new Map(
        [...(draft.sampleMaterials ?? []), ...input.sampleMaterials].map(
          (m) => [workbenchSampleMaterialKey(m), m],
        ),
      ).values(),
    ];
  }
  return addDraftAttachments(draft, paths);
}
