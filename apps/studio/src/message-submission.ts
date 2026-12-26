import { offsetComposerReferences } from "../../../packages/contracts/src/composer-references.ts";
import {
  rendererCommandSchema,
  type CommandResult,
  type RendererCommand,
  type Snapshot,
} from "../../../packages/contracts/src/contracts.ts";
import type { ConversationDrafts } from "./conversation-drafts.ts";

export type MessageCommand = Extract<
  RendererCommand,
  {
    type: "conversation.start" | "conversation.message";
  }
>;

/** A local outbox entry is not a native CLI acceptance or an execution receipt. */
export type MessageSubmission = {
  command: MessageCommand;
  queueAfterRunId?: string;
  draftText: string;
  attachments: string[];
  state: "sending" | "unconfirmed" | "failed";
  error?: string;
};

export const submissionAnchor = (id: string) => `sending-${id}`;

export function readSubmission(raw: unknown): MessageSubmission | undefined {
  if (!raw || typeof raw !== "object") return;
  const value = raw as Partial<MessageSubmission>;
  const command = rendererCommandSchema.safeParse(value.command);
  if (
    !command.success ||
    !["conversation.start", "conversation.message"].includes(
      command.data.type,
    ) ||
    typeof value.draftText !== "string" ||
    !Array.isArray(value.attachments) ||
    !value.attachments.every((p) => typeof p === "string")
  )
    return;
  const { queueAfterRunId } = value;
  if (
    queueAfterRunId !== undefined &&
    (command.data.type !== "conversation.message" ||
      typeof queueAfterRunId !== "string" ||
      !queueAfterRunId)
  )
    return;
  return {
    command: command.data as MessageCommand,
    ...(queueAfterRunId ? { queueAfterRunId } : {}),
    draftText: value.draftText,
    attachments: value.attachments,
    // A page reload cannot establish whether the earlier request was accepted.
    state: value.state === "failed" ? "failed" : "unconfirmed",
    error: typeof value.error === "string" ? value.error : undefined,
  };
}

export function beginSubmission(
  drafts: ConversationDrafts,
  key: string,
  submission: MessageSubmission,
): ConversationDrafts {
  if (drafts[key]?.submission) return drafts;
  return {
    ...drafts,
    [key]: {
      ...drafts[key],
      text: "",
      attachments: [],
      sampleMaterials: undefined,
      sampleWorkbenchId: undefined,
      outlineContext: undefined,
      discussionFocus: undefined,
      expertRoleId: undefined,
      roleMentions: undefined,
      references: undefined,
      invitedExpertIds: undefined,
      pendingText: undefined,
      pendingId: undefined,
      submission,
    },
  };
}

export function failSubmission(
  drafts: ConversationDrafts,
  key: string,
  commandId: string,
  error: string,
  uncertain = true,
): ConversationDrafts {
  const draft = drafts[key];
  if (draft?.submission?.command.commandId !== commandId) return drafts;
  return {
    ...drafts,
    [key]: {
      ...draft,
      submission: {
        ...draft.submission,
        state: uncertain ? "unconfirmed" : "failed",
        error,
      },
    },
  };
}

/** Newer typing stays intact even when it happens to equal the sent text. */
export function finishSubmission(
  drafts: ConversationDrafts,
  sourceKey: string,
  destinationKey: string,
  commandId: string,
): ConversationDrafts {
  const source = drafts[sourceKey];
  if (source?.submission?.command.commandId !== commandId) return drafts;
  const {
    submission: _,
    permissionMode: _mode,
    permissionConfirmed: _confirmation,
    permissionScope: _scope,
    ...remaining
  } = source;
  if (sourceKey === destinationKey)
    return { ...drafts, [sourceKey]: remaining };
  const destination = drafts[destinationKey];
  // A user may have already opened the newly saved conversation and typed there.
  // Keep both drafts rather than merge or overwrite either one.
  if (
    destination?.text ||
    destination?.attachments?.length ||
    destination?.sampleMaterials?.length ||
    destination?.submission
  )
    return { ...drafts, [sourceKey]: remaining };
  const {
    projectId: _project,
    workbenchId: _workbench,
    expertIds: _members,
    expertMembers: _memberNames,
    toolOverride: _assistantTool,
    modelOverride: _assistantModel,
    tuningOverride: _assistantTuning,
    expertTuningOverrides: _expertTuning,
    expertModelOverrides: _expertModels,
    expertToolOverrides: _expertTools,
    ...content
  } = remaining;
  return {
    ...drafts,
    [sourceKey]: {
      text: "",
      ...(Object.hasOwn(source, "projectId")
        ? { projectId: source.projectId }
        : {}),
    },
    [destinationKey]: content,
  };
}

export function restoreSubmission(
  drafts: ConversationDrafts,
  key: string,
): ConversationDrafts {
  const draft = drafts[key],
    pending = draft?.submission;
  if (
    !pending ||
    draft.text ||
    draft.attachments?.length ||
    draft.sampleMaterials?.length
  )
    return drafts;
  return {
    ...drafts,
    [key]: {
      ...draft,
      text: pending.draftText,
      attachments: pending.attachments,
      ...(pending.command.type === "conversation.start" &&
      pending.command.sampleMaterials?.length
        ? {
            sampleMaterials: pending.command.sampleMaterials,
            ...(pending.command.sampleWorkbenchId && {
              sampleWorkbenchId: pending.command.sampleWorkbenchId,
            }),
          }
        : {}),
      outlineContext: pending.command.outlineContext,
      discussionFocus: pending.command.discussionFocus,
      expertRoleId: pending.command.expertRoleId,
      ...(pending.command.type === "conversation.start" &&
      pending.command.expertIds?.length
        ? {
            invitedExpertIds: pending.command.expertIds,
            expertIds: pending.command.expertIds,
            expertMembers: pending.command.expertMembers,
          }
        : {}),
      references: offsetComposerReferences(
        pending.command.references,
        pending.draftText.length - pending.draftText.trimStart().length,
      ),
      roleMentions: pending.command.roleMentions?.map((mention) => {
        const leading =
          pending.draftText.length - pending.draftText.trimStart().length;
        return {
          ...mention,
          start: mention.start + leading,
          end: mention.end + leading,
        };
      }),
      pendingText: pending.command.text,
      pendingId: pending.command.commandId,
      submission: undefined,
    },
  };
}

export function submissionReceipt(
  snapshot: Snapshot,
  submission: MessageSubmission,
): CommandResult | null {
  const command = submission.command;
  const run = snapshot.runs.find(
    (run) =>
      run.inputs.some((input) => input.id === command.commandId) &&
      (command.type !== "conversation.message" ||
        run.conversationId === command.conversationId),
  );
  return run?.conversationId
    ? { snapshot, conversationId: run.conversationId, runId: run.id }
    : null;
}
