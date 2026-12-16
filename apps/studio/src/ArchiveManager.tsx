import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT } from "./localization.tsx";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  Conversation,
  Project,
  RunView,
} from "../../../packages/contracts/src/contracts.ts";
import { DesignIcon, type DesignIconName } from "./DesignIcon.tsx";
import { projectMeta } from "../../../packages/contracts/src/display-identity.ts";
import { captureAppFocus, restoreAppFocus } from "./focus-modality.ts";
import {
  archiveRecords,
  archiveTitle,
  archiveMatches,
  archiveProjectMeta,
  archiveConversationHint,
} from "./archive-records.ts";
import "./archive-manager.css";

export interface ArchiveManagerProps {
  projects: readonly Project[];
  conversations: readonly Conversation[];
  busy: boolean;
  runs?: readonly Pick<RunView, "id" | "conversationId" | "inputs">[];
  errorMessage?: string | null;
  initialProjectId?: string;
  onClose: () => void;
  onOpenConversation: (id: string) => void;
  onRestoreProject: (id: string) => unknown | Promise<unknown>;
  onRestoreConversation: (id: string) => unknown | Promise<unknown>;
  onRemoveProject: (project: Project) => unknown | Promise<unknown>;
  onDeleteConversation: (
    conversation: Conversation,
  ) => unknown | Promise<unknown>;
}

type ArchiveTab = "projects" | "conversations";
// The workbench keeps its archive surface alive. Preserve the same reading state
// across React dialog mounts without turning it into persistent project data.
let retainedView: {
  tab: ArchiveTab;
  query: string;
  expanded: Set<string>;
  searchCollapsed: Set<string>;
  scrollTop: number;
} = {
  tab: "projects",
  query: "",
  expanded: new Set(),
  searchCollapsed: new Set(),
  scrollTop: 0,
};

export function ArchiveManager({
  projects,
  conversations,
  busy,
  runs = [],
  errorMessage,
  initialProjectId,
  onClose,
  onOpenConversation,
  onRestoreProject,
  onRestoreConversation,
  onRemoveProject,
  onDeleteConversation,
}: ArchiveManagerProps) {
  const tr = useT();
  const prefix = useId(),
    dialog = useRef<HTMLDialogElement>(null),
    search = useRef<HTMLInputElement>(null),
    scroller = useRef<HTMLDivElement>(null),
    opener = useRef<HTMLElement | null>(null),
    navigating = useRef(false),
    outside = useRef(false),
    composing = useRef(false),
    alive = useRef(true),
    pendingRef = useRef(false);
  const [tab, setTab] = useState<ArchiveTab>(() =>
      initialProjectId ? "projects" : retainedView.tab,
    ),
    [query, setQuery] = useState(() =>
      initialProjectId ? "" : retainedView.query,
    ),
    [searchQuery, setSearchQuery] = useState(() =>
      initialProjectId ? "" : retainedView.query,
    ),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => {
      const values = new Set(retainedView.expanded);
      if (initialProjectId) values.add(initialProjectId);
      return values;
    }),
    [searchCollapsed, setSearchCollapsed] = useState<Set<string>>(() =>
      initialProjectId ? new Set() : new Set(retainedView.searchCollapsed),
    );
  function setScroll(top: number) {
    retainedView.scrollTop = top;
    if (scroller.current) scroller.current.scrollTop = top;
  }
  useLayoutEffect(() => {
    retainedView = {
      ...retainedView,
      tab,
      query: searchQuery,
      expanded: new Set(expanded),
      searchCollapsed: new Set(searchCollapsed),
    };
  }, [tab, searchQuery, expanded, searchCollapsed]);
  const records = useMemo(
    () => archiveRecords(projects, conversations),
    [projects, conversations],
  );
  const projectPeers = records.projects.map((record) => record.project),
    conversationPeers = records.conversations.map(
      (record) => record.conversation,
    );
  const blocked = busy || pending;
  useLayoutEffect(() => {
    alive.current = true;
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialog.current?.showModal();
    search.current?.focus({ preventScroll: true });
    if (scroller.current)
      scroller.current.scrollTop = initialProjectId
        ? 0
        : retainedView.scrollTop;
    return () => {
      alive.current = false;
      dialog.current?.close();
      if (!navigating.current && opener.current?.isConnected)
        opener.current.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (!initialProjectId) return;
    setTab("projects");
    setQuery("");
    setSearchQuery("");
    setSearchCollapsed(new Set());
    setScroll(0);
    setExpanded((previous) => new Set(previous).add(initialProjectId));
    requestAnimationFrame(() => {
      const target = dialog.current?.querySelector<HTMLButtonElement>(
        `[data-archive-project="${initialProjectId}"]`,
      );
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    });
  }, [initialProjectId]);
  const close = () => {
    if (pendingRef.current) return;
    onClose();
  };
  const navigate = (conversation: Conversation) => {
    navigating.current = true;
    onClose();
    onOpenConversation(conversation.id);
  };
  async function perform(
    action: () => unknown | Promise<unknown>,
    target: HTMLButtonElement,
  ) {
    if (busy || pendingRef.current) return;
    const focus = captureAppFocus(target);
    pendingRef.current = true;
    target.setAttribute("aria-busy", "true");
    setPending(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      if (alive.current)
        setError(
          failure instanceof Error ? failure.message : "操作未完成，请重试。",
        );
    } finally {
      pendingRef.current = false;
      target.removeAttribute("aria-busy");
      if (alive.current) {
        setPending(false);
        requestAnimationFrame(() => {
          if (!alive.current) return;
          const current = document.activeElement;
          // Do not take focus back from an editor or another control the user
          // intentionally reached while a real backend operation was pending.
          if (
            current &&
            current !== document.body &&
            current !== target &&
            current.isConnected
          )
            return;
          const replacement = target.isConnected
            ? target
            : (scroller.current?.querySelector<HTMLButtonElement>("button") ??
              search.current);
          restoreAppFocus(focus, { target: replacement });
        });
      }
    }
  }
  function action(
    label: string,
    icon: DesignIconName,
    run: () => unknown | Promise<unknown>,
    danger = false,
  ) {
    return (
      <button
        className={`ui-icon-button archive-record-action${danger ? " archive-record-remove" : ""}`}
        type="button"
        aria-label={label}
        data-tooltip={label}
        disabled={blocked}
        onClick={(event) => void perform(run, event.currentTarget)}
      >
        <DesignIcon name={icon} />
      </button>
    );
  }
  function copy(title: string, meta?: string, hint?: string) {
    return (
      <span className="archive-record-copy">
        <span className="archive-record-name" title={title}>
          {title}
        </span>
        {meta && (
          <small className="archive-record-meta" title={meta}>
            {meta}
          </small>
        )}
        {hint && <small className="archive-record-state">{tr(hint)}</small>}
      </span>
    );
  }
  function ownerMeta(
    conversation: Conversation,
    project: Project | undefined,
    peers: readonly Conversation[],
  ) {
    if (!project) return "未加入项目";
    let owner = project.name;
    const owners = new Map([[project.id, project]]);
    for (const peer of peers) {
      if (
        archiveTitle(peer).trim().toLocaleLowerCase() !==
          archiveTitle(conversation).trim().toLocaleLowerCase() ||
        peer.projectId === project.id
      )
        continue;
      const candidate = projects.find(
        (other) =>
          other.id === peer.projectId &&
          other.name.trim().toLocaleLowerCase() ===
            project.name.trim().toLocaleLowerCase(),
      );
      if (candidate) owners.set(candidate.id, candidate);
    }
    if (owners.size > 1)
      owner += " · " + projectMeta(project, [...owners.values()]);
    return owner;
  }
  function conversationRow(
    conversation: Conversation,
    project: Project | undefined,
    inherited: boolean,
    peers: readonly Conversation[],
  ) {
    const title = archiveTitle(conversation),
      hint = inherited
        ? conversation.archivedAt
          ? "已单独归档"
          : "随项目归档"
        : "";
    const detail = archiveConversationHint(conversation, peers, runs);
    const owner = inherited ? "" : ownerMeta(conversation, project, peers);
    const meta = [owner, detail].filter(Boolean).join(" · ");
    const duplicate = peers.some(
      (other) =>
        other.id !== conversation.id &&
        archiveTitle(other).trim().toLocaleLowerCase() ===
          title.trim().toLocaleLowerCase(),
    );
    const context = duplicate ? [meta, hint].filter(Boolean).join(" · ") : "";
    const suffix = context ? "，" + context : "";
    return (
      <div
        className="archive-record archive-conversation-record"
        key={conversation.id}
      >
        <button
          className="archive-record-open"
          type="button"
          aria-label={tr("查看对话 {0}{1}", title, suffix)}
          onClick={() => navigate(conversation)}
        >
          <DesignIcon name="message" />
          {copy(title, meta, hint)}
        </button>
        <div className="archive-record-actions">
          {!inherited &&
            action(tr("恢复对话 {0}{1}", title, suffix), "rotate-ccw", () =>
              onRestoreConversation(conversation.id),
            )}
          {action(
            tr("删除对话 {0}{1}", title, suffix),
            "trash",
            () => onDeleteConversation(conversation),
            true,
          )}
        </div>
      </div>
    );
  }
  let count = 0;
  const entries =
    tab === "projects"
      ? records.projects.map(({ project, conversations: children }) => {
          const meta = archiveProjectMeta(project, projectPeers),
            duplicate = projectPeers.some(
              (other) =>
                other.id !== project.id &&
                other.name.trim().toLocaleLowerCase() ===
                  project.name.trim().toLocaleLowerCase(),
            ),
            suffix = duplicate ? "，" + meta : "",
            wholeMatch = archiveMatches([project.name, meta], searchQuery),
            visible = wholeMatch
              ? children
              : children.filter((conversation) =>
                  archiveMatches(
                    [
                      archiveTitle(conversation),
                      archiveConversationHint(conversation, children, runs),
                    ],
                    searchQuery,
                  ),
                );
          if (!wholeMatch && !visible.length) return null;
          count++;
          const isExpanded = searchQuery.trim()
              ? !searchCollapsed.has(project.id)
              : expanded.has(project.id),
            childId = `${prefix}-children-${project.id}`;
          return (
            <section className="archive-project" key={project.id}>
              <div className="archive-record archive-project-record">
                <button
                  className="archive-record-open archive-project-toggle"
                  type="button"
                  data-archive-project={project.id}
                  aria-expanded={isExpanded}
                  aria-controls={childId}
                  aria-label={tr(
                    "{0}项目 {1}{2}",
                    isExpanded ? tr("收起") : tr("展开"),
                    project.name,
                    suffix,
                  )}
                  onClick={() => {
                    const change = (previous: Set<string>) => {
                      const next = new Set(previous);
                      if (next.has(project.id)) next.delete(project.id);
                      else next.add(project.id);
                      return next;
                    };
                    if (searchQuery.trim()) setSearchCollapsed(change);
                    else setExpanded(change);
                  }}
                >
                  <DesignIcon name={isExpanded ? "folder-open" : "folder"} />
                  {copy(project.name, meta)}
                  <span className="archive-project-count">
                    {children.length}
                    {tr(" 条对话")}
                  </span>
                  <DesignIcon
                    name="chevron-down"
                    className="archive-project-chevron"
                  />
                </button>
                <div className="archive-record-actions">
                  {action(
                    tr("恢复项目 {0}{1}", project.name, suffix),
                    "rotate-ccw",
                    () => onRestoreProject(project.id),
                  )}
                  {action(
                    tr("移除项目 {0}{1}", project.name, suffix),
                    "trash",
                    () => onRemoveProject(project),
                    true,
                  )}
                </div>
              </div>
              <div
                id={childId}
                className="archive-project-children"
                hidden={!isExpanded}
              >
                {visible.map((conversation) =>
                  conversationRow(conversation, project, true, children),
                )}
                {!children.length && (
                  <p className="archive-project-hint">
                    {tr("暂无已发送的对话")}
                  </p>
                )}
              </div>
            </section>
          );
        })
      : records.conversations.map(({ conversation, project }) => {
          if (
            !archiveMatches(
              [
                archiveTitle(conversation),
                ownerMeta(conversation, project, conversationPeers),
                archiveConversationHint(conversation, conversationPeers, runs),
              ],
              searchQuery,
            )
          )
            return null;
          count++;
          return conversationRow(
            conversation,
            project,
            false,
            conversationPeers,
          );
        });
  return (
    <dialog
      ref={dialog}
      className="ui-dialog archive-manager-dialog"
      aria-labelledby={`${prefix}-title`}
      aria-busy={pending || undefined}
      onCancel={(event) => {
        event.preventDefault();
        if (!composing.current) close();
      }}
      onPointerDown={(event) => {
        const b = event.currentTarget.getBoundingClientRect();
        outside.current =
          event.target === event.currentTarget &&
          (event.clientX < b.left ||
            event.clientX > b.right ||
            event.clientY < b.top ||
            event.clientY > b.bottom);
      }}
      onClick={() => {
        if (outside.current) close();
        outside.current = false;
      }}
    >
      <header className="ui-dialog-header archive-manager-header">
        <h2 id={`${prefix}-title`}>{tr("已归档")}</h2>
        <button
          className="ui-icon-button archive-manager-close"
          type="button"
          aria-label={tr("关闭归档管理")}
          disabled={pending}
          onClick={close}
        >
          <DesignIcon name="x" />
        </button>
      </header>
      <div className="archive-manager-toolbar">
        <div
          className="archive-manager-filters"
          role="group"
          aria-label={tr("归档类型")}
        >
          {(
            [
              ["projects", tr("项目"), records.projects.length],
              ["conversations", tr("对话"), records.conversations.length],
            ] as const
          ).map(([type, label, total]) => (
            <button
              className="archive-manager-filter"
              type="button"
              key={type}
              aria-pressed={tab === type}
              onClick={() => {
                setTab(type);
                setScroll(0);
              }}
            >
              <span>{label}</span>
              <span className="archive-manager-count">{total}</span>
            </button>
          ))}
        </div>
        <label className="archive-manager-search">
          <DesignIcon name="search" />
          <input
            ref={search}
            type="search"
            autoComplete="off"
            spellCheck={false}
            aria-label={tr("搜索归档内容")}
            placeholder={
              tab === "projects"
                ? tr("搜索归档项目与其中的对话…")
                : tr("搜索归档对话…")
            }
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (
                !composing.current &&
                !(event.nativeEvent as InputEvent).isComposing
              ) {
                setSearchQuery(event.target.value);
                setSearchCollapsed(new Set());
                setScroll(0);
              }
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={(event) => {
              composing.current = false;
              setQuery(event.currentTarget.value);
              setSearchQuery(event.currentTarget.value);
              setSearchCollapsed(new Set());
              setScroll(0);
            }}
          />
        </label>
      </div>
      {(error || errorMessage) && (
        <ErrorNotice
          error={error || errorMessage}
          className="archive-manager-error"
          role="alert"
        />
      )}
      <div
        className="archive-manager-body"
        ref={scroller}
        onScroll={(event) => {
          retainedView.scrollTop = event.currentTarget.scrollTop;
        }}
      >
        <div className="archive-manager-list" aria-label={tr("归档记录")}>
          {entries}
        </div>
        {!count && (
          <p className="archive-manager-empty" role="status">
            {searchQuery.trim()
              ? tab === "projects"
                ? tr("没有匹配的归档项目或对话")
                : tr("没有匹配的归档对话")
              : tab === "projects"
                ? tr("暂无归档项目")
                : tr("暂无单独归档的对话")}
          </p>
        )}
      </div>
    </dialog>
  );
}
