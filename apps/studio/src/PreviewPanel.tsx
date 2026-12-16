import { useT } from "./localization.tsx";
import {
  useCallback,
  lazy,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import type { ComposerReferenceSource } from "../../../packages/contracts/src/composer-references.ts";
import {
  ComposerQuoteSelection,
  quoteExcerpt,
} from "./ComposerQuoteSelection.tsx";
import { previewRange, previewReference } from "./preview-quote.ts";
import type { ResourceView } from "../../../packages/contracts/src/contracts.ts";
import {
  resourceExtension,
  type ResourceFileSource,
} from "../../../packages/contracts/src/resource-preview.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { Markdown } from "./components.tsx";
import "./preview-panel.css";
import { CodePreview, type CodePreviewProps } from "./CodePreview.tsx";
import { WebPreview, type WebPreviewDocument } from "./WebPreview.tsx";
import { previewTabLabel, previewTabScroll } from "./preview-documents.ts";
import { FilePath } from "./FilePath.tsx";
import { ArchivePreview, AssetPreview } from "./AssetPreview.tsx";
import { ResourcePreviewNotice } from "./ResourcePreviewNotice.tsx";
import {
  copyResourceText,
  localResourceActions,
  ResourceMenu,
  type ResourceMenuAction,
  type RunFileAction,
} from "./ResourceMenu.tsx";
import { TextPreviewFind } from "./TextPreviewFind.tsx";
import type { DataFormat } from "./DataPreview.tsx";
import "./resource-preview.css";
export type { WebPreviewDocument } from "./WebPreview.tsx";

const DataPreview = lazy(() => import("./DataPreview.tsx"));
const dataFormats = new Set<string>([
  "csv",
  "tsv",
  "json",
  "jsonl",
  "ndjson",
  "yaml",
  "yml",
]);

export type PreviewDocument = (
  | (Extract<ResourceView, { kind: "markdown" | "text" }> & {
      operation?: CodePreviewProps["operation"];
      filePath?: string;
      locateRequest?: number;
    })
  | {
      kind: "notice";
      title: string;
      path: string;
      message?: string;
      request?: symbol;
      selectAttachment?: () => Promise<void>;
    }
  | WebPreviewDocument
  | Extract<ResourceView, { kind: "asset" | "archive" }>
  | {
      kind: "diff";
      title: string;
      path: string;
      content: string;
      truncated: boolean;
      baseUrl: string;
      filePath: string;
    }
) & {
  sampleFile?: boolean;
  workflowReceipt?: boolean;
  projectRoots?: readonly string[];
  filePath?: string;
  localSource?: ResourceFileSource;
  localFileKind?: "file" | "folder";
  currentFile?: Exclude<
    ResourceFileSource,
    { kind: "skill-folder" | "plugin-folder" }
  >;
};

function tabGlyph(tab: PreviewDocument) {
  if (tab.kind === "web") return "app-window";
  if (tab.kind === "markdown") return "book";
  if (tab.kind === "archive") return "archive";
  if (tab.kind === "asset" && tab.format === "image") return "image";
  if (tab.kind === "asset" && ["audio", "video"].includes(tab.format))
    return "play";
  return "file";
}

export interface PreviewPanelProps {
  panelId?: string;
  /** The enclosing document reader supplies its own title and navigation. */
  embedded?: boolean;
  tabs: readonly PreviewDocument[];
  activePath: string | null;
  maximized: boolean;
  /** Collapsing hides native guests without discarding the opened page. */
  visible?: boolean;
  onReloadWeb?: (document: WebPreviewDocument) => Promise<void>;
  onOpenExternal?: (url: string) => void | Promise<void>;
  onNotice?: (message: string, kind?: "error") => void;
  onFileAction?: RunFileAction;
  onQuote?: (reference: ComposerReferenceSource) => void;
  quoteProjectId?: string;
  onOpenCurrent?: (
    source: NonNullable<PreviewDocument["currentFile"]>,
  ) => Promise<void>;
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
  onCollapse: () => void;
  onToggleMaximize: () => void;
  /** The local base path is passed separately from the Markdown URL base. */
  onFollowLink: (href: string, basePath: string) => void;
}

/** Controlled contents of the workbench preview; the application owns its layout. */
export function PreviewPanel({
  panelId = "preview-panel",
  embedded = false,
  tabs,
  activePath,
  maximized,
  visible = true,
  onReloadWeb,
  onOpenExternal,
  onNotice,
  onFileAction,
  onQuote,
  quoteProjectId,
  onOpenCurrent,
  onSelect,
  onClose,
  onCollapse,
  onToggleMaximize,
  onFollowLink,
}: PreviewPanelProps) {
  const tr = useT();
  const prefix = useId();
  const active = tabs.find((tab) => tab.path === activePath) ?? tabs[0] ?? null;
  const selectedPath = active?.path ?? null;
  const selectedIndex = tabs.findIndex((tab) => tab.path === selectedPath);
  const pathPeers = tabs
    .filter((tab) => tab.kind === "text" || tab.kind === "diff")
    .map((tab) => (tab.kind === "web" ? tab.path : (tab.filePath ?? tab.path)));
  const panel = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const overflowButton = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const scrollNode = useRef<HTMLDivElement | null>(null);
  const positions = useRef(
    new Map<
      string,
      {
        top: number;
        left: number;
        codeTop?: number;
        codeLeft?: number;
        locateRequest?: number;
      }
    >(),
  );
  const focusSelected = useRef(false);
  const closedMenuIndex = useRef<number | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [webLocations, setWebLocations] = useState<Record<string, string>>({});
  const updateWebLocation = useCallback((id: string, url: string) => {
    setWebLocations((old) => {
      if (old[id] === url || (!url && !(id in old))) return old;
      const next = { ...old };
      if (url) next[id] = url;
      else delete next[id];
      return next;
    });
  }, []);
  const [menuPosition, setMenuPosition] = useState({
    top: 0,
    right: 12,
    maxHeight: 320,
  });

  const attachScroll = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node && selectedPath && scrollNode.current) {
        positions.current.set(selectedPath, {
          ...positions.current.get(selectedPath),
          top: scrollNode.current.scrollTop,
          left: scrollNode.current.scrollLeft,
        });
      }
      scrollNode.current = node;
      if (node && selectedPath) {
        const position = positions.current.get(selectedPath);
        node.scrollTop = position?.top ?? 0;
        node.scrollLeft = position?.left ?? 0;
      }
    },
    [selectedPath],
  );

  function prepareCode(root: HTMLElement) {
    if (
      !selectedPath ||
      !active ||
      (active.kind !== "text" && active.kind !== "diff")
    )
      return;
    const code = root.querySelector<HTMLElement>(".code-preview-scroll");
    if (!code) return;
    const position = positions.current.get(selectedPath);
    code.scrollTop = position?.codeTop ?? 0;
    code.scrollLeft = position?.codeLeft ?? 0;
    const request = active.kind === "text" ? active.locateRequest : undefined;
    const located =
      request &&
      request !== position?.locateRequest &&
      window.SelfMeCodePreview.locate(root);
    positions.current.set(selectedPath, {
      top: position?.top ?? 0,
      left: position?.left ?? 0,
      codeTop: code.scrollTop,
      codeLeft: code.scrollLeft,
      locateRequest: located ? request : position?.locateRequest,
    });
  }

  const ensureActiveVisible = useCallback(() => {
    const button = selectedPath ? buttons.current.get(selectedPath) : null;
    const tab = button?.parentElement,
      viewport = strip.current;
    if (!tab || !viewport || !viewport.clientWidth) return;
    const bounds = viewport.getBoundingClientRect(),
      item = tab.getBoundingClientRect();
    const left = bounds.left + viewport.clientLeft;
    viewport.scrollLeft = previewTabScroll(
      left,
      left + viewport.clientWidth,
      item.left,
      item.right,
      viewport.scrollLeft,
      Math.max(0, viewport.scrollWidth - viewport.clientWidth),
    );
  }, [selectedPath]);

  useLayoutEffect(() => {
    const valid = new Set(tabs.map((tab) => tab.path));
    for (const path of positions.current.keys())
      if (!valid.has(path)) positions.current.delete(path);
    const button = selectedPath ? buttons.current.get(selectedPath) : null;
    ensureActiveVisible();
    if (focusSelected.current && button) {
      focusSelected.current = false;
      button.focus({ preventScroll: true });
    }
  }, [tabs, selectedPath, menuOpen, overflowing, visible, ensureActiveVisible]);

  useLayoutEffect(() => {
    const measure = () => {
      if (!strip.current) return setOverflowing(false);
      const reserved = overflowButton.current
        ? overflowButton.current.offsetWidth + 4
        : 0;
      setOverflowing(
        strip.current.scrollWidth > strip.current.clientWidth + reserved + 1,
      );
      ensureActiveVisible();
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (strip.current) observer.observe(strip.current);
    if (panel.current) observer.observe(panel.current);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [tabs, overflowing, ensureActiveVisible]);

  useLayoutEffect(() => {
    if (visible && scrollNode.current) prepareCode(scrollNode.current);
  }, [
    visible,
    selectedPath,
    active?.kind === "text" ? active.locateRequest : undefined,
  ]);

  useEffect(() => {
    if (!overflowing || !tabs.length) {
      setMenuOpen(false);
      if (menuOpen) {
        closedMenuIndex.current = null;
        const button = selectedPath ? buttons.current.get(selectedPath) : null;
        button?.focus({ preventScroll: true });
      }
    }
  }, [overflowing, tabs.length, selectedPath, menuOpen]);

  useLayoutEffect(() => {
    if (!menuOpen || closedMenuIndex.current === null) return;
    const items = menu.current?.querySelectorAll<HTMLButtonElement>(
      ".preview-menu-close",
    );
    items?.[Math.min(closedMenuIndex.current, items.length - 1)]?.focus({
      preventScroll: true,
    });
    closedMenuIndex.current = null;
  }, [tabs, menuOpen]);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const place = () => {
      const bounds = overflowButton.current?.getBoundingClientRect();
      if (!bounds) return;
      const top = bounds.bottom + 6;
      setMenuPosition({
        top,
        right: Math.max(12, window.innerWidth - bounds.right),
        maxHeight: Math.max(48, window.innerHeight - top - 12),
      });
    };
    place();
    menu.current
      ?.querySelector<HTMLButtonElement>('[aria-checked="true"]')
      ?.focus({ preventScroll: true });
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !menu.current?.contains(event.target) &&
        !overflowButton.current?.contains(event.target)
      )
        setMenuOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [menuOpen]);

  function select(path: string) {
    focusSelected.current = true;
    setMenuOpen(false);
    onSelect(path);
    buttons.current.get(path)?.focus({ preventScroll: true });
  }

  function close(path: string, fromMenu = false) {
    if (fromMenu)
      closedMenuIndex.current = tabs.findIndex((tab) => tab.path === path);
    else focusSelected.current = true;
    onClose(path);
  }

  function tabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (
      !["ArrowLeft", "ArrowRight", "Home", "End", "Delete"].includes(event.key)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Delete") return close(tabs[index].path);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) %
            tabs.length;
    select(tabs[next].path);
  }

  function menuKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      event.stopPropagation();
      setMenuOpen(false);
      overflowButton.current?.focus({ preventScroll: true });
      return;
    }
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const items = Array.from(
      menu.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitemradio"]',
      ) ?? [],
    );
    const index = items.findIndex(
      (item) =>
        item === document.activeElement ||
        item.parentElement?.contains(document.activeElement),
    );
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
            items.length;
    items[next]?.focus({ preventScroll: true });
  }

  const resourceActions: ResourceMenuAction[] = [];
  const quoteSource =
    active && onQuote
      ? previewReference(
          active,
          quoteProjectId,
          undefined,
          undefined,
          webLocations[active.path],
        )
      : undefined;
  if (quoteSource && onQuote)
    resourceActions.push({
      label: "引用到对话",
      icon: "link",
      run: () => onQuote(quoteSource),
    });
  if (active?.kind === "web") {
    const url = webLocations[active.path] || active.url;
    if (url && active.service?.state !== "stopped") {
      if (onOpenExternal)
        resourceActions.push({
          label: "在浏览器打开",
          icon: "external",
          run: () => onOpenExternal(url),
        });
      if (!active.filePath)
        resourceActions.push({
          label: "复制网址",
          icon: "link",
          run: () => copyResourceText(url, onNotice),
        });
    }
  }
  let attachmentAction: ResourceMenuAction | undefined;
  if (active?.localSource) {
    const actual = active.filePath ?? active.path;
    const fileActions = localResourceActions(
      actual,
      active.localFileKind ?? "file",
      active.localSource,
      onFileAction,
      onNotice,
      "fileStamp" in active ? active.fileStamp : undefined,
    );
    resourceActions.push(...fileActions);
    // The primary action for a file without an inline viewer is either opening or revealing it.
    if (active.kind === "notice" && onFileAction)
      attachmentAction = fileActions[0];
  }
  if (active?.kind === "notice" && active.selectAttachment)
    attachmentAction = {
      label: "重新选择附件",
      icon: "folder-open",
      run: active.selectAttachment,
    };
  if (
    active?.kind === "diff" ||
    (active?.kind === "text" && active.currentFile)
  )
    resourceActions.push({
      label: active.kind === "diff" ? "复制差异" : "复制内容",
      icon: "copy",
      run: () => copyResourceText(active.content, onNotice),
    });
  if (active?.currentFile && onOpenCurrent)
    resourceActions.push({
      label: "打开当前文件",
      icon: "file",
      run: () => onOpenCurrent(active.currentFile!),
    });
  function openSystem(source?: ResourceFileSource) {
    if (!source || !onFileAction) return;
    void onFileAction({ source, action: "open" }).catch((error: unknown) => {
      onNotice?.(
        error instanceof Error ? error.message : "系统应用未能打开此文件。",
        "error",
      );
    });
  }

  return (
    <aside
      className="preview-panel selfme-preview-panel"
      id={panelId}
      ref={panel}
      aria-label={tr("预览")}
      data-maximized={maximized}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          (!document.querySelector("dialog[open]") ||
            !!event.currentTarget.closest("dialog[open]"))
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (maximized) onToggleMaximize();
          else onCollapse();
        }
      }}
    >
      {!embedded && (
        <header className="preview-toolbar">
          {tabs.length ? (
            <div
              className="preview-tabs"
              ref={strip}
              role="tablist"
              aria-label={tr("打开的预览")}
            >
              {tabs.map((tab, index) => {
                const label = previewTabLabel(tab, tabs, tr);
                return (
                  <div
                    className="preview-tab"
                    role="presentation"
                    key={tab.path}
                    data-active={tab.path === selectedPath}
                  >
                    <button
                      className="preview-tab-button"
                      type="button"
                      role="tab"
                      id={`${prefix}-tab-${index}`}
                      aria-selected={tab.path === selectedPath}
                      aria-controls={`${prefix}-body`}
                      tabIndex={tab.path === selectedPath ? 0 : -1}
                      aria-label={label.accessible}
                      title={label.tooltip}
                      ref={(node) => {
                        if (node) buttons.current.set(tab.path, node);
                        else buttons.current.delete(tab.path);
                      }}
                      onClick={() => select(tab.path)}
                      onKeyDown={(event) => tabKey(event, index)}
                    >
                      <DesignIcon name={tabGlyph(tab)} />
                      <span className="preview-tab-label">
                        <span className="preview-tab-name">{label.title}</span>
                        {label.parent && (
                          <small className="preview-tab-parent">
                            · {label.parent}
                          </small>
                        )}
                        {label.version && (
                          <small className="preview-tab-version">
                            {label.version}
                          </small>
                        )}
                      </span>
                    </button>
                    <button
                      className="ui-icon-button preview-tab-close"
                      type="button"
                      aria-label={tr("关闭{0}标签", label.accessible)}
                      data-tooltip={tr("关闭标签")}
                      onClick={() => close(tab.path)}
                    >
                      <DesignIcon name="x" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <h2 className="preview-placeholder">{tr("预览")}</h2>
          )}
          <div className="preview-actions">
            {overflowing && tabs.length > 0 && (
              <button
                className="ui-icon-button"
                type="button"
                ref={overflowButton}
                data-tooltip={tr("所有预览标签")}
                aria-label={tr("所有预览标签")}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-controls={`${prefix}-menu`}
                onClick={() => setMenuOpen((open) => !open)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    setMenuOpen(true);
                  }
                }}
              >
                <DesignIcon name="chevron-down" />
              </button>
            )}
            <ResourceMenu
              key={selectedPath}
              actions={resourceActions}
              onNotice={onNotice}
            />
            <button
              className="ui-icon-button"
              type="button"
              data-tooltip={maximized ? tr("恢复") : tr("放大")}
              aria-label={maximized ? tr("恢复") : tr("放大")}
              aria-pressed={maximized}
              onClick={onToggleMaximize}
            >
              <DesignIcon name={maximized ? "contract" : "expand"} />
            </button>
            <button
              className="ui-icon-button"
              type="button"
              data-tooltip={tr("收起预览")}
              aria-label={tr("收起预览")}
              onClick={onCollapse}
            >
              <DesignIcon name="x" />
            </button>
          </div>
        </header>
      )}
      <div
        className="preview-body"
        id={`${prefix}-body`}
        role={embedded ? "region" : "tabpanel"}
        tabIndex={0}
        aria-labelledby={
          !embedded && selectedIndex >= 0
            ? `${prefix}-tab-${selectedIndex}`
            : undefined
        }
        aria-label={
          embedded ? active?.title : active ? undefined : tr("预览内容")
        }
      >
        {active?.kind === "notice" && (
          <ResourcePreviewNotice
            message={active.message}
            folder={active.localFileKind === "folder"}
            label={attachmentAction?.label}
            icon={attachmentAction?.icon}
            onOpen={
              attachmentAction
                ? () => {
                    Promise.resolve()
                      .then(attachmentAction.run)
                      .catch((err) =>
                        onNotice?.(
                          err instanceof Error
                            ? err.message
                            : "操作未能完成，请重试。",
                          "error",
                        ),
                      );
                  }
                : undefined
            }
          />
        )}
        {tabs
          .filter((tab): tab is WebPreviewDocument => tab.kind === "web")
          .map((tab) => (
            <div
              key={tab.path}
              className="content-web-tab"
              hidden={tab.path !== selectedPath || !visible}
            >
              <WebPreview
                document={tab}
                visible={visible && tab.path === selectedPath}
                onReload={onReloadWeb}
                onOpenExternal={onOpenExternal}
                onNotice={onNotice}
                onLocationChange={updateWebLocation}
              />
            </div>
          ))}
        {tabs.flatMap((tab) => {
          if (tab.kind !== "asset" && tab.kind !== "archive") return [];
          const showing = visible && tab.path === selectedPath;
          return (
            <div className="content-file-tab" key={tab.path} hidden={!showing}>
              {tab.kind === "asset" ? (
                <AssetPreview
                  key={tab.previewUrl || tab.path}
                  asset={tab}
                  visible={showing}
                  onQuotePage={
                    showing && !tab.sampleFile && onQuote
                      ? (page, text) => {
                          const ref = previewReference(
                            tab,
                            quoteProjectId,
                            tr("第 {0} 页", page),
                            quoteExcerpt(text),
                          );
                          if (ref) onQuote(ref);
                        }
                      : undefined
                  }
                  onOpen={
                    tab.localSource && onFileAction
                      ? () => openSystem(tab.localSource)
                      : undefined
                  }
                />
              ) : (
                <ArchivePreview archive={tab} />
              )}
            </div>
          );
        })}
        {active &&
        (active.kind === "markdown" ||
          active.kind === "text" ||
          active.kind === "diff") ? (
          <div
            className="preview-scroll"
            key={active.path}
            data-layout={active.kind === "markdown" ? "document" : "code"}
            ref={attachScroll}
            onScrollCapture={(event) => {
              const target = event.target;
              const position = positions.current.get(active.path) ?? {
                top: 0,
                left: 0,
              };
              if (
                target instanceof HTMLElement &&
                target.classList.contains("code-preview-scroll")
              )
                positions.current.set(active.path, {
                  ...position,
                  codeTop: target.scrollTop,
                  codeLeft: target.scrollLeft,
                });
              else if (target === event.currentTarget)
                positions.current.set(active.path, {
                  ...position,
                  top: event.currentTarget.scrollTop,
                  left: event.currentTarget.scrollLeft,
                });
            }}
          >
            <div className="preview-article">
              {active.kind === "markdown" ? (
                <>
                  <TextPreviewFind
                    key={active.path}
                    root=".docs-content"
                    revision={active.content}
                  />
                  <h1 className="preview-document-title">{active.title}</h1>
                  <article className="docs-content">
                    <Markdown
                      text={active.content}
                      baseUrl={active.baseUrl}
                      passive={active.sampleFile}
                      onOpenLink={(href) => onFollowLink(href, active.path)}
                    />
                  </article>
                </>
              ) : (
                (() => {
                  if (active.kind === "text" && active.tableSheet)
                    return (
                      <>
                        <p className="resource-inline-note">
                          {tr("工作表 {0}", active.tableSheet.name)}
                          {active.tableSheet.limited &&
                            " · " + tr("可在表格应用中查看完整工作簿")}
                        </p>
                        <Suspense fallback={<ResourcePreviewNotice />}>
                          <DataPreview
                            format="csv"
                            content={active.content}
                            truncated={false}
                          />
                        </Suspense>
                      </>
                    );
                  const raw = (
                    <>
                      <TextPreviewFind
                        key={active.path}
                        root=".code-preview-code"
                        revision={active.content}
                      />
                      <CodePreview
                        path={active.filePath ?? active.path}
                        content={active.content}
                        mode={active.kind === "diff" ? "diff" : "file"}
                        operation={
                          active.kind === "text" ? active.operation : undefined
                        }
                        fullPath={active.filePath ?? active.path}
                        projectRoots={active.projectRoots}
                        pathPeers={pathPeers}
                        displayPath={
                          active.kind === "text"
                            ? active.source?.displayPath
                            : undefined
                        }
                        sourceVersion={
                          active.kind === "text"
                            ? active.source?.sourceVersion
                            : undefined
                        }
                        description={
                          active.kind === "text"
                            ? active.source?.description
                            : undefined
                        }
                        excerpt={
                          active.kind === "text"
                            ? active.source?.excerpt
                            : undefined
                        }
                        range={
                          active.kind === "text"
                            ? active.source?.range
                            : undefined
                        }
                        onReady={prepareCode}
                        onNotice={onNotice}
                      />
                    </>
                  );
                  const extension = resourceExtension(
                    active.filePath ?? active.path,
                  );
                  return active.kind === "text" &&
                    !active.source &&
                    !active.currentFile &&
                    dataFormats.has(extension) ? (
                    <Suspense fallback={<ResourcePreviewNotice />}>
                      <DataPreview
                        format={extension as DataFormat}
                        content={active.content}
                        truncated={active.truncated}
                        raw={raw}
                      />
                    </Suspense>
                  ) : (
                    raw
                  );
                })()
              )}
              {active.truncated && (
                <p className="preview-truncated" role="note">
                  {tr(
                    active.sampleFile
                      ? "预览内容已截断。"
                      : "当前显示文件前 512 KB，完整内容可在项目文件中查看。",
                  )}
                </p>
              )}
            </div>
          </div>
        ) : !active ? (
          <div className="preview-empty">
            <DesignIcon name="preview" />
            <p>{tr("暂无预览")}</p>
          </div>
        ) : null}
      </div>
      {visible && onQuote && active && !active.sampleFile && (
        <ComposerQuoteSelection
          key={active.path}
          container={panel}
          onQuote={onQuote}
          resolve={(range) => {
            const selection = previewRange(range, tr);
            if (selection)
              return previewReference(
                active,
                quoteProjectId,
                selection.location,
                selection.excerpt,
              );
          }}
        />
      )}
      {menuOpen &&
        createPortal(
          <div
            className="ui-popup selfme-preview-menu"
            id={`${prefix}-menu`}
            role="menu"
            aria-label={tr("所有预览标签")}
            style={menuPosition}
            ref={menu}
            onKeyDown={menuKey}
          >
            {tabs.map((tab) => {
              const label = previewTabLabel(tab, tabs, tr);
              return (
                <div className="preview-menu-row" key={tab.path}>
                  <button
                    className="ui-popup-item preview-menu-select"
                    role="menuitemradio"
                    aria-checked={tab.path === selectedPath}
                    title={label.tooltip}
                    aria-label={label.accessible}
                    type="button"
                    onClick={() => select(tab.path)}
                  >
                    <DesignIcon name={tabGlyph(tab)} />
                    <span className="preview-menu-copy">
                      <span>
                        {label.title}
                        {label.version ? ` · ${label.version}` : ""}
                      </span>
                      {label.displayPath &&
                        label.displayPath !== label.title && (
                          <small
                            title={
                              tab.kind === "web"
                                ? tab.url
                                : (tab.filePath ?? tab.path)
                            }
                          >
                            <FilePath
                              path={
                                tab.kind === "web"
                                  ? tab.url
                                  : (tab.filePath ?? tab.path)
                              }
                              displayPath={
                                tab.kind === "text"
                                  ? tab.source?.displayPath
                                  : undefined
                              }
                              roots={tab.projectRoots}
                              peers={pathPeers}
                            />
                          </small>
                        )}
                    </span>
                    <DesignIcon name="check" className="ui-check" />
                  </button>
                  <button
                    className="ui-icon-button preview-menu-close"
                    type="button"
                    role="menuitem"
                    aria-label={tr("关闭{0}标签", label.accessible)}
                    data-tooltip={tr("关闭标签")}
                    onClick={() => close(tab.path, true)}
                  >
                    <DesignIcon name="x" />
                  </button>
                </div>
              );
            })}
          </div>,
          panel.current?.closest("dialog[open]")
            ? panel.current
            : document.body,
        )}
    </aside>
  );
}
