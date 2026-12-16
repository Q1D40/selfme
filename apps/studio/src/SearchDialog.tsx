import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT } from "./localization.tsx";
import { useAppClient } from "./runtime.tsx";
import type { DesktopAPI } from "../../../packages/contracts/src/contracts.ts";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type {
  Conversation,
  Project,
  RunView,
  SearchFilter,
  SearchMessageTarget,
  WorkspaceSearchResult,
  WorkspaceSearchPage,
} from "../../../packages/contracts/src/contracts.ts";
export type { SearchMessageTarget } from "../../../packages/contracts/src/contracts.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import "./global-search.css";

export interface SearchDialogProps {
  open: boolean;
  revision?: number;
  onClose: () => void;
  projects: readonly Project[];
  conversations: readonly Conversation[];
  runs: readonly RunView[];
  onConversation: (id: string) => void;
  onProject: (id: string) => void;
  onNewConversation: () => void;
  onOpenFolder: () => void;
  onMessage?: (target: SearchMessageTarget) => void;
  search?: (
    query: string,
    filter: SearchFilter,
    offset: number,
  ) => Promise<WorkspaceSearchPage>;
}

type Filter = SearchFilter;
type SearchResult = WorkspaceSearchResult;
async function searchDatabase(
  client: DesktopAPI,
  query: string,
  filter: SearchFilter,
  offset: number,
): Promise<WorkspaceSearchPage> {
  const reply = await client.send({
    type: "search",
    query,
    filter,
    offset,
    limit: 60,
  });
  if (!reply.ok) throw new Error(reply.error);
  if (!reply.value.search) throw new Error("没有取得搜索结果，请重试。");
  return reply.value.search;
}
const filters: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "projects", label: "项目" },
  { id: "conversations", label: "对话" },
  { id: "content", label: "内容" },
];
export function SearchDialog({
  open,
  revision = 0,
  onClose,
  onConversation,
  onProject,
  onNewConversation,
  onOpenFolder,
  onMessage,
  search: customSearch,
}: SearchDialogProps) {
  const tr = useT();
  const client = useAppClient();
  const search = useMemo(
    () =>
      customSearch ??
      ((query: string, filter: SearchFilter, offset: number) =>
        searchDatabase(client, query, filter, offset)),
    [client, customSearch],
  );
  const prefix = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(true);
  const composing = useRef(false);
  const outsidePointer = useRef(false);
  const resultButtons = useRef(new Map<string, HTMLButtonElement>());
  const [query, setQuery] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [page, setPage] = useState<WorkspaceSearchPage | null>(null);
  const [pending, setPending] = useState(false),
    [loadingMore, setLoadingMore] = useState(false),
    [error, setError] = useState("");
  const generation = useRef(0),
    loadingMoreRef = useRef(false);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null),
    refreshing = useRef(false),
    refreshDirty = useRef(false),
    seenRevision = useRef(revision),
    visiblePage = useRef(page),
    refreshScope = useRef({ open, query: searchQuery.trim(), filter, search });
  visiblePage.current = page;
  refreshScope.current = { open, query: searchQuery.trim(), filter, search };

  function refreshResults() {
    const scope = refreshScope.current,
      current = visiblePage.current;
    if (
      !scope.open ||
      !scope.query ||
      !current ||
      current.query !== scope.query ||
      current.filter !== scope.filter
    )
      return;
    refreshDirty.current = true;
    if (refreshTimer.current !== null || refreshing.current) return;
    refreshTimer.current = setTimeout(async () => {
      refreshTimer.current = null;
      if (loadingMoreRef.current) return;
      const scope = refreshScope.current,
        current = visiblePage.current,
        token = generation.current;
      if (
        !scope.open ||
        !current ||
        current.query !== scope.query ||
        current.filter !== scope.filter
      )
        return;
      refreshDirty.current = false;
      refreshing.current = true;
      try {
        let updated = await scope.search(scope.query, scope.filter, 0);
        const results = updated.results.slice(),
          keys = new Set(results.map((item) => item.key));
        // Keep the already loaded window, including pages the user requested.
        while (
          results.length < current.results.length &&
          updated.nextOffset !== null
        ) {
          if (generation.current !== token) return;
          const offset = updated.nextOffset;
          updated = await scope.search(scope.query, scope.filter, offset);
          for (const item of updated.results)
            if (!keys.has(item.key)) {
              keys.add(item.key);
              results.push(item);
            }
          if (updated.nextOffset !== null && updated.nextOffset <= offset)
            throw new Error("搜索分页没有继续前进。");
        }
        if (generation.current === token) {
          if (
            loadingMoreRef.current ||
            (visiblePage.current &&
              visiblePage.current.results.length > current.results.length &&
              updated.nextOffset !== null)
          ) {
            refreshDirty.current = true;
            return;
          }
          setPage((previous) => {
            if (
              !previous ||
              previous.query !== scope.query ||
              previous.filter !== scope.filter
            )
              return previous;
            if (
              previous.results.length > current.results.length &&
              updated.nextOffset !== null
            ) {
              refreshDirty.current = true;
              return previous;
            }
            return { ...updated, offset: 0, results };
          });
          setError("");
        }
      } catch {
        if (generation.current === token)
          setError("搜索结果更新失败，当前仍显示上次结果。");
      } finally {
        refreshing.current = false;
        if (refreshDirty.current) refreshResults();
      }
    }, 220);
  }
  const groups = useMemo(() => {
    const current =
      page?.query === searchQuery.trim() && page.filter === filter
        ? page.results
        : [];
    return (
      [
        ["projects", "项目"],
        ["conversations", "对话"],
        ["content", "内容"],
      ] as const
    )
      .map(([group, label]) => ({
        label,
        items: current.filter((result) => result.group === group),
      }))
      .filter((group) => group.items.length);
  }, [page, searchQuery, filter]);
  useEffect(() => {
    const token = ++generation.current;
    if (refreshTimer.current !== null) clearTimeout(refreshTimer.current);
    refreshTimer.current = null;
    refreshDirty.current = false;
    setPage(null);
    setError("");
    setLoadingMore(false);
    loadingMoreRef.current = false;
    if (!open || !searchQuery.trim()) {
      setPending(false);
      return;
    }
    setPending(true);
    const timer = setTimeout(() => {
      search(searchQuery.trim(), filter, 0)
        .then((result) => {
          if (generation.current === token) setPage(result);
        })
        .catch((failure) => {
          if (generation.current === token)
            setError(
              failure instanceof Error
                ? failure.message
                : "搜索未完成，请重试。",
            );
        })
        .finally(() => {
          if (generation.current === token) setPending(false);
        });
    }, 120);
    return () => {
      clearTimeout(timer);
      if (refreshTimer.current !== null) clearTimeout(refreshTimer.current);
      refreshTimer.current = null;
      refreshDirty.current = false;
      if (generation.current === token) generation.current++;
    };
  }, [open, searchQuery, filter, search]);
  useEffect(() => {
    if (seenRevision.current === revision) return;
    seenRevision.current = revision;
    refreshResults();
  }, [revision]);
  useEffect(() => {
    if (refreshDirty.current && !refreshing.current) refreshResults();
  }, [page]);
  async function loadMore() {
    if (!page || page.nextOffset === null || loadingMoreRef.current) return;
    const token = generation.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setError("");
    try {
      const next = await search(page.query, page.filter, page.nextOffset);
      if (generation.current === token)
        setPage((previous) => {
          if (
            !previous ||
            previous.query !== next.query ||
            previous.filter !== next.filter
          )
            return previous;
          const keys = new Set(previous.results.map((result) => result.key));
          return {
            ...next,
            offset: 0,
            results: [
              ...previous.results,
              ...next.results.filter((result) => !keys.has(result.key)),
            ],
          };
        });
    } catch (failure) {
      if (generation.current === token)
        setError(
          failure instanceof Error ? failure.message : "搜索未完成，请重试。",
        );
    } finally {
      if (generation.current === token) {
        setLoadingMore(false);
        loadingMoreRef.current = false;
        if (refreshDirty.current) refreshResults();
      }
    }
  }
  const results = groups.flatMap((group) => group.items);
  const resultIndices = new Map(
    results.map((result, index) => [result.key, index]),
  );
  const selectedIndex =
    query.trim() && results.length
      ? Math.max(
          0,
          results.findIndex((item) => item.key === selectedKey),
        )
      : -1;
  const selected = results[selectedIndex];

  useLayoutEffect(() => {
    if (open) {
      opener.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      restoreFocus.current = true;
      composing.current = false;
      setQuery("");
      setSearchQuery("");
      setFilter("all");
      setSelectedKey(null);
      if (!dialog.current?.open) dialog.current?.showModal();
      input.current?.focus({ preventScroll: true });
    } else if (dialog.current?.open) dialog.current.close();
  }, [open]);

  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [searchQuery, filter]);

  function close() {
    restoreFocus.current = true;
    dialog.current?.close();
    onClose();
  }
  function navigate(action: () => void) {
    restoreFocus.current = false;
    dialog.current?.close();
    onClose();
    action();
  }
  function activate(result: SearchResult) {
    if (result.kind === "project" && result.projectId)
      navigate(() => onProject(result.projectId!));
    else if (result.message && onMessage)
      navigate(() => onMessage(result.message!));
    else if (result.conversationId)
      navigate(() => onConversation(result.conversationId!));
  }
  function keyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (
      composing.current ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (
      event.target === input.current &&
      ["ArrowDown", "ArrowUp", "Enter"].includes(event.key)
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Enter") {
        if (selected) activate(selected);
      } else if (results.length) {
        const index =
          (selectedIndex +
            (event.key === "ArrowDown" ? 1 : -1) +
            results.length) %
          results.length;
        setSelectedKey(results[index].key);
        resultButtons.current
          .get(results[index].key)
          ?.scrollIntoView({ block: "nearest" });
      }
    }
  }
  const outside = (clientX: number, clientY: number) => {
    const bounds = dialog.current?.getBoundingClientRect();
    return (
      !!bounds &&
      (clientX < bounds.left ||
        clientX > bounds.right ||
        clientY < bounds.top ||
        clientY > bounds.bottom)
    );
  };

  return (
    <dialog
      ref={dialog}
      className="ui-dialog global-search-dialog selfme-search-dialog"
      aria-labelledby={`${prefix}-title`}
      onKeyDown={keyDown}
      onCancel={(event) => {
        event.preventDefault();
        if (!composing.current) close();
      }}
      onClose={() => {
        composing.current = false;
        if (restoreFocus.current && opener.current?.isConnected)
          opener.current.focus({ preventScroll: true });
      }}
      onPointerDown={(event) => {
        outsidePointer.current =
          event.target === dialog.current &&
          outside(event.clientX, event.clientY);
      }}
      onClick={(event) => {
        if (
          outsidePointer.current &&
          event.target === dialog.current &&
          outside(event.clientX, event.clientY)
        )
          close();
        outsidePointer.current = false;
      }}
    >
      <header className="global-search-head">
        <h1 className="global-search-sr-only" id={`${prefix}-title`}>
          {tr("搜索")}
        </h1>
        <DesignIcon name="search" />
        <input
          className="global-search-input"
          ref={input}
          type="search"
          value={query}
          placeholder={tr("搜索项目与对话…")}
          aria-label={tr("搜索项目与对话")}
          maxLength={500}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={!!query.trim() && !!results.length}
          aria-controls={`${prefix}-results`}
          aria-activedescendant={
            selected ? `${prefix}-result-${selectedIndex}` : undefined
          }
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value);
            if (
              !composing.current &&
              !(event.nativeEvent as InputEvent).isComposing
            ) {
              setSearchQuery(event.target.value);
              setSelectedKey(null);
            }
          }}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            setQuery(event.currentTarget.value);
            setSearchQuery(event.currentTarget.value);
            setSelectedKey(null);
          }}
        />
        {query && (
          <button
            className="ui-icon-button global-search-clear"
            type="button"
            aria-label={tr("清空搜索")}
            title={tr("清空搜索")}
            onClick={() => {
              setQuery("");
              setSearchQuery("");
              setSelectedKey(null);
              input.current?.focus({ preventScroll: true });
            }}
          >
            <DesignIcon name="x" />
          </button>
        )}
        <button
          className="ui-button ui-button--ghost ui-button--small global-search-close"
          type="button"
          aria-label={tr("关闭搜索")}
          onClick={close}
        >
          Esc
        </button>
      </header>
      <div className="global-search-body" ref={body}>
        {!query.trim() && (
          <div
            id={`${prefix}-results`}
            role="listbox"
            aria-label={tr("搜索结果")}
            hidden
          />
        )}
        {query.trim() ? (
          <>
            <div
              className="global-search-results"
              id={`${prefix}-results`}
              role="listbox"
              aria-label={
                filter === "content" ? tr("内容搜索结果") : tr("搜索结果")
              }
            >
              {groups.map((group) => (
                <section
                  className="global-search-group"
                  role="group"
                  aria-label={tr(group.label)}
                  key={group.label}
                >
                  {filter === "all" && <h2>{tr(group.label)}</h2>}
                  {group.items.map((result) => {
                    const index = resultIndices.get(result.key)!;
                    return (
                      <button
                        className={`global-search-result${selected?.key === result.key ? " global-search-selected" : ""}`}
                        type="button"
                        role="option"
                        tabIndex={-1}
                        aria-selected={selected?.key === result.key}
                        id={`${prefix}-result-${index}`}
                        key={result.key}
                        title={[
                          result.title,
                          result.meta,
                          result.snippet,
                          result.archived ? tr("已归档") : "",
                        ]
                          .filter(Boolean)
                          .join("\n")}
                        ref={(node) => {
                          if (node) resultButtons.current.set(result.key, node);
                          else resultButtons.current.delete(result.key);
                        }}
                        onClick={() => activate(result)}
                        onPointerMove={() => setSelectedKey(result.key)}
                      >
                        <span className="global-search-result-icon">
                          <DesignIcon
                            name={
                              result.kind === "project" ? "folder" : "message"
                            }
                          />
                        </span>
                        <span className="global-search-result-copy">
                          <span className="global-search-result-heading">
                            <span className="global-search-result-title">
                              {result.title}
                            </span>
                            {result.archived && (
                              <span className="global-search-archive">
                                {tr("已归档")}
                              </span>
                            )}
                          </span>
                          {result.meta && (
                            <span className="global-search-result-meta">
                              {result.meta}
                            </span>
                          )}
                          {result.snippet && (
                            <span className="global-search-result-snippet">
                              {result.snippet}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </section>
              ))}
            </div>
            {pending && (
              <p className="global-search-empty" role="status">
                {tr("正在搜索…")}
              </p>
            )}
            {error && (
              <ErrorNotice
                error={error}
                className="global-search-empty global-search-error"
                role="alert"
              />
            )}
            {page?.nextOffset !== null &&
              page?.nextOffset !== undefined &&
              !pending && (
                <button
                  className="global-search-load-more"
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                >
                  {loadingMore ? tr("正在加载…") : tr("加载更多")}
                </button>
              )}
            {!results.length && !pending && !error && !composing.current && (
              <p className="global-search-empty" role="status">
                {filter === "projects"
                  ? tr("没有匹配的项目")
                  : filter === "conversations"
                    ? tr("没有匹配的对话")
                    : filter === "content"
                      ? tr("没有匹配的内容")
                      : tr("没有匹配的项目、对话或内容")}
              </p>
            )}
          </>
        ) : (
          <div
            className="global-search-actions"
            role="group"
            aria-label={tr("新建")}
          >
            <button
              className="global-search-action"
              type="button"
              aria-label={tr("新对话")}
              aria-describedby={`${prefix}-new-conversation-description`}
              onClick={() => navigate(onNewConversation)}
            >
              <span className="global-search-action-icon">
                <DesignIcon name="message" />
              </span>
              <span className="global-search-action-copy">
                <span className="global-search-action-title">
                  {tr("新对话")}
                </span>
                <span
                  className="global-search-action-description"
                  id={`${prefix}-new-conversation-description`}
                >
                  {tr("从一个问题或想法开始")}
                </span>
              </span>
              <DesignIcon
                name="compose"
                className="global-search-action-create"
              />
            </button>
            <button
              className="global-search-action"
              type="button"
              aria-label={tr("打开文件夹")}
              aria-describedby={`${prefix}-open-folder-description`}
              onClick={() => navigate(onOpenFolder)}
            >
              <span className="global-search-action-icon">
                <DesignIcon name="folder" />
              </span>
              <span className="global-search-action-copy">
                <span className="global-search-action-title">
                  {tr("打开文件夹")}
                </span>
                <span
                  className="global-search-action-description"
                  id={`${prefix}-open-folder-description`}
                >
                  {tr("从文件夹开始一个项目")}
                </span>
              </span>
              <DesignIcon
                name="folder-open"
                className="global-search-action-create"
              />
            </button>
          </div>
        )}
      </div>
      <footer className="global-search-bottom">
        <div
          className="global-search-filters"
          role="group"
          aria-label={tr("搜索类型")}
        >
          {filters.map((option) => (
            <button
              className="global-search-filter"
              type="button"
              aria-pressed={filter === option.id}
              title={
                option.id === "content"
                  ? tr("搜索全部已保存的消息内容")
                  : undefined
              }
              key={option.id}
              onClick={() => {
                setFilter(option.id);
                setSelectedKey(null);
                input.current?.focus({ preventScroll: true });
              }}
            >
              {tr(option.label)}
            </button>
          ))}
        </div>
      </footer>
    </dialog>
  );
}
