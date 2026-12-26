import {
  composerReferencesSchema,
  validComposerReferences,
  type ComposerReference,
} from "../../../packages/contracts/src/composer-references.ts";
import type { PermissionMode } from "../../../packages/contracts/src/contracts.ts";
import {
  restoreDraftSampleMaterials,
  workbenchSampleMaterialsSchema,
  type WorkbenchSampleMaterial,
  type WorkbenchBinding,
} from "../../../packages/contracts/src/workbenches.ts";
import {
  legacyConversationPermissionMode,
  PERMISSION_MODES,
} from "../../../packages/contracts/src/permission-modes.ts";
import {
  agentRoleIdSchema,
  roleModelSchema,
  roleTuningSchema,
  type RoleTuning,
  expertMembersSchema,
  filterExpertMembers,
  roleMentionSchema,
  type ExpertMembers,
  type RoleMention,
} from "../../../packages/contracts/src/agent-roles.ts";
import { z } from "zod";
import { attachmentPathKey, mergeAttachmentPaths } from "./attachment-paths.ts";
import {
  isAgentToolId,
  type AgentToolId,
} from "../../../packages/contracts/src/ui-services.ts";
import {
  discussionFocusSchema,
  type DiscussionFocus,
} from "../../../packages/contracts/src/discussion-notes.ts";
import {
  readSubmission,
  type MessageSubmission,
} from "./message-submission.ts";
import {
  outlineContextSchema,
  type OutlineContext,
} from "../../../packages/contracts/src/product-outline.ts";

export type ConversationDraft = {
  text: string;
  workbenchId?: string;
  sampleWorkbenchId?: string;
  sampleMaterials?: WorkbenchSampleMaterial[];
  attachments?: string[];
  pendingText?: string;
  pendingId?: string;
  submission?: MessageSubmission;
  permissionMode?: PermissionMode;
  permissionConfirmed?: boolean;
  permissionScope?: "conversation";
  outlineContext?: OutlineContext;
  discussionFocus?: DiscussionFocus;
  expertIds?: string[];
  expertMembers?: ExpertMembers;
  expertRoleId?: string;
  toolOverride?: AgentToolId;
  modelOverride?: string;
  tuningOverride?: RoleTuning;
  expertTuningOverrides?: Record<string, RoleTuning>;
  expertModelOverrides?: Record<string, string>;
  expertToolOverrides?: Record<string, AgentToolId>;
  roleMentions?: RoleMention[];
  invitedExpertIds?: string[];
  references?: ComposerReference[];
  /** Only hidden, unsent drafts own this field. Saved conversations own their membership in Core. */
  projectId?: string | null;
};

export function addDraftAttachments(
  draft: ConversationDraft,
  paths: string[],
): ConversationDraft {
  if (!paths.length) return draft;
  const existing = draft.attachments ?? [];
  const sampleFiles = new Set(
    draft.sampleMaterials
      ?.filter((item) => item.kind === "file")
      .map((item) => attachmentPathKey(item.path)),
  );
  const attachments = mergeAttachmentPaths(
    existing,
    paths.filter((path) => !sampleFiles.has(attachmentPathKey(path))),
  );
  if (
    attachments.length === existing.length &&
    attachments.every((path, index) => path === existing[index])
  )
    return draft;
  return {
    ...draft,
    attachments,
    pendingId: undefined,
    pendingText: undefined,
  };
}

export type ConversationDrafts = Record<string, ConversationDraft>;
export type DraftSelection = { drafts: ConversationDrafts; draftKey: string };
const owns = (value: object, key: string) =>
  Object.prototype.hasOwnProperty.call(value, key);
const projectOwner = (value?: string | null) => value || null;
const isUnsentKey = (key: string) => key.startsWith("draft:");
const hasContent = (draft: ConversationDraft) =>
  !!(
    draft.text.trim() ||
    draft.attachments?.length ||
    draft.sampleMaterials?.length ||
    draft.submission ||
    draft.permissionMode ||
    draft.expertIds?.length ||
    draft.toolOverride ||
    Object.keys(draft.expertToolOverrides ?? {}).length
  );
const newId = () => crypto.randomUUID();

function insertDraft(
  drafts: ConversationDrafts,
  projectId: string | null,
  createId: () => string,
): DraftSelection {
  const base = `draft:${createId()}`;
  let draftKey = base;
  for (let suffix = 1; owns(drafts, draftKey); suffix++)
    draftKey = `${base}:${suffix}`;
  return {
    drafts: { ...drafts, [draftKey]: { text: "", projectId } },
    draftKey,
  };
}

export function startSeededDraft(
  drafts: ConversationDrafts,
  owner: string | null,
  text: string,
  createId: () => string = newId,
) {
  const selection = insertDraft(drafts, projectOwner(owner), createId);
  selection.drafts[selection.draftKey].text = text;
  return selection;
}

/** Reuse by membership, not by a key derived from a project's name or ID. */
export function findOrCreateDraft(
  drafts: ConversationDrafts,
  projectId: string | null,
  currentKey?: string | null,
  createId: () => string = newId,
  workbench?: WorkbenchBinding,
): DraftSelection {
  const owner = projectOwner(projectId);
  const matches = (key: string) =>
    isUnsentKey(key) &&
    owns(drafts, key) &&
    drafts[key].workbenchId === workbench?.id &&
    projectOwner(drafts[key].projectId) === owner;
  if (currentKey && matches(currentKey))
    return { drafts, draftKey: currentKey };
  const entries = Object.keys(drafts).filter(matches);
  // A saved empty slot must not hide an existing filled draft for that owner.
  const existing = entries.find((key) => hasContent(drafts[key])) ?? entries[0];
  if (existing) return { drafts, draftKey: existing };
  const selected = insertDraft(drafts, owner, createId);
  if (workbench) {
    const draft = selected.drafts[selected.draftKey];
    draft.workbenchId = workbench.id;
    // Unedited membership follows the current template until its first message.
  }
  return selected;
}

/** Changing membership keeps identity and any other draft in the destination intact. */
export function assignDraftProject(
  drafts: ConversationDrafts,
  draftKey: string,
  projectId: string | null,
): ConversationDrafts {
  if (!isUnsentKey(draftKey) || !owns(drafts, draftKey)) return drafts;
  const owner = projectOwner(projectId);
  if (drafts[draftKey].projectId === owner) return drafts;
  return {
    ...drafts,
    [draftKey]: {
      ...drafts[draftKey],
      projectId: owner,
      outlineContext: undefined,
      discussionFocus: undefined,
    },
  };
}

export function draftExpertTools<T>(
  tools: Record<string, T> | undefined,
  members: Iterable<string>,
) {
  const allowed = new Set(members);
  const entries = Object.entries(tools ?? {}).filter(([id]) => allowed.has(id));
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function draftValue(value: unknown): ConversationDraft | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const materials = workbenchSampleMaterialsSchema.safeParse(
    record.sampleMaterials,
  );
  if (typeof record.text !== "string") return null;
  const outlineContext = outlineContextSchema.safeParse(record.outlineContext);
  const discussionFocus = discussionFocusSchema.safeParse(
    record.discussionFocus,
  );
  const submission = readSubmission(record.submission);
  const scope = record.permissionScope;
  const mode = PERMISSION_MODES.find(
    (candidate) => candidate === record.permissionMode,
  );
  const selection =
    mode &&
    (scope === "conversation" ? mode : legacyConversationPermissionMode(mode));
  // A retained first-message outbox can be retried after an application update.
  if (
    scope !== "conversation" &&
    submission?.command.type === "conversation.start" &&
    submission.command.permissionMode
  ) {
    submission.command.permissionMode = legacyConversationPermissionMode(
      submission.command.permissionMode,
    );
    submission.command.permissionConfirmed = false;
  }
  const expert = agentRoleIdSchema.safeParse(record.expertRoleId);
  const references = composerReferencesSchema.safeParse(record.references);
  const mentions = z.array(roleMentionSchema).safeParse(record.roleMentions);
  const expertIds = Array.isArray(record.expertIds)
    ? [
        ...new Set(
          record.expertIds.filter(
            (id): id is string => agentRoleIdSchema.safeParse(id).success,
          ),
        ),
      ]
    : undefined;
  const storedMembers = expertMembersSchema.safeParse(record.expertMembers);
  const expertMembers =
    storedMembers.success &&
    filterExpertMembers(storedMembers.data, expertIds ?? []);
  const storedExpertTools = record.expertToolOverrides;
  const expertToolOverrides = Object.fromEntries(
    storedExpertTools &&
      typeof storedExpertTools === "object" &&
      !Array.isArray(storedExpertTools)
      ? Object.entries(storedExpertTools).filter(
          ([id, tool]) =>
            agentRoleIdSchema.safeParse(id).success && isAgentToolId(tool),
        )
      : [],
  );
  const model = roleModelSchema.safeParse(record.modelOverride);
  const tuning = roleTuningSchema.safeParse(record.tuningOverride);
  const expertTuningOverrides = Object.fromEntries(
    Object.keys(expertToolOverrides).flatMap((id) => {
      const value = roleTuningSchema.safeParse(
        (record.expertTuningOverrides as Record<string, unknown> | undefined)?.[
          id
        ],
      );
      return value.success ? [[id, value.data]] : [];
    }),
  );
  const expertModelOverrides = Object.fromEntries(
    Object.keys(expertToolOverrides).flatMap((id) => {
      const value = roleModelSchema.safeParse(
        (record.expertModelOverrides as Record<string, unknown> | undefined)?.[
          id
        ],
      );
      return value.success ? [[id, value.data]] : [];
    }),
  );
  return {
    text: record.text,
    ...(materials.success && materials.data.length
      ? {
          sampleMaterials: restoreDraftSampleMaterials(
            record.sampleWorkbenchId ?? record.workbenchId,
            materials.data,
          ),
        }
      : {}),
    ...(materials.success &&
    materials.data.length &&
    typeof record.sampleWorkbenchId === "string" &&
    record.sampleWorkbenchId.length <= 80
      ? { sampleWorkbenchId: record.sampleWorkbenchId }
      : {}),
    ...(typeof record.workbenchId === "string" &&
    record.workbenchId.length > 0 &&
    record.workbenchId.length <= 80
      ? { workbenchId: record.workbenchId }
      : {}),
    ...(typeof record.toolOverride === "string" &&
    isAgentToolId(record.toolOverride)
      ? {
          toolOverride: record.toolOverride,
          ...(model.success && { modelOverride: model.data }),
          ...(tuning.success && { tuningOverride: tuning.data }),
        }
      : {}),
    ...(Object.keys(expertToolOverrides).length ? { expertToolOverrides } : {}),
    ...(Object.keys(expertTuningOverrides).length && { expertTuningOverrides }),
    ...(Object.keys(expertModelOverrides).length
      ? { expertModelOverrides }
      : {}),
    ...(submission ? { submission } : {}),
    ...(outlineContext.success ? { outlineContext: outlineContext.data } : {}),
    ...(discussionFocus.success
      ? { discussionFocus: discussionFocus.data }
      : {}),
    ...(expert.success ? { expertRoleId: expert.data } : {}),
    ...(references.success &&
    validComposerReferences(record.text, references.data)
      ? { references: references.data }
      : {}),
    ...(Array.isArray(record.invitedExpertIds)
      ? {
          invitedExpertIds: record.invitedExpertIds.filter(
            (id): id is string => agentRoleIdSchema.safeParse(id).success,
          ),
        }
      : {}),
    ...(mentions.success ? { roleMentions: mentions.data } : {}),
    ...(expertIds ? { expertIds } : {}),
    ...(expertMembers ? { expertMembers } : {}),
    ...(Array.isArray(record.attachments)
      ? {
          attachments: record.attachments.filter(
            (path): path is string => typeof path === "string",
          ),
        }
      : {}),
    ...(typeof record.pendingText === "string"
      ? { pendingText: record.pendingText }
      : {}),
    ...(typeof record.pendingId === "string"
      ? { pendingId: record.pendingId }
      : {}),
    ...(selection
      ? {
          permissionMode: selection,
          permissionConfirmed:
            selection === "full-access" && record.permissionConfirmed === true,
          permissionScope: "conversation" as const,
        }
      : {}),
    ...(record.projectId === null || typeof record.projectId === "string"
      ? { projectId: projectOwner(record.projectId) }
      : {}),
  };
}

/**
 * Migrate legacy global/project-keyed drafts once without merging their contents.
 * A legacy `new` has no historical owner metadata; only the caller's last saved
 * project can recover that membership. Explicit `new:<id>` and older plain-ID
 * entries carry their owner in their key and are never overwritten by it.
 */
export function initializeDrafts(
  raw: unknown,
  {
    projectId,
    currentKey,
    createId = newId,
  }: {
    projectId: string | null;
    currentKey?: string | null;
    createId?: () => string;
  },
): DraftSelection {
  const previous =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  let drafts: ConversationDrafts = {};
  const aliases = new Map<string, string>();
  // Reserve current stable keys before allocating migrated identities.
  for (const [key, value] of Object.entries(previous)) {
    if (!isUnsentKey(key) && !key.startsWith("conversation:")) continue;
    const draft = draftValue(value);
    if (draft)
      drafts[key] = isUnsentKey(key)
        ? { ...draft, projectId: projectOwner(draft.projectId) }
        : draft;
  }
  for (const [key, value] of Object.entries(previous)) {
    if (isUnsentKey(key) || key.startsWith("conversation:")) continue;
    const draft = draftValue(value);
    if (!draft) continue;
    const owner = owns(draft, "projectId")
      ? projectOwner(draft.projectId)
      : key === "new"
        ? projectOwner(projectId)
        : projectOwner(key.startsWith("new:") ? key.slice(4) : key);
    const inserted = insertDraft(drafts, owner, createId);
    drafts = inserted.drafts;
    drafts[inserted.draftKey] = { ...draft, projectId: owner };
    aliases.set(key, inserted.draftKey);
  }
  const selected = currentKey
    ? (aliases.get(currentKey) ?? currentKey)
    : undefined;
  if (selected && isUnsentKey(selected) && owns(drafts, selected))
    return { drafts, draftKey: selected };
  // Prefer the previously visible legacy global slot, if present; explicit
  // selection thereafter is recovered from its stable draft identity.
  const legacyCurrent = aliases.get("new");
  if (!currentKey && legacyCurrent) return { drafts, draftKey: legacyCurrent };
  return findOrCreateDraft(drafts, projectOwner(projectId), null, createId);
}

/** Acknowledgement removes the sent input, never subsequent edits. */
export function acknowledgeDraft(
  drafts: ConversationDrafts,
  sourceKey: string,
  destinationKey: string,
  sentText: string,
  sentAttachments: readonly string[],
  sentOutlineContext?: OutlineContext,
): ConversationDrafts {
  const source = drafts[sourceKey];
  const remaining: ConversationDraft = {
    ...(source?.text !== sentText && source?.references?.length
      ? { references: source.references }
      : {}),
    ...(source?.text !== sentText && source?.roleMentions?.length
      ? { roleMentions: source.roleMentions }
      : {}),
    ...(source?.text !== sentText && source?.invitedExpertIds?.length
      ? { invitedExpertIds: source.invitedExpertIds }
      : {}),
    text: source?.text === sentText ? "" : (source?.text ?? ""),
    attachments: source?.attachments?.filter(
      (path) => !sentAttachments.includes(path),
    ),
    ...(source?.outlineContext &&
    JSON.stringify(source.outlineContext) !== JSON.stringify(sentOutlineContext)
      ? { outlineContext: source.outlineContext }
      : {}),
  };
  return {
    ...drafts,
    ...(sourceKey !== destinationKey
      ? {
          [sourceKey]: {
            text: "",
            ...(source && owns(source, "projectId")
              ? { projectId: source.projectId }
              : {}),
          },
        }
      : {}),
    [destinationKey]: remaining,
  };
}
