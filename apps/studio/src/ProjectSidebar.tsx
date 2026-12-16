import { useT, useLocale } from "./localization.tsx";
import { useUIPreferences } from "./runtime.tsx";
import {
  useEffect,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ACTIVE_STATUSES,
  type Conversation,
  type Project,
  type RunView,
} from "../../../packages/contracts/src/contracts.ts";
import { DesignIcon, type DesignIconName } from "./DesignIcon.tsx";
import {
  joinedConversationExperts,
  type AgentRole,
} from "../../../packages/contracts/src/agent-roles.ts";
import {
  discussionScopeKey,
  type DiscussionScope,
} from "../../../packages/contracts/src/discussion-notes.ts";
import {
  highestConversationAttention,
  type ConversationAttention,
} from "./activity-bindings.ts";
import {
  entryKey,
  orderSidebarEntries,
  sidebarDropBefore,
  projectDropTarget,
  validSidebarDrop,
  type SidebarDrop,
  type SidebarEntry,
  type SidebarKind,
  type SidebarOrdering,
  type SidebarScope,
  type SidebarSort,
} from "./sidebar-organization.ts";
import {
  projectDistinctions,
  conversationHint,
} from "../../../packages/contracts/src/display-identity.ts";
import "./project-sidebar.css";

// Optional metadata also permits older snapshots to be read during migration.
type SidebarProject = Project & {
  directories?: string[];
  updatedAt?: string;
  pinnedAt?: string | number | null;
  archivedAt?: string | number | null;
  manualOrder?: number;
  pinnedOrder?: number;
};
type SidebarConversation = Conversation & {
  pinnedAt?: string | number | null;
  archivedAt?: string | number | null;
  manualOrder?: number;
  pinnedOrder?: number;
};
type RecordEntry = SidebarEntry<SidebarProject | SidebarConversation>;
const conversationIcons = {
  workbench: "workbench",
  multiple: "messages",
  single: "message",
} as const;
export type ProjectSidebarAction =
  "settings" | "pin" | "archive" | "remove" | "evolution";
export type ConversationSidebarAction = "rename" | "pin" | "archive" | "delete";
export type { SidebarDrop, SidebarOrdering, SidebarScope, SidebarSort };
export interface ProjectSidebarProps {
  projects: readonly SidebarProject[];
  conversations: readonly SidebarConversation[];
  experts: readonly AgentRole[];
  runs: readonly RunView[];
  attention?: ReadonlyMap<string, ConversationAttention>;
  currentConversationId: string | null;
  /** The draft selection is meaningful even before a conversation is persisted. */
  currentProjectId?: string | null;
  outlineProjectId?: string | null;
  availableOutlineProjects?: ReadonlySet<string>;
  evolutionProjects?: ReadonlySet<string>;
  onOpenOutline?: (projectId: string) => void;
  discussionCounts?: ReadonlyMap<string, number>;
  onOpenDiscussions?: (scope: DiscussionScope) => void;
  expandedById: Readonly<Record<string, boolean>>;
  onToggle: (projectId: string, expanded: boolean) => void;
  onSelectConversation: (conversation: Conversation) => void;
  onNewConversation: (projectId?: string) => void;
  onOpenFolder: () => void;
  onCreateProject?: () => void;
  onSearch: () => void;
  onOpenArchive?: () => void;
  onProjectAction?: (project: Project, action: ProjectSidebarAction) => void;
  onConversationAction?: (
    conversation: Conversation,
    action: ConversationSidebarAction,
  ) => void;
  onMoveConversation?: (
    conversation: Conversation,
    projectId: string | null,
  ) => void;
  onReorder?: (drop: SidebarDrop) => void;
  onSort?: (
    scope: "pinned" | "projects" | "conversations",
    mode: SidebarSort,
  ) => void;
  organization?: SidebarOrdering;
  disabled: boolean;
  className?: string;
  /** Keep the panel mounted during collapsed hover navigation. */
  visible?: boolean;
}

function conversationDistinction(
  conversation: SidebarConversation,
  peers: readonly SidebarConversation[],
  projects: readonly SidebarProject[],
  runs: readonly RunView[],
  context: boolean,
): string {
  const name = conversation.title.trim().toLocaleLowerCase();
  const namesakes = peers.filter(
    (peer) => peer.title.trim().toLocaleLowerCase() === name,
  );
  const project = projects.find((item) => item.id === conversation.projectId);
  const meta: string[] = [];
  if (context && project) meta.push(project.name);
  if (context && !project && namesakes.some((peer) => peer.projectId))
    meta.push("未加入项目");
  const detail = conversationHint(conversation, peers, runs);
  if (detail) meta.push(detail);
  return meta.join(" · ");
}

type MenuState =
  | { kind: "project"; record: SidebarProject; anchor: HTMLButtonElement }
  | {
      kind: "conversation";
      record: SidebarConversation;
      anchor: HTMLButtonElement;
    }
  | {
      kind: "sort";
      scope: "pinned" | "projects" | "conversations";
      anchor: HTMLButtonElement;
    };

export function ProjectSidebar({
  projects,
  conversations,
  experts,
  runs,
  attention,
  currentConversationId,
  currentProjectId: draftProjectId,
  outlineProjectId,
  availableOutlineProjects,
  evolutionProjects,
  onOpenOutline,
  discussionCounts,
  onOpenDiscussions,
  expandedById,
  onToggle,
  onSelectConversation,
  onNewConversation,
  onOpenFolder,
  onCreateProject,
  onSearch,
  onOpenArchive,
  onProjectAction,
  onConversationAction,
  onMoveConversation,
  onReorder,
  onSort,
  organization,
  disabled,
  className,
  visible = true,
}: ProjectSidebarProps) {
  const tr = useT();
  const locale = useLocale();
  const { read: readPreference, write: writePreference } = useUIPreferences();
  const identity = useId();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() =>
    readPreference("selfme-sidebar-groups", {}),
  );
  const [menu, setMenu] = useState<MenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [dragging, setDragging] = useState<{
    kind: SidebarKind;
    id: string;
  } | null>(null);
  const [dropHint, setDropHint] = useState<{
    key: string;
    style: "before" | "after" | "group" | "project";
    label: string;
    x: number;
    y: number;
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollPosition = useRef(readPreference("selfme-sidebar-scroll", 0));
  const activeProjects = useMemo(
    () =>
      projects.filter(
        (project) =>
          !project.archivedAt && !project.internal && !project.removedAt,
      ),
    [projects],
  );
  const visibleConversations = useMemo(
    () =>
      conversations.filter(
        (conversation) =>
          !conversation.archivedAt &&
          !conversation.deletedAt &&
          (!conversation.projectId ||
            activeProjects.some(
              (project) => project.id === conversation.projectId,
            )),
      ),
    [conversations, activeProjects],
  );
  const currentProjectId =
    draftProjectId === undefined
      ? conversations.find(
          (conversation) => conversation.id === currentConversationId,
        )?.projectId
      : draftProjectId;
  const inheritedProjectId = activeProjects.find(
    (project) => project.id === (outlineProjectId || currentProjectId),
  )?.id;
  const distinctions = useMemo(
    () => projectDistinctions(activeProjects),
    [activeProjects],
  );
  const active = useMemo(() => {
    const projectIds = new Set<string>(),
      conversationIds = new Set<string>(),
      workingConversationIds = new Set<string>(),
      owners = new Map(
        conversations.map((conversation) => [conversation.id, conversation]),
      );
    for (const run of runs) {
      const conversationId = run.conversationId ?? run.id;
      const conversation = owners.get(conversationId);
      if (
        !ACTIVE_STATUSES.includes(run.status) &&
        run.status !== "awaiting_input"
      )
        continue;
      const owner = conversation?.projectId;
      if (owner) projectIds.add(owner);
      else if (
        run.projectId &&
        activeProjects.some((project) => project.id === run.projectId)
      )
        projectIds.add(run.projectId);
      conversationIds.add(conversationId);
      if (
        ACTIVE_STATUSES.includes(run.status) &&
        (!run.collaboration?.progress ||
          run.collaboration.progress.state === "working") &&
        !run.waitingForRunId &&
        !run.question &&
        !run.prompts.some((prompt) => prompt.blocking !== false)
      )
        workingConversationIds.add(conversationId);
    }
    return { projectIds, conversationIds, workingConversationIds };
  }, [runs, conversations, activeProjects]);
  const pinnedEntries = useMemo(
    () =>
      orderSidebarEntries<RecordEntry["record"]>(
        [
          ...activeProjects
            .filter((project) => project.pinnedAt)
            .map((record) => ({ kind: "project" as const, record })),
          ...visibleConversations
            .filter((conversation) => conversation.pinnedAt)
            .map((record) => ({ kind: "conversation" as const, record })),
        ],
        "pinned",
        organization,
      ),
    [activeProjects, visibleConversations, organization],
  );
  const projectEntries = useMemo(
    () =>
      orderSidebarEntries(
        activeProjects
          .filter((project) => !project.pinnedAt)
          .map((record) => ({ kind: "project" as const, record })),
        "projects",
        organization,
      ),
    [activeProjects, organization],
  );
  const soloEntries = useMemo(
    () =>
      orderSidebarEntries(
        visibleConversations
          .filter(
            (conversation) => !conversation.projectId && !conversation.pinnedAt,
          )
          .map((record) => ({ kind: "conversation" as const, record })),
        "conversations",
        organization,
      ),
    [visibleConversations, organization],
  );

  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollPosition.current;
  }, []);
  useEffect(
    () => () =>
      writePreference("selfme-sidebar-scroll", scrollPosition.current),
    [],
  );
  useEffect(() => {
    if (!currentConversationId) return;
    const conversation = conversations.find(
      (item) => item.id === currentConversationId,
    );
    if (!conversation || conversation.archivedAt) return;
    const project = activeProjects.find(
      (item) => item.id === conversation.projectId,
    );
    const scope =
      conversation.pinnedAt || project?.pinnedAt
        ? "pinned"
        : project
          ? "projects"
          : "conversations";
    setCollapsed((previous) => {
      if (!previous[scope]) return previous;
      const next = { ...previous, [scope]: false };
      writePreference("selfme-sidebar-groups", next);
      return next;
    });
  }, [currentConversationId, conversations, activeProjects]);

  function toggleGroup(scope: string) {
    setCollapsed((previous) => {
      const next = { ...previous, [scope]: !previous[scope] };
      writePreference("selfme-sidebar-groups", next);
      return next;
    });
  }
  function openMenu(next: MenuState) {
    setMenu((current) => (current?.anchor === next.anchor ? null : next));
  }
  function startDrag(event: DragEvent, kind: SidebarKind, id: string) {
    if (!onReorder) return;
    setMenu(null);
    event.dataTransfer.setData(
      "application/x-selfme-organization",
      `${kind}:${id}`,
    );
    event.dataTransfer.effectAllowed = "move";
    setDragging({ kind, id });
  }
  function finishDrag() {
    setDragging(null);
    setDropHint(null);
  }
  function dragOver(
    event: DragEvent,
    key: string,
    target: Omit<SidebarDrop, "kind" | "id"> | null,
    label: string,
  ) {
    if (!dragging || !target || !validSidebarDrop(dragging, target)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    setDropHint({
      key,
      style: target.targetKey
        ? target.after
          ? "after"
          : "before"
        : target.projectId
          ? "project"
          : "group",
      label,
      x: event.clientX,
      y: event.clientY,
    });
  }
  function drop(
    event: DragEvent,
    target: Omit<SidebarDrop, "kind" | "id"> | null,
  ) {
    if (!dragging || !target || !validSidebarDrop(dragging, target)) return;
    event.preventDefault();
    event.stopPropagation();
    const source = dragging;
    const entries =
      target.scope === "pinned"
        ? pinnedEntries
        : target.scope === "projects"
          ? projectEntries
          : target.scope === "conversations"
            ? soloEntries
            : orderSidebarEntries(
                visibleConversations
                  .filter(
                    (conversation) =>
                      conversation.projectId === target.projectId &&
                      !conversation.pinnedAt,
                  )
                  .map((record) => ({ kind: "conversation" as const, record })),
                target.scope,
                organization,
              );
    const before = sidebarDropBefore(
      entries.map(entryKey),
      `${source.kind}:${source.id}`,
      target.targetKey,
      target.after,
      target.scope === "pinned",
    );
    finishDrag();
    onReorder?.({ ...source, ...target, before });
  }
  function rowTarget(
    event: DragEvent<HTMLElement>,
    kind: SidebarKind,
    id: string,
    scope: SidebarScope,
    projectId?: string | null,
  ): Omit<SidebarDrop, "kind" | "id"> {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      scope,
      projectId: scope === "pinned" ? undefined : projectId,
      targetKey: `${kind}:${id}`,
      after: event.clientY > bounds.top + bounds.height / 2,
    };
  }
  function groupHeading(
    scope: "pinned" | "projects" | "conversations",
    label: string,
  ) {
    const listId = `${identity}-${scope}`;
    const hintKey = `group:${scope}`;
    return (
      <div
        className="app-project-sidebar-section-heading"
        data-organization-drop={
          dropHint?.key === hintKey ? dropHint.style : undefined
        }
        onDragOver={(event) =>
          dragOver(
            event,
            hintKey,
            { scope },
            scope === "pinned"
              ? "置顶"
              : scope === "projects"
                ? "放回项目"
                : "移到对话，取消项目归属与置顶",
          )
        }
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node))
            setDropHint(null);
        }}
        onDrop={(event) => drop(event, { scope })}
      >
        <h2 id={`${identity}-${scope}-heading`}>
          <button
            className="app-project-sidebar-section-toggle"
            type="button"
            aria-expanded={!collapsed[scope]}
            aria-controls={listId}
            onClick={() => toggleGroup(scope)}
          >
            <span>{tr(label)}</span>
            <DesignIcon name="chevron-down" />
          </button>
        </h2>
        <div className="app-project-sidebar-section-actions">
          {onSort && (
            <button
              className="app-project-sidebar-icon-button"
              type="button"
              aria-label={tr("{0}排序", label)}
              data-tooltip={tr("排序")}
              aria-haspopup="menu"
              aria-expanded={menu?.kind === "sort" && menu.scope === scope}
              onClick={(event) =>
                openMenu({ kind: "sort", scope, anchor: event.currentTarget })
              }
            >
              <DesignIcon name="ellipsis" />
            </button>
          )}
          {scope !== "pinned" && (
            <button
              className="app-project-sidebar-icon-button"
              type="button"
              disabled={disabled}
              aria-label={scope === "projects" ? tr("新建项目") : tr("新对话")}
              data-tooltip={
                scope === "projects" ? tr("新建项目") : tr("新对话")
              }
              onClick={() =>
                scope === "projects"
                  ? (onCreateProject ?? onOpenFolder)()
                  : onNewConversation(inheritedProjectId)
              }
            >
              <DesignIcon name={scope === "projects" ? "plus" : "compose"} />
            </button>
          )}
        </div>
      </div>
    );
  }
  function conversationRow(
    conversation: SidebarConversation,
    scope: SidebarScope,
    peers: readonly SidebarConversation[],
    root = false,
  ) {
    const title = conversation.title || "新对话";
    const workbenchLabel = conversation.workbench
      ? tr("工作台 · {0}", conversation.workbench.title[locale])
      : "";
    const hasExperts =
      joinedConversationExperts(conversation, experts).length > 0;
    const kind = conversation.workbench
      ? "workbench"
      : hasExperts
        ? "multiple"
        : "single";
    const memberLabel = hasExperts ? tr("含专家的对话") : "";
    const running = active.conversationIds.has(conversation.id);
    const working = active.workingConversationIds.has(conversation.id);
    const marker = attention?.get(conversation.id);
    const markerLabel =
      marker === "pending"
        ? tr("等待处理")
        : marker === "failed"
          ? tr("执行失败")
          : marker === "completed"
            ? tr("结果待查看")
            : "";
    const meta = conversationDistinction(
      conversation,
      peers,
      activeProjects,
      runs,
      scope === "pinned",
    );
    const key = `conversation:${conversation.id}`;
    return (
      <div
        className="app-project-sidebar-conversation-row"
        data-root={root || undefined}
        key={conversation.id}
        data-menu-open={
          (menu?.kind === "conversation" &&
            menu.record.id === conversation.id) ||
          undefined
        }
        data-organization-drop={
          dropHint?.key === key ? dropHint.style : undefined
        }
        data-drag-source={
          (dragging?.kind === "conversation" &&
            dragging.id === conversation.id) ||
          undefined
        }
        onDragOver={(event) =>
          dragOver(
            event,
            key,
            rowTarget(
              event,
              "conversation",
              conversation.id,
              scope,
              conversation.projectId,
            ),
            "调整对话顺序",
          )
        }
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node))
            setDropHint(null);
        }}
        onDrop={(event) =>
          drop(
            event,
            rowTarget(
              event,
              "conversation",
              conversation.id,
              scope,
              conversation.projectId,
            ),
          )
        }
      >
        <button
          className="app-project-sidebar-conversation"
          type="button"
          data-conversation-id={conversation.id}
          aria-current={
            !outlineProjectId && conversation.id === currentConversationId
              ? "page"
              : undefined
          }
          aria-label={`${title}${meta ? "，" + meta : ""}${memberLabel ? tr("，{0}", memberLabel) : ""}${workbenchLabel ? tr("，{0}", workbenchLabel) : ""}${working ? tr("，正在运行") : ""}${markerLabel ? tr("，{0}", markerLabel) : ""}`}
          data-tooltip={
            workbenchLabel
              ? [title, meta, memberLabel, workbenchLabel, markerLabel]
                  .filter(Boolean)
                  .join("\n")
              : undefined
          }
          title={
            workbenchLabel
              ? undefined
              : [title, meta, memberLabel, markerLabel]
                  .filter(Boolean)
                  .join("\n")
          }
          onClick={() => onSelectConversation(conversation)}
          draggable={!!onReorder && !running && !disabled}
          onDragStart={(event) =>
            startDrag(event, "conversation", conversation.id)
          }
          onDragEnd={finishDrag}
        >
          {working && kind === "single" ? (
            <span
              className="ui-spinner conversation-running-indicator"
              aria-hidden="true"
            />
          ) : (
            <DesignIcon
              name={conversationIcons[kind]}
              data-conversation-icon={kind}
              data-sidebar-workbench={conversation.workbench?.id}
            />
          )}
          <span className="app-project-sidebar-copy">
            <span className="app-project-sidebar-title-line">
              <span className="app-project-sidebar-name">{title}</span>
              {working && kind !== "single" && (
                <span
                  className="ui-spinner conversation-running-indicator"
                  aria-hidden="true"
                />
              )}
              {marker === "pending" && (
                <span
                  className="app-project-sidebar-pending"
                  aria-hidden="true"
                />
              )}
              {marker === "completed" && (
                <span
                  className="app-project-sidebar-completed"
                  aria-hidden="true"
                />
              )}
              {marker === "failed" && (
                <DesignIcon
                  name="alert-circle"
                  className="app-project-sidebar-failure"
                  aria-hidden="true"
                />
              )}
            </span>
            {meta && (
              <small className="app-project-sidebar-location">{meta}</small>
            )}
          </span>
        </button>
        {onConversationAction && (
          <div className="app-project-sidebar-row-actions">
            <button
              className="app-project-sidebar-icon-button"
              type="button"
              aria-label={tr("{0}的对话操作", title)}
              data-tooltip={tr("对话操作")}
              aria-haspopup="menu"
              aria-expanded={
                menu?.kind === "conversation" &&
                menu.record.id === conversation.id
              }
              onClick={(event) =>
                openMenu({
                  kind: "conversation",
                  record: conversation,
                  anchor: event.currentTarget,
                })
              }
            >
              <DesignIcon name="ellipsis" />
            </button>
            <button
              className="app-project-sidebar-icon-button"
              type="button"
              aria-label={`${conversation.pinnedAt ? tr("取消置顶") : tr("置顶对话")} ${title}`}
              data-tooltip={conversation.pinnedAt ? tr("取消置顶") : tr("置顶")}
              aria-pressed={!!conversation.pinnedAt}
              disabled={disabled}
              onClick={() => onConversationAction(conversation, "pin")}
            >
              <DesignIcon name={conversation.pinnedAt ? "pin-solid" : "pin"} />
            </button>
            <button
              className="app-project-sidebar-icon-button"
              type="button"
              aria-label={tr("归档对话 {0}", title)}
              data-tooltip={tr("归档")}
              disabled={disabled || running}
              onClick={() => onConversationAction(conversation, "archive")}
            >
              <DesignIcon name="archive" />
            </button>
          </div>
        )}
      </div>
    );
  }
  function projectRow(project: SidebarProject, scope: "pinned" | "projects") {
    const expanded = expandedById[project.id] !== false;
    const distinction = distinctions.get(project.id);
    const branchId = `${identity}-project-${project.id}`;
    const projectLabel = distinction
      ? `${project.name}，${distinction}`
      : project.name;
    const key = `project:${project.id}`;
    const children = orderSidebarEntries(
      visibleConversations
        .filter(
          (conversation) =>
            conversation.projectId === project.id && !conversation.pinnedAt,
        )
        .map((record) => ({ kind: "conversation" as const, record })),
      `conversations:${project.id}`,
      organization,
    ).map((entry) => entry.record);
    const marker = expanded
      ? undefined
      : highestConversationAttention(
          children.map((value) => attention?.get(value.id)),
        );
    const pending = marker === "pending";
    const completed = marker === "completed";
    const failed = marker === "failed";
    function target(event: DragEvent<HTMLElement>) {
      if (!dragging) return null;
      const bounds = event.currentTarget.getBoundingClientRect();
      const heading =
        event.currentTarget
          .querySelector<HTMLElement>(".app-project-sidebar-row")
          ?.getBoundingClientRect() ?? bounds;
      return projectDropTarget(dragging, project, {
        offset: event.clientY - bounds.top,
        height: bounds.height,
        headingOffset: event.clientY - heading.top,
        headingHeight: heading.height,
      });
    }
    return (
      <div
        className="app-project-sidebar-group"
        key={project.id}
        data-organization-drop={
          dropHint?.key === key ? dropHint.style : undefined
        }
        data-drag-source={
          (dragging?.kind === "project" && dragging.id === project.id) ||
          undefined
        }
        onDragOverCapture={(event) => {
          const spec = target(event);
          if (spec?.targetKey)
            dragOver(
              event,
              key,
              spec,
              `调整${scope === "pinned" ? "置顶" : "项目"}顺序`,
            );
        }}
        onDropCapture={(event) => {
          const spec = target(event);
          if (spec?.targetKey) drop(event, spec);
        }}
        onDragOver={(event) => {
          const spec = target(event);
          if (spec && !spec.targetKey)
            dragOver(event, key, spec, `移到“${project.name}”`);
        }}
        onDrop={(event) => {
          const spec = target(event);
          if (spec && !spec.targetKey) {
            drop(event, spec);
            onToggle(project.id, true);
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node))
            setDropHint(null);
        }}
      >
        <div
          className="app-project-sidebar-row"
          data-expanded={expanded}
          data-current={
            project.id === (outlineProjectId || currentProjectId) || undefined
          }
          data-menu-open={
            (menu?.kind === "project" && menu.record.id === project.id) ||
            undefined
          }
        >
          <button
            className="app-project-sidebar-project"
            type="button"
            data-project-id={project.id}
            aria-label={
              pending
                ? tr("{0}，有对话待处理", projectLabel)
                : completed
                  ? tr("{0}，有对话结果待查看", projectLabel)
                  : failed
                    ? tr("{0}，有对话执行失败", projectLabel)
                    : !expanded && active.projectIds.has(project.id)
                      ? tr("{0}，有对话正在运行", projectLabel)
                      : projectLabel
            }
            aria-expanded={expanded}
            aria-controls={branchId}
            title={[
              project.name,
              ...(project.directories ?? [project.path]),
              pending ? tr("待处理") : null,
              completed ? tr("有对话结果待查看") : null,
              failed ? tr("有对话执行失败") : null,
            ]
              .filter(Boolean)
              .join("\n")}
            onClick={() => onToggle(project.id, !expanded)}
            onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
              if (
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                !["ArrowLeft", "ArrowRight"].includes(event.key)
              )
                return;
              event.preventDefault();
              onToggle(project.id, event.key === "ArrowRight");
            }}
            draggable={!!onReorder && !disabled}
            onDragStart={(event) => startDrag(event, "project", project.id)}
            onDragEnd={finishDrag}
          >
            <DesignIcon name={expanded ? "folder-open" : "folder"} />
            <span className="app-project-sidebar-copy">
              <span className="app-project-sidebar-title-line">
                <span className="app-project-sidebar-name">{project.name}</span>
                {pending && (
                  <span
                    className="app-project-sidebar-pending"
                    aria-hidden="true"
                  />
                )}
                {completed && (
                  <span
                    className="app-project-sidebar-completed"
                    aria-hidden="true"
                  />
                )}
                {failed && (
                  <DesignIcon
                    name="alert-circle"
                    className="app-project-sidebar-failure"
                    aria-hidden="true"
                  />
                )}
              </span>
              {distinction && (
                <span className="app-project-sidebar-location">
                  {distinction}
                </span>
              )}
            </span>
          </button>
          <div className="app-project-sidebar-row-actions">
            {onProjectAction && (
              <button
                className="app-project-sidebar-icon-button"
                type="button"
                aria-label={tr("{0}的项目操作", projectLabel)}
                data-tooltip={tr("项目操作")}
                aria-haspopup="menu"
                aria-expanded={
                  menu?.kind === "project" && menu.record.id === project.id
                }
                onClick={(event) =>
                  openMenu({
                    kind: "project",
                    record: project,
                    anchor: event.currentTarget,
                  })
                }
              >
                <DesignIcon name="ellipsis" />
              </button>
            )}
            {onOpenOutline &&
              (!availableOutlineProjects ||
                availableOutlineProjects.has(project.id)) && (
                <button
                  className="app-project-sidebar-icon-button project-outline-entry"
                  type="button"
                  data-project-outline={project.id}
                  aria-label={tr("查看{0}的大纲", projectLabel)}
                  data-tooltip={tr("大纲")}
                  aria-controls="product-outline-workspace"
                  aria-current={
                    outlineProjectId === project.id ? "page" : undefined
                  }
                  onClick={() => {
                    closeMenu();
                    onOpenOutline(project.id);
                  }}
                >
                  <DesignIcon name="list" />
                </button>
              )}
            <button
              className="app-project-sidebar-icon-button"
              type="button"
              aria-label={tr("在{0}中新建对话", projectLabel)}
              data-tooltip={tr("新对话")}
              disabled={disabled}
              onClick={() => onNewConversation(project.id)}
            >
              <DesignIcon name="compose" />
            </button>
          </div>
        </div>
        <div
          className="app-project-sidebar-conversations"
          id={branchId}
          role="group"
          aria-label={tr("{0}的对话", projectLabel)}
          hidden={!expanded}
        >
          {children.map((conversation) =>
            conversationRow(
              conversation,
              `conversations:${project.id}`,
              children,
            ),
          )}
        </div>
      </div>
    );
  }
  return (
    <aside
      className={`secondary-sidebar app-project-sidebar${className ? " " + className : ""}`}
      id="secondary-sidebar"
      aria-label={tr("项目与对话")}
      aria-hidden={!visible || undefined}
      inert={!visible || undefined}
    >
      <header className="app-project-sidebar-heading">
        <h1>SelfMe</h1>
        <button
          className="ui-icon-button ui-icon-button--search sidebar-search-trigger"
          type="button"
          aria-label={tr("搜索")}
          data-tooltip={tr("搜索")}
          onClick={onSearch}
        >
          <DesignIcon name="search" />
        </button>
      </header>
      <div className="app-project-sidebar-actions">
        <button
          className="app-project-sidebar-new"
          type="button"
          disabled={disabled}
          onClick={() => onNewConversation(inheritedProjectId)}
          data-tooltip={tr("新对话")}
        >
          <DesignIcon name="compose" />
          <span>{tr("新对话")}</span>
        </button>
      </div>
      <div
        className="app-project-sidebar-scroll"
        ref={scrollRef}
        onScroll={(event) => {
          scrollPosition.current = event.currentTarget.scrollTop;
          writePreference("selfme-sidebar-scroll", scrollPosition.current);
        }}
      >
        {(pinnedEntries.length > 0 || dragging) && (
          <section
            className="app-project-sidebar-section app-project-sidebar-pinned"
            aria-labelledby={`${identity}-pinned-heading`}
          >
            {groupHeading("pinned", tr("置顶"))}
            <nav
              className="app-project-sidebar-list"
              aria-label={tr("置顶项目与对话")}
              id={`${identity}-pinned`}
              hidden={collapsed.pinned}
            >
              {pinnedEntries.map((entry) =>
                entry.kind === "project"
                  ? projectRow(entry.record as SidebarProject, "pinned")
                  : conversationRow(
                      entry.record as SidebarConversation,
                      "pinned",
                      pinnedEntries
                        .filter((peer) => peer.kind === "conversation")
                        .map((peer) => peer.record as SidebarConversation),
                      true,
                    ),
              )}
            </nav>
          </section>
        )}
        <section
          className="app-project-sidebar-section"
          aria-labelledby={`${identity}-projects-heading`}
        >
          {groupHeading("projects", tr("项目"))}
          <nav
            className="app-project-sidebar-list"
            aria-label={tr("项目列表")}
            id={`${identity}-projects`}
            hidden={collapsed.projects}
          >
            {projectEntries.map((entry) =>
              projectRow(entry.record, "projects"),
            )}
          </nav>
        </section>
        <section
          className="app-project-sidebar-section app-project-sidebar-standalone"
          aria-labelledby={`${identity}-conversations-heading`}
        >
          {groupHeading("conversations", tr("对话"))}
          <nav
            className="app-project-sidebar-list"
            aria-label={tr("对话列表")}
            id={`${identity}-conversations`}
            hidden={collapsed.conversations}
          >
            {soloEntries.map((entry) =>
              conversationRow(
                entry.record,
                "conversations",
                soloEntries.map((peer) => peer.record),
                true,
              ),
            )}
          </nav>
        </section>
      </div>
      {onOpenArchive && (
        <footer className="app-project-sidebar-footer">
          <button
            type="button"
            className="app-project-sidebar-archive"
            onClick={onOpenArchive}
          >
            <DesignIcon name="archive" />
            <span>{tr("已归档")}</span>
          </button>
        </footer>
      )}
      {menu && (
        <SidebarMenu
          state={menu}
          projects={activeProjects}
          distinctions={distinctions}
          running={
            menu.kind === "conversation"
              ? active.conversationIds.has(menu.record.id)
              : menu.kind === "project"
                ? active.projectIds.has(menu.record.id)
                : false
          }
          disabled={disabled}
          mode={
            menu.kind === "sort"
              ? (organization?.sort?.[menu.scope] ?? "manual")
              : "manual"
          }
          onClose={closeMenu}
          discussionCounts={discussionCounts}
          showEvolution={
            menu.kind === "project" &&
            evolutionProjects?.has(menu.record.id) === true
          }
          onOpenDiscussions={onOpenDiscussions}
          onProjectAction={onProjectAction}
          onConversationAction={onConversationAction}
          onMoveConversation={onMoveConversation}
          onSort={onSort}
        />
      )}
      {dropHint &&
        dragging &&
        createPortal(
          <div
            className="app-sidebar-drag-status"
            role="status"
            style={{
              left: Math.max(
                8,
                Math.min(dropHint.x + 14, window.innerWidth - 228),
              ),
              top: Math.min(dropHint.y + 18, window.innerHeight - 48),
            }}
          >
            {tr(dropHint.label)}
          </div>,
          document.body,
        )}
    </aside>
  );
}

function SidebarMenu({
  state,
  projects,
  distinctions,
  running,
  disabled,
  mode,
  onClose,
  discussionCounts,
  showEvolution,
  onOpenDiscussions,
  onProjectAction,
  onConversationAction,
  onMoveConversation,
  onSort,
}: {
  state: MenuState;
  projects: readonly SidebarProject[];
  distinctions: Map<string, string>;
  running: boolean;
  disabled: boolean;
  mode: SidebarSort;
  onClose: () => void;
  discussionCounts?: ProjectSidebarProps["discussionCounts"];
  showEvolution: boolean;
  onOpenDiscussions?: ProjectSidebarProps["onOpenDiscussions"];
  onProjectAction?: ProjectSidebarProps["onProjectAction"];
  onConversationAction?: ProjectSidebarProps["onConversationAction"];
  onMoveConversation?: ProjectSidebarProps["onMoveConversation"];
  onSort?: ProjectSidebarProps["onSort"];
}) {
  const tr = useT();
  const menuId = useId();
  const submenuId = `${menuId}-projects`;
  const root = useRef<HTMLDivElement>(null);
  const submenu = useRef<HTMLDivElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const [subPosition, setSubPosition] = useState({ left: 0, top: 0 });
  const [projectMenu, setProjectMenu] = useState(false);
  const projectMenuOpen = useRef(false);
  projectMenuOpen.current = projectMenu;
  const [query, setQuery] = useState("");
  const search = projects.length > 8;
  useLayoutEffect(() => {
    const anchor = state.anchor.getBoundingClientRect();
    const bounds = root.current?.getBoundingClientRect();
    if (bounds)
      setPosition(
        window.SelfMeUIRuntime.popupPosition(
          anchor,
          bounds,
          { width: innerWidth, height: innerHeight },
          true,
        ),
      );
    const previousControls = state.anchor.getAttribute("aria-controls");
    state.anchor.dataset.menuOpen = "true";
    state.anchor.setAttribute("aria-controls", menuId);
    return () => {
      delete state.anchor.dataset.menuOpen;
      if (previousControls)
        state.anchor.setAttribute("aria-controls", previousControls);
      else state.anchor.removeAttribute("aria-controls");
    };
  }, [state]);
  useLayoutEffect(() => {
    if (!projectMenu || !root.current || !choose.current) return;
    const parent = root.current.getBoundingClientRect(),
      anchor = choose.current.getBoundingClientRect(),
      bounds = submenu.current?.getBoundingClientRect();
    const width = bounds?.width ?? 260,
      height = bounds?.height ?? 300;
    setSubPosition({
      left:
        parent.right + width + 5 <= window.innerWidth - 8
          ? parent.right + 4
          : Math.max(8, parent.left - width - 4),
      top: Math.max(
        8,
        Math.min(anchor.top - 4, window.innerHeight - height - 8),
      ),
    });
  }, [projectMenu, query, projects]);
  useEffect(() => {
    function outside(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target) &&
        !submenu.current?.contains(event.target) &&
        !state.anchor.contains(event.target)
      )
        onClose();
    }
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229 || event.key !== "Escape")
        return;
      event.preventDefault();
      event.stopPropagation();
      if (projectMenuOpen.current) {
        setProjectMenu(false);
        choose.current?.focus({ preventScroll: true });
      } else {
        onClose();
        state.anchor.focus({ preventScroll: true });
      }
    }
    function dismiss(event: Event) {
      if (
        event.target instanceof Node &&
        (root.current?.contains(event.target) ||
          submenu.current?.contains(event.target))
      )
        return;
      onClose();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("selfme:sidebar-close", onClose);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onClose);
    window.addEventListener("scroll", dismiss, true);
    const frame = requestAnimationFrame(() =>
      root.current
        ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
        ?.focus({ preventScroll: true }),
    );
    return () => {
      cancelAnimationFrame(frame);
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("selfme:sidebar-close", onClose);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [onClose, state]);
  function act(action: () => void) {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    onClose();
    action();
  }
  function menuKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    if (
      (event.target as HTMLElement).tagName === "INPUT" &&
      !["ArrowDown", "ArrowUp"].includes(event.key)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        "button:not(:disabled):not([hidden])",
      ),
    );
    if (!buttons.length) return;
    const current = buttons.indexOf(
      document.activeElement as HTMLButtonElement,
    );
    const index =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : event.key === "ArrowDown"
            ? (current + 1) % buttons.length
            : (current - 1 + buttons.length) % buttons.length;
    buttons[index]?.focus({ preventScroll: true });
  }
  function showSubmenu() {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    setProjectMenu(true);
  }
  function hideSubmenuLater() {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setProjectMenu(false), 180);
  }
  function item(
    label: string,
    icon: DesignIconName,
    action: () => void,
    options: {
      danger?: boolean;
      disabled?: boolean;
      checked?: boolean;
      radio?: boolean;
      count?: number;
    } = {},
  ) {
    return (
      <button
        type="button"
        className="ui-popup-item app-sidebar-menu-item"
        role={options.radio ? "menuitemradio" : "menuitem"}
        aria-checked={options.radio ? options.checked : undefined}
        data-danger={options.danger || undefined}
        disabled={options.disabled}
        onPointerEnter={hideSubmenuLater}
        onClick={() => act(action)}
      >
        <DesignIcon name={icon} />
        <span>{tr(label)}</span>
        {!!options.count && (
          <span className="discussion-menu-count">{options.count}</span>
        )}
        {options.radio && (
          <DesignIcon
            name="check"
            className="ui-check app-sidebar-menu-check"
          />
        )}
      </button>
    );
  }
  const conversation = state.kind === "conversation" ? state.record : null;
  const discussionScope: DiscussionScope | null =
    state.kind === "sort" ? null : { kind: state.kind, id: state.record.id };
  const discussionCount =
    discussionScope &&
    discussionCounts?.get(discussionScopeKey(discussionScope));
  const discuss =
    discussionScope && typeof discussionCount === "number" && onOpenDiscussions
      ? item("待讨论", "clock", () => onOpenDiscussions(discussionScope), {
          count: discussionCount,
        })
      : null;
  const filtered = projects.filter(
    (project) =>
      !query.trim() ||
      `${project.name} ${project.path} ${distinctions.get(project.id) ?? ""}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  return createPortal(
    <>
      <div
        ref={root}
        className={`ui-popup app-sidebar-menu${state.kind === "sort" ? " app-sidebar-sort-menu" : ""}`}
        id={menuId}
        data-sidebar-popup="true"
        role="menu"
        aria-label={
          state.kind === "sort"
            ? tr("排序方式")
            : state.kind === "project"
              ? tr("{0}的项目操作", state.record.name)
              : tr("对话操作")
        }
        style={position}
        onKeyDown={menuKeys}
        onPointerLeave={hideSubmenuLater}
      >
        {state.kind === "sort" ? (
          <>
            {item(
              tr("手动顺序"),
              "list",
              () => onSort?.(state.scope, "manual"),
              {
                radio: true,
                checked: mode === "manual",
              },
            )}
            {item(
              tr("最近更新"),
              "history",
              () => onSort?.(state.scope, "recent"),
              {
                radio: true,
                checked: mode === "recent",
              },
            )}
          </>
        ) : state.kind === "project" ? (
          <>
            {item(
              state.record.pinnedAt ? tr("取消置顶") : tr("置顶项目"),
              "pin",
              () => onProjectAction?.(state.record, "pin"),
              { disabled },
            )}
            {discuss}
            {showEvolution &&
              item(
                tr("持续改进"),
                "refresh",
                () => onProjectAction?.(state.record, "evolution"),
                { disabled },
              )}
            <div role="separator" className="ui-popup-separator" />
            {item(
              tr("项目设置"),
              "settings",
              () => onProjectAction?.(state.record, "settings"),
              { disabled },
            )}
            <div role="separator" className="ui-popup-separator" />
            {item(
              tr("归档项目"),
              "archive",
              () => onProjectAction?.(state.record, "archive"),
              { disabled: disabled || running },
            )}
            {item(
              tr("移除项目"),
              "trash",
              () => onProjectAction?.(state.record, "remove"),
              { danger: true, disabled: disabled || running },
            )}
          </>
        ) : (
          <>
            {item(
              tr("重命名"),
              "edit",
              () => onConversationAction?.(state.record, "rename"),
              { disabled },
            )}
            {discuss}
            <button
              ref={choose}
              className="ui-popup-item app-sidebar-menu-item"
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-controls={submenuId}
              data-submenu-target={submenuId}
              aria-expanded={projectMenu}
              disabled={disabled || running || !onMoveConversation}
              onPointerEnter={showSubmenu}
              onClick={showSubmenu}
              onKeyDown={(event) => {
                if (event.key === "ArrowRight") {
                  event.preventDefault();
                  showSubmenu();
                  requestAnimationFrame(() =>
                    submenu.current
                      ?.querySelector<HTMLButtonElement>(
                        "button:not(:disabled)",
                      )
                      ?.focus({ preventScroll: true }),
                  );
                }
              }}
            >
              <DesignIcon name="folder" />
              <span>{tr("选择项目")}</span>
              <DesignIcon
                name="chevron-right"
                className="conversation-menu-next"
              />
            </button>
            <div role="separator" className="ui-popup-separator" />
            {item(
              tr("删除对话"),
              "trash",
              () => onConversationAction?.(state.record, "delete"),
              { danger: true, disabled: disabled || running },
            )}
          </>
        )}
      </div>
      {projectMenu && conversation && (
        <div
          ref={submenu}
          className="ui-popup app-sidebar-menu app-sidebar-project-submenu"
          id={submenuId}
          data-sidebar-popup="true"
          role="menu"
          aria-label={tr("选择项目")}
          style={subPosition}
          onPointerEnter={() => {
            if (hoverTimer.current) clearTimeout(hoverTimer.current);
          }}
          onPointerLeave={hideSubmenuLater}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              setProjectMenu(false);
              choose.current?.focus({ preventScroll: true });
            } else menuKeys(event);
          }}
        >
          {search && (
            <input
              className="ui-input app-sidebar-project-search"
              type="search"
              aria-label={tr("搜索项目")}
              placeholder={tr("搜索项目…")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          <div className="app-sidebar-project-choices">
            {filtered.map((project) => (
              <button
                className="ui-popup-item app-sidebar-menu-item"
                type="button"
                role="menuitemradio"
                aria-checked={project.id === conversation.projectId}
                key={project.id}
                onClick={() =>
                  act(() => onMoveConversation?.(conversation, project.id))
                }
              >
                <DesignIcon name="folder" />
                <span className="app-sidebar-project-option">
                  <span>{project.name}</span>
                  {distinctions.get(project.id) && (
                    <small>{distinctions.get(project.id)}</small>
                  )}
                </span>
                <DesignIcon
                  className="ui-check app-sidebar-menu-check"
                  name="check"
                />
              </button>
            ))}
            {!filtered.length && (
              <p className="ui-popup-label">
                {projects.length ? tr("没有匹配的项目") : tr("暂无项目")}
              </p>
            )}
          </div>
          {conversation.projectId && (
            <>
              <div role="separator" className="ui-popup-separator" />
              <button
                className="ui-popup-item app-sidebar-menu-item"
                type="button"
                role="menuitem"
                onClick={() =>
                  act(() => onMoveConversation?.(conversation, null))
                }
              >
                <DesignIcon name="folder-x" />
                <span>{tr("移出项目")}</span>
              </button>
            </>
          )}
        </div>
      )}
    </>,
    document.body,
  );
}
