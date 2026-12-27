import {
  ComposerAddMenu,
  type ComposerAddMenuHandle,
  type ComposerMenuOrigin,
} from "./ComposerAddMenu.tsx";
import { CatalogUsageContext } from "./CatalogUsage.tsx";
import type { CatalogUse } from "../../../packages/contracts/src/catalog-usage.ts";
import {
  composerSources,
  type ComposerSourceOption,
} from "./composer-sources.ts";
import {
  attachmentName,
  mergeAttachmentPaths,
  workbenchAttachment,
} from "./attachment-paths.ts";
import { attachmentNeedsSelection } from "../../../packages/contracts/src/composer-attachments.ts";
import {
  ComposerAttachmentTray,
  useComposerAttachments,
  type ChatAttachment,
} from "./ComposerAttachments.tsx";
import { ComposerMessage } from "./ComposerMessage.tsx";
import { replyActionText } from "./remark-file-citations.ts";
import { MessageActions, type MessageActionProps } from "./MessageActions.tsx";
import {
  appendMessageDraft,
  inputBody,
  messageReference,
} from "./message-actions.ts";
import { ConversationQuoteSelection } from "./ComposerQuoteSelection.tsx";
import {
  referenceToken,
  offsetComposerReferences,
  type ComposerReferenceSource,
  type ComposerReference,
} from "../../../packages/contracts/src/composer-references.ts";
import { useT } from "./localization.tsx";
import { LanguageProvider, useLanguage, useLocale } from "./localization.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import {
  agentToolName,
  nativeThreadTool,
} from "../../../packages/contracts/src/ui-services.ts";
import {
  ASSISTANT_NAME,
  ASSISTANT_ROLE_ID,
  addAnotherExpert,
  addressedExpertId,
  addressedExpertIds,
  agentRoles,
  directExpertId,
  conversationExpertChoices,
  conversationExpertRole,
  expertDefinitionIdentity,
  expertIdsForDefinition,
  filterExpertMembers,
  historicalRoleIdentity,
  matchesMessageRecipient,
  recentMentionedExpertIds,
  renameExpertMember,
  roleDisplayName,
  type AgentRoleBinding,
  type MemberExpert,
  type RoleTuning,
} from "../../../packages/contracts/src/agent-roles.ts";
import {
  ConversationExperts,
  RoleAvatar,
  RoleTool,
} from "./ConversationExperts.tsx";
import { canReceiveReply, navigationEntries } from "./message-navigation.ts";
import { ConversationMessageNavigation } from "./ConversationMessageNavigation.tsx";
import {
  detachDraftExpert,
  editRoleMentions,
  expertMentionQuery,
  renameDraftMentions,
  roleMentionsIn,
  scanRoleMentions,
  type MentionRole,
} from "./role-mentions.tsx";
import {
  expertRemovalInSnapshot,
  updateExpertBindings,
} from "../../../packages/contracts/src/expert-membership.ts";
import {
  expertUpdateAnchor,
  publishedExpertReply,
} from "../../../packages/contracts/src/collaboration.ts";
import { delegatedReplyItems } from "./conversation-activity-model.ts";
import { RoleSettings } from "./RoleSettings.tsx";
import {
  expertDirectoryGroups,
  type ExpertDirectoryCategory,
} from "./expert-directory.ts";
import {
  WorkbenchesNav,
  WorkbenchesPage,
  type WorkbenchSelection,
} from "./ProfessionalWorkbenches.tsx";
import {
  acceptsWorkbenchMaterial,
  isDeclaredWorkbenchResource,
  isWorkbenchExpert,
  resolveWorkbenchBinding,
  workbenchEdition,
  selectConversationWorkbench,
  workbenchMembers,
  workbenchMemberRemovalReason,
  type WorkbenchSampleMaterial,
  type WorkbenchBinding,
} from "../../../packages/contracts/src/workbenches.ts";
import { workbenchExampleText } from "../../../packages/contracts/src/workbench-example.ts";
import {
  captureAppFocus,
  restoreAppFocus,
  type FocusReturnRecord,
} from "./focus-modality.ts";
import { AssignmentProgress } from "./WorkbenchWorkflow.tsx";
import {
  finishSample,
  pendingSample,
  sampleDocument,
} from "./workbench-sample-document.ts";
import {
  conversationFileSources,
  type ReplyFileSources,
} from "./reply-file-sources.ts";
import { useWorkspaceConsent } from "./WorkspaceConsent.tsx";
import {
  StudioProvider,
  useAppClient,
  useStudioRuntime,
  useUIPreferences,
  type StudioRuntime,
} from "./runtime.tsx";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type CSSProperties,
} from "react";
import {
  ACTIVE_STATUSES,
  availableProjectEvolutions,
  currentEvolutionIntent,
  canContinue,
  canEndRun,
  isRunFinished,
  navigableInput,
  LOCAL_ATTACHMENTS_HEADER,
  type CommandResult,
  type Reply,
  type RendererCommand,
  type Snapshot,
  type UserInput,
  type WorkItem,
  type RunView,
  type ProjectContextDecision,
  type Project,
  type Conversation,
  type ResourceView,
  type PreviewService,
  type ExperienceEvidence,
} from "../../../packages/contracts/src/contracts.ts";
import type {
  ResourceFileAction,
  ResourceFileSource,
} from "../../../packages/contracts/src/resource-preview.ts";
import { isConfirmedProjectAgreement } from "../../../packages/contracts/src/project-context.ts";
import { TASK_PAUSED_BY_LOCK } from "../../../packages/contracts/src/screen-work.ts";
import { AgentCollaboration } from "./AgentCollaboration.tsx";
import { CapabilitiesPage } from "./CapabilitiesPage.tsx";
import {
  capabilitySections as capabilityDefinitions,
  capabilityCategories,
  matchesCapabilityCategory,
} from "./capability-sections.ts";
import { Icon, Markdown } from "./components.tsx";
import {
  ApprovalQueue,
  ApprovalRequests,
  isApprovalRequest,
  type ApprovalSource,
} from "./ApprovalRequests.tsx";
import {
  ConversationActivity,
  UserQuestionPanel,
  UserQuestionHistory,
} from "./ConversationActivity.tsx";
import {
  activityGroups,
  conversationAttention,
  highestConversationAttention,
  questionBindings,
  questionIsCurrent,
  type ActivityGroup,
  type QuestionBinding,
} from "./activity-bindings.ts";
import { ArtifactDelivery } from "./ArtifactDelivery.tsx";
import { CreationDraftCard, CreationMethodEditor } from "./CreationDrafts.tsx";
import { WorkbenchEditor } from "./WorkbenchEditor.tsx";
import {
  creationLabels,
  creationSaveLabel,
  creationTitle,
  selectedMemberDrafts,
  type CreationContent,
  type CreationDraftDetail,
  type CreationDraftSummary,
  type CreationKind,
  type ReviewedCreationSkill,
} from "../../../packages/contracts/src/creation-drafts.ts";
import {
  workbenchNameKey,
  type CustomWorkbench,
} from "../../../packages/contracts/src/workbenches.ts";
import { professionalWorkbenches } from "./professional-workbenches.ts";
import { processMessages } from "../../../packages/contracts/src/reply-presentation.ts";
import { ActivityDisclosure } from "./ActivityDisclosure.tsx";
import { ComputerSession } from "./ComputerUse.tsx";
import { Awaken, AwakenNavIcon } from "./Awaken.tsx";
import type { AwakenLive } from "./awaken-live.ts";
import {
  activityTurnStatus,
  quietProgressDeadline,
  workFeedback,
} from "./work-feedback.ts";
import {
  inputSourceAnchor,
  resolveSource,
  sourceAnchor,
  SourceRequests,
  type SourceLocation,
  type SourceReference,
} from "./source-navigation.ts";
import {
  deliveryWorkPlacement,
  deliveryChanges,
  deliveryServiceOwners,
  type DeliveryArtifact,
} from "./delivery-bindings.ts";
import { ExperienceView, type ExperienceMode } from "./ExperienceView.tsx";
import {
  EvolutionDialog,
  EvolutionOffer,
  EvolutionResult,
  EvolutionRound,
  EvolutionStatus,
} from "./ProjectEvolution.tsx";
import {
  experienceBindings,
  experiencePreviewAction,
  type ExperienceBinding,
} from "./experience-bindings.ts";
import {
  activityDetails,
  type ActivityFile,
  type ActivityService,
} from "./conversation-activity-model.ts";
import { ContextDisclosure, ContextDecision } from "./ContextDisclosure.tsx";
import { DesignIcon, DesignIconSprite } from "./DesignIcon.tsx";
import { ProjectSidebar, type SidebarDrop } from "./ProjectSidebar.tsx";
import { PreviewPanel, type PreviewDocument } from "./PreviewPanel.tsx";
import { outlineSourceIdentity } from "./preview-documents.ts";
import { SearchDialog } from "./SearchDialog.tsx";
import { RoleConfiguration } from "./RoleConfiguration.tsx";
import { PermissionPicker } from "./PermissionPicker.tsx";
import { SettingsPage, type SettingsSection } from "./SettingsPage.tsx";
import {
  SoftwareUpdateNotice,
  useSoftwareUpdateView,
} from "./SoftwareUpdates.tsx";
import { ArchiveManager } from "./ArchiveManager.tsx";
import { Compass } from "./Compass.tsx";
import { MemoryDream } from "./MemoryDream.tsx";
import {
  useSidebarPeek,
  type CapabilitySection,
  type SidebarView,
} from "./useSidebarPeek.ts";
import {
  ProjectEditor,
  RenameConversation,
  useConfirmation,
} from "./OrganizationDialogs.tsx";
import { ConversationProjectPicker } from "./ConversationProjectPicker.tsx";
import { ProductOutlineWorkspace } from "./ProductOutlineWorkspace.tsx";
import { DiscussionNotesDialog } from "./DiscussionNotesDialog.tsx";
import {
  discussionScopeKey,
  discussionScopeOf,
  sameDiscussionSelection,
  type DiscussionSelectionCommand,
  scopedDiscussionNotes,
  type DiscussionNote,
  type DiscussionScope,
} from "../../../packages/contracts/src/discussion-notes.ts";
import {
  outlineReadPlan,
  type OutlineReadSelection,
} from "./outline-read-plan.ts";
import {
  outlineFeatures,
  type OutlineContext,
  type OutlineEvidence,
  type OutlineFeature,
  type OutlineReference,
  type ProjectOutlineView,
} from "../../../packages/contracts/src/product-outline.ts";
import { useConversationViewport } from "./useConversationViewport.ts";
import { useConversationCompletion } from "./useConversationCompletion.ts";
import { conversationOutcome } from "../../../packages/contracts/src/conversation-completion.ts";
import { useAppFocusModality } from "./useFocusModality.ts";
import { useSharedTooltips } from "./useSharedTooltips.ts";
import { useSharedToasts, type ToastMessage } from "./useSharedToasts.ts";
import {
  acknowledgeDraft,
  initializeDrafts,
  findOrCreateDraft,
  startSeededDraft,
  assignDraftProject,
  addDraftAttachments,
  draftExpertTools,
  type ConversationDraft,
} from "./conversation-drafts.ts";
import {
  beginSubmission,
  failSubmission,
  finishSubmission,
  restoreSubmission,
  submissionAnchor,
  submissionReceipt,
  type MessageSubmission,
} from "./message-submission.ts";
import { RunningMessageReceipt } from "./RunningMessageReceipt.tsx";
import {
  createDesktopMessageRouting,
  type RunningMessageAction,
} from "./running-message-routing.ts";
import {
  VoiceDraftPreview,
  VoiceInputControl,
  VoiceInputNotice,
} from "./VoiceInput.tsx";
import { useVoiceInput, voiceTestScope } from "./useVoiceInput.ts";
import {
  composerTextLimit,
  voiceErrors,
} from "../../../packages/contracts/src/voice-input.ts";
import { insertVoiceText } from "./voice-draft.ts";

const empty: Snapshot = {
  sequence: -1,
  projects: [],
  conversations: [],
  projectContexts: [],
  runs: [],
  tool: {
    status: "connecting",
    name: "Codex",
    version: null,
    path: null,
    error: null,
  },
};
type Draft = ConversationDraft;
const workspaceTitles = {
  projects: "SelfMe",
  experts: "专家",
  workbenches: "专业工作台",
  settings: "设置",
} as const;
function isWorkspaceView(
  view: SidebarView,
): view is keyof typeof workspaceTitles {
  return Object.hasOwn(workspaceTitles, view);
}
const capabilitySections = [
  { id: "skills", icon: "skills", activeIcon: "skills-solid" },
  {
    id: "plugins",
    icon: "extension",
    activeIcon: "extension-solid",
  },
  {
    id: "connectors",
    icon: "connector",
    activeIcon: "connector-solid",
  },
] as const;
const clock = (date: string, locale: string) =>
  new Date(date).toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
  });

export function App(props: StudioRuntime) {
  return (
    <LanguageProvider client={props.client} storage={props.storage}>
      <AppSession {...props} />
    </LanguageProvider>
  );
}

function AppSession({
  client,
  storage,
  onRequest,
  WebSurface,
  runningMessages,
  desktopMessageRouting,
  awakenTransport,
  voiceInput,
}: StudioRuntime) {
  const workspaceConsent = useWorkspaceConsent(client);
  const runtime = useMemo(
    () => ({
      client: workspaceConsent.client,
      storage,
      onRequest,
      WebSurface,
      awakenTransport,
      voiceInput,
      runningMessages: desktopMessageRouting
        ? createDesktopMessageRouting(workspaceConsent.client)
        : runningMessages,
    }),
    [
      workspaceConsent.client,
      storage,
      onRequest,
      WebSurface,
      runningMessages,
      desktopMessageRouting,
      awakenTransport,
      voiceInput,
    ],
  );
  return (
    <StudioProvider runtime={runtime}>
      <Application />
      {workspaceConsent.dialog}
    </StudioProvider>
  );
}

function Application() {
  const tr = useT();
  const locale = useLocale();
  const api = useAppClient();

  const [live, setLive] = useState<AwakenLive | null>(null);
  const updateView = useSoftwareUpdateView(api.updates);
  const { onRequest, runningMessages, voiceInput } = useStudioRuntime();
  const { read: saved, write: remember } = useUIPreferences();
  useSharedTooltips();
  useAppFocusModality();
  const [snapshot, setSnapshot] = useState(empty);
  const accept = useCallback((value: Snapshot) => {
    setSnapshot((previous) =>
      value.sequence >= previous.sequence ? value : previous,
    );
  }, []);
  const [projectId, setProjectId] = useState<string>(
    saved("selfme-app-project", ""),
  );
  const [selectedConversationId, setSelectedConversationId] = useState<
    string | null
  >(saved("selfme-app-conversation", null));
  const [newConversation, setNewConversation] = useState(
    saved("selfme-app-new-conversation", !selectedConversationId),
  );
  const [initialDraftState] = useState(() =>
    initializeDrafts(saved<Record<string, Draft>>("selfme-app-drafts", {}), {
      projectId: projectId || null,
      currentKey: saved("selfme-app-draft-key", undefined),
    }),
  );
  const [drafts, setDrafts] = useState<Record<string, Draft>>(
    initialDraftState.drafts,
  );
  const latestDrafts = useRef(drafts);
  latestDrafts.current = drafts;
  const submitting = useRef(false);
  const [currentDraftKey, setCurrentDraftKey] = useState(
    initialDraftState.draftKey,
  );
  const [pinnedSidebar, setSidebar] = useState(true);
  const [view, setView] = useState<
    keyof typeof workspaceTitles | "capabilities"
  >("projects");
  const [narrowViewport, setNarrowViewport] = useState(false);
  useLayoutEffect(() => {
    const query = window.matchMedia("(width < 860px)");
    const update = () => setNarrowViewport(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const compactWorkbench = narrowViewport && view === "workbenches";
  const sidebar = pinnedSidebar && !compactWorkbench;
  const [outlineProjectId, setOutlineProjectId] = useState<string | null>(null);
  const [discussionScope, setDiscussionScope] =
    useState<DiscussionScope | null>(null);
  const [outlineSelection, setOutlineSelection] = useState("");
  const [outlineOrigin, setOutlineOrigin] = useState<{
    key: string;
    runId?: string;
    findingId?: string;
    featureId: string;
    pointer: boolean;
  } | null>(null);
  const pendingOutlineReturn = useRef<typeof outlineOrigin>(null);
  const [outlines, setOutlines] = useState<Record<string, ProjectOutlineView>>(
    {},
  );
  const [outlineLoading, setOutlineLoading] = useState<Record<string, boolean>>(
    {},
  );
  const [outlineErrors, setOutlineErrors] = useState<Record<string, string>>(
    {},
  );
  const outlineReads = useRef(new Map<string, number>());
  const previousOutlineRead = useRef<OutlineReadSelection | null>(null);
  const activeOutline = useRef<string | null>(outlineProjectId);
  activeOutline.current = outlineProjectId;
  const outlineSourceRequests = useRef(new SourceRequests());
  const activeOutlineRevision = useRef(0);
  const [extensionSection, setExtensionSection] =
    useState<CapabilitySection>("skills");
  const [capabilityFilter, setCapabilityFilter] = useState(0);
  const [expertCategory, setExpertCategory] =
    useState<ExpertDirectoryCategory>("all");
  const expertDirectory = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (expertDirectory.current) expertDirectory.current.scrollTop = 0;
  }, [expertCategory]);
  const [workbenchSelection, setWorkbenchSelection] =
    useState<WorkbenchSelection>("all");
  const [expertEditor, setExpertEditor] = useState<{
    id: string;
    stamp: string;
  }>();
  const [createdDirectoryEntry, setCreatedDirectoryEntry] = useState<{
    kind: CreationKind;
    id: string;
    stamp: string;
  }>();
  const [creationEditor, setCreationEditor] = useState<CreationDraftDetail>();
  const [creationRead, setCreationRead] = useState<{
    id: string;
    error?: string;
  }>();
  const creationRequest = useRef(0);
  const sidebarView: SidebarView =
    view === "capabilities" ? extensionSection : view;
  const peek = useSidebarPeek({
    open: sidebar,
    overlayOnly: compactWorkbench,
    view: sidebarView,
    onOpenChange: setSidebar,
    onViewChange: (next) => {
      setCreatedDirectoryEntry(undefined);
      if (next !== "projects") setOutlineProjectId(null);
      if (isWorkspaceView(next)) {
        if (next === "experts") setExpertEditor(undefined);
        setView(next);
      } else {
        setExtensionSection(next);
        setCapabilityFilter(0);
        setView("capabilities");
      }
    },
  });
  useLayoutEffect(() => {
    if (compactWorkbench) peek.close(true);
  }, [compactWorkbench, peek.close]);
  const sidebarToggleOpen = compactWorkbench ? peek.visible : sidebar;
  const [settingsDestination, setSettingsDestination] = useState<
    SettingsSection | "assistant-tool"
  >("general");
  const focusAssistantTool = settingsDestination === "assistant-tool";
  const settingsSection = focusAssistantTool ? "tools" : settingsDestination;
  useEffect(() => {
    if (view !== "settings" && focusAssistantTool)
      setSettingsDestination("tools");
  }, [view, focusAssistantTool]);
  const [editor, setEditor] = useState<{
    project?: Project;
    assignDraft?: boolean;
  } | null>(null);
  const [renaming, setRenaming] = useState<Conversation | null>(null);
  const [evolutionDialog, setEvolutionDialog] = useState<{
    projectId: string;
    requestInputId?: string;
  } | null>(null);
  const evolutionProjectId = evolutionDialog?.projectId;
  function openEvolution(projectId: string, requestInputId?: string) {
    setEvolutionDialog({ projectId, requestInputId });
  }
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveProjectId, setArchiveProjectId] = useState<
    string | undefined
  >();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const { confirm, confirmation } = useConfirmation();
  useSharedToasts(toast, setToast, !!confirmation);
  const [expandedProjects, setExpandedProjects] = useState<
    Record<string, boolean>
  >({});
  const [searchOpen, setSearchOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewMaximized, setPreviewMaximized] = useState(false);
  const [previewWidth, setPreviewWidth] = useState(
    saved("selfme-app-preview-width", 480),
  );
  const [previewRange, setPreviewRange] = useState({ min: 360, max: 1000 });
  const surface = useRef<HTMLDivElement>(null);
  const previewToggle = useRef<HTMLButtonElement>(null);
  const [theme, setTheme] = useState<"system" | "dark" | "light">(
    saved("selfme-app-theme", "system"),
  );
  const {
    language,
    choose: chooseLanguage,
    pending: languagePending,
  } = useLanguage();
  const [busy, setBusy] = useState(false);
  const [permissionActivity, setPermissionActivity] = useState({
    scope: "",
    busy: false,
  });
  const [workspaceErrors, setWorkspaceErrors] = useState<
    Record<string, string>
  >({});
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [bridgeBroken, setBridgeBroken] = useState(false);
  const [previewTabs, setPreviewTabs] = useState<
    Array<PreviewDocument & { projectId?: string }>
  >([]);
  const [activePreviewPath, setActivePreviewPath] = useState<string | null>(
    null,
  );
  const composer = useRef<HTMLTextAreaElement>(null);
  const composerHighlights = useRef<HTMLDivElement>(null);
  const composerDock = useRef<HTMLDivElement>(null);
  const [sourceTarget, setSourceTarget] = useState<SourceLocation | null>(null);
  const [locatedInput, setLocatedInput] = useState<{
    key: string;
    id: string;
  }>();
  useEffect(() => {
    if (!locatedInput) return;
    const timer = setTimeout(() => setLocatedInput(undefined), 1800);
    return () => clearTimeout(timer);
  }, [locatedInput]);
  const sourceRequests = useRef(new SourceRequests());
  const sourceConversation = useRef<string | null>(null);
  const locatedSource = useRef(0);
  const [earlierItems, setEarlierItems] = useState<Record<string, WorkItem[]>>(
    {},
  );
  const [deliveryHistory, setDeliveryHistory] = useState<
    Record<string, WorkItem[]>
  >({});
  const [deliveryHistoryError, setDeliveryHistoryError] = useState<
    Record<string, string>
  >({});
  const deliveryReads = useRef(new Map<string, number>());
  const [expandedOutputs, setExpandedOutputs] = useState<
    Record<string, WorkItem>
  >({});
  const currentConversation = newConversation
    ? undefined
    : snapshot.conversations.find(
        (value) => value.id === selectedConversationId,
      );
  const draftProjectId = drafts[currentDraftKey]?.projectId ?? null;
  const project = snapshot.projects.find(
    (value) =>
      value.id ===
      (currentConversation ? currentConversation.projectId : draftProjectId),
  );
  const readOnly = !!(currentConversation?.archivedAt || project?.archivedAt);
  const runs = snapshot.runs
    .filter(
      (value) =>
        value.conversationId === currentConversation?.id && currentConversation,
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const run =
    runs.find(
      (value) => !value.localDiscussion && value.evolution?.kind !== "control",
    ) ??
    runs.find((value) => !value.localDiscussion) ??
    runs[0];
  const allExecutionRuns = [...snapshot.runs, ...(snapshot.agentRuns ?? [])];
  const activeConversationId = currentConversation?.id;
  const fileHistory = useMemo(() => {
    if (!activeConversationId) return [];
    const parents = snapshot.runs.filter(
      (value) => value.conversationId === activeConversationId,
    );
    const ids = new Set(parents.map((value) => value.id));
    return conversationFileSources([
      ...parents,
      ...(snapshot.agentRuns ?? []).filter(
        (value) => value.agent && ids.has(value.agent.rootRunId),
      ),
    ]);
  }, [activeConversationId, snapshot.runs, snapshot.agentRuns]);
  const roles = snapshot.agentRoles ?? agentRoles(null);
  function displayExpert(role: MentionRole | undefined) {
    return role ? roleDisplayName(role, tr, roles.experts) : tr("专家");
  }
  const defaultTool = snapshot.selectedTool ?? "codex";
  const draftKey = currentConversation
    ? `conversation:${currentConversation.id}`
    : currentDraftKey;
  // An opaque destination rotates on conversation changes, even on return.
  const draftSurfaceId = useMemo(() => crypto.randomUUID(), [draftKey]);
  const [savingWorkbench, setSavingWorkbench] = useState(false);
  const draftWorkbenchId = currentConversation
    ? undefined
    : drafts[draftKey]?.workbenchId;
  const conversationWorkbench = currentConversation?.workbench
    ? workbenchEdition(currentConversation.workbench, locale)
    : draftWorkbenchId
      ? resolveWorkbenchBinding(
          draftWorkbenchId,
          snapshot.workbenches,
          snapshot.agentRoles,
          locale,
        )
      : undefined;
  const missingDraftWorkbench =
    !!draftWorkbenchId && !conversationWorkbench && snapshot.sequence >= 0;
  const workbenchSkills =
    conversationWorkbench?.composition.skills.map(({ id }) => {
      const entry = snapshot.capabilities?.entries.find(
        (value) => value.id === id,
      );
      return entry
        ? tr(entry.name) +
            (entry.availability.available
              ? ""
              : " · " + tr(entry.availability.label))
        : id;
    }) ?? [];
  const stagedTools = drafts[draftKey]?.expertToolOverrides;
  const stagedModels = drafts[draftKey]?.expertModelOverrides;
  const stagedTunings = drafts[draftKey]?.expertTuningOverrides;
  const expertToolOverrides = useMemo(
    () => ({ ...currentConversation?.expertToolOverrides, ...stagedTools }),
    [currentConversation?.expertToolOverrides, stagedTools],
  );
  const conversationTool = currentConversation
    ? (currentConversation.toolId ??
      nativeThreadTool(currentConversation.threadId))
    : undefined;
  // Older conversations can retain their original CLI until the user chooses to follow defaults.
  const legacyAssistantTool =
    currentConversation &&
    !roles.assistantConfigured &&
    !currentConversation.followsAssistantDefault &&
    conversationTool !== defaultTool
      ? conversationTool
      : undefined;
  const assistantOverride = currentConversation
    ? (currentConversation.toolOverride ?? legacyAssistantTool)
    : drafts[draftKey]?.toolOverride;
  const assistantTool = assistantOverride ?? defaultTool;
  const assistantModel = assistantOverride
    ? currentConversation
      ? currentConversation.modelOverride
      : drafts[draftKey]?.modelOverride
    : roles.assistant.model;
  const assistantTuning = assistantOverride
    ? currentConversation
      ? currentConversation.tuningOverride
      : drafts[draftKey]?.tuningOverride
    : roles.assistant.tuning;
  const currentExecution =
    !!run &&
    !run.localDiscussion &&
    (run.executionEpoch ?? 0) === (currentConversation?.executionEpoch ?? 0);
  const active = currentExecution && ACTIVE_STATUSES.includes(run.status);
  const errorScope =
    view === "projects"
      ? outlineProjectId
        ? `outline:${outlineProjectId}`
        : draftKey
      : sidebarView;
  const error = connectionError ?? workspaceErrors[errorScope] ?? null;
  // Async command handlers retain the scope of the render that started them.
  function setError(message: string | null) {
    setWorkspaceErrors((previous) => {
      if ((previous[errorScope] ?? null) === message) return previous;
      const next = { ...previous };
      if (message === null) delete next[errorScope];
      else next[errorScope] = message;
      return next;
    });
  }
  const storedDraft =
    drafts[draftKey]?.text ??
    (!currentConversation ? drafts[project?.id ?? ""]?.text : "") ??
    "";
  const expertMembers = (currentConversation ?? drafts[draftKey])
    ?.expertMembers;
  const expertIds = workbenchMembers(
    (currentConversation ?? drafts[draftKey])?.expertIds ?? [],
    conversationWorkbench,
    roles,
  );
  const roster = { expertIds, expertMembers };
  const expertChoices = conversationExpertChoices(roster, roles.experts);
  const joinedExperts = expertChoices.filter((expert) =>
    expertIds.includes(expert.id),
  );
  const members = joinedExperts.map((expert) => expert.id);
  const mentionRoles = [roles.assistant, ...expertChoices];
  const legacyRecipient = expertChoices.find(
    (role) => role.id === drafts[draftKey]?.expertRoleId,
  );
  const draft =
    legacyRecipient && !roleMentionsIn(storedDraft, mentionRoles).length
      ? `@${displayExpert(legacyRecipient)} ${storedDraft}`
      : storedDraft;
  const draftReferences = drafts[draftKey]?.references ?? [];
  const sampleOpener = useRef<FocusReturnRecord | null>(null);
  const draftSampleMaterials = drafts[draftKey]?.sampleMaterials;
  const sampleSourceId = drafts[draftKey]?.sampleWorkbenchId;
  const sampleSource =
    sampleSourceId && sampleSourceId !== conversationWorkbench?.id
      ? resolveWorkbenchBinding(
          sampleSourceId,
          snapshot.workbenches,
          snapshot.agentRoles,
          locale,
        )
      : conversationWorkbench;
  const sampleTask =
    !currentConversation && conversationWorkbench
      ? workbenchExampleText(
          {
            exampleTask: conversationWorkbench.exampleTask[locale],
            sampleMaterials: conversationWorkbench.sampleMaterials,
          },
          locale,
        )
      : "";
  const sampleMaterialsIssue = draftSampleMaterials?.some(
    (item) => !acceptsWorkbenchMaterial(sampleSource, item),
  )
    ? "工作台的样例材料已变化，请重新选择。"
    : draftSampleMaterials?.some(
          (item) =>
            item.kind !== "file" &&
            !isDeclaredWorkbenchResource(
              item,
              item.kind === "resource"
                ? snapshot.capabilities?.entries.find(
                    (entry) => entry.id === item.skillId,
                  )
                : undefined,
            ),
        )
      ? "这份示例材料已不可用，请重新选择。"
      : undefined;
  const canTrySample =
    !currentConversation &&
    !!sampleTask &&
    !draft &&
    !draftSampleMaterials?.length &&
    !drafts[draftKey]?.attachments?.length &&
    !drafts[draftKey]?.submission &&
    !drafts[draftKey]?.outlineContext;
  const selectedDraftMentions = drafts[draftKey]?.roleMentions;
  const scan = scanRoleMentions(draft, mentionRoles, selectedDraftMentions);
  const outsideReference = ({ start, end }: { start: number; end: number }) =>
    !draftReferences.some((ref) => start < ref.end && end > ref.start);
  const draftMentions = scan.mentions.filter(outsideReference);
  const ambiguousMentions = scan.ambiguous.filter(outsideReference);
  const recipientId = addressedExpertId({ roleMentions: draftMentions });
  const recipient = expertChoices.find((role) => role.id === recipientId);
  const draftPermission = currentConversation ? undefined : drafts[draftKey];
  const [recipientMenu, setRecipientMenu] = useState<{
    key: string;
    query: string;
    start: number;
    end: number;
  } | null>(null);
  const pendingCaret = useRef<{
    key: string;
    text: string;
    caret: number;
  } | null>(null);
  useLayoutEffect(() => {
    const position = pendingCaret.current;
    pendingCaret.current = null;
    if (
      position?.key === draftKey &&
      composer.current?.value === position.text
    ) {
      composer.current.focus({ preventScroll: true });
      composer.current.setSelectionRange(position.caret, position.caret);
    }
  });
  const addMenu = useRef<ComposerAddMenuHandle>(null);
  const addMenuId = useId();
  const dismissedMention = useRef<{ key: string; start: number } | null>(null);
  const visibleRecipientMenu =
    recipientMenu?.key === draftKey && view === "projects" && !outlineProjectId
      ? recipientMenu
      : null;
  const ambiguousMemberIds =
    visibleRecipientMenu &&
    ambiguousMentions.find(
      (mention) =>
        mention.start === visibleRecipientMenu.start &&
        mention.end === visibleRecipientMenu.end,
    )?.roleIds;
  const targetTool = recipient
    ? conversationExpertRole(roles, defaultTool, recipient, expertToolOverrides)
        .toolId
    : assistantTool;
  const permissionScopeKey = JSON.stringify([
    draftKey,
    assistantTool,
    targetTool,
    currentConversation?.executionEpoch ?? 0,
    currentConversation?.cwd ?? null,
    project?.id ?? null,
    project?.directories ?? project?.path ?? null,
  ]);
  const permissionBusy =
    permissionActivity.scope === permissionScopeKey && permissionActivity.busy;
  const permissionRefreshKey = JSON.stringify([
    currentConversation?.approvalPolicy ?? null,
    currentConversation?.permissions ?? null,
    currentExecution ? [run?.id, run?.status, run?.access] : null,
    (snapshot.tools?.[assistantTool] ?? snapshot.tool).status,
  ]);
  const viewport = useConversationViewport(draftKey, { initialMode: "bottom" });
  const scroll = viewport.viewportRef;
  const activeDraftKey = useRef(draftKey);
  activeDraftKey.current = draftKey;
  const availableOutlineProjects = snapshot.automaticOutlines
    ? new Set(
        (snapshot.productOutlines ?? [])
          .filter(
            (outline) => outline.snapshotVersion && outline.featureCount > 0,
          )
          .map((outline) => outline.projectId),
      )
    : undefined;
  const evolutionProjects = useMemo(
    () =>
      availableProjectEvolutions(
        snapshot.projects,
        snapshot.conversations,
        snapshot.runs,
      ),
    [snapshot.projects, snapshot.conversations, snapshot.runs],
  );
  const evolutionIntent =
    project && !project.evolution?.enabled
      ? currentEvolutionIntent(project, currentConversation)
      : undefined;
  const discussionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of snapshot.discussionNotes ?? []) {
      const key = discussionScopeKey(note.scope);
      counts.set(key, (counts.get(key) ?? 0) + Number(!note.discussedAt));
    }
    return counts;
  }, [snapshot.discussionNotes]);
  const currentDiscussionKey = currentConversation
    ? discussionScopeKey(discussionScopeOf(currentConversation))
    : null;
  const discussionOwner =
    discussionScope?.kind === "project"
      ? snapshot.projects.find(
          (value) => value.id === discussionScope.id && !value.removedAt,
        )
      : snapshot.conversations.find(
          (value) =>
            value.id === discussionScope?.id &&
            !value.deletedAt &&
            !value.projectId,
        );
  const outlineAvailable =
    !outlineProjectId ||
    (availableOutlineProjects?.has(outlineProjectId) ?? true);
  function openOutlinePreview() {
    setPreviewMaximized(
      snapshot.automaticOutlines === true &&
        window.matchMedia("(max-width: 999px)").matches,
    );
  }
  const outlineProject = snapshot.projects.find(
    (value) => value.id === outlineProjectId && !value.removedAt,
  );
  const outlineRecord = outlineProjectId
    ? outlines[outlineProjectId]
    : undefined;
  activeOutlineRevision.current = outlineRecord?.revision ?? 0;
  const draftOutlineContext = drafts[draftKey]?.outlineContext;
  const pendingMessage = drafts[draftKey]?.submission;
  const scopedOutline = draftOutlineContext
    ? outlines[draftOutlineContext.projectId]
    : undefined;
  const scopedFeature = outlineFeatures(scopedOutline?.snapshot ?? null).find(
    (value) => value.id === draftOutlineContext?.featureId,
  );
  const scopedFinding = snapshot.projects
    .find((owner) => owner.id === draftOutlineContext?.projectId)
    ?.experience?.findings.find(
      (finding) => finding.id === draftOutlineContext?.findingId,
    );
  const outlineScopeIssue = draftOutlineContext
    ? draftOutlineContext.projectId !== project?.id
      ? "对话的项目归属已改变，请重新选择大纲条目。"
      : draftOutlineContext.findingId && !scopedFinding
        ? "这项建议已不可用，请重新关联。"
        : scopedOutline &&
            !draftOutlineContext.findingId &&
            draftOutlineContext.revision !== scopedOutline.revision
          ? "大纲已更新，请重新选择条目。"
          : scopedOutline && draftOutlineContext.featureId && !scopedFeature
            ? "这个条目已不在大纲中，请重新选择。"
            : scopedOutline &&
                !draftOutlineContext.findingId &&
                draftOutlineContext.action !== "explain" &&
                scopedOutline.status !== "ready"
              ? "大纲内容更新后，可继续检查或讨论修改。"
              : ""
    : "";
  const outlineScopeLabel = outlineScopeIssue
    ? tr("引用范围已变化")
    : draftOutlineContext
      ? scopedFinding
        ? tr("讨论 · {0}", scopedFinding.title)
        : `${tr({ overview: "整理", explain: "解释", check: "检查", modify: "修改" }[draftOutlineContext.action])} · ${scopedFeature?.title ?? tr("项目大纲")}`
      : "";
  const outlineSummarySignature = JSON.stringify(
    (snapshot.productOutlines ?? []).filter(
      (value) =>
        value.projectId === outlineProjectId ||
        value.projectId === draftOutlineContext?.projectId ||
        (value.projectId === project?.id &&
          !!project.experience?.findings.length),
    ),
  );
  useEffect(() => {
    if (view !== "projects" && outlineProjectId) setOutlineProjectId(null);
  }, [view, outlineProjectId]);
  useEffect(() => {
    outlineSourceRequests.current.cancel();
  }, [outlineProjectId, outlineRecord?.revision]);
  useEffect(() => {
    if (outlineProjectId && snapshot.sequence >= 0 && !outlineProject) {
      setOutlineProjectId(null);
      setToast({ text: "这个项目已不在当前工作区。" });
    }
  }, [outlineProjectId, outlineProject?.id, snapshot.sequence]);
  useEffect(() => {
    if (outlineAvailable) return;
    setOutlineProjectId(null);
    setOutlineOrigin(null);
  }, [outlineAvailable]);
  useEffect(() => {
    const next: OutlineReadSelection = {
      projectId: outlineProjectId,
      contextProjectId:
        draftOutlineContext?.projectId ??
        (project?.experience?.findings.length ? project.id : null),
      summaries: snapshot.productOutlines ?? [],
    };
    const requests = outlineReadPlan(previousOutlineRead.current, next);
    previousOutlineRead.current = next;
    for (const request of requests)
      void readOutline(request.projectId, request.checkVersion);
  }, [
    outlineProjectId,
    draftOutlineContext?.projectId,
    project?.id,
    project?.experience?.findings.length,
    outlineSummarySignature,
  ]);
  const context = snapshot.projectContexts.find(
    (value) => value.conversationId === currentConversation?.id,
  );
  const backgroundScope = currentConversation?.projectId
    ? "project"
    : "conversation";
  const deliveredBundles = (context?.bundles ?? [])
    .filter((bundle) => bundle.state === "delivered")
    .slice()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const bundleFingerprint = (bundle: (typeof deliveredBundles)[number]) =>
    JSON.stringify([
      bundle.refs.map((ref) => `${ref.id}/${ref.version}`).sort(),
      bundle.notice,
      bundle.omittedCount,
    ]);
  const visibleBundles = deliveredBundles.filter(
    (bundle, index) =>
      !index ||
      bundleFingerprint(bundle) !==
        bundleFingerprint(deliveredBundles[index - 1]),
  );
  function itemsFor(value: RunView) {
    const records = new Map<string, WorkItem>();
    for (const item of [
      ...(deliveryHistory[value.id] ?? []),
      ...(earlierItems[value.id] ?? []),
      ...value.items,
    ])
      records.set(item.id, item);
    return [...records.values()].sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );
  }
  const allItems = runs.slice().reverse().flatMap(itemsFor);
  const groups = activityGroups(allItems);
  const deliveryEvidence = allItems;
  const artifacts = runs.flatMap((value) =>
    (value.artifacts ?? []).map((artifact) => ({
      ...artifact,
      runId: value.id,
    })),
  );
  const serviceOwners = deliveryServiceOwners(
    runs,
    artifacts,
    allItems,
    deliveryEvidence,
  );
  const experiences = runs
    .slice()
    .reverse()
    .flatMap((owner) => experienceBindings(owner, itemsFor(owner)));
  const messages = allItems.filter(
    (item) =>
      (item.type === "agentMessage" || item.type === "discussionReply") &&
      item.text.trim(),
  );
  const processNotes = processMessages(
    messages,
    active && run.status === "running" ? run : undefined,
  );
  const localDiscussionRuns = new Set(
    runs.filter((owner) => owner.localDiscussion).map((owner) => owner.id),
  );
  const lastWorkMessage = messages.findLast(
    (item) =>
      item.type === "agentMessage" && !localDiscussionRuns.has(item.runId),
  );
  const expertReplies = runs.flatMap((owner) =>
    (owner.collaboration?.agents ?? []).flatMap((task) => {
      const accepted = publishedExpertReply(task);
      if (!accepted) return [];
      const { role, result } = accepted;
      const execution = snapshot.agentRuns?.find(
        (value) => value.id === task.executionRunId,
      );
      const item = execution?.items.find(
        (value) => value.id === task.replyItemId,
      );
      return [
        {
          kind: "expert-reply" as const,
          id: `expert-reply:${task.id}`,
          replyItemId: task.replyItemId,
          createdAt:
            task.attempts.find((attempt) => attempt.id === result.attemptId)
              ?.completedAt ?? task.updatedAt,
          role,
          execution,
          item,
          owner,
          text: result.summary,
        },
      ];
    }),
  );
  const completion =
    currentConversation &&
    snapshot.conversationCompletions?.[currentConversation.id];
  const resultRun =
    completion && runs.find((value) => value.id === completion.runId);
  const resultView =
    view === "projects" &&
    !outlineProjectId &&
    !searchOpen &&
    !(previewOpen && previewMaximized) &&
    !snapshot.tasksSuspendedByLock &&
    !snapshot.computerUse?.screenLocked;
  const viewedConversation = resultView
    ? (currentConversation?.id ?? null)
    : null;
  useLayoutEffect(() => {
    api.setCompletionView?.(viewedConversation);
  }, [api, viewedConversation]);
  const finalExpertReply =
    resultRun?.expertTeam && !resultRun.summary
      ? expertReplies
          .filter((entry) => entry.owner.id === resultRun.id)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .at(-1)?.item
      : undefined;
  const completionMessage =
    finalExpertReply ??
    (completion &&
      messages.findLast(
        (item) =>
          item.runId === completion.runId &&
          (!completion.turnId || item.turnId === completion.turnId) &&
          activityDetails(item).computerNote !== true,
      ));
  const seenCompletion = useConversationCompletion({
    conversationId: currentConversation?.id,
    sequence: completion?.sequence,
    enabled:
      resultView &&
      !!resultRun &&
      !!conversationOutcome(resultRun) &&
      (!!completionMessage ||
        resultRun.itemCount <= itemsFor(resultRun).length),
    anchorId: completionMessage
      ? sourceAnchor({
          runId: completionMessage.runId,
          type: "item",
          id: completionMessage.id,
        })
      : undefined,
    viewport: scroll,
    content: viewport.contentRef,
    onSnapshot: accept,
  });
  const attention = useMemo(
    () => conversationAttention(snapshot, seenCompletion),
    [snapshot, seenCompletion],
  );
  const homeAttention = highestConversationAttention(attention.values());
  const homeAttentionLabel =
    homeAttention === "pending"
      ? tr("有对话待处理")
      : homeAttention === "failed"
        ? tr("有对话执行失败")
        : homeAttention === "completed"
          ? tr("有对话结果待查看")
          : undefined;
  const servicesByItem: Record<string, PreviewService[]> = {};
  for (const artifact of artifacts)
    if (artifact.sourceItemId && artifact.previewService) {
      const key = `${artifact.runId}/${artifact.sourceItemId}`;
      const services = (servicesByItem[key] ??= []);
      if (serviceOwners.has(artifact.previewService.id)) continue;
      if (
        !services.some((service) => service.id === artifact.previewService!.id)
      )
        services.push(artifact.previewService);
    }
  const expertUpdates = runs.flatMap((owner) => {
    const view = owner.collaboration;
    if (!view) return [];
    return view.messages.flatMap((message) => {
      if (!message.publicAt || !message.publicUpdate) return [];
      const task = view.agents.find((agent) => agent.id === message.from);
      if (!task?.role) return [];
      return [
        {
          kind: "expert-update" as const,
          id: expertUpdateAnchor(message.id),
          createdAt: message.publicAt,
          role: task.role,
          execution: snapshot.agentRuns?.find(
            (run) => run.id === task.executionRunId,
          ),
          item: undefined,
          owner,
          text: message.publicUpdate,
        },
      ];
    });
  });
  const timeline = [
    ...runs
      .slice()
      .reverse()
      .flatMap((owner) =>
        owner.inputs.map((input) => ({
          kind: "user" as const,
          id: `input:${input.id}`,
          createdAt: input.createdAt,
          input,
          navigable: navigableInput(input, owner),
          taskStatus: owner.status,
          currentScope:
            owner.projectId ===
              (currentConversation?.scopeId ??
                currentConversation?.projectId) &&
            (owner.executionEpoch ?? 0) ===
              (currentConversation?.executionEpoch ?? 0),
        })),
      ),
    ...(snapshot.workbenchAssignments ?? [])
      .filter((a) => a.conversationId === currentConversation?.id)
      .map((assignment) => ({
        kind: "workbench-assignment" as const,
        id: "assignment:" + assignment.id,
        createdAt: assignment.createdAt ?? assignment.updatedAt,
        assignment,
      })),
    ...expertUpdates,
    ...expertReplies,
    ...messages.map((item) => ({
      kind: "agent" as const,
      id: `item:${item.runId}:${item.id}`,
      createdAt: item.createdAt,
      item,
    })),
    ...groups
      .filter((group) => !group.messageId)
      .map((group) => ({
        kind: "activity" as const,
        id: `activity:${group.id}`,
        createdAt: group.items[0].createdAt,
        group,
      })),
    ...runs
      .filter((owner) => owner.evolution?.kind === "cycle" && owner.experience)
      .map((owner) => ({
        kind: "evolution-round" as const,
        id: `evolution-round:${owner.id}`,
        createdAt: owner.createdAt,
        owner,
      })),
    ...experiences
      .filter((binding) => !binding.messageId)
      .map((binding) => ({
        kind: "experience" as const,
        id: `experience:${binding.key}`,
        createdAt:
          "at" in binding.state ? binding.state.at : binding.state.updatedAt,
        binding,
      })),
    ...(project &&
    evolutionIntent?.kind === "request" &&
    !evolutionIntent.handled &&
    runs.some((run) => run.id === evolutionIntent.runId)
      ? [
          {
            kind: "evolution-offer" as const,
            id: `evolution-offer:${evolutionIntent.inputId}`,
            createdAt: evolutionIntent.createdAt,
            projectId: project.id,
            inputId: evolutionIntent.inputId,
          },
        ]
      : []),
    ...snapshot.projects.flatMap((project) =>
      (project.evolution?.receipts ?? [])
        .filter((receipt) => runs.some((r) => r.id === receipt.runId))
        .map((receipt) => ({
          kind: "evolution" as const,
          id: `evolution:${receipt.id}`,
          createdAt: receipt.createdAt,
          receipt,
          project,
        })),
    ),
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const messageIndex = navigationEntries(
    timeline.filter(
      (entry) =>
        entry.kind === "user" ||
        entry.kind === "agent" ||
        entry.kind === "expert-reply",
    ),
    processNotes,
  );
  const evolutionObservationIds = snapshot.projects
    .filter((p) => p.evolution?.enabled && !p.archivedAt)
    .map((p) => p.id)
    .join(",");
  useEffect(() => {
    if (!api || !evolutionObservationIds) return;
    let disposed = false,
      observing = false;
    const observe = async () => {
      if (observing || document.visibilityState === "hidden") return;
      observing = true;
      try {
        for (const projectId of evolutionObservationIds.split(",")) {
          const reply = await api.send({
            type: "evolution.observe",
            projectId,
          });
          if (!disposed && reply.ok) accept(reply.value.snapshot);
        }
      } catch {
        /* A background observation does not interrupt the current conversation; core keeps its prior state. */
      } finally {
        observing = false;
      }
    };
    const visible = () => {
      if (document.visibilityState === "visible") void observe();
    };
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      disposed = true;
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [evolutionObservationIds]);
  const composerInputDisabled =
    !api || bridgeBroken || busy || readOnly || !!pendingMessage;
  const voice = useVoiceInput(
    live ? undefined : voiceInput,
    view === "projects" && !outlineProjectId && !readOnly
      ? draftKey
      : view === "settings" && settingsSection === "general"
        ? voiceTestScope
        : null,
  );
  const voiceActive = voice.active?.scope === draftKey;
  function startVoiceInput() {
    const displayedCaret = composer.current?.selectionEnd ?? draft.length;
    const prefixLength = draft.length - storedDraft.length;
    const cursor = {
      text: storedDraft,
      caret: Math.max(0, displayedCaret - prefixLength),
    };
    const defaultDraft = drafts[draftKey] ?? { text: storedDraft };
    if (storedDraft.length >= composerTextLimit) {
      setToast({ text: voiceErrors.fullDraft });
      return;
    }
    void voice.start(draftKey, (text) => {
      const latest = latestDrafts.current[draftKey] ?? defaultDraft;
      const result = insertVoiceText(latest, cursor, text);
      if (!result) return voiceErrors.fullDraft;
      if (
        activeDraftKey.current === draftKey &&
        document.activeElement === composer.current &&
        composer.current?.selectionEnd === displayedCaret &&
        latest.text === storedDraft
      ) {
        pendingCaret.current = {
          key: draftKey,
          text: draft.slice(0, prefixLength) + result.draft.text,
          caret: prefixLength + result.caret,
        };
      }
      setDrafts((previous) => {
        const change = insertVoiceText(
          previous[draftKey] ?? defaultDraft,
          cursor,
          text,
        );
        return change ? { ...previous, [draftKey]: change.draft } : previous;
      });
    });
  }
  const attachmentIntake = useComposerAttachments({
    api,
    disabled: composerInputDisabled,
    onAdd(paths) {
      setDrafts((previous) => {
        const record = previous[draftKey] ?? { text: "" };
        return { ...previous, [draftKey]: addDraftAttachments(record, paths) };
      });
      if (activeDraftKey.current === draftKey)
        composer.current?.focus({ preventScroll: true });
    },
    onError: setError,
  });
  const [addingAt, setAddingAt] = useState<{
    key: string;
    origin: ComposerMenuOrigin;
  } | null>(null);
  const menuOrigin =
    addingAt?.key === draftKey && view === "projects" ? addingAt.origin : null;
  const choosingSource = !!menuOrigin || !!visibleRecipientMenu;
  useEffect(() => {
    if (
      choosingSource &&
      project &&
      !outlines[project.id] &&
      !outlineLoading[project.id] &&
      snapshot.productOutlines?.some(
        (outline) => outline.projectId === project.id && outline.featureCount,
      )
    )
      void readOutline(project.id, false);
  }, [choosingSource, project?.id]);
  useEffect(() => {
    setRecipientMenu(null);
    setAddingAt(null);
    dismissedMention.current = null;
  }, [draftKey, view, outlineProjectId]);
  const menuEntries = useMemo(
    () =>
      choosingSource
        ? composerSources({
            snapshot,
            projectId: project?.id,
            conversationId: currentConversation?.id,
            outline: project ? outlines[project.id] : undefined,
            members,
            expertMembers,
            expertToolOverrides,
            tr,
            locale,
            workbench: conversationWorkbench,
          })
        : [],
    [
      choosingSource,
      snapshot,
      project?.id,
      currentConversation?.id,
      outlines,
      members.join(","),
      expertMembers,
      expertToolOverrides,
      tr,
      locale,
      conversationWorkbench,
    ],
  );
  const rankQuickMentions =
    visibleRecipientMenu?.query === "" && members.length > 3;
  const recentExpertIds = useMemo(
    () =>
      rankQuickMentions
        ? recentMentionedExpertIds(snapshot.runs, currentConversation?.id)
        : [],
    [rankQuickMentions, snapshot.runs, currentConversation?.id],
  );
  const sendTooltip = [tr("Enter 发送"), tr("Shift + Enter 换行")].join("\n");
  const sendDisabled =
    savingWorkbench ||
    attachmentIntake.loading ||
    missingDraftWorkbench ||
    !!sampleMaterialsIssue ||
    voiceActive ||
    (!draft.trim() && !drafts[draftKey]?.attachments?.length) ||
    busy ||
    permissionBusy ||
    !!pendingMessage ||
    readOnly ||
    !api ||
    bridgeBroken;
  const deliveryReadSignature = runs
    .filter((value) => value.status === "completed")
    .map((value) => `${value.id}:${value.itemCount}`)
    .join("|");
  async function loadDeliveryHistory(value: RunView) {
    if (
      !api ||
      value.itemCount <= itemsFor(value).length ||
      deliveryReads.current.get(value.id) === value.itemCount
    )
      return;
    deliveryReads.current.set(value.id, value.itemCount);
    setDeliveryHistoryError((previous) => ({ ...previous, [value.id]: "" }));
    try {
      const reply = await api.send({ type: "run.items", runId: value.id });
      if (deliveryReads.current.get(value.id) !== value.itemCount) return;
      if (!reply.ok) throw new Error(reply.error);
      if (!reply.value.items || reply.value.items.length < value.itemCount)
        throw new Error("变更记录未能完整读取，请重试。");
      setDeliveryHistory((previous) => ({
        ...previous,
        [value.id]: reply.value.items!,
      }));
    } catch (cause) {
      if (deliveryReads.current.get(value.id) !== value.itemCount) return;
      deliveryReads.current.delete(value.id);
      setDeliveryHistoryError((previous) => ({
        ...previous,
        [value.id]:
          cause instanceof Error ? cause.message : "变更记录读取失败。",
      }));
    }
  }
  useEffect(() => {
    for (const value of runs)
      if (value.status === "completed") void loadDeliveryHistory(value);
  }, [deliveryReadSignature]);
  const questions = questionBindings(runs);
  const [expandedQuestion, setExpandedQuestion] = useState<string | null>(null);
  const submissions = useRef(new Map<string, { text: string; id: string }>());
  const eligibleQuestion = (binding: QuestionBinding) =>
    !readOnly && questionIsCurrent(binding, runs, currentConversation);
  const pendingQuestions = questions.filter(
    (binding) =>
      binding.question.status === "open" && eligibleQuestion(binding),
  );
  const currentQuestion = draftMentions.length
    ? undefined
    : (pendingQuestions.find((binding) => binding.key === expandedQuestion) ??
      pendingQuestions.find((binding) => binding.question.mode === "blocking"));
  const ownsTaskQueue =
    currentExecution &&
    !run.retiredTool &&
    !run.experience &&
    (!!directExpertId(run) ||
      (run.toolId ?? nativeThreadTool(run.threadId)) === conversationTool);
  const runAcceptsAdjustment =
    ownsTaskQueue &&
    !run.nativeSessionIssue &&
    (active ||
      ["paused", "awaiting_input", "recoverable"].includes(run.status));
  const queueAfterRunId =
    runningMessages &&
    currentExecution &&
    currentConversation &&
    !readOnly &&
    !currentQuestion &&
    !(run.status === "paused" && run.computerPause) &&
    run.status !== "ended" &&
    (runAcceptsAdjustment ||
      (ownsTaskQueue &&
        run.inputs.some(
          (input) =>
            input.runningMessageState === "queued" ||
            input.runningMessageState === "queue-blocked",
        )))
      ? run.id
      : null;
  const feedback = workFeedback(
    run,
    allItems,
    currentExecution && !readOnly && !bridgeBroken,
    groups,
  );
  const computerUse = snapshot.computerUse;
  const pauseNotice =
    run?.status === "paused" && !run.error
      ? (run.computerPause ??
        (run.pausedForScreenLock ? TASK_PAUSED_BY_LOCK : undefined))
      : undefined;
  const resumeBlocked =
    snapshot.tasksSuspendedByLock ||
    (!!run?.computerPause && !!computerUse?.screenLocked);
  const computerSession =
    !readOnly &&
    run?.status === "running" &&
    computerUse?.session?.runId === run.id
      ? computerUse.session
      : null;
  function renderWorkingFeedback() {
    if (
      computerSession ||
      run?.experience ||
      run?.collaboration?.agents.some(
        (a) =>
          a.relation !== "root" &&
          !["completed", "failed", "blocked", "cancelled", "stale"].includes(
            a.status,
          ),
      )
    )
      return null;
    return (
      <div className="activity-working" role="status">
        <span className="ui-spinner" aria-hidden="true" />
        <span>{tr(feedback?.label)}</span>
      </div>
    );
  }

  useEffect(() => {
    if (snapshot.sequence < 0) return;
    setDrafts((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const [key, value] of Object.entries(previous)) {
        if (
          !key.startsWith("conversation:") &&
          value.projectId &&
          !snapshot.projects.some((p) => p.id === value.projectId)
        ) {
          changed = true;
          next[key] = { ...value, projectId: null };
        }
      }
      return changed ? next : previous;
    });
    if (selectedConversationId && !currentConversation && !newConversation) {
      setSelectedConversationId(null);
      setNewConversation(true);
      setProjectId("");
    }
    if (
      !currentConversation &&
      projectId &&
      !snapshot.projects.some((p) => p.id === projectId)
    )
      setProjectId("");
  }, [
    snapshot.sequence,
    selectedConversationId,
    currentConversation?.id,
    newConversation,
    projectId,
  ]);
  useEffect(() => {
    if (editor || renaming) setError(null);
  }, [editor, renaming]);
  useEffect(() => {
    setPreviewTabs((previous) => {
      let changed = false;
      const next = previous.map((tab) => {
        if (tab.kind !== "web" || !tab.service) return tab;
        const service = snapshot.runs
          .find((value) => value.id === tab.service!.runId)
          ?.artifacts?.find(
            (value) => value.id === tab.service!.artifactId,
          )?.previewService;
        if (
          !service ||
          (service.state === tab.service.state &&
            service.url === tab.service.url &&
            service.error === tab.service.error)
        )
          return tab;
        changed = true;
        return { ...tab, url: service.url || tab.url, service };
      });
      return changed ? next : previous;
    });
  }, [snapshot]);

  function resourceNotice(text: string, kind?: "error") {
    if (kind === "error") setError(text);
    else setToast({ text });
  }
  useEffect(() => {
    if (!api?.onOpenSettings) return;
    return api.onOpenSettings(() => {
      peek.close(false);
      setSearchOpen(false);
      setOutlineProjectId(null);
      setView("settings");
    });
  }, [peek.close]);
  useEffect(() => {
    if (!api) return;
    const remove = api.onSnapshot(accept);
    const removeError = api.onError((message) => {
      setBridgeBroken(true);
      setConnectionError(message);
    });
    void api.send({ type: "snapshot" }).then(
      (reply) => {
        if (reply.ok) accept(reply.value.snapshot);
        else setConnectionError(reply.error);
      },
      (cause) =>
        setConnectionError(
          cause instanceof Error ? cause.message : String(cause),
        ),
    );
    return () => {
      remove();
      removeError();
    };
  }, []);
  useLayoutEffect(() => {
    const system = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme =
        theme === "system" ? (system.matches ? "dark" : "light") : theme;
    };
    apply();
    system.addEventListener("change", apply);
    remember("selfme-app-theme", theme);
    // Native controls resolve the saved preference themselves, including system
    // changes. A destroyed bridge must not prevent the existing DOM theme change.
    void api?.setTheme?.(theme)?.catch(() => {});
    return () => system.removeEventListener("change", apply);
  }, [theme]);
  const opening =
    !!api?.reportStartup &&
    snapshot.sequence < 0 &&
    !connectionError &&
    !bridgeBroken;
  useLayoutEffect(() => {
    api?.reportStartup?.(opening ? "shell" : "ready");
  }, [api, opening]);
  useEffect(() => {
    remember("selfme-app-preview-width", previewWidth);
  }, [previewWidth]);
  useLayoutEffect(() => {
    const node = surface.current?.querySelector<HTMLElement>(".workspace");
    if (!node) return;
    const update = () => {
      const next = previewLimits();
      setPreviewRange((previous) =>
        previous.min === next.min && previous.max === next.max
          ? previous
          : next,
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [sidebar, view]);
  useEffect(() => {
    setExpandedProjects((previous) => {
      const next = { ...previous };
      for (const item of snapshot.projects)
        if (!(item.id in next)) next[item.id] = true;
      return next;
    });
  }, [snapshot.projects]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  useLayoutEffect(() => {
    const node = composer.current;
    if (!node) return;
    window.SelfMeUIRuntime.resizeTextarea(node);
    if (composerHighlights.current)
      composerHighlights.current.scrollTop = node.scrollTop;
  }, [draft, draftKey, view]);
  useEffect(() => {
    remember("selfme-app-drafts", drafts);
  }, [drafts]);
  useEffect(() => {
    remember("selfme-app-draft-key", currentDraftKey);
  }, [currentDraftKey]);
  useEffect(() => {
    remember("selfme-app-new-conversation", newConversation);
  }, [newConversation]);
  useEffect(() => {
    if (project) remember("selfme-app-project", project.id);
  }, [project?.id]);
  useEffect(() => {
    if (currentConversation)
      remember("selfme-app-conversation", currentConversation.id);
  }, [currentConversation?.id]);
  useLayoutEffect(() => {
    const node = composerDock.current;
    if (!node) return;
    const update = () => {
      if (node.offsetHeight > 0)
        node.parentElement?.style.setProperty(
          "--composer-height",
          node.offsetHeight + "px",
        );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [project?.id]);
  useEffect(() => {
    if (
      sourceConversation.current &&
      (view !== "projects" ||
        sourceConversation.current !== currentConversation?.id)
    ) {
      sourceRequests.current.cancel();
      sourceConversation.current = null;
      setSourceTarget(null);
    }
  }, [view, currentConversation?.id]);
  useEffect(() => {
    if (
      view !== "projects" ||
      !sourceTarget ||
      !scroll.current ||
      sourceTarget.conversationId !== currentConversation?.id ||
      !sourceRequests.current.current(sourceTarget.requestId) ||
      locatedSource.current === sourceTarget.requestId
    )
      return;
    // Allow React's disclosure layout updates to mount lazy command text before
    // measuring. A newer source or a conversation switch cancels this frame.
    let findingHit: HTMLElement | undefined;
    const frame = requestAnimationFrame(() => {
      if (!sourceRequests.current.current(sourceTarget.requestId)) return;
      const node = sourceTarget.findingId
        ? [...document.querySelectorAll<HTMLElement>("[data-experience-run]")]
            .filter((host) => host.dataset.experienceRun === sourceTarget.runId)
            .flatMap((host) => [
              ...host.querySelectorAll<HTMLElement>("[data-finding-id]"),
            ])
            .filter((node) => node.dataset.findingId === sourceTarget.findingId)
            .at(-1)
        : document.getElementById(sourceAnchor(sourceTarget));
      if (!node) {
        setError("这项来源当前无法显示，背景详情中仍保留原文引用。");
        return;
      }
      viewport.manual({ clearSpare: true });
      if (sourceTarget.findingId) {
        findingHit = node;
        node.classList.add("source-message-hit");
        node.tabIndex = -1;
      }
      node.scrollIntoView({ block: "center" });
      node.focus({ preventScroll: true });
      locatedSource.current = sourceTarget.requestId;
    });
    return () => {
      cancelAnimationFrame(frame);
      findingHit?.classList.remove("source-message-hit");
    };
  }, [
    sourceTarget,
    timeline.length,
    earlierItems,
    currentConversation?.id,
    view,
  ]);

  function edit(
    text: string,
    caret?: number,
    marks = editRoleMentions(draft, text, selectedDraftMentions, caret),
    references = editRoleMentions(draft, text, draftReferences, caret),
    invitedRole?: string,
  ) {
    if (readOnly) return;
    const pinnedMembers = drafts[draftKey]?.expertToolOverrides
      ? [
          ...members,
          ...roleMentionsIn(text, mentionRoles, marks).map(
            (mark) => mark.roleId,
          ),
        ]
      : [];
    setDrafts((previous) => ({
      ...previous,
      [draftKey]: {
        ...previous[draftKey],
        text,
        roleMentions: marks,
        references,
        expertRoleId: undefined,
        pendingId: undefined,
        pendingText: undefined,
        ...(previous[draftKey]?.expertToolOverrides
          ? {
              expertTuningOverrides: draftExpertTools(
                previous[draftKey].expertTuningOverrides,
                pinnedMembers,
              ),
              expertModelOverrides: draftExpertTools(
                previous[draftKey].expertModelOverrides,
                pinnedMembers,
              ),
              expertToolOverrides: draftExpertTools(
                previous[draftKey].expertToolOverrides,
                pinnedMembers,
              ),
            }
          : {}),
        invitedExpertIds: [
          ...new Set([
            ...(previous[draftKey]?.invitedExpertIds ?? []),
            ...(invitedRole ? [invitedRole] : []),
          ]),
        ].filter((id) => marks.some((mark) => mark.roleId === id)),
        ...(!text.trim() ? { discussionFocus: undefined } : {}),
      },
    }));
    if (caret !== undefined) {
      const match = expertMentionQuery(
        text,
        caret,
        [...marks, ...references],
        mentionRoles,
      );
      if (!match) dismissedMention.current = null;
      const dismissed = dismissedMention.current;
      setRecipientMenu(
        match &&
          !(dismissed?.key === draftKey && dismissed.start === match.start)
          ? { ...match, key: draftKey }
          : null,
      );
    }
  }
  function dismissMentionMenu() {
    if (visibleRecipientMenu)
      dismissedMention.current = {
        key: draftKey,
        start: visibleRecipientMenu.start,
      };
    setRecipientMenu(null);
  }
  function focusComposer(caret: number, text = draft) {
    if (activeDraftKey.current !== draftKey || !composer.current) return;
    if (composer.current.value === text) {
      composer.current.focus({ preventScroll: true });
      composer.current.setSelectionRange(caret, caret);
    } else pendingCaret.current = { key: draftKey, text, caret };
  }
  function insertionRange() {
    const start = composer.current?.selectionStart ?? draft.length;
    return { start, end: composer.current?.selectionEnd ?? start };
  }
  // A native dialog or a membership commit can outlive the originating conversation.
  // Only consume the original inline query if its draft is still the one we opened.
  function finishSourceAction(paths: string[] = []) {
    const query = visibleRecipientMenu;
    setDrafts((previous) => {
      const record = previous[draftKey] ?? { text: "" };
      const next = { ...addDraftAttachments(record, paths) };
      if (query && (record.text ?? "") === storedDraft) {
        const text = draft.slice(0, query.start) + draft.slice(query.end);
        next.text = text;
        next.roleMentions = editRoleMentions(
          draft,
          text,
          selectedDraftMentions,
          query.start,
        );
        next.references = editRoleMentions(
          draft,
          text,
          draftReferences,
          query.start,
        );
        next.expertRoleId = undefined;
        next.pendingId = undefined;
        next.pendingText = undefined;
      }
      return { ...previous, [draftKey]: next };
    });
    if (
      activeDraftKey.current === draftKey &&
      query &&
      composer.current?.value === draft
    )
      focusComposer(
        query.start,
        draft.slice(0, query.start) + draft.slice(query.end),
      );
    else if (activeDraftKey.current === draftKey)
      composer.current?.focus({ preventScroll: true });
  }
  async function chooseComposerAttachment(kind: "file" | "folder") {
    const choice = visibleRecipientMenu;
    const accepted = await attachmentIntake.choose(kind, finishSourceAction);
    if (!accepted && choice && composer.current?.value === draft)
      focusComposer(choice.end);
  }
  async function setRoleTool(
    role: MemberExpert | null,
    tool: AgentRoleBinding,
    model?: string,
    tuning?: RoleTuning,
  ) {
    if (composerInputDisabled) return false;
    if (currentConversation && (!role || members.includes(role.id)))
      return !!(await perform({
        type: "conversation.role-tool",
        conversationId: currentConversation.id,
        roleId: role?.id ?? ASSISTANT_ROLE_ID,
        tool,
        model,
        ...(tuning && { tuning }),
      }));
    // A draft and an expert mentioned before joining acquire their persisted scope on send.
    setDrafts((previous) => {
      const record = previous[draftKey] ?? { text: "" };
      const next = { ...record, pendingId: undefined, pendingText: undefined };
      if (role) {
        const bindings = updateExpertBindings(
          record,
          { [role.id]: tool },
          model ? { [role.id]: model } : undefined,
          tuning ? { [role.id]: tuning } : undefined,
        );
        next.expertToolOverrides = Object.keys(bindings.expertToolOverrides)
          .length
          ? bindings.expertToolOverrides
          : undefined;
        next.expertModelOverrides = bindings.expertModelOverrides;
        next.expertTuningOverrides = bindings.expertTuningOverrides;
      } else {
        next.toolOverride = tool === "inherit" ? undefined : tool;
        next.modelOverride = tool === "inherit" ? undefined : model;
        next.tuningOverride = tool === "inherit" ? undefined : tuning;
      }
      return { ...previous, [draftKey]: next };
    });
    return true;
  }
  async function joinConversationExperts(
    conversationId: string,
    ids: string[],
  ) {
    const overrides = draftExpertTools(stagedTools, ids);
    const models = draftExpertTools(stagedModels, ids);
    const tunings = draftExpertTools(stagedTunings, ids);
    await capabilityCommand({
      type: "conversation.experts.add",
      conversationId,
      roleIds: ids,
      ...(overrides ? { expertToolOverrides: overrides } : {}),
      ...(models && { expertModelOverrides: models }),
      ...(tunings && { expertTuningOverrides: tunings }),
    });
    if (overrides)
      setDrafts((previous) => {
        const record = previous[draftKey];
        if (!record?.expertToolOverrides) return previous;
        const remaining = { ...record.expertToolOverrides };
        for (const [id, tool] of Object.entries(overrides))
          if (
            remaining[id] === tool &&
            record.expertModelOverrides?.[id] === models?.[id] &&
            record.expertTuningOverrides?.[id]?.effort ===
              tunings?.[id]?.effort &&
            record.expertTuningOverrides?.[id]?.speed === tunings?.[id]?.speed
          )
            delete remaining[id];
        return {
          ...previous,
          [draftKey]: {
            ...record,
            expertToolOverrides: remaining,
            expertTuningOverrides: draftExpertTools(
              record.expertTuningOverrides,
              Object.keys(remaining),
            ),
            expertModelOverrides: draftExpertTools(
              record.expertModelOverrides,
              Object.keys(remaining),
            ),
          },
        };
      });
  }
  function renderRoleTool(role: MemberExpert | null, rosterId?: string) {
    const roleId = role?.id ?? ASSISTANT_ROLE_ID;
    const effectiveRole = role
      ? conversationExpertRole(
          roles,
          defaultTool,
          role,
          expertToolOverrides,
          locale,
          stagedTools?.[roleId]
            ? stagedModels
            : currentConversation?.expertModelOverrides,
          stagedTools?.[roleId]
            ? stagedTunings
            : currentConversation?.expertTuningOverrides,
        )
      : undefined;
    const binding =
      (role
        ? Object.hasOwn(expertToolOverrides, roleId)
          ? expertToolOverrides[roleId]
          : undefined
        : assistantOverride) ?? "inherit";
    return (
      <RoleConfiguration
        key={draftKey + ":" + roleId}
        scope={rosterId ? "member" : "chat"}
        roleId={roleId}
        rosterId={rosterId}
        name={role ? displayExpert(role) : ASSISTANT_NAME}
        binding={binding}
        tool={effectiveRole?.toolId ?? assistantTool}
        model={effectiveRole ? effectiveRole.model : assistantModel}
        tuning={effectiveRole ? effectiveRole.tuning : assistantTuning}
        tools={snapshot.tools}
        settings={snapshot.toolSettings}
        coordinating={
          !rosterId &&
          !role &&
          addressedExpertIds({ roleMentions: draftMentions }).length > 0
        }
        running={
          currentExecution &&
          (!!active ||
            !!run?.prompts.length ||
            run?.status === "paused" ||
            run?.status === "recoverable")
        }
        disabled={composerInputDisabled}
        onSelect={(value, model, tuning) =>
          setRoleTool(role, value, model, tuning)
        }
      />
    );
  }
  async function changeExpertMembers(ids: string[], action: "add" | "remove") {
    if (composerInputDisabled || !ids.length) return false;
    if (
      action === "remove" &&
      ids.some((id) => isWorkbenchExpert(conversationWorkbench, id))
    ) {
      setError(workbenchMemberRemovalReason);
      return false;
    }
    if (!currentConversation) {
      setDrafts((previous) => {
        const record = {
          ...previous[draftKey],
          text: previous[draftKey]?.text ?? "",
          expertIds: previous[draftKey]?.expertIds ?? members,
        };
        return {
          ...previous,
          [draftKey]:
            action === "remove"
              ? detachDraftExpert(record, ids[0], mentionRoles)
              : {
                  ...record,
                  expertIds: [
                    ...new Set([...(record.expertIds ?? []), ...ids]),
                  ],
                },
        };
      });
    } else {
      try {
        const conversationId = currentConversation.id;
        if (action === "add")
          await joinConversationExperts(conversationId, ids);
        else {
          await capabilityCommand({
            type: "conversation.expert",
            conversationId,
            roleId: ids[0],
            action: "remove",
          });
          setDrafts((previous) =>
            previous[draftKey]
              ? {
                  ...previous,
                  [draftKey]: detachDraftExpert(
                    previous[draftKey],
                    ids[0],
                    mentionRoles,
                  ),
                }
              : previous,
          );
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
        return false;
      }
    }
    if (action === "add" && visibleRecipientMenu) finishSourceAction();
    if (
      action === "remove" &&
      members.length === 1 &&
      activeDraftKey.current === draftKey
    )
      composer.current?.focus({ preventScroll: true });
    return true;
  }
  async function appendExpertMember(expertId: string) {
    if (composerInputDisabled) return false;
    const memberId = "member-" + crypto.randomUUID();
    try {
      if (currentConversation) {
        await capabilityCommand({
          type: "conversation.expert.add-another",
          conversationId: currentConversation.id,
          expertId,
          memberId,
        });
      } else {
        const added = addAnotherExpert(roles, roster, expertId, memberId);
        if (!added) return false;
        setDrafts((previous) => ({
          ...previous,
          [draftKey]: {
            ...(previous[draftKey] ?? { text: "" }),
            ...added,
            pendingText: undefined,
            pendingId: undefined,
          },
        }));
      }
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    }
  }
  async function saveMemberName(role: MemberExpert, alias: string | null) {
    const updated = currentConversation
      ? (
          await capabilityCommand({
            type: "conversation.expert.rename",
            conversationId: currentConversation.id,
            memberId: role.id,
            alias,
          })
        ).snapshot.conversations.find(
          (chat) => chat.id === currentConversation.id,
        )?.expertMembers
      : renameExpertMember(roles, roster, role.id, alias);
    const name = displayExpert({ ...role, member: updated?.[role.id] });
    setDrafts((previous) => {
      const draft = previous[draftKey];
      if (!draft && currentConversation) return previous;
      const revised = renameDraftMentions(
        draft ?? { text: "" },
        role.id,
        name,
        mentionRoles,
      );
      return {
        ...previous,
        [draftKey]: currentConversation
          ? revised
          : {
              ...revised,
              expertIds,
              expertMembers: updated,
              pendingText: undefined,
              pendingId: undefined,
            },
      };
    });
  }
  function insertRoleMention(
    role: MemberExpert | null,
    target?: { start: number; end: number },
  ) {
    if (composerInputDisabled) return;
    const selection = insertionRange();
    const query =
      !target && selection.start === selection.end
        ? expertMentionQuery(draft, selection.end, [
            ...draftMentions,
            ...draftReferences,
          ])
        : undefined;
    const { start, end } = target ?? query ?? selection;
    const prefix =
      start > 0 && /[a-z0-9_.+%\-]/iu.test(draft[start - 1]) ? " " : "";
    const name = `@${role ? displayExpert(role) : ASSISTANT_NAME}`;
    const tail = draft.slice(end);
    const spacing = !tail || !/^[\s\p{P}]/u.test(tail) ? " " : "";
    const text = draft.slice(0, start) + prefix + name + spacing + tail;
    if (text.length > 24000) {
      setToast({ text: "消息内容过多，请分开发送。" });
      return;
    }
    const markStart = start + prefix.length;
    const markEnd = markStart + name.length;
    const caret = markEnd + spacing.length;
    const marks = editRoleMentions(
      draft,
      text,
      selectedDraftMentions,
      caret,
    ).filter((mark) => mark.end <= markStart || mark.start >= markEnd);
    marks.push({
      roleId: role?.id ?? ASSISTANT_ROLE_ID,
      start: markStart,
      end: markEnd,
    });
    const references = editRoleMentions(draft, text, draftReferences, caret);
    edit(
      text,
      undefined,
      marks.sort((a, b) => a.start - b.start),
      references,
      role?.id,
    );
    setRecipientMenu(null);
    focusComposer(caret + (!spacing && tail.startsWith(" ") ? 1 : 0), text);
  }
  function insertComposerReference(
    source: ComposerReferenceSource,
    range = insertionRange(),
  ) {
    if (composerInputDisabled) return;
    const token = referenceToken(source);
    const { start, end } = range;
    const suffix = draft.slice(end);
    const spacing = suffix && /^[\s\p{P}]/u.test(suffix) ? "" : " ";
    const replacement = token + spacing;
    const text = draft.slice(0, start) + replacement + suffix;
    const delta = replacement.length - (end - start);
    const references = [
      ...draftReferences.filter((ref) => ref.end <= start),
      { start, end: start + token.length, source },
      ...(offsetComposerReferences(
        draftReferences.filter((ref) => ref.start >= end),
        delta,
      ) ?? []),
    ];
    if (text.length > 24000 || references.length > 64) {
      setToast({ text: "消息内容过多，请分开发送。" });
      return;
    }
    edit(
      text,
      undefined,
      editRoleMentions(
        draft,
        text,
        selectedDraftMentions,
        start + replacement.length,
      ),
      references,
    );
    setRecipientMenu(null);
    focusComposer(start + replacement.length, text);
  }
  async function useConversationWorkbench(id: string | null) {
    if (composerInputDisabled || savingWorkbench) return;
    try {
      if (id !== (conversationWorkbench?.id ?? null)) {
        if (currentConversation) {
          setSavingWorkbench(true);
          await capabilityCommand({
            type: "conversation.workbench",
            conversationId: currentConversation.id,
            workbenchId: id,
            locale,
          });
        } else {
          const binding = selectConversationWorkbench(
            id,
            locale,
            snapshot.workbenches,
            roles,
          );
          setDrafts((previous) => {
            const record = previous[draftKey] ?? { text: "" };
            const currentMembers = workbenchMembers(
              record.expertIds ?? members,
              conversationWorkbench,
              roles,
            );
            return {
              ...previous,
              [draftKey]: {
                ...record,
                workbenchId: id ?? undefined,
                sampleWorkbenchId: record.sampleMaterials?.length
                  ? (record.sampleWorkbenchId ?? record.workbenchId)
                  : undefined,
                expertIds: workbenchMembers(currentMembers, binding, roles),
                pendingText: undefined,
                pendingId: undefined,
              },
            };
          });
        }
      }
      finishSourceAction();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (currentConversation) setSavingWorkbench(false);
    }
  }
  function pickComposerItem(entry: ComposerSourceOption) {
    if (entry.disabled) return;
    if (entry.workbenchId !== undefined) {
      void useConversationWorkbench(entry.workbenchId);
      return;
    }
    const range = visibleRecipientMenu ?? insertionRange();
    if (entry.roleId === ASSISTANT_ROLE_ID) insertRoleMention(null, range);
    else if (entry.roleId) {
      const role = expertChoices.find((item) => item.id === entry.roleId);
      if (role) insertRoleMention(role, range);
    } else if (entry.reference) insertComposerReference(entry.reference, range);
  }
  async function readOutline(id: string, checkVersion = true) {
    if (!api || bridgeBroken) return;
    const ticket = (outlineReads.current.get(id) ?? 0) + 1;
    outlineReads.current.set(id, ticket);
    setOutlineLoading((previous) => ({ ...previous, [id]: true }));
    try {
      const reply = await api.send({
        type: "outline.read",
        projectId: id,
        checkVersion,
      });
      if (outlineReads.current.get(id) !== ticket) return;
      if (!reply.ok) throw new Error(reply.error);
      accept(reply.value.snapshot);
      if (reply.value.outline) {
        const record = reply.value.outline;
        setOutlines((previous) => ({ ...previous, [id]: record }));
      }
      setOutlineErrors((previous) => ({ ...previous, [id]: "" }));
    } catch (cause) {
      if (outlineReads.current.get(id) === ticket)
        setOutlineErrors((previous) => ({
          ...previous,
          [id]: cause instanceof Error ? cause.message : String(cause),
        }));
    } finally {
      if (outlineReads.current.get(id) === ticket)
        setOutlineLoading((previous) => ({ ...previous, [id]: false }));
    }
  }
  function openOutline(id: string, featureId = "") {
    if (
      availableOutlineProjects?.has(id) === false ||
      !snapshot.projects.some((value) => value.id === id && !value.removedAt)
    )
      return;
    outlineSourceRequests.current.cancel();
    sourceRequests.current.cancel();
    setOutlineOrigin(null);
    setOutlineSelection(featureId);
    setOutlineProjectId(id);
    setPreviewMaximized(false);
    setView("projects");
  }
  function openOutlineFromConversation(
    id: string,
    featureId: string,
    trigger: HTMLElement,
  ) {
    const finding = trigger.closest<HTMLElement>("[data-finding-id]"),
      host = trigger.closest<HTMLElement>("[data-experience-run]");
    viewport.manual({ nativeScroll: false, anchor: finding ?? undefined });
    openOutline(id, featureId);
    setOutlineOrigin({
      key: draftKey,
      featureId,
      runId: host?.dataset.experienceRun,
      findingId: finding?.dataset.findingId,
      pointer: !trigger.matches(":focus-visible"),
    });
  }
  useLayoutEffect(() => {
    if (outlineProjectId || !pendingOutlineReturn.current) return;
    const origin = pendingOutlineReturn.current;
    pendingOutlineReturn.current = null;
    const frame = requestAnimationFrame(() => {
      if (activeDraftKey.current !== origin.key) return;
      const candidates = [
        ...document.querySelectorAll<HTMLElement>("[data-experience-run]"),
      ]
        .filter((node) => node.dataset.experienceRun === origin.runId)
        .flatMap((host) => [
          ...host.querySelectorAll<HTMLElement>("[data-finding-id]"),
        ])
        .filter((node) => node.dataset.findingId === origin.findingId)
        .flatMap((row) => [
          ...row.querySelectorAll<HTMLElement>("[data-experience-feature]"),
        ])
        .filter((node) => node.dataset.experienceFeature === origin.featureId);
      const target =
        candidates.at(-1) ??
        document.querySelector<HTMLElement>(".product-outline-context-label") ??
        composer.current;
      if (target) {
        if (origin.pointer) target.dataset.focusReturn = "pointer";
        target.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [outlineProjectId]);
  function returnFromOutline() {
    if (!outlineOrigin || outlineOrigin.key !== draftKey) return;
    pendingOutlineReturn.current = outlineOrigin;
    setOutlineOrigin(null);
    setOutlineProjectId(null);
  }
  async function locateFinding(ownerId: string, findingId: string) {
    const owner = snapshot.runs
      .filter(
        (run) =>
          run.projectId === ownerId &&
          snapshot.conversations.some(
            (conversation) =>
              conversation.id === run.conversationId && !conversation.deletedAt,
          ) &&
          run.experience?.findings.some(
            (finding) =>
              finding.id === findingId &&
              (finding.originRunIds.includes(run.id) ||
                run.experience?.selectedFindingIds.includes(findingId)),
          ),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (!owner?.conversationId) {
      setToast({ text: "这项发现的原记录当前无法定位。" });
      return;
    }
    selectConversation(owner.conversationId);
    sourceConversation.current = owner.conversationId;
    const requestId = sourceRequests.current.begin();
    try {
      if (owner.itemCount > itemsFor(owner).length && api && !bridgeBroken) {
        const reply = await api.send({ type: "run.items", runId: owner.id });
        if (!sourceRequests.current.current(requestId)) return;
        if (!reply.ok) throw new Error(reply.error);
        if (!reply.value.items)
          throw new Error("原始发现记录未能读取，请重试。");
        accept(reply.value.snapshot);
        setEarlierItems((previous) => ({
          ...previous,
          [owner.id]: reply.value.items!,
        }));
      }
      if (!sourceRequests.current.current(requestId)) return;
      setSourceTarget({
        runId: owner.id,
        type: "item",
        id: owner.experience?.messageId ?? "",
        findingId,
        conversationId: owner.conversationId,
        requestId,
      });
    } catch (cause) {
      if (sourceRequests.current.current(requestId))
        setError(
          cause instanceof Error
            ? cause.message
            : "原始发现记录未能读取，请重试。",
        );
    }
  }
  function discussFinding(ownerId: string, findingId: string) {
    const owner = snapshot.projects.find((owner) => owner.id === ownerId),
      finding = owner?.experience?.findings.find(
        (finding) => finding.id === findingId,
      );
    if (!owner || owner.archivedAt || !finding) return;
    if (
      currentConversation?.projectId === owner.id &&
      (active || currentQuestion)
    ) {
      setToast({ text: "当前工作仍在进行，可以结束或暂停后再讨论建议。" });
      return;
    }
    let key = draftKey,
      next = drafts;
    if (
      !currentConversation ||
      currentConversation.projectId !== owner.id ||
      readOnly
    ) {
      const selected = findOrCreateDraft(drafts, owner.id, currentDraftKey);
      key = selected.draftKey;
      next = selected.drafts;
      setCurrentDraftKey(key);
      setProjectId(owner.id);
      setSelectedConversationId(null);
      setNewConversation(true);
      setExpandedProjects((previous) => ({ ...previous, [owner.id]: true }));
    }
    const retained = !!next[key]?.text.trim();
    setDrafts({
      ...next,
      [key]: {
        ...next[key],
        text: retained
          ? next[key].text
          : `讨论“${finding.title}”：${finding.description}先判断是否值得做，并说明影响范围；暂不修改文件。`,
        outlineContext: {
          schema: 1,
          projectId: owner.id,
          revision:
            outlines[owner.id]?.revision ??
            snapshot.productOutlines?.find(
              (outline) => outline.projectId === owner.id,
            )?.revision ??
            0,
          featureId: "",
          action: "overview",
          findingId,
        },
        pendingId: undefined,
        pendingText: undefined,
      },
    });
    setOutlineOrigin(null);
    setOutlineProjectId(null);
    setView("projects");
    requestAnimationFrame(() =>
      composer.current?.focus({ preventScroll: true }),
    );
  }
  async function refreshOutline() {
    const owner = outlineProject;
    if (
      !owner ||
      !api ||
      bridgeBroken ||
      owner.archivedAt ||
      outlineLoading[owner.id]
    )
      return;
    const id = owner.id;
    outlineSourceRequests.current.cancel();
    const ticket = (outlineReads.current.get(id) ?? 0) + 1;
    outlineReads.current.set(id, ticket);
    setOutlineLoading((previous) => ({ ...previous, [id]: true }));
    try {
      const reply = await api.send({
        type: "outline.refresh",
        projectId: id,
        expectedRevision: outlines[id]?.revision,
        commandId: crypto.randomUUID(),
      });
      if (!reply.ok) throw new Error(reply.error);
      accept(reply.value.snapshot);
      if (outlineReads.current.get(id) !== ticket) return;
      if (reply.value.outline) {
        const record = reply.value.outline;
        setOutlines((previous) => ({ ...previous, [id]: record }));
      }
      setOutlineErrors((previous) => ({ ...previous, [id]: "" }));
    } catch (cause) {
      if (outlineReads.current.get(id) === ticket)
        setOutlineErrors((previous) => ({
          ...previous,
          [id]: cause instanceof Error ? cause.message : String(cause),
        }));
    } finally {
      if (outlineReads.current.get(id) === ticket)
        setOutlineLoading((previous) => ({ ...previous, [id]: false }));
    }
  }
  async function cancelOutline() {
    const owner = outlineProject,
      job = outlineRecord?.job;
    if (!owner || !job || !api || bridgeBroken || owner.archivedAt) return;
    const ticket = (outlineReads.current.get(owner.id) ?? 0) + 1;
    outlineReads.current.set(owner.id, ticket);
    try {
      const reply = await api.send({
        type: "outline.cancel",
        projectId: owner.id,
        jobId: job.id,
        commandId: crypto.randomUUID(),
      });
      if (!reply.ok) throw new Error(reply.error);
      accept(reply.value.snapshot);
      if (outlineReads.current.get(owner.id) !== ticket) return;
      if (reply.value.outline) {
        const record = reply.value.outline;
        setOutlines((previous) => ({ ...previous, [owner.id]: record }));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (outlineReads.current.get(owner.id) === ticket)
        setOutlineLoading((previous) => ({ ...previous, [owner.id]: false }));
    }
  }
  function discussOutline(featureId: string, action: OutlineContext["action"]) {
    const owner = outlineProject,
      record = outlineRecord;
    const feature = outlineFeatures(record?.snapshot ?? null).find(
      (value) => value.id === featureId,
    );
    if (
      !owner ||
      owner.archivedAt ||
      !record ||
      (featureId && !feature) ||
      (!featureId && action !== "overview")
    )
      return;
    if (action !== "explain" && record.status !== "ready") {
      setToast({ text: "大纲内容更新后，可继续检查或讨论修改。" });
      return;
    }
    if (
      currentConversation?.projectId === owner.id &&
      (active || currentQuestion)
    ) {
      setToast({ text: "当前工作仍在进行，请结束或暂停后再围绕功能继续。" });
      return;
    }
    const scope: OutlineContext = {
      schema: 1,
      projectId: owner.id,
      revision: record.revision,
      featureId,
      action,
    };
    const prompt =
      action === "overview"
        ? "整理当前产物已有的功能，区分待核对、核对通过、发现问题和需要复查的部分。"
        : action === "explain"
          ? record.status === "ready"
            ? tr("解释「{0}」的内容、用途和需要留意的地方。", feature!.title)
            : tr("根据上次整理的依据解释「{0}」。", feature!.title)
          : action === "check"
            ? tr(
                "检查「{0}」是否有问题，并标明依据和仍需核对的地方。",
                feature!.title,
              )
            : tr("我想调整「{0}」，先帮我明确改动范围和影响。", feature!.title);
    let targetKey = draftKey;
    let nextDrafts = drafts;
    if (
      !currentConversation ||
      currentConversation.projectId !== owner.id ||
      readOnly
    ) {
      const selected = findOrCreateDraft(drafts, owner.id, currentDraftKey);
      targetKey = selected.draftKey;
      nextDrafts = selected.drafts;
      setCurrentDraftKey(targetKey);
      setProjectId(owner.id);
      setSelectedConversationId(null);
      setNewConversation(true);
      setExpandedProjects((previous) => ({ ...previous, [owner.id]: true }));
    }
    const retained = !!nextDrafts[targetKey]?.text?.trim();
    setDrafts({
      ...nextDrafts,
      [targetKey]: {
        ...nextDrafts[targetKey],
        text: retained ? nextDrafts[targetKey].text : prompt,
        outlineContext: scope,
        pendingId: undefined,
        pendingText: undefined,
      },
    });
    setOutlineProjectId(null);
    sourceRequests.current.cancel();
    setSourceTarget(null);
    if (retained) setToast({ text: "已关联大纲条目，原草稿已保留。" });
    requestAnimationFrame(() =>
      composer.current?.focus({ preventScroll: true }),
    );
  }
  async function openOutlineReference(reference: OutlineReference) {
    const owner = outlineProject;
    const record = outlineRecord;
    if (!owner || !record || !api || bridgeBroken) return;
    if (reference.kind === "conversation") {
      const origin = snapshot.runs.find((run) => run.id === reference.runId);
      const destination = snapshot.conversations.find(
        (conversation) => conversation.id === origin?.conversationId,
      );
      if (!destination || destination.deletedAt) {
        setToast({ text: "来源对话已删除或无法读取。" });
        return;
      }
      if (destination.projectId !== owner.id) {
        setToast({ text: "来源对话已移出这个项目。" });
        return;
      }
      await openSource({
        runId: reference.runId,
        type: "item",
        id: reference.itemId,
      });
      return;
    }
    const requestId = outlineSourceRequests.current.begin();
    try {
      const result = await capabilityCommand({
        type: "resource.open",
        projectId: owner.id,
        href: reference.path,
      });
      if (
        result.resource &&
        outlineSourceRequests.current.current(requestId) &&
        activeOutline.current === owner.id &&
        activeOutlineRevision.current === record.revision
      ) {
        openOutlinePreview();
        showOpenedResource(result.resource, owner.id, undefined, true, {
          kind: "link",
          projectId: owner.id,
          href: reference.path,
        });
      }
    } catch (cause) {
      if (outlineSourceRequests.current.current(requestId))
        setToast({
          text: cause instanceof Error ? cause.message : "来源当前无法打开。",
        });
    }
  }
  async function openOutlineCode(
    evidence: OutlineEvidence,
    feature: OutlineFeature,
  ) {
    const owner = outlineProject,
      record = outlineRecord;
    if (!owner || !record || !api || bridgeBroken) return;
    const evidenceIndex = feature.evidence.indexOf(evidence);
    if (evidenceIndex < 0) return;
    const requestId = outlineSourceRequests.current.begin();
    try {
      const reply = await api.send({
        type: "outline.source",
        projectId: owner.id,
        expectedRevision: record.revision,
        featureId: feature.id,
        evidenceIndex,
      });
      if (!reply.ok) throw new Error(reply.error);
      accept(reply.value.snapshot);
      if (
        reply.value.resource &&
        outlineSourceRequests.current.current(requestId) &&
        activeOutline.current === owner.id &&
        activeOutlineRevision.current === record.revision
      ) {
        openOutlinePreview();
        const resource = reply.value.resource;
        if (resource.kind !== "text" || resource.source?.projectId !== owner.id)
          throw new Error("这条源码依据的来源无法核实，请重新打开。");
        showResource(
          {
            ...resource,
            path: outlineSourceIdentity(
              owner.id,
              resource.source.sourceVersion,
              resource.path,
            ),
            filePath: resource.path,
            locateRequest: requestId,
            currentFile: {
              kind: "link",
              projectId: owner.id,
              href: resource.path,
            },
          },
          owner.id,
        );
      }
    } catch (cause) {
      if (outlineSourceRequests.current.current(requestId))
        setError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  async function perform(
    command: RendererCommand,
    throwFailure = false,
  ): Promise<CommandResult | null> {
    if (!api || busy || bridgeBroken) return null;
    setBusy(true);
    setError(null);
    try {
      const reply = await api.send(command);
      if (!reply.ok) {
        if (reply.cancelled) return null;
        setError(reply.error);
        if (throwFailure) throw new Error(reply.error);
        return null;
      }
      accept(reply.value.snapshot);
      return reply.value;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      if (throwFailure) throw cause;
      return null;
    } finally {
      setBusy(false);
    }
  }
  async function capabilityCommand(
    command: RendererCommand,
  ): Promise<CommandResult> {
    if (!api || bridgeBroken) throw Error("应用连接已中断，请稍后重试。");
    const reply = await api.send(command);
    if (!reply.ok) throw Error(reply.error);
    if (command.type === "role.remove")
      setDrafts((previous) =>
        Object.fromEntries(
          Object.entries(previous).map(([key, value]) => {
            const roster =
              snapshot.conversations.find(
                (chat) => `conversation:${chat.id}` === key,
              ) ?? value;
            const choices = [
              roles.assistant,
              ...conversationExpertChoices(roster, roles.experts),
            ];
            const removed = new Set([
              command.roleId,
              ...expertIdsForDefinition(roster, command.roleId),
            ]);
            return [
              key,
              [...removed].reduce(
                (draft, id) => detachDraftExpert(draft, id, choices),
                value,
              ),
            ];
          }),
        ),
      );
    accept(reply.value.snapshot);
    return reply.value;
  }
  function openCatalogEntry(kind: CreationKind, id: string) {
    const stamp = crypto.randomUUID();
    setCreatedDirectoryEntry({ kind, id, stamp });
    if (kind === "expert") {
      setExpertCategory("all");
      setExpertEditor({ id, stamp });
      setView("experts");
    } else if (kind === "workbench") {
      setWorkbenchSelection("all");
      setView("workbenches");
    } else {
      setCapabilityFilter(0);
      setExtensionSection(kind === "skill" ? "skills" : "plugins");
      setView("capabilities");
    }
  }
  function openCatalogUse(use: CatalogUse) {
    if (use.kind !== "conversation") return openCatalogEntry(use.kind, use.id);
    selectConversation(use.id);
  }
  async function openCreation(item: CreationDraftSummary) {
    const ticket = ++creationRequest.current;
    if (item.savedId) {
      const id = item.savedId;
      const targetExists =
        item.kind === "expert"
          ? roles.experts.some((role) => role.id === id)
          : item.kind === "workbench"
            ? snapshot.workbenches?.items.some(
                (workbench) => workbench.id === id,
              )
            : snapshot.capabilities?.entries.some((entry) => entry.id === id);
      if (targetExists) {
        setCreationRead(undefined);
        openCatalogEntry(item.kind, id);
        return;
      }
    }
    const scope = activeDraftKey.current;
    setCreationRead({ id: item.id });
    try {
      const reply = await capabilityCommand({
        type: "creation.read",
        id: item.id,
      });
      if (
        ticket !== creationRequest.current ||
        activeDraftKey.current !== scope
      )
        return;
      if (!reply.creationDraft) throw Error("草稿已无法打开。");
      setCreationEditor(reply.creationDraft);
      setCreationRead(undefined);
    } catch (cause) {
      if (
        ticket === creationRequest.current &&
        activeDraftKey.current === scope
      )
        setCreationRead({
          id: item.id,
          error: cause instanceof Error ? cause.message : String(cause),
        });
    } finally {
      if (
        ticket === creationRequest.current &&
        activeDraftKey.current !== scope
      )
        setCreationRead(undefined);
    }
  }
  async function finishCreation(
    action: "save" | "update",
    content: CreationContent,
    reviewedSkills?: ReviewedCreationSkill[],
  ) {
    if (!creationEditor || readOnly) return;
    const scope = activeDraftKey.current;
    const change = {
      id: creationEditor.id,
      revision: creationEditor.revision,
      content,
    };
    const reviewedMembers =
      content.kind === "workbench" && creationEditor.memberDrafts
        ? selectedMemberDrafts(
            content.workbench,
            creationEditor.memberDrafts,
          ).map(({ id, revision }) => ({ id, revision }))
        : undefined;
    const example =
      content.kind === "workbench"
        ? workbenchExampleText(content.workbench, locale)
        : "";
    const suggestion = (token: string) =>
      example
        ? tr("请用{0}这份草稿试做一轮。", token) + "\n\n" + example
        : tr("请用{0}这份草稿试做一轮。任务和材料是", token);
    const prefix = draft.trim() ? draft + "\n\n" : "";
    if (
      action === "update" &&
      (prefix.length + suggestion("〔" + creationTitle(content) + "〕").length >
        24000 ||
        draftReferences.length >= 64)
    )
      throw Error(tr("消息内容过多，请分开发送。"));
    const { creationDraft, selectedSampleFiles } = await capabilityCommand(
      action === "save"
        ? { type: "creation.save", ...change, reviewedSkills, reviewedMembers }
        : { type: "creation.update", ...change, trial: true },
    );
    if (!creationDraft || activeDraftKey.current !== scope) return;
    setCreationEditor(undefined);
    if (action === "update") {
      const source: ComposerReferenceSource = {
        kind: "creation",
        id: creationDraft.id,
        label: creationDraft.name,
        conversationId: creationDraft.conversationId,
        revision: String(creationDraft.revision),
      };
      const token = referenceToken(source);
      const text = prefix + suggestion(token);
      const start = text.indexOf(token, prefix.length);
      edit(text, undefined, selectedDraftMentions, [
        ...draftReferences,
        { start, end: start + token.length, source },
      ]);
      if (selectedSampleFiles?.length)
        setDrafts((previous) => ({
          ...previous,
          [draftKey]: addDraftAttachments(
            previous[draftKey],
            selectedSampleFiles,
          ),
        }));
      pendingCaret.current = { key: draftKey, text, caret: text.length };
      requestAnimationFrame(() => focusComposer(text.length, text));
    }
  }
  function renderCreationCards(message?: WorkItem) {
    return (snapshot.creationDrafts ?? [])
      .filter((item) => item.conversationId === currentConversation?.id)
      .map((item) => {
        const anchor = messages.findLast(
          (entry) => entry.runId === item.runId && entry.turnId === item.turnId,
        );
        if (anchor?.id !== message?.id) return null;
        return (
          <CreationDraftCard
            key={item.id}
            item={item}
            pending={creationRead?.id === item.id && !creationRead.error}
            error={
              creationRead?.id === item.id ? creationRead.error : undefined
            }
            onOpen={() => void openCreation(item)}
          />
        );
      });
  }
  function renderCreationEditor() {
    const item = creationEditor;
    if (
      !item ||
      currentConversation?.id !== item.conversationId ||
      view !== "projects"
    )
      return null;
    const content = item.content;
    const close = () => setCreationEditor(undefined);
    const disabled = readOnly || bridgeBroken || !!item.savedId;
    const updating = item.target?.mode === "update";
    const title = updating
      ? "修订稿"
      : item.target?.mode === "copy"
        ? "副本草稿"
        : undefined;
    const saveLabel = creationSaveLabel(item);
    if (content.kind === "expert") {
      const { kind, ...role } = content;
      return (
        <RoleSettings
          key={item.id}
          mode="creation"
          roles={roles}
          defaultTool={defaultTool}
          disabled={disabled}
          tools={snapshot.tools}
          toolSettings={snapshot.toolSettings}
          confirm={confirm}
          creation={{
            role: { ...role, id: item.id },
            close,
            title,
            saveLabel,
            targetId: updating ? item.target?.id : undefined,
            save: ({ id, ...value }) =>
              finishCreation("save", {
                kind,
                ...value,
                summary: value.summary ?? "",
              }),
            trial: ({ id, ...value }) =>
              finishCreation("update", {
                kind,
                ...value,
                summary: value.summary ?? "",
              }),
          }}
        />
      );
    }
    if (content.kind === "workbench") {
      const names = new Set(
        [
          ...professionalWorkbenches.flatMap(({ title }) =>
            Object.values(title),
          ),
          ...(snapshot.workbenches?.items ?? [])
            .filter(
              (workbench) => !updating || workbench.id !== item.target?.id,
            )
            .map((workbench) => workbench.title),
        ].map(workbenchNameKey),
      );
      const use = (action: "save" | "update", definition: CustomWorkbench) => {
        const { id, sourceId, ...workbench } = definition;
        return finishCreation(action, { kind: "workbench", workbench });
      };
      return (
        <WorkbenchEditor
          key={item.id}
          initial={{ ...content.workbench, id: item.id }}
          mode="new"
          names={names}
          title={title}
          saveLabel={saveLabel}
          targetId={updating ? item.target?.id : undefined}
          memberDrafts={disabled ? undefined : item.memberDrafts}
          options={{
            skills: (snapshot.capabilities?.entries ?? [])
              .filter((entry) => entry.section === "skills" && !entry.internal)
              .map((entry) => ({
                id: entry.id,
                name: entry.source ? entry.name : tr(entry.name),
                status: entry.availability.available
                  ? undefined
                  : tr(entry.availability.label),
              })),
            experts: roles.experts.map((role) => ({
              id: role.id,
              name: roleDisplayName(role, tr, roles.experts),
            })),
          }}
          chooseSampleFiles={async () =>
            (await api.chooseWorkbenchFiles?.()) ?? []
          }
          onPreviewMaterial={readWorkbenchSample}
          onFileAction={api.resourceFileAction ? resourceFileAction : undefined}
          disabled={disabled}
          confirm={confirm}
          onClose={close}
          onCompleteExample={
            !draft.trim() &&
            !drafts[draftKey]?.attachments?.length &&
            !composerInputDisabled
              ? () => {
                  const request = tr(
                    "请补全「{0}」这份工作台草稿的示例，让我无需另找材料就能直接试用。其他内容保持不变。",
                    item.name,
                  );
                  close();
                  edit(request);
                  requestAnimationFrame(() =>
                    focusComposer(request.length, request),
                  );
                }
              : undefined
          }
          onSave={(workbench) => use("save", workbench)}
          onTrial={(workbench) => use("update", workbench)}
          onRecover={close}
        />
      );
    }
    return (
      <CreationMethodEditor
        key={item.id}
        draft={item}
        initial={content}
        capabilities={snapshot.capabilities}
        disabled={disabled}
        confirm={confirm}
        close={close}
        directory={
          item.usesCatalogPackage
            ? {
                title: title ?? creationLabels[item.kind].draft,
                saveLabel,
                skillHeaders: item.skillHeaders,
                skillOrigins: item.skillOrigins,
                skillAssets: item.skillAssets,
                skillExternalFiles: item.skillExternalFiles,
                entryId: updating ? item.target?.id : undefined,
              }
            : undefined
        }
        chooseFiles={async () =>
          ((await api.chooseAttachments?.("file")) ?? []).map(
            (file) => file.path,
          )
        }
        readSkill={(skillId, file) =>
          capabilityCommand({
            type: "creation.skill",
            id: item.id,
            revision: item.revision,
            skillId,
            file,
          })
        }
        readManifest={async (content) => {
          const { creationFile } = await capabilityCommand({
            type: "creation.preview",
            id: item.id,
            revision: item.revision,
            content,
          });
          if (!creationFile) throw Error("未能读取插件清单。");
          return creationFile;
        }}
        readFile={async (path, selectedFile) => {
          const { creationFile } = await capabilityCommand({
            type: "creation.file",
            id: item.id,
            revision: item.revision,
            path,
            selectedFile,
          });
          if (!creationFile) throw Error("草稿中没有这份资源。");
          return creationFile;
        }}
        save={(value, reviewedSkills) =>
          finishCreation("save", value, reviewedSkills)
        }
        trial={(value) => finishCreation("update", value)}
      />
    );
  }
  async function chooseProject() {
    if (!api || busy || bridgeBroken) return;
    setBusy(true);
    setError(null);
    try {
      const reply = await api.chooseProject();
      if (reply?.ok) {
        setOutlineProjectId(null);
        accept(reply.value.snapshot);
        setProjectId(reply.value.projectId!);
        setExpandedProjects((previous) => ({
          ...previous,
          [reply.value.projectId!]: true,
        }));
        setPreviewOpen(false);
        setView("projects");
        setSelectedConversationId(null);
        setNewConversation(true);
      } else if (reply) setError(reply.error);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (submitting.current) return;
    submitting.current = true;
    try {
      await submitDraft();
    } finally {
      submitting.current = false;
    }
  }
  async function submitDraft() {
    const attachments = drafts[draftKey]?.attachments ?? [];
    if (
      !api ||
      bridgeBroken ||
      readOnly ||
      savingWorkbench ||
      missingDraftWorkbench ||
      sampleMaterialsIssue ||
      voiceActive ||
      attachmentIntake.loading ||
      (!draft.trim() && !attachments.length) ||
      busy ||
      permissionBusy ||
      pendingMessage
    )
      return;
    const unresolved = ambiguousMentions[0];
    if (unresolved) {
      dismissedMention.current = null;
      setRecipientMenu({
        key: draftKey,
        query: draft.slice(unresolved.start + 1, unresolved.end),
        start: unresolved.start,
        end: unresolved.end,
      });
      focusComposer(unresolved.end);
      return;
    }
    setRecipientMenu(null);
    if (outlineScopeIssue) {
      setToast({ text: outlineScopeIssue });
      return;
    }
    if (
      run?.nativeSessionIssue &&
      currentExecution &&
      !(await recoverMissingSession(run))
    )
      return;
    const draftMessage = draft.trim();
    const leading = draft.length - draft.trimStart().length;
    const roleMentions = draftMentions.map(({ roleId, start, end }) => ({
      roleId,
      start: start - leading,
      end: end - leading,
    }));
    const references = offsetComposerReferences(draftReferences, -leading);
    const initialMembers = new Set(members);
    const invited = addressedExpertIds({ roleMentions }).filter(
      (id) => !initialMembers.has(id),
    );
    if (invited.length) {
      const implicit = invited.filter(
        (id) => !drafts[draftKey]?.invitedExpertIds?.includes(id),
      );
      const names = implicit.map((id) =>
        displayExpert(roles.experts.find((role) => role.id === id)),
      );
      if (
        (implicit.length &&
          !(await confirm({
            title: "添加专家",
            subject: names.join(locale === "en" ? ", " : "、"),
            description: "添加后，点名的专家就能参与这条对话。",
            confirm: "添加并发送",
          }))) ||
        activeDraftKey.current !== draftKey
      )
        return;
      if (currentConversation) {
        try {
          await joinConversationExperts(currentConversation.id, invited);
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause));
          return;
        }
      }
      if (activeDraftKey.current !== draftKey) return;
      for (const id of invited) initialMembers.add(id);
    }
    const currentProject = project?.id ?? null;
    const sentDraftKey = draftKey;
    const sent =
      draftMessage +
      (attachments.length
        ? LOCAL_ATTACHMENTS_HEADER +
          attachments.map((path) => `- ${JSON.stringify(path)}`).join("\n")
        : "");
    const cached = drafts[sentDraftKey] ?? { text: sent };
    const commandId =
      cached.pendingText === sent && cached.pendingId
        ? cached.pendingId
        : crypto.randomUUID();
    if (!currentQuestion) {
      const discussionFocus = cached.discussionFocus;
      const command = !currentConversation
        ? {
            type: "conversation.start" as const,
            projectId: currentProject,
            text: sent,
            commandId,
            ...(cached.workbenchId
              ? { workbenchId: cached.workbenchId, workbenchLocale: locale }
              : {}),
            ...(cached.sampleMaterials?.length
              ? {
                  sampleMaterials: cached.sampleMaterials,
                  sampleWorkbenchId: cached.sampleWorkbenchId,
                }
              : {}),
            ...(initialMembers.size || cached.workbenchId
              ? { expertIds: [...initialMembers] }
              : {}),
            expertMembers: filterExpertMembers(cached.expertMembers, [
              ...initialMembers,
            ]),
            ...(cached.toolOverride
              ? {
                  toolOverride: cached.toolOverride,
                  modelOverride: cached.modelOverride,
                  ...(cached.tuningOverride && {
                    tuningOverride: cached.tuningOverride,
                  }),
                }
              : {}),
            expertTuningOverrides: draftExpertTools(
              cached.expertTuningOverrides,
              initialMembers,
            ),
            expertModelOverrides: draftExpertTools(
              cached.expertModelOverrides,
              initialMembers,
            ),
            expertToolOverrides: draftExpertTools(
              cached.expertToolOverrides,
              initialMembers,
            ),
            ...(roleMentions.length ? { roleMentions } : {}),
            ...(references?.length ? { references } : {}),
            ...(discussionFocus ? { discussionFocus } : {}),
            ...(draftOutlineContext
              ? { outlineContext: draftOutlineContext }
              : {}),
            ...(draftPermission?.permissionMode
              ? {
                  permissionMode: draftPermission.permissionMode,
                  permissionConfirmed:
                    draftPermission.permissionConfirmed === true,
                }
              : {}),
          }
        : {
            type: "conversation.message" as const,
            conversationId: currentConversation.id,
            text: sent,
            commandId,
            ...(roleMentions.length ? { roleMentions } : {}),
            ...(references?.length ? { references } : {}),
            ...(discussionFocus ? { discussionFocus } : {}),
            ...(draftOutlineContext
              ? { outlineContext: draftOutlineContext }
              : {}),
          };
      const pending: MessageSubmission = {
        command,
        ...(queueAfterRunId ? { queueAfterRunId } : {}),
        draftText: draft,
        attachments,
        state: "sending",
      };
      setDrafts((previous) => beginSubmission(previous, sentDraftKey, pending));
      viewport.sent(submissionAnchor(commandId));
      await transmitSubmission(sentDraftKey, pending);
      return;
    }
    setDrafts((previous) => ({
      ...previous,
      [sentDraftKey]: {
        ...previous[sentDraftKey],
        text: draft,
        pendingText: sent,
        pendingId: commandId,
      },
    }));
    const answered = await answerQuestion(currentQuestion, sent, references);
    const result: CommandResult | null = answered
      ? { snapshot, conversationId: currentConversation?.id }
      : null;
    if (result) {
      setDrafts((previous) =>
        acknowledgeDraft(
          previous,
          sentDraftKey,
          result.conversationId
            ? `conversation:${result.conversationId}`
            : sentDraftKey,
          draft,
          attachments,
          draftOutlineContext,
        ),
      );
      if (activeDraftKey.current === sentDraftKey) {
        if (result.conversationId) {
          setSelectedConversationId(result.conversationId);
          setNewConversation(false);
        }
        sourceRequests.current.cancel();
        setSourceTarget(null);
        if (result.runId && result.conversationId)
          viewport.sent(
            sourceAnchor({ runId: result.runId, type: "input", id: commandId }),
            `conversation:${result.conversationId}`,
          );
      }
    }
  }
  function acceptSubmission(
    key: string,
    pending: MessageSubmission,
    result: CommandResult,
  ) {
    const destination = result.conversationId
      ? `conversation:${result.conversationId}`
      : key;
    setDrafts((previous) =>
      finishSubmission(previous, key, destination, pending.command.commandId),
    );
    if (activeDraftKey.current !== key) return;
    if (result.conversationId) {
      setSelectedConversationId(result.conversationId);
      setNewConversation(false);
    }
    sourceRequests.current.cancel();
    setSourceTarget(null);
    if (result.runId && result.conversationId)
      viewport.sent(
        pending.queueAfterRunId
          ? submissionAnchor(pending.command.commandId)
          : sourceAnchor({
              runId: result.runId,
              type: "input",
              id: pending.command.commandId,
            }),
        destination,
      );
  }
  async function transmitSubmission(key: string, pending: MessageSubmission) {
    if (!api || bridgeBroken) return;
    const canWorkInParallel = !!pending.queueAfterRunId;
    if (!canWorkInParallel) setBusy(true);
    setError(null);
    try {
      const { command, queueAfterRunId } = pending;
      const reply: Reply<CommandResult> = queueAfterRunId
        ? runningMessages && command.type === "conversation.message"
          ? await runningMessages.send(command, queueAfterRunId, {
              text: pending.draftText,
              attachments: pending.attachments,
              outlineContext: command.outlineContext,
              discussionFocus: command.discussionFocus,
              expertRoleId: command.expertRoleId,
              references: command.references,
              roleMentions: command.roleMentions,
            })
          : { ok: false, error: "当前任务已变化，请重新发送。" }
        : await api.send(command);
      if (reply.ok) {
        accept(reply.value.snapshot);
        acceptSubmission(key, pending, reply.value);
      } else {
        const message = reply.cancelled ? "已取消发送。" : reply.error;
        setDrafts((previous) => {
          const failed = failSubmission(
            previous,
            key,
            pending.command.commandId,
            message,
            reply.uncertain === true,
          );
          return reply.uncertain ? failed : restoreSubmission(failed, key);
        });
        if (!reply.cancelled && !reply.uncertain) setError(reply.error);
      }
    } catch (cause) {
      setDrafts((previous) =>
        failSubmission(
          previous,
          key,
          pending.command.commandId,
          cause instanceof Error ? cause.message : String(cause),
        ),
      );
    } finally {
      if (!canWorkInParallel) setBusy(false);
    }
  }
  async function changeQueuedMessage(
    runId: string,
    inputId: string,
    action: RunningMessageAction,
  ) {
    if (!runningMessages || readOnly) return;
    try {
      const result = await runningMessages.change(runId, inputId, action);
      if (!result.ok) {
        if (!result.cancelled) setError(result.error);
        return;
      }
      const {
        snapshot: current,
        cancelledDraft,
        conversationId,
      } = result.value;
      accept(current);
      if (!cancelledDraft || !conversationId) return;
      const key = `conversation:${conversationId}`;
      viewport.removeTurnAnchor(submissionAnchor(inputId), key);
      setToast({
        text: "已取消排队",
        label: "取回草稿",
        action: () => {
          setDrafts((previous) => {
            const existing = previous[key];
            const hasContent =
              !!existing?.text || !!existing?.attachments?.length;
            const previousText = existing?.text || "";
            const prefix =
              (previousText ? previousText.length + 2 : 0) +
              cancelledDraft.text.length -
              cancelledDraft.text.trimStart().length;
            return {
              ...previous,
              [key]: {
                ...existing,
                text: [existing?.text, cancelledDraft.text]
                  .filter(Boolean)
                  .join("\n\n"),
                attachments: [
                  ...new Set([
                    ...(existing?.attachments ?? []),
                    ...(cancelledDraft.attachments ?? []),
                  ]),
                ],
                outlineContext:
                  existing?.outlineContext ??
                  (hasContent ? undefined : cancelledDraft.outlineContext),
                discussionFocus:
                  existing?.discussionFocus ??
                  (hasContent ? undefined : cancelledDraft.discussionFocus),
                expertRoleId:
                  existing?.expertRoleId ??
                  (hasContent ? undefined : cancelledDraft.expertRoleId),
                references: [
                  ...(existing?.references ?? []),
                  ...(offsetComposerReferences(
                    cancelledDraft.references,
                    prefix,
                  ) ?? []),
                ],
                roleMentions: [
                  ...(existing?.roleMentions ?? []),
                  ...(cancelledDraft.roleMentions ?? []).map((mention) => ({
                    ...mention,
                    start: mention.start + prefix,
                    end: mention.end + prefix,
                  })),
                ],
                pendingText: undefined,
                pendingId: undefined,
              },
            };
          });
          if (activeDraftKey.current === key && composer.current) {
            composer.current.focus({ preventScroll: true });
          } else {
            selectConversation(conversationId, current.conversations);
            requestAnimationFrame(() => {
              if (activeDraftKey.current === key)
                composer.current?.focus({ preventScroll: true });
            });
          }
        },
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  async function retrySubmission() {
    if (submitting.current || busy || !pendingMessage || !api || bridgeBroken)
      return;
    submitting.current = true;
    const key = draftKey;
    setDrafts((previous) => ({
      ...previous,
      [key]: {
        ...previous[key],
        submission: { ...pendingMessage, state: "sending", error: undefined },
      },
    }));
    try {
      await transmitSubmission(key, pendingMessage);
    } finally {
      submitting.current = false;
    }
  }
  // Snapshot publication can precede the IPC reply. It is also the authority
  // after reopening: accepted input replaces a local pending bubble exactly once.
  useEffect(() => {
    for (const [key, value] of Object.entries(drafts)) {
      if (!value.submission) continue;
      const receipt = submissionReceipt(snapshot, value.submission);
      if (receipt) acceptSubmission(key, value.submission, receipt);
    }
  }, [snapshot, drafts]);
  async function readEarlier(value = run) {
    if (!value) return;
    const result = await perform({ type: "run.items", runId: value.id });
    if (result?.items)
      setEarlierItems((previous) => ({
        ...previous,
        [value.id]: result.items!,
      }));
    return result?.items;
  }
  async function readFull(item: WorkItem) {
    const result = await perform({
      type: "item.read",
      runId: item.runId,
      itemId: item.id,
    });
    if (result?.item)
      setExpandedOutputs((previous) => ({
        ...previous,
        [`${item.runId}/${item.id}`]: result.item!,
      }));
  }
  async function readWorkbenchSample(
    material: WorkbenchSampleMaterial,
  ): Promise<PreviewDocument> {
    const { resource } = await capabilityCommand({
      type: "workbench.samplePreview",
      material,
    });
    if (!resource) throw Error("无法读取此文件。重新打开可加载最新版本。");
    const document = sampleDocument(material, resource);
    if (material.kind === "file")
      document.localSource = { kind: "workbench-file", path: material.path };
    return document;
  }

  function replyFileSources(at: string): ReplyFileSources {
    return {
      files: fileHistory
        .filter((source) => source.since <= at)
        .map((source) => source.file),
      open: openChatAttachment,
    };
  }

  async function openChatAttachment(
    item: ChatAttachment,
    preserveOpener = false,
  ) {
    const ordinary = typeof item === "string";
    const material: WorkbenchSampleMaterial = ordinary
      ? { kind: "file", path: item, label: attachmentName(item) }
      : item;
    if (!preserveOpener) sampleOpener.current = captureAppFocus();
    const pending = pendingSample(material);
    showResource(pending);
    requestAnimationFrame(() => {
      const tab = surface.current?.querySelector<HTMLElement>(
        '.preview-slot:not([hidden]) [role="tab"][aria-selected="true"]',
      );
      if (tab) restoreAppFocus(sampleOpener.current, { target: tab });
    });
    let documentView: PreviewDocument;
    try {
      if (ordinary) {
        const { resource } = await capabilityCommand({
          type: "attachment.preview",
          path: item,
        });
        if (!resource) throw Error("未能预览此文件。");
        const localSource = { kind: "attachment" as const, path: item };
        const filePath = workbenchAttachment(item)
          ? attachmentName(item)
          : resource.kind !== "web"
            ? resource.path
            : item;
        documentView =
          resource.kind === "folder"
            ? {
                ...pending,
                message: "文件夹",
                filePath,
                localFileKind: "folder",
                localSource,
              }
            : { ...sampleDocument(material, resource), filePath, localSource };
      } else documentView = await readWorkbenchSample(material);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      documentView = { ...pending, message };
      if (
        ordinary &&
        message === attachmentNeedsSelection &&
        api?.chooseAttachments
      ) {
        documentView.selectAttachment = async () => {
          const picked = await api.chooseAttachments!(
            /[\\/]$/.test(item) ? "folder" : "file",
          );
          if (!picked?.length) return;
          if (
            picked.some(
              (entry) =>
                mergeAttachmentPaths([item], [entry.path]).length === 1,
            )
          )
            await openChatAttachment(item, true);
          else resourceNotice("请选择原附件。", "error");
        };
      }
    }
    setPreviewTabs((tabs) => finishSample(tabs, pending, documentView));
  }
  function showResource(
    resource: PreviewDocument,
    owner = run?.projectId ?? project?.id,
    activate = true,
  ) {
    if (!owner && !resource.sampleFile) return;
    setPreviewTabs((previous) => {
      const index = previous.findIndex((tab) => tab.path === resource.path);
      if (!activate && index < 0) return previous;
      const ownerProject = snapshot.projects.find(
        (value) => value.id === owner,
      );
      const tab = {
        ...resource,
        projectId: owner,
        projectRoots: ownerProject?.directories?.length
          ? ownerProject.directories
          : ownerProject?.path
            ? [ownerProject.path]
            : [],
      };
      return index < 0
        ? [...previous, tab]
        : previous.map((value, i) => (i === index ? tab : value));
    });
    if (activate) {
      setActivePreviewPath(resource.path);
      setPreviewOpen(true);
    }
  }
  useEffect(
    () =>
      onRequest?.((request) => {
        if (request.type === "appearance") {
          setTheme(request.theme);
        } else if (request.type === "preview") {
          setView("projects");
          showResource(
            request.document,
            project?.id ?? snapshot.projects[0]?.id ?? "selfme-documents",
          );
        } else if (request.type === "outline") {
          openOutline(request.projectId);
        } else {
          setOutlineProjectId(null);
          if (isWorkspaceView(request.view)) {
            setView(request.view);
            if (request.section)
              setSettingsDestination(
                request.section === "roles"
                  ? "assistant-tool"
                  : request.section,
              );
          } else {
            setView("capabilities");
            setExtensionSection(request.view);
            setCapabilityFilter(0);
          }
        }
      }),
    [onRequest, project?.id, snapshot.sequence],
  );
  function showOpenedResource(
    resource: ResourceView,
    owner: string | undefined,
    stablePath?: string,
    activate = true,
    source?: ResourceFileSource,
  ) {
    if (!source && resource.kind === "web" && resource.filePath && owner) {
      source = resource.service
        ? {
            kind: "artifact",
            runId: resource.service.runId,
            artifactId: resource.service.artifactId,
          }
        : { kind: "link", projectId: owner, href: resource.filePath };
    }
    if (resource.kind === "web")
      showResource(
        {
          ...resource,
          localSource: resource.filePath ? source : undefined,
          path:
            (resource.filePath
              ? `selfme-html:${resource.filePath}`
              : stablePath) ??
            (resource.service
              ? `selfme-artifact:${resource.service.runId}/${resource.service.artifactId}`
              : `selfme-web:${resource.url}`),
        },
        owner,
        activate,
      );
    else if (
      resource.kind === "text" ||
      resource.kind === "markdown" ||
      resource.kind === "asset" ||
      resource.kind === "archive"
    )
      showResource({ ...resource, localSource: source }, owner, activate);
    else if (resource.kind === "file")
      showResource(
        {
          kind: "notice",
          title: resource.title,
          path: resource.path,
          message: "此文件类型暂不支持预览。",
          localSource: source,
        },
        owner,
        activate,
      );
  }
  async function resourceFileAction(input: ResourceFileAction) {
    if (!api?.resourceFileAction || bridgeBroken)
      throw new Error("文件操作暂时不可用。");
    const reply = await api.resourceFileAction(input);
    if (!reply.ok && !reply.cancelled) throw new Error(reply.error);
    if (reply.ok && input.action === "save") setToast({ text: "已保存副本" });
  }
  async function openResourceInBrowser(url: string) {
    const reply = await api?.openExternal(url);
    if (reply && !reply.ok) throw new Error(reply.error);
  }
  function renderDeliveries(message?: WorkItem) {
    return runs
      .filter((owner) => {
        const placement = deliveryWorkPlacement(
          owner,
          allItems,
          deliveryEvidence,
        );
        return message
          ? placement?.kind === "message" &&
              owner.id === message.runId &&
              placement.messageId === message.id
          : placement?.kind === "loading" || placement?.kind === "standalone";
      })
      .map((owner) => {
        const incomplete = owner.itemCount > itemsFor(owner).length;
        // While full history is being read, never guess a reply or publish a
        // delivery at the bottom merely because its source is outside a snapshot.
        if (incomplete)
          return message ? null : (
            <div
              key={owner.id}
              className="activity-action-result"
              role={deliveryHistoryError[owner.id] ? "alert" : "status"}
            >
              {deliveryHistoryError[owner.id] || tr("正在读取完整工作记录…")}
              {deliveryHistoryError[owner.id] && (
                <button
                  type="button"
                  className="collaboration-link activity-link"
                  onClick={() => void loadDeliveryHistory(owner)}
                >
                  {tr("重新读取")}
                </button>
              )}
            </div>
          );
        const ownerCurrent =
          !!currentConversation &&
          owner.projectId ===
            (currentConversation.scopeId ?? currentConversation.projectId) &&
          (owner.executionEpoch ?? 0) ===
            (currentConversation.executionEpoch ?? 0);
        const verifiedStudy =
          ownerCurrent &&
          snapshot.workbenchAssignments?.some(
            (assignment) =>
              assignment.conversationId === currentConversation?.id &&
              Object.values(assignment.records).some(
                (record) =>
                  record.runId === owner.id &&
                  record.state === "done" &&
                  !!record.study,
              ),
          );
        return (
          <ArtifactDelivery
            onQuote={
              composerInputDisabled ? undefined : insertComposerReference
            }
            quoteProjectId={project?.id}
            key={owner.id}
            conversationId={currentConversation?.id ?? ""}
            workId={owner.id}
            artifacts={artifacts.filter(
              (artifact) => artifact.runId === owner.id,
            )}
            changes={deliveryChanges(owner.id, deliveryEvidence)}
            verification={
              owner.experience
                ? undefined
                : (owner.deliveryVerification ?? {
                    passed: verifiedStudy ? 1 : 0,
                    failed: 0,
                  })
            }
            busy={busy || bridgeBroken}
            readOnly={readOnly || !ownerCurrent}
            onOpen={(artifact) =>
              activeDraftKey.current === draftKey
                ? openArtifact(artifact.id, artifact.runId)
                : Promise.resolve()
            }
            onFileAction={
              api?.resourceFileAction ? resourceFileAction : undefined
            }
            onBrowserOpen={openResourceInBrowser}
            onNotice={resourceNotice}
            onOutline={
              snapshot.projects.some(
                (value) =>
                  value.id === owner.projectId &&
                  !value.internal &&
                  !value.removedAt,
              ) && availableOutlineProjects?.has(owner.projectId) !== false
                ? () => openOutline(owner.projectId)
                : undefined
            }
            onServiceState={setService}
            onPreviewFile={previewFile}
            onPreviewDiff={previewDiff}
            onExperience={startExperience}
            experienceDisabled={active || run?.status === "awaiting_input"}
            serviceOwners={serviceOwners}
            experienceTargetIdentity={owner.experience?.artifactIdentity}
          />
        );
      });
  }
  async function startExperience(
    artifact: DeliveryArtifact,
    mode: ExperienceMode,
  ) {
    if (readOnly || active || run?.status === "awaiting_input")
      throw new Error("请先完成或暂停当前工作。");
    const commandId = crypto.randomUUID();
    const sentDraftKey = draftKey;
    const result = await perform({
      type: "experience.start",
      runId: artifact.runId,
      artifactId: artifact.id,
      mode,
      commandId,
    });
    if (!result) throw new Error("体验未能发起，请重试。");
    if (activeDraftKey.current === sentDraftKey && result.runId)
      viewport.sent(
        sourceAnchor({ runId: result.runId, type: "input", id: commandId }),
        draftKey,
      );
  }
  function evolutionProgress(p: Project) {
    const e = p.evolution;
    if (!e) return;
    const owner = snapshot.runs.find((r) => r.id === e.runId);
    if (owner?.experience?.messageId)
      void openSource({
        runId: owner.id,
        type: "item",
        id: owner.experience.messageId,
      });
    else {
      selectConversation(e.conversationId);
      if (owner?.evolution?.kind === "cycle")
        viewport.sent(
          `evolution-round-${owner.id}`,
          `conversation:${e.conversationId}`,
        );
    }
  }
  async function evolutionControl(
    p: Project,
    action: "check" | "resume" | "extend",
  ) {
    if (!p.evolution) return;
    const result = await perform({
      type: "evolution.control",
      projectId: p.id,
      expectedRevision: p.evolution.revision,
      action,
      commandId: crypto.randomUUID(),
    });
    const current = result?.snapshot.projects.find((v) => v.id === p.id);
    if (current?.evolution?.status === "review") evolutionProgress(current);
  }
  function renderExperience(binding: ExperienceBinding, messageText?: string) {
    const owner = runs.find((value) => value.id === binding.runId)!;
    const targetRun = snapshot.runs.find(
        (r) => r.id === owner.experience!.targetRunId,
      ),
      target = targetRun?.artifacts?.find(
        (a) => a.id === owner.experience!.artifactId,
      );
    const targetArtifact =
      target && targetRun ? { ...target, runId: targetRun.id } : undefined;
    const ownerCurrent =
      !!currentConversation &&
      owner.projectId ===
        (currentConversation.scopeId ?? currentConversation.projectId) &&
      (owner.executionEpoch ?? 0) === (currentConversation.executionEpoch ?? 0);
    const previewAction = targetArtifact
      ? experiencePreviewAction(
          targetArtifact,
          binding,
          readOnly || !ownerCurrent,
        )
      : undefined;
    return (
      <ExperienceView
        key={binding.key}
        binding={binding}
        owner={owner}
        items={itemsFor(owner)}
        project={snapshot.projects.find(
          (project) => project.id === owner.projectId,
        )}
        outline={outlines[owner.projectId]}
        onFeature={(id, trigger) =>
          openOutlineFromConversation(owner.projectId, id, trigger)
        }
        onDiscussFinding={(id) => discussFinding(owner.projectId, id)}
        onProposal={(id, action) =>
          experienceCommand(binding, {
            type: "experience.choose",
            runId: owner.id,
            expectedRevision: binding.state.revision,
            choice: action,
            findingIds: [id],
            commandId: crypto.randomUUID(),
          })
        }
        messageText={messageText}
        openLabel={previewAction?.label}
        openDisabled={previewAction?.disabled}
        openReason={previewAction?.reason}
        busy={
          busy ||
          bridgeBroken ||
          snapshot.tasksSuspendedByLock ||
          (!!active && owner.id !== run?.id) ||
          (!!owner.computerPause && !!computerUse?.screenLocked)
        }
        readOnly={readOnly || !ownerCurrent}
        running={
          binding.current &&
          owner.experience?.status === "running" &&
          ACTIVE_STATUSES.includes(owner.status)
        }
        onChoose={(choice, findingIds) =>
          experienceCommand(binding, {
            type: "experience.choose",
            runId: owner.id,
            expectedRevision: binding.state.revision,
            choice,
            findingIds,
            commandId: crypto.randomUUID(),
          })
        }
        onContinue={() =>
          experienceCommand(binding, {
            type:
              binding.state.status === "failed"
                ? "experience.retry"
                : "experience.resume",
            runId: owner.id,
            expectedRevision: binding.state.revision,
            commandId: crypto.randomUUID(),
          })
        }
        onStop={() =>
          experienceCommand(binding, {
            type: "run.pause",
            runId: owner.id,
            commandId: crypto.randomUUID(),
          })
        }
        onSource={(source: ExperienceEvidence) =>
          void openSource({
            runId: source.runId,
            type: "item",
            id: source.itemId,
          })
        }
        onRequest={(source) =>
          void openSource({
            runId: source.runId,
            type: "input",
            id: source.inputId,
          })
        }
        onOpen={
          targetArtifact
            ? async () => {
                if (previewAction?.disabled)
                  throw new Error(previewAction.reason);
                const origin = activeDraftKey.current;
                if (
                  previewAction?.requiresStart &&
                  targetArtifact.previewService
                )
                  await setService(targetArtifact.previewService, "running");
                if (activeDraftKey.current !== origin) return;
                await openArtifact(targetArtifact.id, targetArtifact.runId);
              }
            : undefined
        }
        onExperience={
          targetArtifact
            ? (mode) => startExperience(targetArtifact, mode)
            : undefined
        }
      />
    );
  }
  async function experienceCommand(
    binding: ExperienceBinding,
    command: RendererCommand,
  ) {
    if (!binding.current || readOnly) throw new Error("这项记录当前只读。");
    const result = await perform(command);
    if (!result) throw new Error("操作未能完成，请重试。");
  }
  async function recoverMissingSession(
    owner: RunView,
  ): Promise<RunView | null> {
    if (!owner.nativeSessionIssue) return owner;
    if (
      !(await confirm({
        title: "重新接续这段工作？",
        description:
          "将创建新的 CLI 会话，依据 SelfMe 保存的公开对话与项目背景继续，并先核对已有结果。旧 CLI 的内部上下文和会话内许可无法恢复，文件与历史记录会保留。",
        confirm: "重新接续",
      }))
    )
      return null;
    const result = await perform({
      type: "run.session.recover",
      runId: owner.id,
      threadId: owner.nativeSessionIssue.threadId,
      commandId: crypto.randomUUID(),
    });
    return result?.snapshot.runs.find((r) => r.id === owner.id) ?? null;
  }
  async function resumeWork(owner: RunView) {
    const current = await recoverMissingSession(owner);
    if (!current) return;
    owner = current;
    await perform(
      owner.experience
        ? {
            type:
              owner.experience.status === "failed"
                ? "experience.retry"
                : "experience.resume",
            runId: owner.id,
            expectedRevision: owner.experience.revision,
            commandId: crypto.randomUUID(),
          }
        : {
            type: "run.resume",
            runId: owner.id,
            commandId: crypto.randomUUID(),
          },
    );
  }
  async function endWork(owner: RunView) {
    const key = activeDraftKey.current;
    const result = await perform({
      type: "run.end",
      runId: owner.id,
      commandId: crypto.randomUUID(),
    });
    if (result && activeDraftKey.current === key)
      composer.current?.focus({ preventScroll: true });
  }
  async function setService(
    service: PreviewService,
    state: "running" | "stopped",
  ) {
    const result = await perform({
      type: "artifact.service",
      runId: service.runId,
      artifactId: service.artifactId,
      action: state === "running" ? "start" : "stop",
    });
    if (!result) throw new Error("预览服务状态未能更新，请重试。");
    if (
      state === "running" &&
      (result.resource?.kind !== "web" ||
        result.resource.service?.state !== "running")
    )
      throw new Error("预览服务尚未就绪，请重试。");
    if (result.resource)
      showOpenedResource(
        result.resource,
        result.snapshot.runs.find((value) => value.id === service.runId)
          ?.projectId,
        `selfme-artifact:${service.runId}/${service.artifactId}`,
        false,
      );
  }
  function previewService(service: ActivityService, item: WorkItem) {
    if (service.managed) {
      void openArtifact(service.artifactId, service.runId).catch(
        (cause: unknown) => {
          setError(
            cause instanceof Error ? cause.message : "成果未能打开，请重试。",
          );
        },
      );
      return;
    }
    const owner = allExecutionRuns.find(
      (value) => value.id === item.runId,
    )?.projectId;
    showOpenedResource(
      {
        kind: "web",
        title: service.title,
        url: service.url,
        local: true,
      },
      owner,
      `selfme-web:${service.url}`,
    );
  }
  function previewFile(file: ActivityFile, item: WorkItem) {
    const owner = allExecutionRuns.find((value) => value.id === item.runId);
    if (!owner || typeof file.content !== "string") return;
    showResource(
      {
        kind: "text",
        title: file.path.split(/[\\/]/).pop() ?? file.path,
        path: `selfme-file:${item.runId}/${item.id}/${file.path}`,
        filePath: file.path,
        content: file.content,
        truncated: false,
        baseUrl: "",
        operation: file.operation,
        ...(file.operation !== "delete" && {
          currentFile: {
            kind: "link",
            projectId: owner.projectId,
            href: file.path,
          },
        }),
      },
      owner.projectId,
    );
  }
  function promptSource(owner: RunView, approvalsOnly = false): ApprovalSource {
    const prompts =
      currentExecution && owner.id === run?.id
        ? owner.prompts.filter(
            (p) =>
              !questions.some(
                (q) => q.runId === owner.id && q.promptId === p.id,
              ),
          )
        : [];
    return {
      runId: owner.id,
      prompts: approvalsOnly ? prompts.filter(isApprovalRequest) : prompts,
      busy: busy || bridgeBroken || readOnly,
      attribution: `${authorName(owner)} · ${agentToolName(actualTool(owner))}`,
      onAnswer: async (prompt, value) => {
        const result = await perform({
          type: "prompt.answer",
          runId: owner.id,
          promptId: prompt.id,
          commandId: crypto.randomUUID(),
          ...value,
        });
        if (!result) throw Error("许可答复未发送，请重试。");
      },
    };
  }
  function renderOwnerRequests(owner: RunView) {
    const source = promptSource(owner);
    return (
      <>
        {!owner.collaboration && (
          <ApprovalQueue
            sources={[
              { ...source, prompts: source.prompts.filter(isApprovalRequest) },
            ]}
          />
        )}
        <ApprovalRequests
          {...source}
          prompts={source.prompts.filter((p) => !isApprovalRequest(p))}
        />
      </>
    );
  }
  function renderCollaboration(message?: WorkItem) {
    return runs
      .filter((owner) => owner.collaboration)
      .filter((owner) => {
        const anchor = itemsFor(owner)
          .filter((item) => item.type === "agentMessage" && item.text.trim())
          .at(-1);
        return message
          ? anchor?.id === message.id && owner.id === message.runId
          : !anchor;
      })
      .map((owner) => (
        <AgentCollaboration
          key={owner.id}
          owner={owner}
          coordinatorApproval={promptSource(owner, true)}
          toolSettings={snapshot.toolSettings}
          experts={roles.experts}
          executions={snapshot.agentRuns ?? []}
          sourceTarget={sourceTarget}
          onSource={(source) => void openSource(source)}
          busy={busy || bridgeBroken}
          readOnly={readOnly || !currentExecution || owner.id !== run?.id}
          onCommand={async (command) => {
            const result = await perform(command);
            if (!result) throw Error("操作未能完成，请重试。");
          }}
          renderExecution={(child, task) => {
            const items = itemsFor(child);
            const messages = delegatedReplyItems(
              items,
              task.replyItemId,
              child.status === "completed"
                ? (child.turnId ?? undefined)
                : undefined,
              sourceTarget?.type === "item" && sourceTarget.runId === child.id
                ? sourceTarget.id
                : undefined,
            );
            return (
              <>
                {child.inputs.map((input) => (
                  <div
                    key={input.id}
                    className={
                      "agent-task-context agent-task-instruction" +
                      (sourceTarget?.runId === child.id &&
                      sourceTarget.type === "input" &&
                      sourceTarget.id === input.id
                        ? " source-message-hit"
                        : "")
                    }
                    id={sourceAnchor({
                      runId: child.id,
                      type: "input",
                      id: input.id,
                    })}
                    tabIndex={-1}
                  >
                    <span>
                      {tr(
                        input.kind === "goal"
                          ? "任务内容"
                          : input.kind === "answer"
                            ? "已回复"
                            : "补充要求",
                      )}
                    </span>
                    <p>{input.text}</p>
                  </div>
                ))}
                {messages
                  .filter(
                    (item) =>
                      !expertReplies.some(
                        (reply) =>
                          reply.item?.id === item.id &&
                          reply.item.runId === child.id,
                      ),
                  )
                  .map((item) => (
                    <article
                      className={`assistant-message${sourceTarget?.type === "item" && sourceTarget.runId === item.runId && sourceTarget.id === item.id ? " source-message-hit" : ""}`}
                      key={item.id}
                      data-quote-id={item.id}
                      data-quote-run={item.runId}
                      id={sourceAnchor({
                        runId: item.runId,
                        type: "item",
                        id: item.id,
                      })}
                      tabIndex={-1}
                    >
                      <Markdown
                        text={item.text}
                        fileSources={replyFileSources(item.createdAt)}
                        onOpenLink={(href) => void openLink(href)}
                      />
                      {renderReplyActions(item)}
                    </article>
                  ))}
                {activityGroups(items).map(renderActivity)}
              </>
            );
          }}
        />
      ));
  }
  function renderActivity(group: ActivityGroup) {
    const owner = allExecutionRuns.find((value) => value.id === group.runId);
    return (
      <ConversationActivity
        key={group.id}
        conversationId={currentConversation?.id ?? ""}
        groupId={group.id}
        native={group.native}
        origin={
          owner?.retiredTool ??
          (owner?.toolId ? agentToolName(owner.toolId) : undefined)
        }
        items={group.items}
        fullOutputs={expandedOutputs}
        status={activityTurnStatus(owner, group.turnId)}
        onRead={readFull}
        onPreviewDiff={previewDiff}
        onPreviewFile={previewFile}
        onPreviewWeb={previewService}
        onServiceState={setService}
        servicesByItem={servicesByItem}
        readOnly={readOnly}
        sourceTarget={sourceTarget}
        awaitingApproval={owner?.prompts.some((prompt) =>
          ["command", "file", "permissions"].includes(prompt.kind),
        )}
      />
    );
  }
  function previewDiff(file: ActivityFile, item: WorkItem) {
    const owner = allExecutionRuns.find((value) => value.id === item.runId);
    if (!owner || typeof file.diff !== "string") return;
    showResource(
      {
        kind: "diff",
        title: file.path.split(/[\\/]/).pop() ?? file.path,
        path: `selfme-diff:${item.runId}/${item.id}/${file.path}`,
        content: file.diff,
        truncated: false,
        baseUrl: "",
        filePath: file.path,
        ...(file.operation !== "delete" && {
          currentFile: {
            kind: "link",
            projectId: owner.projectId,
            href: file.path,
          },
        }),
      },
      owner.projectId,
    );
  }
  async function answerQuestion(
    binding: QuestionBinding,
    text: string,
    references?: ComposerReference[],
  ): Promise<boolean> {
    if (!eligibleQuestion(binding) || busy || bridgeBroken || !text.trim())
      return false;
    const prior = submissions.current.get(binding.key);
    const signature = JSON.stringify([text, references ?? []]);
    const commandId =
      prior?.text === signature ? prior.id : crypto.randomUUID();
    submissions.current.set(binding.key, { text: signature, id: commandId });
    const referenceFields = references?.length ? { references } : {};
    const result = await perform(
      binding.kind === "record"
        ? {
            type: "user-question.answer",
            runId: binding.runId,
            questionId: binding.question.id,
            text,
            ...referenceFields,
            commandId,
          }
        : binding.kind === "prompt"
          ? {
              type: "prompt.answer",
              runId: binding.runId,
              promptId: binding.promptId!,
              answers: { [binding.nativeQuestionId!]: [text] },
              ...referenceFields,
              commandId,
            }
          : {
              type: "run.answer",
              runId: binding.runId,
              questionId: binding.question.id,
              revision: binding.revision!,
              text,
              ...referenceFields,
              commandId,
            },
    );
    if (result) {
      setExpandedQuestion((previous) =>
        previous === binding.key ? null : previous,
      );
      return true;
    }
    return false;
  }
  function questionHistory(binding: QuestionBinding) {
    return (
      <UserQuestionHistory
        key={binding.key}
        question={binding.question}
        onAnswer={
          !eligibleQuestion(binding)
            ? undefined
            : () => setExpandedQuestion(binding.key)
        }
      />
    );
  }
  function openProject(id: string) {
    const value = snapshot.projects.find((p) => p.id === id);
    if (!value) return;
    if (value.archivedAt) {
      setArchiveProjectId(id);
      setArchiveOpen(true);
      return;
    }
    const children = snapshot.conversations.filter(
      (c) => c.projectId === id && !c.archivedAt,
    );
    const child =
      children.find((c) => c.id === currentConversation?.id) ?? children[0];
    if (child) selectConversation(child.id);
    else createConversation(id);
  }
  function restorePreviewFocus() {
    const sample = previewTabs.some(
      (tab) => tab.path === activePreviewPath && tab.sampleFile,
    );
    const target =
      sample && sampleOpener.current?.target?.isConnected
        ? sampleOpener.current
        : previewToggle.current;
    requestAnimationFrame(() => restoreAppFocus(target));
  }
  function collapsePreview() {
    outlineSourceRequests.current.cancel();
    setPreviewOpen(false);
    setPreviewMaximized(false);
    restorePreviewFocus();
  }
  function closePreview(path: string) {
    outlineSourceRequests.current.cancel();
    const index = previewTabs.findIndex((tab) => tab.path === path);
    const remaining = previewTabs.filter((tab) => tab.path !== path);
    setPreviewTabs(remaining);
    if (activePreviewPath === path)
      setActivePreviewPath(
        remaining[Math.min(index, remaining.length - 1)]?.path ?? null,
      );
    if (!remaining.length) {
      setPreviewOpen(false);
      setPreviewMaximized(false);
      restorePreviewFocus();
    }
  }
  async function openLink(
    href: string,
    basePath?: string,
    owner = run?.projectId ?? project?.id,
    reportError = true,
  ) {
    if (!owner || !api || bridgeBroken) return;
    const origin = activeDraftKey.current;
    try {
      const result = await capabilityCommand({
        type: "resource.open",
        projectId: owner,
        href,
        basePath,
      });
      if (result.resource && activeDraftKey.current === origin)
        showOpenedResource(result.resource, owner, undefined, true, {
          kind: "link",
          projectId: owner,
          href,
          basePath,
        });
    } catch (cause) {
      if (!reportError) throw cause;
      setError(
        cause instanceof Error ? cause.message : "成果未能打开，请重试。",
      );
    }
  }
  async function openArtifact(artifactId: string, runId = run?.id) {
    if (!runId) return;
    const origin = activeDraftKey.current;
    const result = await capabilityCommand({
      type: "artifact.open",
      runId,
      artifactId,
    });
    if (activeDraftKey.current !== origin) return;
    if (result?.resource)
      showOpenedResource(
        result.resource,
        result.snapshot.runs.find((value) => value.id === runId)?.projectId,
        result.resource.kind === "web"
          ? `selfme-artifact:${runId}/${artifactId}`
          : undefined,
        true,
        { kind: "artifact", runId, artifactId },
      );
  }
  function selectConversation(
    id: string,
    conversations = snapshot.conversations,
  ) {
    const selected = conversations.find(
      (value) => value.id === id && !value.deletedAt,
    );
    if (!selected) return;
    setOutlineOrigin(null);
    setOutlineProjectId(null);
    setProjectId(selected.projectId ?? "");
    if (selected.projectId)
      setExpandedProjects((previous) => ({
        ...previous,
        [selected.projectId!]: true,
      }));
    setSelectedConversationId(id);
    setNewConversation(false);
    sourceRequests.current.cancel();
    setSourceTarget(null);
    setView("projects");
  }
  function createConversation(
    id: string | null | undefined = outlineProjectId ?? project?.id,
    workbench?: WorkbenchBinding,
    initialText?: string,
  ) {
    setOutlineOrigin(null);
    setOutlineProjectId(null);
    if (
      id &&
      !snapshot.projects.some(
        (p) => p.id === id && !p.archivedAt && !p.removedAt,
      )
    )
      id = null;
    const nextDraft = initialText
      ? startSeededDraft(drafts, id ?? null, initialText)
      : findOrCreateDraft(
          drafts,
          id ?? null,
          currentDraftKey,
          undefined,
          workbench,
        );
    if (initialText)
      pendingCaret.current = {
        key: nextDraft.draftKey,
        text: initialText,
        caret: initialText.length,
      };
    setDrafts(nextDraft.drafts);
    setCurrentDraftKey(nextDraft.draftKey);
    setProjectId(id ?? "");
    if (id) setExpandedProjects((previous) => ({ ...previous, [id]: true }));
    setSelectedConversationId(null);
    setNewConversation(true);
    sourceRequests.current.cancel();
    setSourceTarget(null);
    setView("projects");
    requestAnimationFrame(() => composer.current?.focus());
  }
  function beginCreation(kind: CreationKind) {
    createConversation(undefined, undefined, tr(creationLabels[kind].initial));
  }
  function discussionSource(note: DiscussionNote): Conversation | undefined {
    if (!note.source.text) return undefined;
    return snapshot.conversations.find(
      (value) =>
        value.id === note.source.conversationId &&
        !value.deletedAt &&
        (note.scope.kind === "project"
          ? value.projectId === note.scope.id
          : value.id === note.scope.id),
    );
  }
  function continueDiscussion(note: DiscussionNote) {
    const source = discussionSource(note);
    const owner =
      note.scope.kind === "project"
        ? snapshot.projects.find(
            (value) => value.id === note.scope.id && !value.removedAt,
          )
        : undefined;
    const usingProjectDraft =
      owner &&
      !currentConversation &&
      newConversation &&
      project?.id === owner.id;
    const target = [
      currentConversation,
      usingProjectDraft ? undefined : source,
    ].find(
      (value) =>
        value &&
        !value.archivedAt &&
        !value.deletedAt &&
        (owner ? value.projectId === owner.id : value.id === note.scope.id),
    );
    if (owner?.archivedAt || (!owner && !target))
      return "恢复项目或对话后，可以继续讨论。";
    const selected = target
      ? null
      : findOrCreateDraft(drafts, owner!.id, currentDraftKey);
    const key = target ? `conversation:${target.id}` : selected!.draftKey;
    const current = (selected?.drafts ?? drafts)[key];
    if (current?.pendingId || current?.submission)
      return "消息正在发送，请稍后继续讨论。";
    const prompt = tr("继续讨论「{0}」。", note.title);
    const quoted = source
      ? `${prompt}\n\n${tr("当时的原话")}\n${note.source.text}`
      : prompt;
    const previousText = current?.text ?? "";
    const append = (text: string) =>
      previousText.includes(text)
        ? previousText
        : [previousText, text].filter(Boolean).join("\n\n");
    const text =
      append(quoted).length <= 24000 ? append(quoted) : append(prompt);
    if (text.length > 24000) return "当前草稿已满，请先保存或精简草稿。";
    setDrafts({
      ...(selected?.drafts ?? drafts),
      [key]: { ...current, text, discussionFocus: { noteId: note.id } },
    });
    if (target) selectConversation(target.id);
    else {
      setOutlineOrigin(null);
      setOutlineProjectId(null);
      setSelectedConversationId(null);
      setProjectId(owner!.id);
      setExpandedProjects((old) => ({ ...old, [owner!.id]: true }));
      setCurrentDraftKey(key);
      setNewConversation(true);
      setView("projects");
      sourceRequests.current.cancel();
      setSourceTarget(null);
    }
    setDiscussionScope(null);
    requestAnimationFrame(() =>
      composer.current?.focus({ preventScroll: true }),
    );
  }
  async function openSource({
    quote,
    ...source
  }: SourceReference & { quote?: string }) {
    if (!api || bridgeBroken) {
      setError("当前无法读取来源，请恢复连接后重试。");
      return;
    }
    const requestId = sourceRequests.current.begin();
    sourceConversation.current = currentConversation?.id ?? null;
    setError(null);
    try {
      const findOrigin = (value: Snapshot) =>
        value.runs.find((run) => run.id === source.runId) ??
        value.agentRuns?.find((run) => run.id === source.runId);
      let current = snapshot;
      let origin = findOrigin(current);
      const originConversationId = origin?.conversationId;
      if (
        !originConversationId ||
        !current.conversations.some(
          (value) => value.id === originConversationId,
        )
      ) {
        const reply = await api.send({ type: "snapshot" });
        if (!reply.ok) throw Error(reply.error);
        if (!sourceRequests.current.current(requestId)) return;
        current = reply.value.snapshot;
        accept(current);
        origin = findOrigin(current);
      }
      if (
        current.projectContexts.some((value) =>
          value.deletedSourceRunIds?.includes(source.runId),
        )
      )
        return;
      const destination = current.conversations.find(
        (value) => value.id === origin?.conversationId && !value.deletedAt,
      );
      if (!origin || !destination) throw Error("来源对话当前无法读取。");
      const resolved = await resolveSource(
        source,
        origin,
        itemsFor(origin),
        async (runId) => {
          // Read-only source lookup is independent of a pending command. The
          // global perform() lock must not silently skip a pagination read.
          const reply = await api.send({ type: "run.items", runId });
          if (!reply.ok) throw new Error(reply.error);
          if (!reply.value.items) throw new Error("原始记录未能读取，请重试。");
          accept(reply.value.snapshot);
          return reply.value.items;
        },
        async (item) => {
          const reply = await api.send({
            type: "item.read",
            runId: item.runId,
            itemId: item.id,
          });
          if (!reply.ok) throw new Error(reply.error);
          if (!reply.value.item) throw new Error("完整原文未能读取，请重试。");
          accept(reply.value.snapshot);
          return reply.value.item;
        },
      );
      if (!sourceRequests.current.current(requestId)) return;
      selectConversation(destination.id, current.conversations);
      sourceConversation.current = destination.id;
      if (resolved.history)
        setEarlierItems((previous) => ({
          ...previous,
          [origin.id]: resolved.history!,
        }));
      if (resolved.item)
        setExpandedOutputs((previous) => ({
          ...previous,
          [`${origin.id}/${resolved.item!.id}`]: resolved.item!,
        }));
      setSourceTarget({
        ...source,
        conversationId: destination.id,
        requestId: sourceRequests.current.begin(),
        revealOutput: !!quote && !!resolved.item?.text.includes(quote),
      });
    } catch (cause) {
      if (!sourceRequests.current.current(requestId)) return;
      if (cause instanceof Error && cause.message === "来源对话已删除。")
        return;
      setError(
        cause instanceof Error ? cause.message : "来源读取失败，请重试。",
      );
    }
  }
  async function organize(
    command: RendererCommand,
  ): Promise<CommandResult | null> {
    setToast(null);
    const result = await perform(command);
    if (!result?.assignment?.requiresConfirmation) return result;
    if (
      command.type !== "conversation.assign" &&
      command.type !== "organization.drop"
    )
      return null;
    const yes = await confirm({
      title: "移动这段对话？",
      description: result.assignment.description,
      confirm: "确认移动",
    });
    if (!yes) return null;
    return perform({
      ...command,
      confirmed: true,
      expectedProjectId: result.assignment.fromProjectId,
      commandId: crypto.randomUUID(),
    });
  }
  async function moveConversation(value: Conversation, target: string | null) {
    if (value.projectId === target) return;
    const result = await organize({
      type: "conversation.assign",
      conversationId: value.id,
      projectId: target,
      expectedProjectId: value.projectId,
      commandId: crypto.randomUUID(),
    });
    if (!result || result.assignment?.requiresConfirmation) return;
    if (value.id === currentConversation?.id) setProjectId(target ?? "");
    setToast({
      text: target
        ? `对话已加入“${snapshot.projects.find((p) => p.id === target)?.name ?? "项目"}”。`
        : "对话已移出项目。",
      label: "撤销",
      action: () => {
        void moveConversation({ ...value, projectId: target }, value.projectId);
      },
    });
  }
  async function removeProject(value: Project) {
    setToast(null);
    if (
      !(await confirm({
        title: "移除项目？",
        subject: value.name,
        description:
          "移除项目关联，保留其中的对话与本地文件。可在提示关闭前撤销。",
        confirm: "移除项目",
        danger: true,
      }))
    )
      return;
    if (
      await perform({
        type: "project.remove",
        projectId: value.id,
        commandId: crypto.randomUUID(),
      })
    )
      setToast({
        text: "项目已移除。",
        label: "撤销",
        action: () => {
          void perform({
            type: "project.restore",
            projectId: value.id,
            commandId: crypto.randomUUID(),
          });
        },
      });
  }
  async function deleteConversation(value: Conversation) {
    setToast(null);
    const sourceRuns = new Set(
      allExecutionRuns
        .filter((run) => run.conversationId === value.id)
        .map((run) => run.id),
    );
    const retainsAgreement = snapshot.projectContexts.some((value) =>
      value.records.some(
        (record) =>
          sourceRuns.has(record.source.runId) &&
          isConfirmedProjectAgreement(record),
      ),
    );
    if (
      !(await confirm({
        title: "删除对话？",
        subject: value.title,
        description: retainsAgreement
          ? "移除这段对话记录，保留本地文件和已确认的项目约定。可在提示关闭前撤销。"
          : "移除这段对话记录，保留本地文件。可在提示关闭前撤销。",
        confirm: "删除对话",
        danger: true,
      }))
    )
      return;
    if (
      await perform({
        type: "conversation.delete",
        conversationId: value.id,
        commandId: crypto.randomUUID(),
      })
    )
      setToast({
        text: "对话已删除。",
        label: "撤销",
        action: () => {
          void perform({
            type: "conversation.restore",
            conversationId: value.id,
            commandId: crypto.randomUUID(),
          });
        },
      });
  }
  async function reorder(drop: SidebarDrop) {
    const scope = drop.scope.startsWith("conversations:")
      ? "conversations"
      : (drop.scope as "pinned" | "projects" | "conversations");
    const moved = snapshot.conversations.find((c) => c.id === drop.id);
    await organize({
      type: "organization.drop",
      kind: drop.kind,
      id: drop.id,
      scope,
      projectId: drop.projectId,
      before: drop.before ?? null,
      expectedProjectId: moved?.projectId,
      commandId: crypto.randomUUID(),
    });
  }
  function selectDraftProject(id: string | null) {
    setDrafts((previous) => assignDraftProject(previous, currentDraftKey, id));
    setProjectId(id ?? "");
  }
  const resizeDrag = useRef<{
    pointer: number;
    x: number;
    width: number;
  } | null>(null);
  function previewLimits() {
    const frame =
      surface.current?.querySelector(".workspace")?.getBoundingClientRect()
        .width ?? innerWidth - 58 - (sidebar ? 272 : 0);
    const max = Math.max(0, frame - (innerWidth >= 1000 ? 300 : 12));
    return { min: Math.min(360, max), max };
  }
  function clampPreview(width: number) {
    const limits = previewLimits();
    return Math.max(limits.min, Math.min(width, limits.max));
  }
  function renderDecision(decision: ProjectContextDecision) {
    return (
      <ContextDecision
        key={`${decision.id}/${decision.basisProjectRevision}`}
        decision={decision}
        revision={context?.revision ?? decision.basisProjectRevision}
        busy={busy || bridgeBroken || readOnly}
        onResolve={(optionId) =>
          void perform({
            type: "context.resolve",
            runId: decision.runId,
            decisionId: decision.id,
            expectedRevision: decision.basisProjectRevision,
            optionId,
            commandId: crypto.randomUUID(),
          })
        }
        onDefer={() =>
          void perform({
            type: "context.defer",
            runId: decision.runId,
            decisionId: decision.id,
            expectedRevision: decision.basisProjectRevision,
            commandId: crypto.randomUUID(),
          })
        }
        onDiscuss={() => {
          if (!readOnly) composer.current?.focus();
        }}
      />
    );
  }
  function authorName(owner?: RunView) {
    return owner?.role?.id && owner.role.id !== ASSISTANT_ROLE_ID
      ? displayExpert(owner.role)
      : ASSISTANT_NAME;
  }
  function actualTool(owner: RunView) {
    return (
      owner.configuration?.tool ??
      owner.toolId ??
      nativeThreadTool(owner.threadId)
    );
  }
  function renderAuthor(owner?: RunView) {
    const name = authorName(owner);
    const source =
      owner?.role?.member &&
      displayExpert(expertDefinitionIdentity(owner.role));
    return (
      <div
        className="message-author"
        data-role-author={owner?.role?.id ?? ASSISTANT_ROLE_ID}
      >
        <RoleAvatar id={owner?.role?.id ?? ASSISTANT_ROLE_ID} name={name} />
        <strong title={source || undefined}>{name}</strong>
        {owner &&
          !owner.localDiscussion &&
          (owner.retiredTool ?? (
            <RoleTool
              id={actualTool(owner)}
              configuration={owner.configuration}
              toolSettings={snapshot.toolSettings}
            />
          ))}
        {owner &&
          directExpertId(owner) &&
          (owner.permissionSnapshot?.policy.readOnly ||
            owner.permissionSnapshot?.policy.sandbox.type === "readOnly") && (
            <span className="message-author-access">{tr("只读")}</span>
          )}
      </div>
    );
  }
  function isPreviousReply(
    previous: (typeof timeline)[number] | undefined,
    item: WorkItem,
  ) {
    return (
      previous?.kind === "agent" &&
      previous.item.runId === item.runId &&
      previous.item.turnId === item.turnId
    );
  }
  function replyMentionRoles(owner?: RunView, participantsOnly = false) {
    const taskMembers = owner ? Object.keys(owner.expertTools ?? {}) : members;
    const taskRoster = owner
      ? { expertIds: taskMembers, expertMembers: owner.expertMembers }
      : roster;
    const known = new Map<string, MentionRole>(
      [
        roles.assistant,
        ...conversationExpertChoices(taskRoster, roles.experts),
      ].map((role) => [role.id, role]),
    );
    const participantIds = new Set(taskMembers);
    for (const role of [
      owner?.role,
      ...(owner?.expertTeam?.roles ?? []),
      ...(owner?.collaboration?.agents ?? []).map((task) => task.role),
    ]) {
      if (!role) continue;
      known.set(role.id, historicalRoleIdentity(role, known.get(role.id)));
      participantIds.add(role.id);
    }
    return [...known.values()].filter(
      (role) =>
        !participantsOnly ||
        (participantIds.has(role.id) && role.id !== ASSISTANT_ROLE_ID),
    );
  }
  function messageNotice(text: string) {
    if (activeDraftKey.current === draftKey) setToast({ text });
  }
  function quoteIntoDraft(source: ComposerReferenceSource) {
    if (activeDraftKey.current !== draftKey || composerInputDisabled) return;
    if (latestDrafts.current[draftKey] !== drafts[draftKey]) {
      messageNotice("草稿已变化，请重新引用。");
      return;
    }
    // An inactive composer may still have a selection. Never overwrite it.
    const { end } = insertionRange();
    const position =
      [...draftReferences, ...draftMentions].find(
        (m) => m.start < end && end < m.end,
      )?.end ?? end;
    insertComposerReference(source, { start: position, end: position });
  }
  function quoteMessage(origin: { runId: string; id: string }, text: string) {
    if (!currentConversation) return;
    const source = messageReference(
      {
        id: origin.id,
        runId: origin.runId,
        conversationId: currentConversation.id,
        projectId: project?.id,
      },
      text,
    );
    if (text.trim().length > source.excerpt!.length)
      messageNotice("已引用消息开头。可选中原文引用指定段落。");
    quoteIntoDraft(source);
  }
  function inputActions(input: UserInput): MessageActionProps {
    const editable = !composerInputDisabled && input.delivery === "delivered";
    return {
      read: () => inputBody(input),
      notice: messageNotice,
      onQuote: editable ? (text) => quoteMessage(input, text) : undefined,
      onReuse: editable
        ? () => {
            if (
              input.sampleMaterials?.some(
                (m) => !acceptsWorkbenchMaterial(sampleSource, m),
              )
            )
              throw Error("工作台的样例材料已变化，请重新选择。");
            const updated = appendMessageDraft(
              {
                ...drafts[draftKey],
                text: draft,
                roleMentions: draftMentions,
                expertRoleId: undefined,
              },
              input,
              mentionRoles.map((role) => role.id),
            );
            setDrafts((previous) => ({ ...previous, [draftKey]: updated }));
            setRecipientMenu(null);
            focusComposer(updated.text.length, updated.text);
            if (draft.trim()) messageNotice("已追加到草稿，原有内容已保留。");
          }
        : undefined,
    };
  }
  function renderReplyActions(item: WorkItem) {
    if (!item.text.trim() || item.status !== "completed") return null;
    return (
      <MessageActions
        notice={messageNotice}
        onQuote={
          composerInputDisabled ? undefined : (text) => quoteMessage(item, text)
        }
        read={async () => {
          const expanded = expandedOutputs[item.runId + "/" + item.id];
          let text = item.text;
          if (item.truncated) {
            const full =
              expanded?.totalLength === item.totalLength
                ? expanded
                : (
                    await capabilityCommand({
                      type: "item.read",
                      runId: item.runId,
                      itemId: item.id,
                    })
                  ).item;
            if (!full || full.truncated)
              throw Error("无法读取完整消息，请重试。");
            text = full.text;
          }
          return replyActionText(text);
        }}
      />
    );
  }
  async function discussSelection(
    source: ComposerReferenceSource,
    text: string,
    type: "input" | "item",
  ) {
    if (
      !currentConversation ||
      source.conversationId !== currentConversation.id ||
      !source.runId ||
      composerInputDisabled
    )
      return;
    const scope = discussionScopeOf(currentConversation);
    const command: DiscussionSelectionCommand = {
      type: "discussion.add-selection",
      commandId: crypto.randomUUID(),
      conversationId: currentConversation.id,
      scope,
      source: { type, id: source.id, runId: source.runId },
      text,
    };
    const exists = snapshot.discussionNotes?.some((note) =>
      sameDiscussionSelection(note, command),
    );
    try {
      if (!exists) await capabilityCommand(command);
      if (activeDraftKey.current === draftKey)
        setToast({
          text: exists ? "这段内容已在讨论清单中。" : "已加入讨论清单",
          label: "查看清单",
          action: () => setDiscussionScope(scope),
        });
    } catch (error) {
      messageNotice(
        error instanceof Error ? error.message : "操作未能完成，请重试。",
      );
    }
  }
  function renderExpertMessage(
    entry: (typeof expertReplies)[number] | (typeof expertUpdates)[number],
  ) {
    const { role, execution } = entry;
    const item =
      entry.item ??
      (entry.kind === "expert-reply" && entry.replyItemId && execution
        ? itemsFor(execution).find(
            (candidate) => candidate.id === entry.replyItemId,
          )
        : undefined);
    const origin =
      item ??
      (entry.kind === "expert-update"
        ? { runId: entry.owner.id, id: entry.id }
        : entry.replyItemId && execution
          ? { runId: execution.id, id: entry.replyItemId }
          : undefined);
    const expanded = item && expandedOutputs[`${item.runId}/${item.id}`];
    const full =
      expanded?.totalLength === item?.totalLength ? expanded?.text : undefined;
    const name = displayExpert(role);
    return (
      <article
        className={`assistant-message expert-public-reply${origin && sourceTarget?.type === "item" && sourceTarget.runId === origin.runId && sourceTarget.id === origin.id ? " source-message-hit" : ""}`}
        key={entry.id}
        id={
          origin &&
          sourceAnchor({ runId: origin.runId, type: "item", id: origin.id })
        }
        tabIndex={-1}
        data-quote-id={origin?.id}
        data-quote-run={origin?.runId}
        data-navigation-run={entry.owner.id}
        data-expert-reply={entry.kind === "expert-reply" ? role.id : undefined}
        data-expert-update={
          entry.kind === "expert-update" ? role.id : undefined
        }
      >
        {execution ? (
          renderAuthor(execution)
        ) : (
          <div className="message-author" data-role-author={role.id}>
            <RoleAvatar id={role.id} name={name} />
            <strong
              title={
                role.member
                  ? displayExpert(expertDefinitionIdentity(role))
                  : undefined
              }
            >
              {name}
            </strong>
            <RoleTool id={role.toolId} />
          </div>
        )}
        <Markdown
          text={full ?? item?.text ?? entry.text}
          mentionRoles={replyMentionRoles(entry.owner)}
          fileSources={replyFileSources(item?.createdAt ?? entry.createdAt)}
          mentionParticipants={replyMentionRoles(entry.owner, true)}
          onOpenLink={(href) => void openLink(href)}
        />
        {item?.truncated && full === undefined && (
          <button
            className="text-button"
            disabled={busy}
            onClick={() => void readFull(item)}
          >
            {tr("读取完整消息")}
          </button>
        )}
        {item ? (
          renderReplyActions(item)
        ) : (
          <MessageActions
            read={() => replyActionText(entry.text)}
            notice={messageNotice}
            onQuote={
              origin && !composerInputDisabled
                ? (text) => quoteMessage(origin, text)
                : undefined
            }
          />
        )}
      </article>
    );
  }

  return (
    <CatalogUsageContext.Provider
      value={{ snapshot, open: openCatalogUse, confirm }}
    >
      <div
        className={
          opening && !newConversation && selectedConversationId
            ? "desktop startup-history"
            : "desktop"
        }
        data-opening={opening || undefined}
        data-sidebar={sidebar}
        data-sidebar-peek={peek.peekView ? "open" : "closed"}
        data-view={view}
        data-extension-section={extensionSection}
        data-panel={view === "projects" && previewOpen}
        data-platform={api?.platform ?? "darwin"}
      >
        <DesignIconSprite />
        <header className="titlebar">
          <div className="traffic-space" />
          <button
            className="icon-button sidebar-toggle"
            aria-label={sidebarToggleOpen ? tr("收起侧栏") : tr("展开侧栏")}
            data-tooltip={sidebarToggleOpen ? tr("收起侧栏") : tr("展开侧栏")}
            aria-expanded={peek.visible}
            aria-controls="secondary-sidebar"
            onClick={peek.toggle}
          >
            <DesignIcon name="panel" />
          </button>
          {view === "projects" && !outlineProjectId && (
            <div className="titlebar-conversation-context">
              <span className="conversation-context-divider" />
              <span
                className="conversation-context-indicator"
                role="img"
                aria-label={project?.name ?? tr("未加入项目")}
                data-tooltip={project?.name ?? tr("未加入项目")}
              >
                <DesignIcon name={project ? "folder" : "message"} />
              </span>
              <span
                className="titlebar-conversation-title"
                title={currentConversation?.title ?? tr("新对话")}
              >
                {currentConversation?.title ?? tr("新对话")}
              </span>
            </div>
          )}
          <div className="titlebar-spacer">
            <Compass />
          </div>
          {view === "projects" && (
            <>
              <button
                className="icon-button preview-toggle"
                ref={previewToggle}
                aria-label={previewOpen ? tr("收起预览") : tr("展开预览")}
                data-tooltip={previewOpen ? tr("收起预览") : tr("展开预览")}
                aria-controls="preview-panel"
                aria-expanded={previewOpen}
                onClick={() => {
                  setPreviewOpen((value) => !value);
                }}
              >
                <DesignIcon name="preview" />
              </button>
            </>
          )}
        </header>
        <SoftwareUpdateNotice
          onUpdatePage={view === "settings" && settingsSection === "updates"}
          onOpen={() => {
            setSettingsDestination("updates");
            setView("settings");
          }}
        />
        <div className="app-body">
          <nav className="activity-rail" aria-label={tr("一级功能")}>
            <div className="rail-navigation">
              <button
                className="icon-button rail-item rail-home"
                aria-label="SelfMe"
                aria-description={homeAttentionLabel}
                data-tooltip={
                  homeAttentionLabel
                    ? `SelfMe · ${homeAttentionLabel}`
                    : "SelfMe"
                }
                data-tooltip-side="right"
                aria-current={view === "projects" ? "page" : undefined}
                {...peek.railProps("projects")}
                onClick={(event) => peek.activateView("projects", event)}
              >
                <DesignIcon name="selfme" className="rail-brand-icon" />
                {homeAttention && (
                  <span
                    className="rail-attention"
                    data-attention={homeAttention}
                    aria-hidden="true"
                  />
                )}
              </button>
              <div
                className="rail-capabilities"
                role="group"
                aria-label={tr("能力")}
              >
                {capabilitySections.map((item) => {
                  const label = tr(capabilityDefinitions[item.id].title);
                  const active =
                    view === "capabilities" && extensionSection === item.id;
                  return (
                    <button
                      key={item.id}
                      className="icon-button rail-item"
                      aria-label={label}
                      data-tooltip={label}
                      data-tooltip-side="right"
                      data-extension-section={item.id}
                      aria-current={active ? "page" : undefined}
                      {...peek.railProps(item.id)}
                      onClick={(event) => peek.activateView(item.id, event)}
                    >
                      <DesignIcon name={active ? item.activeIcon : item.icon} />
                    </button>
                  );
                })}
              </div>
              <button
                className="icon-button rail-item"
                aria-label={tr("专家")}
                data-tooltip={tr("专家")}
                data-tooltip-side="right"
                aria-current={view === "experts" ? "page" : undefined}
                {...peek.railProps("experts")}
                onClick={(event) => peek.activateView("experts", event)}
              >
                <DesignIcon
                  name={view === "experts" ? "experts-solid" : "experts"}
                />
              </button>
              <button
                className="icon-button rail-item"
                aria-label={tr("专业工作台")}
                data-tooltip={tr("专业工作台")}
                data-tooltip-side="right"
                aria-current={view === "workbenches" ? "page" : undefined}
                {...peek.railProps("workbenches")}
                onClick={(event) => peek.activateView("workbenches", event)}
              >
                <DesignIcon
                  name={
                    view === "workbenches" ? "workbench-solid" : "workbench"
                  }
                />
              </button>
            </div>
            {api.awaken && (
              <Awaken
                onSettings={() => {
                  setSettingsDestination("awaken");
                  setView("settings");
                }}
                host={api.awaken}
                onChange={setLive}
                device={voice.device}
                recording={!!voice.active}
                computer={computerUse}
                draftKey={draftKey}
                command={capabilityCommand}
                insert={(value) => {
                  if (composerInputDisabled || submitting.current) return false;
                  const record = latestDrafts.current[draftKey] ?? {
                    text: storedDraft,
                  };
                  const joined = record.text
                    ? record.text + "\n\n" + value
                    : value;
                  if (joined.length > composerTextLimit) return false;
                  setDrafts((previous) => ({
                    ...previous,
                    [draftKey]: { ...record, text: joined },
                  }));
                  setOutlineProjectId(null);
                  setView("projects");
                  return true;
                }}
              />
            )}
            <MemoryDream view={snapshot.memoryDream} />
            <button
              className="icon-button rail-item rail-settings"
              aria-label={tr("设置")}
              data-tooltip={tr("设置")}
              data-tooltip-side="right"
              aria-current={view === "settings" ? "page" : undefined}
              {...peek.railProps("settings")}
              onClick={(event) => peek.activateView("settings", event)}
            >
              <DesignIcon
                name={view === "settings" ? "settings-solid" : "settings"}
              />
              {[
                "available",
                "downloading",
                "ready",
                "download-error",
                "install-error",
              ].includes(updateView.status) && (
                <span className="rail-update-dot" aria-hidden="true" />
              )}
            </button>
          </nav>
          <div
            className="work-surface"
            ref={surface}
            style={{ "--preview-width": `${previewWidth}px` } as CSSProperties}
          >
            {peek.sidebarView === "projects" ? (
              <ProjectSidebar
                visible={peek.visible}
                projects={snapshot.projects}
                conversations={snapshot.conversations}
                experts={roles.experts}
                runs={snapshot.runs}
                attention={attention}
                currentConversationId={currentConversation?.id ?? null}
                currentProjectId={project?.id ?? null}
                outlineProjectId={view === "projects" ? outlineProjectId : null}
                availableOutlineProjects={availableOutlineProjects}
                evolutionProjects={evolutionProjects}
                onOpenOutline={openOutline}
                discussionCounts={discussionCounts}
                onOpenDiscussions={setDiscussionScope}
                organization={snapshot.organization}
                expandedById={expandedProjects}
                onToggle={(id, expanded) =>
                  setExpandedProjects((previous) => ({
                    ...previous,
                    [id]: expanded,
                  }))
                }
                onSelectConversation={(conversation) =>
                  selectConversation(conversation.id)
                }
                onNewConversation={(id) => createConversation(id)}
                onOpenFolder={() => void chooseProject()}
                onCreateProject={() => setEditor({})}
                onOpenArchive={() => {
                  setArchiveProjectId(undefined);
                  setArchiveOpen(true);
                }}
                onProjectAction={(item, action) => {
                  if (action === "evolution") openEvolution(item.id);
                  else if (action === "settings") setEditor({ project: item });
                  else if (action === "remove") void removeProject(item);
                  else if (action === "pin")
                    void perform({
                      type: "project.pin",
                      projectId: item.id,
                      pinned: !item.pinnedAt,
                      commandId: crypto.randomUUID(),
                    });
                  else
                    void perform({
                      type: "project.archive",
                      projectId: item.id,
                      archived: true,
                      commandId: crypto.randomUUID(),
                    });
                }}
                onConversationAction={(item, action) => {
                  if (action === "rename") setRenaming(item);
                  else if (action === "delete") void deleteConversation(item);
                  else if (action === "pin")
                    void perform({
                      type: "conversation.pin",
                      conversationId: item.id,
                      pinned: !item.pinnedAt,
                      commandId: crypto.randomUUID(),
                    });
                  else
                    void perform({
                      type: "conversation.archive",
                      conversationId: item.id,
                      archived: true,
                      commandId: crypto.randomUUID(),
                    });
                }}
                onMoveConversation={(item, id) => {
                  void moveConversation(item, id);
                }}
                onSort={(scope, mode) => {
                  void perform({
                    type: "organization.sort",
                    scope,
                    mode,
                    commandId: crypto.randomUUID(),
                  });
                }}
                onReorder={(drop) => {
                  void reorder(drop);
                }}
                onSearch={() => setSearchOpen(true)}
                disabled={!api || busy || bridgeBroken}
              />
            ) : (
              <aside
                className="secondary-sidebar section-sidebar"
                aria-hidden={!peek.visible || undefined}
                inert={!peek.visible || undefined}
                id="secondary-sidebar"
                data-sidebar-section={peek.sidebarView}
                aria-labelledby="page-capabilities-title"
              >
                <div className="sidebar-heading">
                  <h1 id="page-capabilities-title" tabIndex={-1}>
                    {isWorkspaceView(peek.sidebarView)
                      ? tr(workspaceTitles[peek.sidebarView])
                      : tr(capabilityDefinitions[peek.sidebarView]?.title)}
                  </h1>
                </div>
                {peek.sidebarView === "experts" && (
                  <nav className="sidebar-nav" aria-label={tr("专家分类")}>
                    {expertDirectoryGroups(roles.experts).map(
                      ({ id, title, icon, roles: entries }) => (
                        <button
                          type="button"
                          key={id}
                          className={
                            id === "custom"
                              ? "ui-nav-item capability-nav-custom"
                              : "ui-nav-item"
                          }
                          aria-current={
                            id === expertCategory ? "page" : undefined
                          }
                          onClick={() => {
                            setExpertCategory(id);
                            setExpertEditor(undefined);
                            setView("experts");
                            peek.close(true);
                          }}
                        >
                          <DesignIcon name={icon} />
                          <span>{tr(title)}</span>
                          <span className="ui-nav-meta capability-nav-count">
                            {entries.length}
                          </span>
                        </button>
                      ),
                    )}
                  </nav>
                )}
                {peek.sidebarView === "workbenches" && (
                  <WorkbenchesNav
                    catalog={snapshot.workbenches}
                    selection={workbenchSelection}
                    onSelect={(selection) => {
                      setWorkbenchSelection(selection);
                      setView("workbenches");
                      peek.close(true);
                    }}
                  />
                )}
                {!isWorkspaceView(peek.sidebarView) &&
                  capabilityDefinitions[peek.sidebarView] && (
                    <nav
                      className="sidebar-nav"
                      aria-label={
                        tr(capabilityDefinitions[peek.sidebarView].title) +
                        tr("分类")
                      }
                    >
                      {capabilityCategories(peek.sidebarView).map(
                        (category, index) => (
                          <button
                            type="button"
                            key={category.id}
                            className={
                              category.id === "custom"
                                ? "ui-nav-item capability-nav-custom"
                                : "ui-nav-item"
                            }
                            data-capability-filter={index}
                            aria-current={
                              capabilityFilter === index ? "page" : undefined
                            }
                            onClick={() => {
                              setExtensionSection(
                                peek.sidebarView as CapabilitySection,
                              );
                              setCapabilityFilter(index);
                              setView("capabilities");
                            }}
                          >
                            <DesignIcon
                              name={
                                category.icon as import("./DesignIcon.tsx").DesignIconName
                              }
                            />
                            <span>{tr(category.label)}</span>
                            <span className="ui-nav-meta capability-nav-count">
                              {snapshot.capabilities?.entries.filter((entry) =>
                                matchesCapabilityCategory(
                                  entry,
                                  peek.sidebarView,
                                  category.id,
                                ),
                              ).length ?? 0}
                            </span>
                          </button>
                        ),
                      )}
                    </nav>
                  )}
                {peek.sidebarView === "settings" && (
                  <nav className="sidebar-nav" aria-label={tr("设置分类")}>
                    {[
                      {
                        id: "general" as const,
                        label: tr("通用"),
                        icon: "sliders" as const,
                      },
                      {
                        id: "tools" as const,
                        label: tr("AI 工具"),
                        icon: "terminal" as const,
                      },
                      {
                        id: "browser" as const,
                        label: tr("浏览器"),
                        icon: "globe" as const,
                      },
                      {
                        id: "desktop" as const,
                        label: tr("电脑操作"),
                        icon: "ai-pointer" as const,
                      },
                      ...(api.awaken
                        ? [
                            {
                              id: "awaken" as const,
                              label: locale === "zh-CN" ? "觉醒" : "Awaken",
                              icon: null,
                            },
                          ]
                        : []),
                      {
                        id: "updates" as const,
                        label: tr("软件更新"),
                        icon: "refresh" as const,
                      },
                    ].map((item) => (
                      <button
                        key={item.id}
                        data-settings-section={item.id}
                        aria-current={
                          settingsSection === item.id ? "page" : undefined
                        }
                        onClick={() => {
                          setSettingsDestination(item.id);
                          setView("settings");
                        }}
                      >
                        {item.icon ? (
                          <DesignIcon name={item.icon} />
                        ) : (
                          <AwakenNavIcon />
                        )}
                        <span>{tr(item.label)}</span>
                      </button>
                    ))}
                  </nav>
                )}
              </aside>
            )}
            <main className="workspace">
              {error && error !== pendingMessage?.error && (
                <div className="error-banner">
                  <ErrorNotice error={error} role="alert" />
                  <button
                    className="icon-button"
                    aria-label={tr("关闭提示")}
                    onClick={() =>
                      connectionError
                        ? setConnectionError(null)
                        : setError(null)
                    }
                  >
                    <Icon name="close" />
                  </button>
                </div>
              )}
              {view === "settings" && (
                <SettingsPage
                  key={focusAssistantTool ? "assistant-tool" : "settings"}
                  section={settingsSection}
                  initialAssistantFocus={focusAssistantTool}
                  theme={theme}
                  onThemeChange={setTheme}
                  language={language}
                  languagePending={languagePending}
                  onLanguageChange={async (value) => {
                    const result = await chooseLanguage(value);
                    if (!result.ok) setError(result.error);
                  }}
                  tools={snapshot.tools}
                  agentRoles={snapshot.agentRoles}
                  currentDefaultTool={defaultTool}
                  toolConfigurations={snapshot.toolSettings}
                  onRoleCommand={capabilityCommand}
                  personalMemory={snapshot.personalMemory}
                  onPersonalMemoryCommand={capabilityCommand}
                  memoryDream={snapshot.memoryDream}
                  browser={snapshot.browser}
                  onBrowserCommand={capabilityCommand}
                  computerUse={computerUse}
                  onComputerCommand={capabilityCommand}

                  awakenActive={!!live}
                  voice={voice}
                  tool={
                    bridgeBroken
                      ? {
                          ...snapshot.tool,
                          status: "unavailable",
                          error: "运行核心连接中断",
                        }
                      : snapshot.tool
                  }
                  busy={busy || bridgeBroken}
                  onDetectCodex={() => {
                    void perform({ type: "tool.reconnect" });
                  }}
                  onChooseExecutable={async () => {
                    const files = await api.chooseFiles();
                    return files?.[0] ?? null;
                  }}
                  onUnavailable={(label) =>
                    setToast({ text: `${label}开发中。` })
                  }
                  version="0.1.0"
                />
              )}
              {view === "experts" && (
                <section
                  ref={expertDirectory}
                  className="settings-page catalog-page"
                  aria-label={tr("专家")}
                  data-expert-directory="true"
                >
                  <RoleSettings
                    key={expertEditor?.stamp}
                    mode="experts"
                    roles={roles}
                    defaultTool={defaultTool}
                    membership={snapshot}
                    category={expertCategory}
                    onSelectCategory={setExpertCategory}
                    initialRoleId={expertEditor?.id}
                    onCreate={() => beginCreation("expert")}
                    tools={snapshot.tools}
                    toolSettings={snapshot.toolSettings}
                    disabled={bridgeBroken || busy}
                    send={capabilityCommand}
                    confirm={confirm}
                  />
                </section>
              )}
              {view === "workbenches" && (
                <WorkbenchesPage
                  key={
                    createdDirectoryEntry?.kind === "workbench"
                      ? createdDirectoryEntry.stamp
                      : undefined
                  }
                  initialId={
                    createdDirectoryEntry?.kind === "workbench"
                      ? createdDirectoryEntry.id
                      : undefined
                  }
                  onCreate={() => beginCreation("workbench")}
                  catalog={snapshot.workbenches}
                  capabilities={snapshot.capabilities}
                  agentRoles={snapshot.agentRoles}
                  selection={workbenchSelection}
                  onSelect={setWorkbenchSelection}
                  disabled={bridgeBroken || busy}
                  chooseSampleFiles={async () =>
                    (await api.chooseWorkbenchFiles?.()) ?? []
                  }
                  onPreviewMaterial={readWorkbenchSample}
                  onFileAction={
                    api?.resourceFileAction ? resourceFileAction : undefined
                  }
                  onUse={(id) => {
                    try {
                      const binding = selectConversationWorkbench(
                        id,
                        locale,
                        snapshot.workbenches,
                        roles,
                      );
                      if (binding) createConversation(undefined, binding);
                    } catch (cause) {
                      setToast({
                        text:
                          cause instanceof Error
                            ? cause.message
                            : String(cause),
                      });
                    }
                  }}
                  send={capabilityCommand}
                  confirm={confirm}
                />
              )}
              {view === "capabilities" && (
                <CapabilitiesPage
                  onManageOperation={(section) => {
                    setSettingsDestination(section);
                    setView("settings");
                  }}
                  key={
                    extensionSection +
                    (createdDirectoryEntry?.kind === "skill" ||
                    createdDirectoryEntry?.kind === "plugin"
                      ? createdDirectoryEntry.stamp
                      : "")
                  }
                  initialEntryId={
                    createdDirectoryEntry?.kind ===
                    (extensionSection === "skills"
                      ? "skill"
                      : extensionSection === "plugins"
                        ? "plugin"
                        : undefined)
                      ? createdDirectoryEntry?.id
                      : undefined
                  }
                  onCreate={
                    extensionSection === "skills" ||
                    extensionSection === "plugins"
                      ? () =>
                          beginCreation(
                            extensionSection === "skills" ? "skill" : "plugin",
                          )
                      : undefined
                  }
                  section={extensionSection}
                  filter={capabilityFilter}
                  snapshot={snapshot.capabilities}
                  disabled={!api || bridgeBroken}
                  onCommand={capabilityCommand}
                  onFileAction={
                    api?.resourceFileAction ? resourceFileAction : undefined
                  }
                  onDialogOpen={() => setToast(null)}
                  confirm={confirm}
                />
              )}
              <div
                className="conversation-workspace"
                hidden={view !== "projects"}
              >
                {!api && (
                  <div className="notice">
                    {tr(
                      "请在 SelfMe 桌面应用中打开，浏览器预览无法访问本机项目或 CLI。",
                    )}
                  </div>
                )}
                <div className="work-area">
                  <ProductOutlineWorkspace
                    project={outlineProject}
                    outline={outlineRecord}
                    automatic={snapshot.automaticOutlines === true}
                    loading={
                      !!outlineProjectId && outlineLoading[outlineProjectId]
                    }
                    error={
                      outlineProjectId
                        ? outlineErrors[outlineProjectId]
                        : undefined
                    }
                    disabled={!api || bridgeBroken}
                    selectedFeatureId={outlineSelection}
                    onRefresh={() => void refreshOutline()}
                    onCancel={() => void cancelOutline()}
                    onDiscuss={discussOutline}
                    onOpenReference={(reference) =>
                      void openOutlineReference(reference)
                    }
                    onFinding={(id, action) =>
                      outlineProjectId &&
                      (action === "discuss"
                        ? discussFinding(outlineProjectId, id)
                        : locateFinding(outlineProjectId, id))
                    }
                    onEvidenceSource={(source) =>
                      void openSource({
                        runId: source.runId,
                        type: "item",
                        id: source.itemId,
                      })
                    }
                    onReturn={
                      outlineOrigin?.key === draftKey
                        ? returnFromOutline
                        : undefined
                    }
                    onOpenCode={(evidence, feature) =>
                      void openOutlineCode(evidence, feature)
                    }
                  />
                  <div
                    className="collaboration"
                    hidden={!!outlineProjectId}
                    inert={!!outlineProjectId}
                  >
                    <div className="conversation-members-bar">
                      <ConversationExperts
                        key={draftKey}
                        joined={joinedExperts}
                        workbench={conversationWorkbench}
                        renderTool={renderRoleTool}
                        removalReason={(id) =>
                          currentConversation
                            ? expertRemovalInSnapshot(
                                snapshot,
                                id,
                                currentConversation.id,
                              )
                            : undefined
                        }
                        disabled={composerInputDisabled}
                        onMention={(role) => insertRoleMention(role)}
                        onRemove={(role) =>
                          changeExpertMembers([role.id], "remove")
                        }
                        onRename={saveMemberName}
                      />
                    </div>
                    <div
                      className="conversation-scroll"
                      ref={scroll}
                      onScroll={viewport.onScroll}
                    >
                      <div className="conversation" ref={viewport.contentRef}>
                        {!run && !pendingMessage ? (
                          <section className="empty-state project-empty">
                            <DesignIcon
                              name={
                                conversationWorkbench ? "workbench" : "selfme"
                              }
                              className={
                                conversationWorkbench
                                  ? undefined
                                  : "collaboration-brand-mark"
                              }
                            />
                            <h2>
                              {conversationWorkbench?.title[locale] ??
                                tr("从一句话开始")}
                            </h2>
                            <p>
                              {conversationWorkbench
                                ? tr("添加本次材料，或直接说说需要完成什么。")
                                : tr("聊个想法、问个问题，或一起做点事情。")}
                            </p>
                            {canTrySample && (
                              <button
                                type="button"
                                className="text-button workbench-sample-action"
                                disabled={
                                  composerInputDisabled ||
                                  attachmentIntake.loading
                                }
                                onClick={() => {
                                  edit(sampleTask);
                                  setDrafts((previous) => ({
                                    ...previous,
                                    [draftKey]: {
                                      ...previous[draftKey],
                                      sampleMaterials: [
                                        ...(conversationWorkbench?.sampleMaterials ??
                                          []),
                                      ],
                                      sampleWorkbenchId:
                                        conversationWorkbench?.id,
                                    },
                                  }));
                                  focusComposer(sampleTask.length, sampleTask);
                                }}
                              >
                                <DesignIcon name="file" />
                                {tr("试用样例")}
                              </button>
                            )}
                          </section>
                        ) : run ? (
                          <>
                            {runs
                              .filter(
                                (value) =>
                                  value.itemCount > value.items.length &&
                                  !earlierItems[value.id],
                              )
                              .map((value) => (
                                <button
                                  key={value.id}
                                  className="text-button earlier-button"
                                  disabled={busy}
                                  onClick={() => void readEarlier(value)}
                                >
                                  {tr("读取 ")}
                                  {clock(value.createdAt, locale)}
                                  {tr(" 较早的消息与记录")}
                                </button>
                              ))}
                            {timeline.length ? (
                              timeline.map((entry, index) =>
                                entry.kind === "agent" ? (
                                  <article
                                    className={`assistant-message${sourceTarget?.type === "item" && !sourceTarget.findingId && sourceTarget.runId === entry.item.runId && sourceTarget.id === entry.item.id ? " source-message-hit" : ""}`}
                                    key={entry.id}
                                    data-quote-id={entry.item.id}
                                    data-quote-run={entry.item.runId}
                                    data-navigation-run={entry.item.runId}
                                    id={sourceAnchor({
                                      runId: entry.item.runId,
                                      type: "item",
                                      id: entry.item.id,
                                    })}
                                    tabIndex={-1}
                                  >
                                    {activityDetails(entry.item)
                                      .computerNote !== true &&
                                      !isPreviousReply(
                                        timeline[index - 1],
                                        entry.item,
                                      ) &&
                                      renderAuthor(
                                        runs.find(
                                          (owner) =>
                                            owner.id === entry.item.runId,
                                        ),
                                      )}
                                    {activityDetails(entry.item)
                                      .computerNote === true ||
                                    processNotes.has(entry.item) ? (
                                      <ActivityDisclosure
                                        storageKey={entry.id}
                                        revealRequest={
                                          sourceTarget?.runId ===
                                            entry.item.runId &&
                                          sourceTarget.id === entry.item.id
                                            ? sourceTarget.requestId
                                            : undefined
                                        }
                                        label={tr(
                                          processNotes.has(entry.item)
                                            ? "查看过程说明"
                                            : "查看工具的补充说明",
                                        )}
                                      >
                                        {(open) =>
                                          open && (
                                            <Markdown
                                              text={
                                                expandedOutputs[
                                                  entry.item.runId +
                                                    "/" +
                                                    entry.item.id
                                                ]?.text ?? entry.item.text
                                              }
                                              mentionRoles={replyMentionRoles(
                                                runs.find(
                                                  (owner) =>
                                                    owner.id ===
                                                    entry.item.runId,
                                                ),
                                              )}
                                              fileSources={replyFileSources(
                                                entry.item.createdAt,
                                              )}
                                              onOpenLink={(href) =>
                                                void openLink(href)
                                              }
                                            />
                                          )
                                        }
                                      </ActivityDisclosure>
                                    ) : (
                                      <Markdown
                                        fileSources={replyFileSources(
                                          entry.item.createdAt,
                                        )}
                                        mentionRoles={replyMentionRoles(
                                          runs.find(
                                            (owner) =>
                                              owner.id === entry.item.runId,
                                          ),
                                        )}
                                        mentionParticipants={replyMentionRoles(
                                          runs.find(
                                            (owner) =>
                                              owner.id === entry.item.runId,
                                          ),
                                          true,
                                        )}
                                        text={
                                          expandedOutputs[
                                            `${entry.item.runId}/${entry.item.id}`
                                          ]?.totalLength ===
                                          entry.item.totalLength
                                            ? expandedOutputs[
                                                `${entry.item.runId}/${entry.item.id}`
                                              ].text
                                            : entry.item.text
                                        }
                                        onOpenLink={(href) =>
                                          void openLink(href)
                                        }
                                      />
                                    )}
                                    {entry.item.discussionList &&
                                      currentDiscussionKey &&
                                      discussionScopeKey(
                                        entry.item.discussionList,
                                      ) === currentDiscussionKey &&
                                      discussionCounts.has(
                                        currentDiscussionKey,
                                      ) && (
                                        <button
                                          type="button"
                                          className="text-button discussion-receipt"
                                          onClick={() =>
                                            setDiscussionScope(
                                              entry.item.discussionList ?? null,
                                            )
                                          }
                                        >
                                          <DesignIcon name="clock" />
                                          {tr("查看清单")}
                                        </button>
                                      )}
                                    {entry.item.truncated &&
                                      expandedOutputs[
                                        `${entry.item.runId}/${entry.item.id}`
                                      ]?.totalLength !==
                                        entry.item.totalLength && (
                                        <button
                                          className="text-button"
                                          disabled={busy}
                                          onClick={() =>
                                            void readFull(entry.item)
                                          }
                                        >
                                          {tr("读取完整消息")}
                                        </button>
                                      )}
                                    {!processNotes.has(entry.item) &&
                                      activityDetails(entry.item)
                                        .computerNote !== true &&
                                      renderReplyActions(entry.item)}
                                    {groups
                                      .filter(
                                        (group) =>
                                          group.runId === entry.item.runId &&
                                          group.messageId === entry.item.id,
                                      )
                                      .map(renderActivity)}
                                    {renderDeliveries(entry.item)}
                                    {renderCreationCards(entry.item)}
                                    {experiences
                                      .filter(
                                        (binding) =>
                                          binding.runId === entry.item.runId &&
                                          binding.messageId === entry.item.id,
                                      )
                                      .map((binding) =>
                                        renderExperience(
                                          binding,
                                          entry.item.text,
                                        ),
                                      )}
                                    {renderCollaboration(entry.item)}
                                    {entry.item.runId === run?.id &&
                                      feedback?.messageId === entry.item.id &&
                                      renderWorkingFeedback()}
                                    {questions
                                      .filter(
                                        (binding) =>
                                          binding.runId === entry.item.runId &&
                                          binding.itemId === entry.item.id,
                                      )
                                      .map(questionHistory)}
                                    {visibleBundles
                                      .filter(
                                        (bundle) =>
                                          bundle.runId === entry.item.runId &&
                                          (!bundle.turnId ||
                                            bundle.turnId ===
                                              entry.item.turnId) &&
                                          messages.find(
                                            (item) =>
                                              item.runId === bundle.runId &&
                                              (!bundle.turnId ||
                                                item.turnId === bundle.turnId),
                                          )?.id === entry.item.id,
                                      )
                                      .map((bundle) => (
                                        <ContextDisclosure
                                          key={bundle.bundleId}
                                          cacheKey={`${currentConversation?.id}/bundle/${bundle.bundleId}`}
                                          scope={
                                            bundle.projectId ===
                                            context?.projectId
                                              ? backgroundScope
                                              : undefined
                                          }
                                          records={bundle.snapshots}
                                          currentRecords={
                                            context?.memoryHistory ??
                                            context?.records
                                          }
                                          notice={bundle.notice || undefined}
                                          deletedSourceRunIds={
                                            context?.deletedSourceRunIds
                                          }
                                          onSource={(source) =>
                                            void openSource(source)
                                          }
                                        />
                                      ))}
                                    {context?.decisions
                                      .filter(
                                        (decision) =>
                                          decision.runId === entry.item.runId &&
                                          decision.messageId === entry.item.id,
                                      )
                                      .map(renderDecision)}
                                    {entry.item === lastWorkMessage &&
                                      !!context?.changes.length && (
                                        <ContextDisclosure
                                          cacheKey={`${currentConversation?.id}/changes`}
                                          variant="update"
                                          scope={backgroundScope}
                                          records={context.changes}
                                          deletedSourceRunIds={
                                            context.deletedSourceRunIds
                                          }
                                          previous={context.bundles
                                            .filter(
                                              (bundle) =>
                                                bundle.state === "delivered",
                                            )
                                            .slice()
                                            .sort((a, b) =>
                                              b.createdAt.localeCompare(
                                                a.createdAt,
                                              ),
                                            )
                                            .flatMap(
                                              (bundle) => bundle.snapshots,
                                            )
                                            .filter(
                                              (record, index, records) =>
                                                records.findIndex(
                                                  (other) =>
                                                    other.id === record.id,
                                                ) === index,
                                            )}
                                          onSource={(source) =>
                                            void openSource(source)
                                          }
                                        />
                                      )}
                                  </article>
                                ) : entry.kind === "expert-reply" ||
                                  entry.kind === "expert-update" ? (
                                  renderExpertMessage(entry)
                                ) : entry.kind === "workbench-assignment" ? (
                                  <AssignmentProgress
                                    key={entry.id}
                                    assignment={entry.assignment}
                                    onCheck={async () => {
                                      await capabilityCommand({
                                        type: "workbench.checkEvidence",
                                        conversationId:
                                          entry.assignment.conversationId,
                                        assignmentId: entry.assignment.id,
                                      });
                                    }}
                                    onOpenWeb={(url) => {
                                      void openResourceInBrowser(url).catch(
                                        (cause: unknown) => {
                                          setError(
                                            cause instanceof Error
                                              ? cause.message
                                              : "网页未能打开，请重试。",
                                          );
                                        },
                                      );
                                    }}
                                    onOpenArtifact={(artifactId, runId) => {
                                      void openArtifact(
                                        artifactId,
                                        runId,
                                      ).catch((cause: unknown) => {
                                        setError(
                                          cause instanceof Error
                                            ? cause.message
                                            : "成果未能打开，请重试。",
                                        );
                                      });
                                    }}
                                    onOpenReport={(
                                      kind,
                                      stepId,
                                      title,
                                      content,
                                    ) => {
                                      showResource(
                                        {
                                          kind: "markdown",
                                          path:
                                            "selfme-" +
                                            kind +
                                            ":" +
                                            entry.assignment.id +
                                            "/" +
                                            stepId,
                                          title,
                                          content: content.replace(
                                            /^# [^\n]*\n+/,
                                            "",
                                          ),
                                          workflowReceipt: true,
                                          baseUrl: "",
                                          truncated: false,
                                        },
                                        entry.assignment.projectId,
                                      );
                                    }}
                                    onOpenFile={(file, runId, fragment) => {
                                      const folder =
                                        snapshot.runs.find(
                                          (r) => r.id === runId,
                                        )?.cwd ?? currentConversation?.cwd;
                                      const absolute = folder
                                        ? folder.replace(/[\\/]+$/, "") +
                                          "/" +
                                          file
                                        : file;
                                      const href = encodeURI(
                                        absolute.replace(
                                          /^([A-Za-z]:)\\/,
                                          "$1/",
                                        ),
                                      ).replace(/[?#]/g, (char) =>
                                        encodeURIComponent(char),
                                      );
                                      void openLink(
                                        href +
                                          (fragment
                                            ? "#" + encodeURIComponent(fragment)
                                            : ""),
                                        undefined,
                                        entry.assignment.projectId,
                                      );
                                    }}
                                  />
                                ) : entry.kind === "activity" ? (
                                  <Fragment key={entry.id}>
                                    {renderActivity(entry.group)}
                                    {feedback?.groupId === entry.group.id &&
                                      renderWorkingFeedback()}
                                  </Fragment>
                                ) : entry.kind === "evolution-round" ? (
                                  <EvolutionRound
                                    key={entry.id}
                                    owner={entry.owner}
                                  />
                                ) : entry.kind === "experience" ? (
                                  renderExperience(entry.binding)
                                ) : entry.kind === "evolution-offer" ? (
                                  <EvolutionOffer
                                    key={entry.id}
                                    disabled={busy || bridgeBroken || readOnly}
                                    onOpen={() =>
                                      openEvolution(
                                        entry.projectId,
                                        entry.inputId,
                                      )
                                    }
                                    onDismiss={() =>
                                      void perform({
                                        type: "evolution.dismiss",
                                        projectId: entry.projectId,
                                        inputId: entry.inputId,
                                      })
                                    }
                                  />
                                ) : entry.kind === "evolution" ? (
                                  <EvolutionResult
                                    key={entry.id}
                                    receipt={entry.receipt}
                                    project={entry.project}
                                    busy={busy || bridgeBroken}
                                    readOnly={
                                      readOnly ||
                                      currentConversation?.id !==
                                        entry.project.evolution?.conversationId
                                    }
                                    onManage={() =>
                                      openEvolution(entry.project.id)
                                    }
                                    onControl={(action) =>
                                      void evolutionControl(
                                        entry.project,
                                        action,
                                      )
                                    }
                                  />
                                ) : (
                                  <div
                                    className={`supplement${(sourceTarget?.type === "input" && sourceTarget.runId === entry.input.runId && sourceTarget.id === entry.input.id) || (locatedInput?.key === draftKey && locatedInput.id === entry.input.id) ? " source-message-hit" : ""}`}
                                    key={entry.id}
                                    data-quote-id={entry.input.id}
                                    data-quote-run={entry.input.runId}
                                    data-navigation-input={
                                      entry.navigable
                                        ? entry.input.id
                                        : undefined
                                    }
                                    data-navigation-run={
                                      canReceiveReply(entry.input)
                                        ? entry.input.runId
                                        : undefined
                                    }
                                    id={inputSourceAnchor(entry.input)}
                                    data-submission-anchor={submissionAnchor(
                                      entry.input.id,
                                    )}
                                    tabIndex={-1}
                                  >
                                    <div className="user-message">
                                      {!entry.input.roleMentions?.length &&
                                        entry.input.expertRoleId && (
                                          <span className="message-recipient">
                                            @
                                            {displayExpert(
                                              runs.find(
                                                (owner) =>
                                                  owner.id ===
                                                    entry.input.runId &&
                                                  owner.role?.id ===
                                                    entry.input.expertRoleId,
                                              )?.role ??
                                                roles.experts.find(
                                                  (role) =>
                                                    role.id ===
                                                    entry.input.expertRoleId,
                                                ),
                                            )}
                                          </span>
                                        )}
                                      <ComposerMessage
                                        materials={entry.input.sampleMaterials}
                                        onPreview={openChatAttachment}
                                        text={entry.input.text}
                                        mentions={entry.input.roleMentions}
                                        references={entry.input.references}
                                      />
                                    </div>
                                    {entry.navigable &&
                                      entry.input.delivery === "delivered" && (
                                        <MessageActions
                                          {...inputActions(entry.input)}
                                        />
                                      )}
                                    <RunningMessageReceipt
                                      status={
                                        entry.input.runningMessageState ??
                                        runningMessages?.state?.(entry.input.id)
                                      }
                                      permissionChanged={
                                        entry.input.permissionChangedWhileQueued
                                      }
                                      waiting={
                                        entry.input.delivery === "queued"
                                      }
                                      taskStatus={entry.taskStatus}
                                      paused={
                                        run.id === entry.input.runId &&
                                        [
                                          "pausing",
                                          "paused",
                                          "recoverable",
                                        ].includes(run.status)
                                      }
                                      canJoin={
                                        !!runAcceptsAdjustment &&
                                        run.id === entry.input.runId &&
                                        !entry.input.differentTaskWorkbench &&
                                        matchesMessageRecipient(
                                          run,
                                          entry.input,
                                        )
                                      }
                                      canStart={
                                        (ownsTaskQueue &&
                                          run.id === entry.input.runId) ||
                                        (entry.currentScope &&
                                          entry.taskStatus === "ended" &&
                                          isRunFinished(run.status))
                                      }
                                      onAction={
                                        readOnly ||
                                        entry.input.computerRepeatItemId
                                          ? undefined
                                          : (action) =>
                                              void changeQueuedMessage(
                                                entry.input.runId,
                                                entry.input.id,
                                                action,
                                              )
                                      }
                                    />
                                  </div>
                                ),
                              )
                            ) : run.summary && run.summary !== run.error ? (
                              <article className="assistant-message">
                                {renderAuthor(run)}
                                <Markdown
                                  text={run.summary}
                                  fileSources={replyFileSources(run.updatedAt)}
                                  mentionRoles={replyMentionRoles(run)}
                                  mentionParticipants={replyMentionRoles(
                                    run,
                                    true,
                                  )}
                                  onOpenLink={(href) => void openLink(href)}
                                />
                              </article>
                            ) : !run.error &&
                              !run.prompts.length &&
                              !feedback ? (
                              <p className="quiet-copy">
                                {run.status === "starting"
                                  ? tr("正在接入本机 CLI…")
                                  : tr("回复与进展会出现在这里。")}
                              </p>
                            ) : null}
                            {feedback &&
                              !feedback.messageId &&
                              !feedback.groupId &&
                              renderWorkingFeedback()}
                            {questions
                              .filter(
                                (binding) =>
                                  !binding.itemId ||
                                  !messages.some(
                                    (item) =>
                                      item.runId === binding.runId &&
                                      item.id === binding.itemId,
                                  ),
                              )
                              .map(questionHistory)}
                            {context?.decisions
                              .filter(
                                (decision) =>
                                  !decision.messageId ||
                                  !allItems.some(
                                    (item) =>
                                      item.runId === decision.runId &&
                                      item.id === decision.messageId,
                                  ),
                              )
                              .map(renderDecision)}
                            {run.error &&
                              (!run.experience?.failure ||
                                run.error !== run.experience.failure) && (
                                <div className="run-notice">
                                  <ErrorNotice
                                    error={run.error}
                                    fallback="本机 AI 工具未能完成这次工作。可以查看原始错误了解原因。"
                                    role="status"
                                  />
                                  {!readOnly &&
                                    currentExecution &&
                                    !run.retiredTool &&
                                    canContinue(run.status) && (
                                      <button
                                        className="ui-button ui-button--ghost"
                                        disabled={
                                          busy || bridgeBroken || resumeBlocked
                                        }
                                        onClick={() => void resumeWork(run)}
                                      >
                                        <Icon name="play" />
                                        {run.nativeSessionIssue
                                          ? tr("重新接续")
                                          : tr("接着推进")}
                                      </button>
                                    )}
                                </div>
                              )}
                            {pauseNotice && (
                              <div className="run-notice">
                                <p>{tr(pauseNotice)}</p>
                                {!readOnly &&
                                  currentExecution &&
                                  !run.experience && (
                                    <div className="activity-resume-actions">
                                      <button
                                        type="button"
                                        className="ui-button ui-button--ghost"
                                        disabled={
                                          busy || bridgeBroken || resumeBlocked
                                        }
                                        onClick={() => void resumeWork(run)}
                                      >
                                        <Icon name="play" />
                                        {tr(
                                          run.computerPause
                                            ? "继续操作"
                                            : "继续",
                                        )}
                                      </button>
                                      {canEndRun(run) && (
                                        <EndTaskButton
                                          disabled={busy || bridgeBroken}
                                          onEnd={() => void endWork(run)}
                                        />
                                      )}
                                    </div>
                                  )}
                              </div>
                            )}
                            {renderOwnerRequests(run)}
                            {renderCollaboration()}
                            {computerUse && computerSession && (
                              <ComputerSession
                                key={computerSession.id}
                                view={computerUse}
                                session={computerSession}
                                tool={agentToolName(actualTool(run))}
                                command={capabilityCommand}
                              />
                            )}
                            {renderDeliveries()}
                            {renderCreationCards()}
                          </>
                        ) : null}
                        {pendingMessage &&
                          !submissionReceipt(snapshot, pendingMessage) && (
                            <div
                              className="supplement pending-message"
                              id={submissionAnchor(
                                pendingMessage.command.commandId,
                              )}
                            >
                              <div className="user-message">
                                <ComposerMessage
                                  materials={
                                    pendingMessage.command.type ===
                                    "conversation.start"
                                      ? pendingMessage.command.sampleMaterials
                                      : undefined
                                  }
                                  onPreview={openChatAttachment}
                                  text={pendingMessage.command.text}
                                  mentions={pendingMessage.command.roleMentions}
                                  references={pendingMessage.command.references}
                                />
                              </div>
                              <small role="status">
                                {pendingMessage.state === "sending"
                                  ? tr("正在发送…")
                                  : pendingMessage.state === "failed"
                                    ? tr("发送失败")
                                    : tr("发送尚未确认")}
                              </small>
                              {pendingMessage.state !== "sending" && (
                                <div className="pending-message-recovery">
                                  {pendingMessage.error && (
                                    <ErrorNotice
                                      error={pendingMessage.error}
                                      role="status"
                                    />
                                  )}
                                  <button
                                    type="button"
                                    className="text-button"
                                    disabled={busy || bridgeBroken}
                                    onClick={() => void retrySubmission()}
                                  >
                                    {tr("重试")}
                                  </button>
                                  {pendingMessage.state === "failed" && (
                                    <button
                                      type="button"
                                      className="text-button"
                                      disabled={
                                        busy ||
                                        !!draft ||
                                        !!drafts[draftKey]?.attachments?.length
                                      }
                                      data-tooltip={
                                        draft ||
                                        drafts[draftKey]?.attachments?.length
                                          ? tr("输入框中已有新草稿")
                                          : tr("还原到输入框")
                                      }
                                      onClick={() =>
                                        setDrafts((previous) =>
                                          restoreSubmission(previous, draftKey),
                                        )
                                      }
                                    >
                                      {tr("重新编辑")}
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                      </div>
                      <div
                        className="conversation-response-space"
                        ref={viewport.spacerRef}
                        aria-hidden="true"
                      />
                    </div>
                    {!outlineProjectId &&
                      currentConversation &&
                      messageIndex.length > 1 && (
                        <ConversationMessageNavigation
                          key={`message-navigation:${draftKey}`}
                          entries={messageIndex}
                          bookmarks={currentConversation.bookmarkedInputIds}
                          displayExpert={displayExpert}
                          saving={busy}
                          onBookmark={(inputId, bookmarked) =>
                            void perform({
                              type: "conversation.bookmark",
                              conversationId: currentConversation.id,
                              inputId,
                              bookmarked,
                              commandId: crypto.randomUUID(),
                            })
                          }
                          scrollRef={scroll}
                          contentRef={viewport.contentRef}
                          onLocate={(input) => {
                            if (
                              !viewport.locateMessage(inputSourceAnchor(input))
                            )
                              return false;
                            sourceRequests.current.cancel();
                            setSourceTarget(null);
                            setLocatedInput({ key: draftKey, id: input.id });
                            return true;
                          }}
                        />
                      )}
                    {viewport.showJump && (
                      <button
                        className="icon-button conversation-jump"
                        aria-label={tr("回到最新进展")}
                        data-tooltip={tr("回到最新进展")}
                        onClick={viewport.toBottom}
                      >
                        <DesignIcon name="arrow-down" />
                      </button>
                    )}
                    {!composerInputDisabled && (
                      <ConversationQuoteSelection
                        key={draftKey}
                        container={scroll}
                        onQuote={quoteIntoDraft}
                        notice={messageNotice}
                        onDiscuss={discussSelection}
                        conversationId={currentConversation?.id}
                        projectId={project?.id}
                      />
                    )}
                    <div className="composer-dock" ref={composerDock}>
                      <>
                        {readOnly && (
                          <p className="composer-readonly" role="status">
                            {currentConversation?.archivedAt
                              ? tr("对话已归档，恢复后可以继续。")
                              : tr("项目已归档，恢复后可以继续。")}
                          </p>
                        )}
                        {(!currentConversation ||
                          conversationWorkbench ||
                          draftOutlineContext ||
                          project?.evolution?.enabled) && (
                          <div
                            className="collaboration-context-row"
                            id="collaboration-context-row"
                          >
                            {!currentConversation ? (
                              <ConversationProjectPicker
                                projects={snapshot.projects}
                                projectId={project?.id ?? null}
                                disabled={busy || !!pendingMessage}
                                onChange={selectDraftProject}
                                onCreateProject={() =>
                                  setEditor({ assignDraft: true })
                                }
                              />
                            ) : (
                              project &&
                              draftOutlineContext && (
                                <span
                                  className="collaboration-context-project"
                                  data-tooltip={project.name}
                                >
                                  <DesignIcon name="folder" />
                                  <span>{project.name}</span>
                                </span>
                              )
                            )}
                            {conversationWorkbench && (
                              <button
                                type="button"
                                className="collaboration-context-project conversation-workbench-picker"
                                data-conversation-workbench={
                                  conversationWorkbench.id
                                }
                                disabled={
                                  composerInputDisabled || savingWorkbench
                                }
                                aria-haspopup="dialog"
                                aria-label={
                                  tr("切换工作台") +
                                  " · " +
                                  conversationWorkbench.title[locale]
                                }
                                aria-expanded={menuOrigin === "workbench"}
                                aria-controls={
                                  menuOrigin === "workbench"
                                    ? addMenuId
                                    : undefined
                                }
                                data-tooltip={
                                  menuOrigin === "workbench"
                                    ? undefined
                                    : [
                                        tr("切换工作台"),
                                        workbenchSkills.length
                                          ? tr("随工作台带入的技能") +
                                            " · " +
                                            workbenchSkills.join(
                                              locale === "en" ? ", " : "、",
                                            )
                                          : "",
                                      ]
                                        .filter(Boolean)
                                        .join("\n")
                                }
                                onClick={(event) =>
                                  addMenu.current?.toggleWorkbenches(
                                    event.currentTarget,
                                  )
                                }
                              >
                                <DesignIcon name="workbench" />
                                <span>
                                  {conversationWorkbench.title[locale]}
                                </span>
                                <DesignIcon name="chevron-down" />
                              </button>
                            )}
                            {missingDraftWorkbench && (
                              <div
                                className="product-outline-context"
                                role="status"
                              >
                                <span>{tr("此工作台已移除")}</span>
                                <button
                                  type="button"
                                  className="text-button"
                                  disabled={!!pendingMessage}
                                  onClick={() =>
                                    setDrafts((previous) => ({
                                      ...previous,
                                      [draftKey]: {
                                        ...previous[draftKey],
                                        workbenchId: undefined,
                                      },
                                    }))
                                  }
                                >
                                  {tr("转为普通对话")}
                                </button>
                              </div>
                            )}
                            {project?.evolution?.enabled && (
                              <EvolutionStatus
                                project={project}
                                onManage={() => openEvolution(project.id)}
                              />
                            )}
                            {draftOutlineContext && (
                              <div
                                className="product-outline-context"
                                id="product-outline-context"
                              >
                                <button
                                  className="product-outline-context-label"
                                  type="button"
                                  aria-label={outlineScopeLabel}
                                  data-tooltip={
                                    outlineScopeIssue || outlineScopeLabel
                                  }
                                  onClick={(event) =>
                                    openOutlineFromConversation(
                                      draftOutlineContext.projectId,
                                      draftOutlineContext.featureId,
                                      event.currentTarget,
                                    )
                                  }
                                >
                                  <DesignIcon name="list" />
                                  <span>{outlineScopeLabel}</span>
                                </button>
                                <button
                                  className="ui-icon-button"
                                  type="button"
                                  aria-label={tr("移除功能上下文")}
                                  data-tooltip={tr("移除功能上下文")}
                                  onClick={() => {
                                    setDrafts((previous) => ({
                                      ...previous,
                                      [draftKey]: {
                                        ...previous[draftKey],
                                        text: previous[draftKey]?.text ?? "",
                                        outlineContext: undefined,
                                        pendingId: undefined,
                                        pendingText: undefined,
                                      },
                                    }));
                                    composer.current?.focus({
                                      preventScroll: true,
                                    });
                                  }}
                                >
                                  <DesignIcon name="x" />
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                        {!readOnly &&
                          run &&
                          currentExecution &&
                          !computerSession &&
                          !pauseNotice &&
                          (active ||
                            run.status === "ended" ||
                            (!run.retiredTool && canContinue(run.status))) && (
                            <LiveProgress
                              run={run}
                              deadline={
                                bridgeBroken || snapshot.tasksSuspendedByLock
                                  ? null
                                  : quietProgressDeadline(
                                      run,
                                      snapshot.agentRuns,
                                    )
                              }
                              busy={busy || bridgeBroken}
                              resumeBlocked={!!resumeBlocked}
                              onPause={() =>
                                void perform({
                                  type: "run.pause",
                                  runId: run.id,
                                  commandId: crypto.randomUUID(),
                                })
                              }
                              onResume={() => void resumeWork(run)}
                              onEnd={
                                canEndRun(run)
                                  ? () => void endWork(run)
                                  : undefined
                              }
                            />
                          )}
                        {!readOnly &&
                          pendingQuestions.map((binding) => (
                            <UserQuestionPanel
                              key={binding.key}
                              question={binding.question}
                              disabled={busy || bridgeBroken}
                              defaultOpen={
                                binding.key === expandedQuestion ||
                                binding.question.mode === "blocking"
                              }
                              onAnswer={(text) => answerQuestion(binding, text)}
                              onOpenChange={(open) =>
                                setExpandedQuestion((previous) =>
                                  open
                                    ? binding.key
                                    : previous === binding.key
                                      ? null
                                      : previous,
                                )
                              }
                            />
                          ))}
                        <div
                          className="composer"
                          {...attachmentIntake.dropProps}
                        >
                          <ComposerAttachmentTray
                            materials={draftSampleMaterials}
                            paths={drafts[draftKey]?.attachments}
                            onPreview={openChatAttachment}
                            onRemove={(removed) =>
                              setDrafts((previous) => {
                                const current = previous[draftKey];
                                return {
                                  ...previous,
                                  [draftKey]: {
                                    ...current,
                                    sampleMaterials:
                                      current?.sampleMaterials?.filter(
                                        (item) => item !== removed,
                                      ),
                                    attachments: current?.attachments?.filter(
                                      (item) => item !== removed,
                                    ),
                                    pendingId: undefined,
                                    pendingText: undefined,
                                  },
                                };
                              })
                            }
                          />
                          {sampleMaterialsIssue && (
                            <p className="sample-material-issue" role="status">
                              {tr(sampleMaterialsIssue)}
                            </p>
                          )}
                          <VoiceInputNotice voice={voice} scope={draftKey} />
                          <div className="composer-editor">
                            {(draftMentions.length > 0 ||
                              draftReferences.length > 0) && (
                              <div
                                className="composer-mention-highlights"
                                ref={composerHighlights}
                                aria-hidden="true"
                              >
                                <ComposerMessage
                                  text={draft}
                                  mentions={draftMentions}
                                  references={draftReferences}
                                  editing
                                />
                                {draft.endsWith("\n") ? "\u200b" : ""}
                              </div>
                            )}
                            <textarea
                              aria-label={tr("表达想法或补充方向")}
                              data-awaken-draft={
                                !composerInputDisabled
                                  ? draftSurfaceId
                                  : undefined
                              }
                              ref={composer}
                              disabled={readOnly}
                              value={draft}
                              rows={2}
                              maxLength={composerTextLimit}
                              placeholder={
                                currentQuestion
                                  ? tr("回答这个问题，或说明不同的想法…")
                                  : active && !queueAfterRunId
                                    ? tr("补充想法，或告诉我哪里需要调整…")
                                    : draftSampleMaterials?.length
                                      ? tr("希望用这些材料完成什么？")
                                      : tr("说说你的想法…")
                              }
                              onChange={(event) =>
                                edit(
                                  event.target.value,
                                  event.target.selectionStart,
                                )
                              }
                              onScroll={(event) => {
                                if (composerHighlights.current)
                                  composerHighlights.current.scrollTop =
                                    event.currentTarget.scrollTop;
                              }}
                              onSelect={(event) => {
                                if (
                                  visibleRecipientMenu &&
                                  event.currentTarget.selectionStart !==
                                    visibleRecipientMenu.end
                                )
                                  setRecipientMenu(null);
                              }}
                              onKeyDown={(event) => {
                                if (
                                  event.nativeEvent.isComposing ||
                                  event.nativeEvent.keyCode === 229
                                )
                                  return;
                                if (
                                  (event.key === "Backspace" ||
                                    event.key === "Delete") &&
                                  !event.altKey &&
                                  !event.metaKey &&
                                  !event.ctrlKey
                                ) {
                                  const {
                                    selectionStart: start,
                                    selectionEnd: end,
                                  } = event.currentTarget;
                                  const ref =
                                    start === end &&
                                    draftReferences.find((mark) =>
                                      event.key === "Backspace"
                                        ? mark.end === start
                                        : mark.start === start,
                                    );
                                  if (ref) {
                                    event.preventDefault();
                                    const text =
                                      draft.slice(0, ref.start) +
                                      draft.slice(ref.end);
                                    edit(text, ref.start);
                                    focusComposer(ref.start, text);
                                    return;
                                  }
                                }
                                if (addMenu.current?.handleComposerKey(event))
                                  return;
                                if (event.key === "Escape" && voiceActive) {
                                  event.preventDefault();
                                  voice.cancel();
                                  return;
                                }
                                if (
                                  event.key === "Enter" &&
                                  !event.shiftKey &&
                                  !event.nativeEvent.isComposing &&
                                  event.nativeEvent.keyCode !== 229
                                ) {
                                  event.preventDefault();
                                  void submit();
                                }
                              }}
                            />
                            <VoiceDraftPreview voice={voice} scope={draftKey} />
                          </div>
                          <div className="composer-footer collaboration-composer-actions">
                            <ComposerAddMenu
                              key={draftKey}
                              id={addMenuId}
                              entries={menuEntries}
                              disabled={
                                composerInputDisabled || savingWorkbench
                              }
                              menuRef={addMenu}
                              editorRef={composer}
                              mentionQuery={visibleRecipientMenu?.query}
                              ambiguousMemberIds={
                                ambiguousMemberIds ?? undefined
                              }
                              recentExpertIds={recentExpertIds}
                              onDismissMention={dismissMentionMenu}
                              assistantEntry={{
                                id: "expert:" + ASSISTANT_ROLE_ID,
                                roleId: ASSISTANT_ROLE_ID,
                                section: "experts",
                                label: ASSISTANT_NAME,
                                detail: agentToolName(assistantTool),
                                selected: true,
                              }}
                              onOpenChange={(origin) =>
                                setAddingAt(
                                  origin ? { key: draftKey, origin } : null,
                                )
                              }
                              onClearWorkbench={
                                conversationWorkbench
                                  ? () => void useConversationWorkbench(null)
                                  : undefined
                              }
                              onAddExperts={(ids) =>
                                changeExpertMembers(ids, "add")
                              }
                              onAddAnotherExpert={appendExpertMember}
                              onPick={pickComposerItem}
                              onFiles={() =>
                                void chooseComposerAttachment("file")
                              }
                              onFolder={() =>
                                void chooseComposerAttachment("folder")
                              }
                            />
                            {renderRoleTool(recipient ?? null)}
                            <PermissionPicker
                              key={permissionScopeKey}
                              scopeKey={permissionScopeKey}
                              targetToolId={
                                targetTool !== assistantTool
                                  ? targetTool
                                  : undefined
                              }
                              draftAssistantTool={
                                currentConversation ? undefined : assistantTool
                              }
                              conversationId={currentConversation?.id}
                              projectId={project?.id ?? null}
                              refreshKey={permissionRefreshKey}
                              disabled={
                                readOnly ||
                                busy ||
                                !!pendingMessage ||
                                bridgeBroken ||
                                !api
                              }
                              running={
                                currentExecution &&
                                !!run &&
                                [...ACTIVE_STATUSES, "awaiting_input"].includes(
                                  run.status,
                                )
                              }
                              draftMode={draftPermission?.permissionMode}
                              draftConfirmed={
                                draftPermission?.permissionConfirmed
                              }
                              send={api?.send}
                              confirm={confirm}
                              onSnapshot={accept}
                              onDraftChange={(mode, confirmed) => {
                                if (currentConversation) return;
                                setDrafts((previous) => ({
                                  ...previous,
                                  [draftKey]: {
                                    ...previous[draftKey],
                                    text: previous[draftKey]?.text ?? "",
                                    permissionMode: mode,
                                    permissionConfirmed: confirmed,
                                    permissionScope: "conversation",
                                    pendingId: undefined,
                                    pendingText: undefined,
                                  },
                                }));
                              }}
                              onChanging={(scope, pending) =>
                                setPermissionActivity((previous) =>
                                  (!pending && previous.scope !== scope) ||
                                  (previous.scope === scope &&
                                    previous.busy === pending)
                                    ? previous
                                    : { scope, busy: pending },
                                )
                              }
                            />
                            <div className="composer-actions-end">
                              <VoiceInputControl
                                voice={voice}
                                scope={draftKey}
                                disabled={composerInputDisabled}
                                onStart={startVoiceInput}
                              />
                              <span
                                className="composer-send-control"
                                data-tooltip={
                                  sendDisabled ? sendTooltip : undefined
                                }
                              >
                                <button
                                  type="button"
                                  className="send-button collaboration-send"
                                  aria-label={tr("发送")}
                                  data-tooltip={
                                    sendDisabled ? undefined : sendTooltip
                                  }
                                  disabled={sendDisabled}
                                  onClick={() => void submit()}
                                >
                                  <Icon name="arrow" />
                                </button>
                              </span>
                            </div>
                          </div>
                        </div>
                      </>
                    </div>
                  </div>
                  {previewOpen && !previewMaximized && (
                    <div
                      className="preview-resize"
                      role="separator"
                      tabIndex={0}
                      aria-label={tr("调整预览宽度")}
                      aria-orientation="vertical"
                      aria-controls={"preview-panel"}
                      aria-valuemin={previewRange.min}
                      aria-valuemax={previewRange.max}
                      aria-valuenow={Math.round(
                        Math.max(
                          previewRange.min,
                          Math.min(previewWidth, previewRange.max),
                        ),
                      )}
                      title={tr("拖动调整宽度，双击恢复默认")}
                      onDoubleClick={() => setPreviewWidth(480)}
                      onPointerDown={(event) => {
                        if (event.button !== 0) return;
                        event.preventDefault();
                        event.currentTarget.focus({ preventScroll: true });
                        resizeDrag.current = {
                          pointer: event.pointerId,
                          x: event.clientX,
                          width:
                            surface.current
                              ?.querySelector<HTMLElement>(".preview-slot")
                              ?.getBoundingClientRect().width ?? previewWidth,
                        };
                        event.currentTarget.setPointerCapture(event.pointerId);
                        document.documentElement.dataset.previewResizing =
                          "true";
                      }}
                      onPointerMove={(event) => {
                        const drag = resizeDrag.current;
                        if (drag && event.pointerId === drag.pointer)
                          setPreviewWidth(
                            clampPreview(drag.width + drag.x - event.clientX),
                          );
                      }}
                      onPointerUp={(event) => {
                        resizeDrag.current = null;
                        delete document.documentElement.dataset.previewResizing;
                        if (
                          event.currentTarget.hasPointerCapture(event.pointerId)
                        )
                          event.currentTarget.releasePointerCapture(
                            event.pointerId,
                          );
                      }}
                      onPointerCancel={() => {
                        if (resizeDrag.current)
                          setPreviewWidth(resizeDrag.current.width);
                        resizeDrag.current = null;
                        delete document.documentElement.dataset.previewResizing;
                      }}
                      onLostPointerCapture={() => {
                        resizeDrag.current = null;
                        delete document.documentElement.dataset.previewResizing;
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Escape" && resizeDrag.current) {
                          event.preventDefault();
                          const drag = resizeDrag.current;
                          setPreviewWidth(drag.width);
                          resizeDrag.current = null;
                          delete document.documentElement.dataset
                            .previewResizing;
                          if (
                            event.currentTarget.hasPointerCapture(drag.pointer)
                          )
                            event.currentTarget.releasePointerCapture(
                              drag.pointer,
                            );
                          return;
                        }
                        if (
                          !["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                            event.key,
                          )
                        )
                          return;
                        event.preventDefault();
                        const limits = previewLimits();
                        setPreviewWidth(
                          event.key === "Home"
                            ? limits.min
                            : event.key === "End"
                              ? limits.max
                              : clampPreview(
                                  (surface.current
                                    ?.querySelector<HTMLElement>(
                                      ".preview-slot",
                                    )
                                    ?.getBoundingClientRect().width ??
                                    previewWidth) +
                                    (event.key === "ArrowLeft" ? 1 : -1) *
                                      (event.shiftKey ? 40 : 16),
                                ),
                        );
                      }}
                    />
                  )}
                  <div
                    className="preview-slot"
                    data-maximized={previewMaximized}
                    hidden={!previewOpen}
                  >
                    <PreviewPanel
                      onQuote={
                        composerInputDisabled || outlineProjectId
                          ? undefined
                          : insertComposerReference
                      }
                      tabs={previewTabs}
                      activePath={activePreviewPath}
                      maximized={previewMaximized}
                      visible={previewOpen && view === "projects"}
                      onNotice={resourceNotice}
                      onFileAction={
                        api?.resourceFileAction ? resourceFileAction : undefined
                      }
                      onOpenCurrent={async (source) => {
                        if (source.kind === "attachment")
                          await openChatAttachment(source.path);
                        else if (source.kind === "workbench-file")
                          await openChatAttachment({
                            kind: "file",
                            path: source.path,
                            label: attachmentName(source.path),
                          });
                        else if (source.kind === "link")
                          await openLink(
                            source.href,
                            source.basePath,
                            source.projectId,
                            false,
                          );
                        else
                          await openArtifact(source.artifactId, source.runId);
                      }}
                      onOpenExternal={openResourceInBrowser}
                      onReloadWeb={async (tab) => {
                        if (tab.service)
                          await setService(tab.service, "running");
                      }}
                      onSelect={setActivePreviewPath}
                      onClose={closePreview}
                      onCollapse={collapsePreview}
                      onToggleMaximize={() =>
                        setPreviewMaximized((value) => !value)
                      }
                      onFollowLink={(href, basePath) =>
                        void openLink(
                          href,
                          basePath,
                          previewTabs.find((tab) => tab.path === basePath)
                            ?.projectId,
                        )
                      }
                    />
                  </div>
                </div>
              </div>
            </main>
          </div>
        </div>
        <SearchDialog
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          projects={snapshot.projects}
          conversations={snapshot.conversations}
          revision={snapshot.sequence}
          runs={snapshot.runs}
          onConversation={selectConversation}
          onProject={openProject}
          onNewConversation={() => createConversation()}
          onOpenFolder={() => void chooseProject()}
          onMessage={(target) => {
            void openSource({
              type: target.type,
              id: target.id,
              runId: target.runId,
            });
          }}
        />
        {discussionScope && discussionOwner && (
          <DiscussionNotesDialog
            key={discussionScopeKey(discussionScope)}
            scope={discussionScope}
            name={
              "name" in discussionOwner
                ? discussionOwner.name
                : discussionOwner.title
            }
            notes={scopedDiscussionNotes(
              snapshot.discussionNotes ?? [],
              discussionScope,
            )}
            readOnly={!!discussionOwner.archivedAt}
            onClose={() => setDiscussionScope(null)}
            onCommand={capabilityCommand}
            canReadSource={(note) => !!discussionSource(note)}
            onSource={(note) => {
              setDiscussionScope(null);
              void openSource(
                note.source.selection ?? {
                  runId: note.source.runId,
                  type: "input",
                  id: note.source.inputId,
                },
              );
            }}
            onReference={(reference) => {
              setDiscussionScope(null);
              void openSource(reference);
            }}
            onContinue={continueDiscussion}
          />
        )}
        {evolutionProjectId &&
          snapshot.projects.find((p) => p.id === evolutionProjectId) && (
            <EvolutionDialog
              project={snapshot.projects.find(
                (p) => p.id === evolutionProjectId,
              )!}
              conversationId={
                currentConversation?.projectId === evolutionProjectId
                  ? currentConversation.id
                  : undefined
              }
              requestInputId={evolutionDialog?.requestInputId}
              busy={busy || bridgeBroken}
              onClose={() => setEvolutionDialog(null)}
              onProgress={() => {
                const p = snapshot.projects.find(
                  (p) => p.id === evolutionProjectId,
                );
                if (p) evolutionProgress(p);
              }}
              onCommand={async (command) => {
                const result = await perform(command, true);
                if (result?.conversationId) {
                  setSelectedConversationId(result.conversationId);
                  setProjectId(evolutionProjectId);
                  setNewConversation(false);
                  setOutlineProjectId(null);
                  setView("projects");
                }
                return result;
              }}
            />
          )}
        {editor && (
          <ProjectEditor
            project={editor.project}
            errorMessage={error}
            onClose={() => setEditor(null)}
            confirm={confirm}
            chooseDirectories={() =>
              api
                ? api.chooseDirectories()
                : Promise.reject(new Error("请在桌面应用中选择目录。"))
            }
            defaultDirectory={() =>
              api
                ? api.defaultProjectDirectory()
                : Promise.reject(new Error("请在桌面应用中创建项目。"))
            }
            onSave={async (name, directories, createPath) => {
              const result = await perform(
                editor.project
                  ? {
                      type: "project.update",
                      projectId: editor.project.id,
                      name,
                      directories,
                      commandId: crypto.randomUUID(),
                    }
                  : {
                      type: "project.create",
                      name,
                      directories,
                      ...(createPath
                        ? {
                            createDirectory: {
                              path: createPath,
                              confirmed: true as const,
                            },
                          }
                        : {}),
                      commandId: crypto.randomUUID(),
                    },
              );
              if (!result) return false;
              const id = result.projectId ?? editor.project?.id;
              if (id) {
                setExpandedProjects((previous) => ({
                  ...previous,
                  [id]: true,
                }));
                if (!editor.project) {
                  if (editor.assignDraft) selectDraftProject(id);
                  else createConversation(id);
                }
              }
              return true;
            }}
          />
        )}
        {renaming && (
          <RenameConversation
            conversation={renaming}
            errorMessage={error}
            onClose={() => setRenaming(null)}
            confirm={confirm}
            onSave={async (title) =>
              !!(await perform({
                type: "conversation.rename",
                conversationId: renaming.id,
                title,
                commandId: crypto.randomUUID(),
              }))
            }
          />
        )}
        {archiveOpen && (
          <ArchiveManager
            runs={snapshot.runs}
            errorMessage={error}
            projects={snapshot.projects}
            conversations={snapshot.conversations}
            busy={busy}
            initialProjectId={archiveProjectId}
            onOpenConversation={selectConversation}
            onClose={() => setArchiveOpen(false)}
            onRestoreProject={(id) => {
              return perform({
                type: "project.archive",
                projectId: id,
                archived: false,
                commandId: crypto.randomUUID(),
              });
            }}
            onRestoreConversation={(id) => {
              return perform({
                type: "conversation.archive",
                conversationId: id,
                archived: false,
                commandId: crypto.randomUUID(),
              });
            }}
            onRemoveProject={(item) => {
              return removeProject(item);
            }}
            onDeleteConversation={(item) => {
              return deleteConversation(item);
            }}
          />
        )}
        {renderCreationEditor()}
        {confirmation}
      </div>
    </CatalogUsageContext.Provider>
  );
}

function LiveProgress({
  run,
  deadline,
  busy,
  resumeBlocked,
  onPause,
  onResume,
  onEnd,
}: {
  run: RunView;
  deadline: number | null;
  busy: boolean;
  resumeBlocked: boolean;
  onPause: () => void;
  onResume: () => void;
  onEnd?: () => void;
}) {
  const tr = useT();
  const running = ACTIVE_STATUSES.includes(run.status);
  const [, refresh] = useState(0);
  const quiet = deadline !== null && Date.now() >= deadline;
  const nativeWait = quiet && run.activity.nativeComputer;
  useEffect(() => {
    if (!nativeWait) return;
    const timer = setInterval(() => refresh((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [nativeWait]);
  useEffect(() => {
    if (deadline === null || quiet) return;
    const timer = setTimeout(
      () => refresh((tick) => tick + 1),
      Math.max(0, deadline - Date.now()) + 1,
    );
    return () => clearTimeout(timer);
  }, [deadline, quiet]);
  return (
    <div
      className="activity-live-status"
      data-status={run.status}
      role="status"
    >
      <span
        className="activity-live-label"
        title={quiet ? tr(run.activity.label) : undefined}
      >
        {nativeWait ? (
          <>
            {tr(
              "正在等待 {0} 的电脑操作结果",
              agentToolName(run.toolId ?? run.configuration?.tool),
            )}{" "}
            <span aria-hidden="true">
              {tr(
                "· {0} 秒",
                Math.floor(
                  (Date.now() - Date.parse(run.activity.lastEventAt)) / 1000,
                ),
              )}
            </span>
          </>
        ) : (
          tr(quiet ? "暂未收到新进展，仍在等待响应" : run.activity.label)
        )}
      </span>
      {run.status !== "ended" && (
        <div className="activity-resume-actions">
          <button
            type="button"
            className="collaboration-link activity-link"
            disabled={busy || resumeBlocked || run.status === "pausing"}
            onClick={running ? onPause : onResume}
          >
            <DesignIcon name={running ? "pause" : "play"} />
            <span>
              {run.status === "pausing"
                ? tr("正在停下")
                : running
                  ? tr("暂停")
                  : run.nativeSessionIssue
                    ? tr("重新接续")
                    : tr("继续")}
            </span>
          </button>
          {onEnd && <EndTaskButton disabled={busy} onEnd={onEnd} />}
        </div>
      )}
    </div>
  );
}

function EndTaskButton({
  disabled,
  onEnd,
}: {
  disabled: boolean;
  onEnd: () => void;
}) {
  const tr = useT();
  return (
    <button
      className="ui-icon-button activity-end-task"
      type="button"
      aria-label={tr("结束任务")}
      data-tooltip={tr("结束任务")}
      disabled={disabled}
      onClick={onEnd}
    >
      <DesignIcon name="square" />
    </button>
  );
}
