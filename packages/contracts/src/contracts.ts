import { z } from "zod";
import { workbenchSampleMaterialSchema } from "./workbenches.ts";
import {
  composerReferencesSchema,
  validComposerReferences,
  type ComposerReference,
} from "./composer-references.ts";
import type { ConversationCompletion } from "./conversation-completion.ts";
import { PERMISSION_MODES } from "./permission-modes.ts";
import {
  resourceFileSourceSchema,
  type ArchiveEntryView,
  type LocalResourceFile,
  type ResourceAssetFormat,
  type ResourceFileAction,
} from "./resource-preview.ts";
import { browserCommands, type BrowserView } from "./browser.ts";
import { computerUseCommands, type ComputerUseView } from "./computer-use.ts";
import {
  personalMemoryCommand,
  type PersonalMemoryView,
} from "./personal-memory.ts";
import { memoryDreamCommands, type MemoryDreamView } from "./memory-dream.ts";
import { compassClaimCommand, type CompassDisplayQuote } from "./compass.ts";
import {
  discussionCommands,
  discussionSelectionCommand,
  discussionFocusSchema,
  type DiscussionFocus,
  type DiscussionNote,
  type DiscussionScope,
} from "./discussion-notes.ts";
import { AGENT_TOOL_IDS } from "./ui-services.ts";
import type {
  SoftwareUpdateClient,
  ToolSettingsClient,
  ToolConfigurationView,
  ExecutionConfiguration,
  AgentToolId,
} from "./ui-services.ts";
import {
  collaborationCommandSchemas,
  type CollaborationView,
} from "./collaboration.ts";
export * from "./collaboration.ts";
import { toolSettingsCommandSchemas } from "./tool-settings.ts";
import {
  agentRoleCommands,
  agentRoleIdSchema,
  roleModelSchema,
  roleTuningSchema,
  expertMemberIdSchema,
  expertMemberNameSchema,
  expertMembersSchema,
  roleMentionSchema,
  type AgentRoles,
  type AgentRoleExecution,
  type ExpertMembers,
  type RoleMention,
  type RoleTuning,
} from "./agent-roles.ts";
import {
  workbenchSampleMaterialsSchema,
  type WorkbenchSampleMaterial,
  workbenchCommands,
  type CustomWorkbenches,
  type WorkbenchBinding,
} from "./workbenches.ts";
import {
  creationCommands,
  type CreationDraftDetail,
  type CreationDraftSummary,
  type CreationSkillPreview,
} from "./creation-drafts.ts";
import {
  capabilityEditorCommands,
  type CapabilityEditorDocument,
  type ConnectorCheck,
} from "./capability-editor.ts";
import {
  capabilityCommandSchemas,
  type CapabilitySnapshot,
} from "./capabilities.ts";
export * from "./capabilities.ts";
export * from "./capability-runtime.ts";
import type { ProjectContextView } from "./project-context.ts";
import type { UserQuestion } from "./user-questions.ts";
import {
  outlineContextSchema,
  type OutlineContext,
  type OutlineSourcePreview,
  type ProjectOutlineSummary,
  type ProjectOutlineView,
} from "./product-outline.ts";
export * from "./product-outline.ts";
import type {
  ExperienceState,
  ExperienceLedger,
} from "./product-experience.ts";
export * from "./product-experience.ts";
import type {
  ProjectEvolution,
  ProjectEvolutionIntent,
  EvolutionRunOrigin,
} from "./project-evolution.ts";
export * from "./project-evolution.ts";
export type { UserQuestion } from "./user-questions.ts";
export type {
  ContextSource,
  ContextBundle,
  ContextRef,
  ProjectContextRecord,
  ProjectContextDecision,
  ProjectContextView,
} from "./project-context.ts";

export const runStatusSchema = z.enum([
  "starting",
  "running",
  "pausing",
  "paused",
  "awaiting_input",
  "completed",
  "ended",
  "failed",
  "recoverable",
]);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const questionSchema = z
  .object({
    title: z.string().trim().min(1).max(1200),
    options: z
      .array(
        z
          .object({
            label: z.string().trim().min(1).max(120),
            description: z.string().max(800),
            recommended: z.boolean(),
          })
          .strict(),
      )
      .min(2)
      .max(4),
  })
  .strict();
export type Question = z.infer<typeof questionSchema>;

export const handoffSchema = z
  .object({
    basisRevision: z.number().int().positive(),
    basisProjectRevision: z.number().int().nonnegative().optional(),
    action: z.enum(["continue", "ask_user", "finish"]),
    summary: z.string().trim().min(1).max(6000),
    nextTask: z.string().max(12000).nullable(),
    question: questionSchema.nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.action === "continue" && !value.nextTask?.trim()) {
      ctx.addIssue({
        code: "custom",
        message: "继续工作时需要说明下一步工作。",
        path: ["nextTask"],
      });
    }
    if (value.action === "ask_user" && !value.question) {
      ctx.addIssue({
        code: "custom",
        message: "等待选择时需要提供具体问题。",
        path: ["question"],
      });
    }
    if (value.action !== "ask_user" && value.question) {
      ctx.addIssue({
        code: "custom",
        message: "只有 ask_user 可以提出问题。",
        path: ["question"],
      });
    }
  });
export type Handoff = z.infer<typeof handoffSchema>;

export interface Project {
  id: string;
  evolution?: ProjectEvolution;
  evolutionIntent?: ProjectEvolutionIntent;
  experience?: ExperienceLedger;
  displayNumber?: number;
  name: string;
  /** Compatibility display path; all directories are peers. */
  path: string;
  directories?: string[];
  updatedAt?: string;
  archivedAt?: string | null;
  pinnedAt?: string | null;
  manualOrder?: number;
  pinnedOrder?: number;
  /** Private execution scope; never a visible logical project. */
  internal?: boolean;
  removedAt?: string | null;
  removalMembers?: Array<{
    conversationId: string;
    scopeId: string;
    cwd: string;
    threadId: string | null;
    epoch: number;
    detachedScopeId: string;
    detachedEpoch: number;
    runCount: number;
  }>;
  createdAt: string;
}

export interface Conversation {
  /** Local reading marks. Never change execution context or last activity. */
  bookmarkedInputIds?: string[];
  workbench?: WorkbenchBinding;
  /** Experts invited by a later workbench change are available from the next task that was sent with them. */
  workbenchInvitedExperts?: string[];
  expertIds?: string[];
  /** Identity overrides by member ID. Primary members can use their catalog ID. */
  expertMembers?: ExpertMembers;
  toolId?: AgentToolId;
  /** The CLI chosen for SelfMe in this conversation, independent of the active native session. */
  toolOverride?: AgentToolId;
  modelOverride?: string;
  tuningOverride?: RoleTuning;
  followsAssistantDefault?: true;
  expertToolOverrides?: Record<string, AgentToolId>;
  expertModelOverrides?: Record<string, string>;
  expertTuningOverrides?: Record<string, RoleTuning>;
  nativeSessions?: Partial<Record<AgentToolId, string>>;
  nativePermissions?: Partial<Record<AgentToolId, ConversationPermissionState>>;
  id: string;
  displayNumber?: number;
  projectId: string | null;
  /** Durable execution/context scope, independent of visible project membership. */
  scopeId?: string;
  executionEpoch?: number;
  cwd?: string;
  archivedAt?: string | null;
  pinnedAt?: string | null;
  manualOrder?: number;
  pinnedOrder?: number;
  deletedAt?: string | null;
  title: string;
  threadId: string | null;
  createdAt: string;
  updatedAt: string;
  permissions?: ConversationPermissionState;
  /** Shared choice; native permission receipts remain scoped to their original execution. */
  approvalPolicy?: ConversationApprovalPolicy;
}

export const navigableInput = (
  input: Pick<UserInput, "kind">,
  owner: Pick<Run, "evolution">,
) =>
  input.kind !== "answer" && (input.kind === "supplement" || !owner.evolution);

export function setMessageBookmark(
  conversation: Conversation,
  owner: Run | undefined,
  input: Pick<UserInput, "kind" | "id" | "runId"> | null | undefined,
  bookmarked: boolean,
) {
  if (
    !owner ||
    !input ||
    input.runId !== owner.id ||
    owner.agent ||
    (owner.conversationId ?? owner.id) !== conversation.id ||
    conversation.deletedAt ||
    !navigableInput(input, owner)
  )
    throw new Error("这条消息已不存在。");
  const ids = new Set(conversation.bookmarkedInputIds);
  if (bookmarked) ids.add(input.id);
  else ids.delete(input.id);
  if (ids.size) conversation.bookmarkedInputIds = [...ids];
  else delete conversation.bookmarkedInputIds;
}

export function conversationAfterMessage(
  conversation: Conversation,
  conversations: readonly Pick<
    Conversation,
    "id" | "projectId" | "manualOrder"
  >[],
  sentAt: string,
): Conversation {
  if (conversation.pinnedAt) return { ...conversation, updatedAt: sentAt };
  let first = 0;
  for (const peer of conversations) {
    if (
      peer.id !== conversation.id &&
      peer.projectId === conversation.projectId
    )
      first = Math.min(first, peer.manualOrder ?? 0);
  }
  return {
    ...conversation,
    updatedAt: sentAt,
    manualOrder: Math.min(conversation.manualOrder ?? 0, first - 1),
  };
}

export type PermissionMode = (typeof PERMISSION_MODES)[number];
export interface NativePermissionPolicy {
  toolId?: AgentToolId;
  nativeMode?: string;
  readOnly?: boolean;
  sandbox: Record<string, unknown>;
  approvalPolicy: unknown;
  approvalsReviewer: string;
  activePermissionProfile?: { id: string; extends?: string | null } | null;
}
export interface ConversationApprovalPolicy {
  executionEpoch: number;
  selection: PermissionMode;
  pending: PermissionMode | null;
}
export interface ConversationPermissionState {
  schema: 1;
  executionEpoch: number;
  selection: PermissionMode;
  effective: NativePermissionPolicy;
  pending: PermissionMode | null;
  error?: string;
}
export interface PermissionModeView {
  id: string;
  label: string;
  description: string;
  icon: string;
  readOnly: boolean;
}
export interface PermissionOption extends PermissionModeView {
  available: boolean;
  reason: string;
  requiresConfirmation: boolean;
}
export interface ConversationPermissionView {
  conversationId: string | null;
  executionEpoch: number;
  toolId: AgentToolId;
  toolName:
    | "Codex"
    | "Claude Code"
    | "Antigravity CLI"
    | "Grok Build"
    | "Qwen Code"
    | "Kimi Code"
    | "MiniMax Code"
    | "DeepSeek Harness";
  active: PermissionModeView;
  pending: PermissionModeView | null;
  selection: PermissionMode;
  pendingSelection: PermissionMode | null;
  inherited: boolean;
  pendingInherited: boolean;
  options: PermissionOption[];
  supported: boolean;
  editable: boolean;
  error: string;
}

export interface PendingPrompt {
  id: string;
  computerChoices?: Array<{ value: string; label: string }>;
  /** A first-party installation choice, answered by the user on this run. */
  releaseSetup?: "rea" | "engine";
  kind: "command" | "file" | "permissions" | "input" | "elicitation";
  title: string;
  detail: string;
  revision: number;
  turnId: string;
  /** Absent in older records: native requests historically block by default. */
  blocking?: boolean;
  options?: string[];
  questions?: Array<{
    id: string;
    question: string;
    secret: boolean;
    multiple?: boolean;
    options: Array<{ label: string; description: string }>;
  }>;
  schema?: Record<string, unknown>;
  url?: string;
  summary?: string;
  source?: string;
  command?: string;
  cwd?: string;
  scope?: string;
  /** Native operation context for presentation; never an authorization rule. */
  operation?: {
    kind: "web-read" | "command" | "file" | "tool";
    name: string;
    targets: string[];
  };
  choices?: Array<{
    key: string;
    kind: "once" | "session" | "persistent" | "decline" | "cancel";
    label: string;
    detail: string;
    rule?: unknown;
    nativeOptionId?: string;
    nativeLabel?: string;
    scopeText?: string;
  }>;
}

export const artifactInputSchema = z
  .object({
    kind: z.enum(["file", "folder", "preview", "web"]),
    title: z.string().trim().min(1).max(160),
    path: z.string().min(1).max(16000).nullable().default(null),
    url: z.string().min(1).max(8192).nullable().default(null),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.kind === "web"
        ? !value.url || value.path !== null
        : !value.path || value.url !== null
    ) {
      ctx.addIssue({
        code: "custom",
        message: "本地产物使用 path，网页使用 url，另一项填 null。",
      });
    }
  });
export type ArtifactInput = z.infer<typeof artifactInputSchema>;
export interface Artifact extends ArtifactInput {
  id: string;
  resourceKey?: string;
  createdAt: string;
  previewUrls?: string[];
  /** First registration provenance within this Run; later refreshes preserve it. */
  sourceItemId?: string;
  sourceTurnId?: string;
  previewService?: PreviewService;
}
export interface PreviewService {
  id: string;
  runId: string;
  artifactId: string;
  title: string;
  url: string;
  state: "running" | "stopped" | "failed";
  managed: true;
  error?: string;
}
export const presentSchema = z
  .object({ items: z.array(artifactInputSchema).min(1).max(12) })
  .strict();
export type ResourceView =
  | {
      kind: "markdown" | "text";
      title: string;
      path: string;
      content: string;
      truncated: boolean;
      baseUrl: string;
      fileStamp?: string;
      source?: OutlineSourcePreview;
      tableSheet?: { name: string; limited: boolean };
    }
  | { kind: "folder" | "file"; title: string; path: string }
  | {
      kind: "asset";
      format: ResourceAssetFormat;
      title: string;
      path: string;
      mime: string;
      size: number;
      fileStamp?: string;
      previewUrl?: string;
      previewError?: string;
    }
  | {
      kind: "archive";
      title: string;
      path: string;
      entries: ArchiveEntryView[];
      entryCount: number;
      fileStamp?: string;
      previewError?: string;
    }
  | {
      kind: "web";
      title: string;
      url: string;
      local: boolean;
      service?: PreviewService;
      filePath?: string;
    };

const previewBoundsSchema = z
  .object({
    x: z.number().finite().min(-32768).max(32768),
    y: z.number().finite().min(-32768).max(32768),
    width: z.number().finite().min(0).max(32768),
    height: z.number().finite().min(0).max(32768),
  })
  .strict();
const previewTabId = z.string().min(1).max(16000);
export const webPreviewCommandSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("open"),
      id: previewTabId,
      url: z.string().min(1).max(8192),
      title: z.string().max(500).optional(),
      bounds: previewBoundsSchema,
      visible: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("layout"),
      id: previewTabId,
      bounds: previewBoundsSchema,
      visible: z.boolean(),
    })
    .strict(),
  z.object({ type: z.literal("reload"), id: previewTabId }).strict(),
  z.object({ type: z.literal("close"), id: previewTabId }).strict(),
]);
export type WebPreviewCommand = z.infer<typeof webPreviewCommandSchema>;
export interface WebPreviewState {
  id: string;
  url: string;
  status: "loading" | "ready" | "failed" | "closed";
  error?: string;
  snapshot?: string;
}
export interface RunActivity {
  nativeComputer?: boolean;
  label: string;
  detail: string | null;
  since: string;
  lastEventAt: string;
}
export interface RunAccess {
  sandbox: string;
  approval: string;
  reviewer?: string;
  source:
    | "selfme-default"
    | "native-config"
    | "native-config-with-defaults"
    | "saved-session"
    | "conversation-choice";
}

export interface Run {
  /** Frozen at dispatch, including across resumptions and delegation. */
  executionLocale?: import("./language.ts").AppLocale;
  /** The workbench used by this task. Older records inherit their conversation until its first switch. */
  workbench?: WorkbenchBinding | null;
  agent?: { id: string; rootRunId: string; access: "read" | "write" };
  discussionOnly?: true;
  followUpSetupOnly?: true;
  discussionWork?: {
    links: Array<{ noteId: string; revision: number; inputId: string }>;
    reports: Array<{
      noteId: string;
      turnId: string;
      summary: string;
      resultItemIds: string[];
      verificationItemIds: string[];
    }>;
  };
  localDiscussion?: {
    scope: DiscussionScope;
    openList: boolean;
    listedNoteIds?: string[];
  };
  toolId?: AgentToolId;
  role?: AgentRoleExecution;
  expertTeam?: { roles: AgentRoleExecution[]; retried?: true };
  /** Joined experts’ effective tools when this task was sent, including potential delegates. */
  expertTools?: Record<string, AgentToolId>;
  expertModels?: Record<string, string>;
  expertTunings?: Record<string, RoleTuning>;
  /** Extra members of this draft trial only. Never written to the chat roster. */
  trialExpertIds?: string[];
  expertMembers?: ExpertMembers;
  retiredTool?: "Gemini CLI";
  configuration?: ExecutionConfiguration;
  nativeSessionIssue?: {
    kind: "unavailable";
    toolId: AgentToolId;
    threadId: string;
  };
  nativeSessionRecovery?: {
    toolId: AgentToolId;
    previousThreadId: string;
    acceptedAt: string;
    reason?: "missing-public-reply";
  };
  capabilityUses?: Array<{
    id: string;
    name: string;
    section: string;
    version: string;
    available: boolean;
    status: string;
    source: string;
    sha256: string;
    turnId: string;
    definitionId?: string;
    definitionRevision?: string;
    bindingId?: string;
    invocationId?: string;
  }>;
  id: string;
  evolution?: EvolutionRunOrigin;
  experience?: ExperienceState;
  outlineContext?: OutlineContext;
  projectId: string;
  cwd?: string;
  executionEpoch?: number;
  conversationId?: string;
  waitingForRunId?: string | null;
  goal: string;
  revision: number;
  status: RunStatus;
  threadId: string | null;
  turnId: string | null;
  createdAt: string;
  updatedAt: string;
  summary: string;
  error: string | null;
  computerPause?: string;
  nativeComputerUncertain?: true;
  pausedForScreenLock?: true;
  continuationCount: number;
  emptyContinuations: number;
  question: (Question & { id: string; revision: number }) | null;
  userQuestions?: UserQuestion[];
  prompts: PendingPrompt[];
  handoff: Handoff | null;
  artifacts?: Artifact[];
  access?: RunAccess;
  permissionSnapshot?: {
    selection: PermissionMode;
    policy: NativePermissionPolicy;
    pendingSource?: string;
    sharedPendingSource?: string;
  };
}

export type RunningMessageState =
  | "queued"
  | "queue-blocked"
  | "adjustment-waiting"
  | "adjustment-sending"
  | "adjustment-unconfirmed"
  | "adjustment-ended"
  | "adjustment-delivered";

export type RunningMessageAction = "join" | "requeue" | "cancel" | "start";

export type MessageRoleRouting = {
  executionLocale?: import("./language.ts").AppLocale;
  workbench?: WorkbenchBinding | null;
  trialExpertIds?: string[];
  assistantTool: AgentToolId;
  assistantModel?: string;
  assistantTuning?: RoleTuning;
  expertTools: Record<string, AgentToolId>;
  expertModels?: Record<string, string>;
  expertTunings?: Record<string, RoleTuning>;
  expertMembers?: ExpertMembers;
  permissionChoice?: PermissionMode;
};

export type RunningMessageDraft = {
  text: string;
  attachments?: string[];
  outlineContext?: OutlineContext;
  discussionFocus?: DiscussionFocus;
  expertRoleId?: string;
  roleMentions?: RoleMention[];
  references?: ComposerReference[];
};

export const LOCAL_ATTACHMENTS_HEADER = "\n\n附件（用户选择的本地文件）：\n";

export interface UserInput {
  id: string;
  runId: string;
  text: string;
  kind: "goal" | "supplement" | "answer";
  revision: number;
  delivery: "queued" | "delivered";
  createdAt: string;
  questionId?: string;
  runningMessageState?: RunningMessageState;
  permissionChangedWhileQueued?: true;
  differentTaskWorkbench?: true;
  /** The queued task can retain a different workbench from the current chat. */
  queuedSkillIds?: string[];
  discussionFocus?: DiscussionFocus;
  expertRoleId?: string;
  roleMentions?: RoleMention[];
  sampleMaterials?: WorkbenchSampleMaterial[];
  references?: ComposerReference[];
  computerRepeatItemId?: string;
}

export interface WorkItem {
  id: string;
  runId: string;
  turnId: string;
  type: string;
  status: string;
  text: string;
  command: string | null;
  cwd: string | null;
  exitCode: number | null;
  details: string;
  createdAt: string;
  totalLength: number;
  truncated: boolean;
  discussionList?: DiscussionScope;
}

export interface RunView extends Run {
  collaboration?: CollaborationView;
  deliveryVerification?: { passed: number; failed: number };
  inputs: UserInput[];
  items: WorkItem[];
  itemCount: number;
  activity: RunActivity;
}

export interface ToolStatus {
  status: "connecting" | "ready" | "unavailable";
  name:
    | "Codex"
    | "Claude Code"
    | "Antigravity CLI"
    | "Grok Build"
    | "Qwen Code"
    | "Kimi Code"
    | "MiniMax Code"
    | "DeepSeek Harness";
  version: string | null;
  path: string | null;
  error: string | null;
}

export type OrganizationScope = "pinned" | "projects" | "conversations";
export interface OrganizationPreferences {
  sort: Record<OrganizationScope, "manual" | "recent">;
}

export type SearchFilter = "all" | "projects" | "conversations" | "content";
export interface SearchMessageTarget {
  conversationId: string;
  runId: string;
  type: "input" | "item";
  id: string;
}
export interface WorkspaceSearchResult {
  key: string;
  group: Exclude<SearchFilter, "all">;
  kind: "project" | "conversation" | "message";
  title: string;
  meta: string;
  snippet?: string;
  archived: boolean;
  projectId?: string;
  conversationId?: string;
  message?: SearchMessageTarget;
}
export interface WorkspaceSearchPage {
  query: string;
  filter: SearchFilter;
  offset: number;
  total: number;
  results: WorkspaceSearchResult[];
  nextOffset: number | null;
}

export interface Snapshot {
  browser?: BrowserView;
  computerUse?: ComputerUseView;
  tasksSuspendedByLock?: boolean;
  personalMemory?: PersonalMemoryView;
  memoryDream?: MemoryDreamView;
  agentRuns?: RunView[];
  selectedTool?: AgentToolId;
  agentRoles?: AgentRoles;
  workbenches?: CustomWorkbenches;
  workbenchAssignments?: import("./workbench-workflow.ts").WorkbenchAssignment[];
  creationDrafts?: CreationDraftSummary[];
  tools?: Partial<Record<AgentToolId, ToolStatus>>;
  toolSettings?: Record<string, ToolConfigurationView>;
  capabilities?: CapabilitySnapshot;
  sequence: number;
  projects: Project[];
  conversations: Conversation[];
  conversationCompletions?: Record<string, ConversationCompletion>;
  projectContexts: ProjectContextView[];
  runs: RunView[];
  tool: ToolStatus;
  organization?: OrganizationPreferences;
  /** This host prepares outlines as content becomes available. Open only saved, readable results. */
  automaticOutlines?: boolean;
  productOutlines?: ProjectOutlineSummary[];
  discussionNotes?: DiscussionNote[];
}

const id = z.string().uuid();
const commandId = z.string().uuid();
const text = z.string().trim().min(1).max(24000);
const name = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine(
    (value) => !/[\u0000-\u001f\u007f-\u009f]/.test(value),
    "名称包含无效字符。",
  );
const directory = z.string().trim().min(1).max(16000);
const organizationScope = z.enum(["pinned", "projects", "conversations"]);
const entryKey = z.string().regex(/^(project|conversation):[0-9a-f-]{36}$/i);
const permissionMode = z.enum(PERMISSION_MODES);
const expertModelOverridesSchema = z.record(agentRoleIdSchema, roleModelSchema);
const expertTuningOverridesSchema = z.record(
  agentRoleIdSchema,
  roleTuningSchema,
);
const expertToolOverridesSchema = z.record(
  agentRoleIdSchema,
  z.enum(AGENT_TOOL_IDS),
);
export const rendererCommandSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("attachment.preview"),
      path: z.string().min(1).max(16000),
    })
    .strict(),
  z
    .object({
      type: z.literal("workbench.checkEvidence"),
      conversationId: id,
      assignmentId: id,
    })
    .strict(),
  z
    .object({
      type: z.literal("workbench.samplePreview"),
      material: workbenchSampleMaterialSchema,
    })
    .strict(),
  ...browserCommands,
  ...computerUseCommands,
  personalMemoryCommand,
  ...memoryDreamCommands,
  compassClaimCommand,
  ...discussionCommands,
  discussionSelectionCommand,
  ...collaborationCommandSchemas,
  ...agentRoleCommands,
  ...workbenchCommands,
  ...creationCommands,
  ...toolSettingsCommandSchemas,
  ...capabilityCommandSchemas,
  ...capabilityEditorCommands,
  z.object({ type: z.literal("snapshot") }).strict(),
  z
    .object({
      type: z.literal("conversation.expert"),
      conversationId: id,
      roleId: agentRoleIdSchema,
      action: z.enum(["add", "remove"]),
    })
    .strict(),
  z
    .object({
      type: z.literal("conversation.role-tool"),
      conversationId: id,
      roleId: agentRoleIdSchema,
      tool: z.enum(["inherit", ...AGENT_TOOL_IDS]),
      model: roleModelSchema.optional(),
      tuning: roleTuningSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("conversation.workbench"),
      conversationId: id,
      workbenchId: z.string().min(1).max(80).nullable(),
      locale: z.enum(["zh-CN", "en"]),
    })
    .strict(),
  z
    .object({
      type: z.literal("conversation.experts.add"),
      conversationId: id,
      roleIds: z.array(agentRoleIdSchema).min(1),
      expertToolOverrides: expertToolOverridesSchema.optional(),
      expertModelOverrides: expertModelOverridesSchema.optional(),
      expertTuningOverrides: expertTuningOverridesSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("conversation.expert.add-another"),
      conversationId: id,
      expertId: agentRoleIdSchema,
      memberId: expertMemberIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("conversation.expert.rename"),
      conversationId: id,
      memberId: agentRoleIdSchema,
      alias: expertMemberNameSchema.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal("conversation.completion.seen"),
      conversationId: id,
      sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    })
    .strict(),
  z
    .object({
      type: z.literal("outline.read"),
      projectId: id,
      checkVersion: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("outline.refresh"),
      projectId: id,
      expectedRevision: z.number().int().nonnegative().optional(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("outline.cancel"),
      projectId: id,
      jobId: id,
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("outline.source"),
      projectId: id,
      expectedRevision: z.number().int().positive(),
      featureId: z.string().trim().min(1).max(200),
      evidenceIndex: z.number().int().nonnegative().max(1000),
    })
    .strict(),
  z
    .object({
      type: z.literal("permissions.read"),
      targetToolId: z.enum(AGENT_TOOL_IDS).optional(),
      toolId: z
        .enum([
          "codex",
          "claude",
          "antigravity",
          "grok",
          "qwen",
          "kimi",
          "minimax",
          "dsh",
        ])
        .optional(),
      conversationId: id.optional(),
      projectId: id.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("workspace.trust.respond"),
      requestId: id,
      accept: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("permissions.select"),
      targetToolId: z.enum(AGENT_TOOL_IDS).optional(),
      toolId: z
        .enum([
          "codex",
          "claude",
          "antigravity",
          "grok",
          "qwen",
          "kimi",
          "minimax",
          "dsh",
        ])
        .optional(),
      conversationId: id.optional(),
      projectId: id.optional(),
      mode: permissionMode,
      expectedChoice: permissionMode.optional(),
      confirmed: z.boolean().optional(),
      expectedEpoch: z.number().int().nonnegative().optional(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("search"),
      query: z.string().max(500),
      filter: z
        .enum(["all", "projects", "conversations", "content"])
        .default("all"),
      offset: z.number().int().nonnegative().max(1000000).default(0),
      limit: z.number().int().min(1).max(100).default(60),
    })
    .strict(),
  z.object({ type: z.literal("tool.reconnect") }).strict(),
  z
    .object({
      type: z.literal("evolution.configure"),
      periodic: z.boolean().optional(),
      projectId: id,
      conversationId: id.optional(),
      requestInputId: id.optional(),
      mode: z.enum(["confirm", "automatic"]),
      expectedRevision: z.number().int().positive().optional(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("evolution.control"),
      projectId: id,
      action: z.enum(["pause", "resume", "check", "extend", "disable"]),
      expectedRevision: z.number().int().positive(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("evolution.defer"),
      projectId: id,
      findingId: id,
      expectedRevision: z.number().int().positive(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("evolution.dismiss"),
      projectId: id,
      inputId: id,
    })
    .strict(),
  z.object({ type: z.literal("evolution.observe"), projectId: id }).strict(),
  z
    .object({
      type: z.literal("experience.start"),
      runId: id,
      artifactId: id,
      mode: z.enum(["confirm", "automatic"]).default("confirm"),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("experience.choose"),
      runId: id,
      expectedRevision: z.number().int().positive(),
      choice: z.enum(["recommended", "later", "accept", "defer"]),
      findingIds: z.array(id).max(24).optional(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("experience.resume"),
      runId: id,
      expectedRevision: z.number().int().positive(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("experience.retry"),
      runId: id,
      expectedRevision: z.number().int().positive(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("project.create"),
      name,
      directories: z.array(directory).max(64),
      createDirectory: z
        .object({ path: directory, confirmed: z.literal(true) })
        .strict()
        .optional(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("project.update"),
      projectId: id,
      name,
      directories: z.array(directory).max(64),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("project.archive"),
      projectId: id,
      archived: z.boolean(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("project.pin"),
      projectId: id,
      pinned: z.boolean(),
      commandId,
    })
    .strict(),
  z
    .object({ type: z.literal("project.remove"), projectId: id, commandId })
    .strict(),
  z
    .object({ type: z.literal("project.restore"), projectId: id, commandId })
    .strict(),
  z
    .object({
      type: z.literal("conversation.rename"),
      conversationId: id,
      title: name,
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("conversation.assign"),
      conversationId: id,
      projectId: id.nullable(),
      confirmed: z.boolean().optional(),
      expectedProjectId: id.nullable().optional(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("conversation.archive"),
      conversationId: id,
      archived: z.boolean(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("conversation.bookmark"),
      conversationId: id,
      inputId: id,
      bookmarked: z.boolean(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("conversation.pin"),
      conversationId: id,
      pinned: z.boolean(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("conversation.delete"),
      conversationId: id,
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("conversation.restore"),
      conversationId: id,
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("organization.sort"),
      scope: organizationScope,
      mode: z.enum(["manual", "recent"]),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("organization.reorder"),
      scope: organizationScope,
      projectId: id.optional(),
      entries: z.array(entryKey).max(10000),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("organization.drop"),
      kind: z.enum(["project", "conversation"]),
      id,
      scope: organizationScope,
      projectId: id.nullable().optional(),
      before: entryKey.nullable().optional(),
      confirmed: z.boolean().optional(),
      expectedProjectId: id.nullable().optional(),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("conversation.start"),
      workbenchId: z.string().min(1).max(80).optional(),
      workbenchLocale: z.enum(["zh-CN", "en"]).optional(),
      sampleWorkbenchId: z.string().min(1).max(80).optional(),
      sampleMaterials: workbenchSampleMaterialsSchema.optional(),
      toolId: z.enum(AGENT_TOOL_IDS).optional(),
      toolOverride: z.enum(AGENT_TOOL_IDS).optional(),
      modelOverride: roleModelSchema.optional(),
      tuningOverride: roleTuningSchema.optional(),
      expertToolOverrides: expertToolOverridesSchema.optional(),
      expertModelOverrides: expertModelOverridesSchema.optional(),
      expertTuningOverrides: expertTuningOverridesSchema.optional(),
      projectId: id.nullable().optional(),
      cwd: directory.optional(),
      permissionMode: permissionMode.optional(),
      permissionConfirmed: z.boolean().optional(),
      expertIds: z.array(agentRoleIdSchema).optional(),
      expertMembers: expertMembersSchema.optional(),
      expertRoleId: agentRoleIdSchema.optional(),
      roleMentions: z.array(roleMentionSchema).optional(),
      references: composerReferencesSchema.optional(),
      text,
      outlineContext: outlineContextSchema.optional(),
      discussionFocus: discussionFocusSchema.optional(),
      commandId,
    })
    .strict()
    .refine(
      (command) => validComposerReferences(command.text, command.references),
      "消息引用位置无效。",
    ),
  z
    .object({
      type: z.literal("conversation.message"),
      conversationId: id,
      expertRoleId: agentRoleIdSchema.optional(),
      roleMentions: z.array(roleMentionSchema).optional(),
      references: composerReferencesSchema.optional(),
      text,
      outlineContext: outlineContextSchema.optional(),
      discussionFocus: discussionFocusSchema.optional(),
      commandId,
    })
    .strict()
    .refine(
      (command) => validComposerReferences(command.text, command.references),
      "消息引用位置无效。",
    ),
  z
    .object({
      type: z.literal("conversation.message.queue"),
      conversationId: id,
      afterRunId: id,
      text,
      draft: z
        .object({
          text: z.string().max(24000),
          attachments: z.array(z.string().min(1).max(16000)).optional(),
          outlineContext: outlineContextSchema.optional(),
          discussionFocus: discussionFocusSchema.optional(),
          expertRoleId: agentRoleIdSchema.optional(),
          roleMentions: z.array(roleMentionSchema).optional(),
          references: composerReferencesSchema.optional(),
        })
        .strict(),
      commandId,
    })
    .strict()
    .refine(
      (command) =>
        validComposerReferences(command.text, command.draft.references),
      "消息引用位置无效。",
    ),
  z
    .object({
      type: z.literal("conversation.message.route"),
      runId: id,
      inputId: id,
      action: z.enum(["join", "requeue", "cancel", "start"]),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("context.resolve"),
      runId: id,
      decisionId: id,
      expectedRevision: z
        .number()
        .int()
        .nonnegative()
        .max(Number.MAX_SAFE_INTEGER),
      optionId: z.string().trim().min(1).max(80),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("context.defer"),
      runId: id,
      decisionId: id,
      expectedRevision: z
        .number()
        .int()
        .nonnegative()
        .max(Number.MAX_SAFE_INTEGER),
      commandId,
    })
    .strict(),
  z
    .object({ type: z.literal("run.start"), projectId: id, text, commandId })
    .strict(),
  z
    .object({ type: z.literal("run.message"), runId: id, text, commandId })
    .strict(),
  z.object({ type: z.literal("run.pause"), runId: id, commandId }).strict(),
  z.object({ type: z.literal("run.resume"), runId: id, commandId }).strict(),
  z.object({ type: z.literal("run.end"), runId: id, commandId }).strict(),
  z
    .object({
      type: z.literal("run.session.recover"),
      runId: id,
      threadId: z.string().min(1).max(512),
      commandId,
    })
    .strict(),
  z
    .object({
      type: z.literal("run.answer"),
      runId: id,
      questionId: id,
      revision: z.number().int().positive(),
      text,
      references: composerReferencesSchema.optional(),
      commandId,
    })
    .strict()
    .refine(
      (command) => validComposerReferences(command.text, command.references),
      "消息引用位置无效。",
    ),
  z
    .object({
      type: z.literal("user-question.answer"),
      runId: id,
      questionId: id,
      text,
      references: composerReferencesSchema.optional(),
      commandId,
    })
    .strict()
    .refine(
      (command) => validComposerReferences(command.text, command.references),
      "消息引用位置无效。",
    ),
  z
    .object({
      type: z.literal("prompt.answer"),
      runId: id,
      promptId: id,
      commandId,
      decision: z
        .enum(["accept", "acceptForSession", "decline", "cancel"])
        .optional(),
      references: composerReferencesSchema.optional(),
      answers: z.record(z.string(), z.array(z.string().max(12000))).optional(),
      content: z.record(z.string(), z.unknown()).optional(),
      decisionKey: z.string().min(1).max(120).optional(),
    })
    .strict()
    .refine((command) => {
      if (!command.references?.length) return true;
      const values = Object.values(command.answers ?? {});
      return (
        !command.decision &&
        !command.decisionKey &&
        !command.content &&
        values.length === 1 &&
        values[0].length === 1 &&
        validComposerReferences(values[0][0], command.references)
      );
    }, "消息引用位置无效。"),
  z
    .object({
      type: z.literal("item.read"),
      runId: id,
      itemId: z.string().min(1).max(500),
    })
    .strict(),
  z.object({ type: z.literal("run.items"), runId: id }).strict(),
  z
    .object({
      type: z.literal("resource.open"),
      projectId: id,
      href: z.string().min(1).max(16000),
      basePath: z.string().max(16000).optional(),
    })
    .strict(),
  z
    .object({ type: z.literal("artifact.open"), runId: id, artifactId: id })
    .strict(),
  z
    .object({
      type: z.literal("artifact.service"),
      runId: id,
      artifactId: id,
      action: z.enum(["start", "stop"]),
    })
    .strict(),
]);
export type RendererCommand = z.infer<typeof rendererCommandSchema>;
export const coreCommandSchema = z.union([
  rendererCommandSchema,
  z
    .object({
      type: z.literal("tool.terminalTarget"),
      id: z.enum(AGENT_TOOL_IDS),
    })
    .strict(),
  z
    .object({
      type: z.literal("attachment.grant"),
      paths: z.array(z.string().min(1).max(16000)).min(1).max(512),
    })
    .strict(),
  z
    .object({
      type: z.literal("workbench.grantSampleFiles"),
      paths: z.array(z.string().min(1).max(16000)).max(64),
    })
    .strict(),
  z
    .object({
      type: z.literal("resource.file"),
      source: resourceFileSourceSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("project.add"),
      path: z.string().min(1).max(16000),
    })
    .strict(),
]);
export type CoreCommand = z.infer<typeof coreCommandSchema>;

export type WorkspaceTrustRequest = {
  id: string;
  toolId: "antigravity";
  toolName: "Antigravity CLI";
  cwd: string;
  directories: string[];
};

export type CommandResult = {
  snapshot: Snapshot;
  creationDraft?: CreationDraftDetail;
  capabilityEditor?: CapabilityEditorDocument;
  capabilityEditorFile?: { text?: string; bytes: number };
  capabilityEntryId?: string;
  connectorCheck?: ConnectorCheck;
  creationFile?: { text?: string; bytes: number };
  creationSkill?: CreationSkillPreview;
  terminalExecutable?: string;
  cancelledDraft?: RunningMessageDraft;
  selectedSampleFiles?: string[];
  compassQuote?: CompassDisplayQuote | null;
  workspaceTrust?: WorkspaceTrustRequest;
  workspaceCancelled?: boolean;
  capabilitySource?: import("./capabilities.ts").CapabilitySourceInfo;
  githubBrowserPage?: import("./github-connector.ts").GitHubBrowserPage;
  capabilityResource?: {
    title: string;
    source: string;
    content: string;
    sha256: string;
  };
  outline?: ProjectOutlineView;
  permissions?: ConversationPermissionView;
  projectId?: string;
  runId?: string;
  conversationId?: string;
  item?: WorkItem;
  items?: WorkItem[];
  resource?: ResourceView;
  localFile?: LocalResourceFile;
  search?: WorkspaceSearchPage;
  assignment?: {
    requiresConfirmation: boolean;
    description: string;
    fromProjectId: string | null;
    toProjectId: string | null;
  };
};
export type Reply<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; cancelled?: boolean; uncertain?: boolean };
export type WindowTheme = "system" | "dark" | "light";

export interface DesktopAPI {
  /** Optional host services. An absent service never simulates a successful operation. */
  updates?: SoftwareUpdateClient;
  toolSettings?: ToolSettingsClient;
  preferences?: import("./app-preferences-client.ts").AppPreferencesClient;
  backups?: import("./data-backup.ts").BackupClient;
  voiceInput?: import("./voice-input.ts").VoiceInputHost;
  awaken?: import("./awaken.ts").AwakenHost;
  platform: string;
  setCompletionView?(conversationId: string | null): void;
  reportStartup?(stage: "shell" | "ready"): void;
  setTheme(theme: WindowTheme): Promise<Reply<null>>;
  chooseProject(): Promise<Reply<CommandResult> | null>;
  chooseDirectories(): Promise<string[] | null>;
  chooseFiles(): Promise<string[] | null>;
  chooseWorkbenchFiles?(): Promise<string[] | null>;
  chooseAttachments?(
    kind: import("./composer-attachments.ts").ComposerAttachmentKind,
  ): Promise<
    import("./composer-attachments.ts").ComposerAttachmentResource[] | null
  >;
  receiveAttachment?(
    file: File,
    folder: boolean,
  ): Promise<import("./composer-attachments.ts").ComposerAttachmentResource>;
  defaultProjectDirectory(): Promise<string>;
  send(command: RendererCommand): Promise<Reply<CommandResult>>;
  webPreview(command: WebPreviewCommand): Promise<Reply<WebPreviewState>>;
  onWebPreview(listener: (state: WebPreviewState) => void): () => void;
  openExternal(url: string): Promise<Reply<null>>;
  resourceFileAction?(action: ResourceFileAction): Promise<Reply<null>>;
  onSnapshot(listener: (snapshot: Snapshot) => void): () => void;
  onError(listener: (message: string) => void): () => void;
  onOpenSettings(listener: () => void): () => void;
}

export const ACTIVE_STATUSES: readonly RunStatus[] = [
  "starting",
  "running",
  "pausing",
];
export const canContinue = (status: RunStatus) =>
  ["paused", "recoverable", "failed"].includes(status);
export const isRunFinished = (status: RunStatus) =>
  status === "completed" || status === "failed" || status === "ended";

export function canEndRun(
  run: Pick<
    Run,
    "status" | "agent" | "experience" | "evolution" | "localDiscussion"
  >,
) {
  return (
    run.status === "paused" &&
    !run.agent &&
    !run.experience &&
    !run.evolution &&
    !run.localDiscussion
  );
}

export const statusLabel: Record<RunStatus, string> = {
  starting: "正在接入",
  running: "正在推进",
  pausing: "正在停下",
  paused: "已暂停",
  awaiting_input: "需要你决定",
  completed: "本轮已结束",
  ended: "任务已结束",
  failed: "执行遇到问题",
  recoverable: "等待接续",
};
