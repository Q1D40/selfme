import { builtinDocumentPath } from "../../../packages/contracts/src/builtin-resources.ts";
import { ArchivePreview, AssetPreview } from "./AssetPreview.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { ResourcePreviewNotice } from "./ResourcePreviewNotice.tsx";
import {
  ResourceMenu,
  copyResourceText,
  type RunFileAction,
} from "./ResourceMenu.tsx";
import { useLocale, useT } from "./localization.tsx";
import {
  CatalogUsageNotice,
  usageCounts,
  useCatalogUsage,
} from "./CatalogUsage.tsx";
import { Markdown } from "./components.tsx";
import { CapabilityIllustration } from "./CapabilityIllustration.tsx";
import { CatalogHeader } from "./CatalogHeader.tsx";
import { useAppClient } from "./runtime.tsx";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  CapabilityEntry,
  CapabilitySection,
  CapabilitySnapshot,
  RendererCommand,
  ResourceView,
  CommandResult,
} from "../../../packages/contracts/src/contracts.ts";
import type { ResourceFileSource } from "../../../packages/contracts/src/resource-preview.ts";
import {
  capabilityMethodContentSchema,
  type CapabilityEditorDocument,
  type CapabilityEditorMode,
} from "../../../packages/contracts/src/capability-editor.ts";
import {
  skillFilePurpose,
  splitSkillFile,
} from "../../../packages/contracts/src/skill-file.ts";
import { resolveSkillLink } from "../../../packages/contracts/src/skill-package-links.ts";
import { SkillDocument } from "./SkillDocument.tsx";
import {
  capabilityNameKey,
  isPluginSkill,
} from "../../../packages/contracts/src/capabilities.ts";
import { availableCreationCopyName } from "../../../packages/contracts/src/creation-drafts.ts";
import { skillChoiceSources } from "./skill-choice-sources.ts";
import {
  capabilitySections,
  capabilityCategories,
  capabilityCategory,
  matchesCapabilityCategory,
} from "./capability-sections.ts";
import { DesignIcon, type DesignIconName } from "./DesignIcon.tsx";
import { captureAppFocus, restoreAppFocus } from "./focus-modality.ts";
import { CreationMethodEditor } from "./CreationDrafts.tsx";
import { ConnectorEditor } from "./ConnectorEditor.tsx";
import type { Confirmation } from "./OrganizationDialogs.tsx";
import {
  capabilityFileLabels,
  capabilityResourceGroups,
  type CapabilityFileLabel,
  type CapabilityResourceValue,
} from "./capability-resource-groups.ts";
import {
  GitHubConnection,
  GitHubConnectionButtons,
  useGitHubActions,
} from "./GitHubConnection.tsx";
import { TencentDocsConnection } from "./TencentDocsConnection.tsx";

type Props = {
  onManageOperation?: (section: "browser" | "desktop") => void;
  onCreate?: () => void;
  initialEntryId?: string;
  section: CapabilitySection;
  filter: number;
  snapshot?: CapabilitySnapshot;
  disabled: boolean;
  onCommand: (command: RendererCommand) => Promise<CommandResult | null>;
  onFileAction?: RunFileAction;
  onDialogOpen?: () => void;
  confirm: (request: Confirmation) => Promise<boolean>;
};

const pluginActionLabels = {
  install: "添加插件",
  enable: "启用",
  remove: "移除插件",
} as const;

function CapabilityDialog({
  title,
  children,
  onClose,
  busy = false,
  compact = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
  compact?: boolean;
}) {
  const tr = useT();
  const ref = useRef<HTMLDialogElement>(null),
    id = useId();
  useLayoutEffect(() => {
    const opener = captureAppFocus();
    ref.current?.showModal();
    return () => {
      ref.current?.close();
      restoreAppFocus(opener);
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={
        "ui-dialog capability-dialog" +
        (compact ? " capability-dialog--form" : "")
      }
      aria-labelledby={id}
      aria-busy={busy || undefined}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(e) => {
        if (e.target !== e.currentTarget || busy) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        )
          onClose();
      }}
    >
      <header className="ui-dialog-header">
        <h2 id={id}>{title}</h2>
        <button
          type="button"
          className="ui-icon-button"
          aria-label={tr("关闭窗口")}
          disabled={busy}
          onClick={onClose}
        >
          <DesignIcon name="x" />
        </button>
      </header>
      {children}
    </dialog>
  );
}
export function CapabilitiesPage({
  onManageOperation,
  onCreate,
  initialEntryId,
  section,
  filter,
  snapshot,
  disabled,
  onCommand,
  onFileAction,
  onDialogOpen,
  confirm,
}: Props) {
  const tr = useT();
  const locale = useLocale();
  const [query, setQuery] = useState(""),
    [status, setStatus] = useState("all"),
    [detailId, setDetail] = useState(initialEntryId ?? ""),
    [methodEditor, setMethodEditor] = useState<{
      mode: CapabilityEditorMode;
      entryId?: string;
      document: CapabilityEditorDocument;
    }>(),
    [connectorEditor, setConnectorEditor] = useState<{
      entry?: CapabilityEntry;
      needsAuthorization?: boolean;
    }>(),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [trail, setTrail] = useState<string[]>([]);
  const lock = useRef(false);
  const detailMain = useRef<HTMLDivElement>(null);
  const client = useAppClient();
  const methodKind =
    section === "skills"
      ? "skill"
      : section === "plugins"
        ? "plugin"
        : undefined;
  const definition = capabilitySections[section] ?? capabilitySections.plugins;
  // Only SelfMe-owned catalogue copy is localized. Custom metadata remains verbatim.
  const display = (entry: CapabilityEntry, text: string | undefined) =>
    entry.source || isPluginSkill(entry) ? (text ?? "") : tr(text);
  const categories = capabilityCategories(section),
    category = categories[filter]?.id ?? "all",
    all = snapshot?.entries ?? [];
  const byId = new Map(all.map((entry) => [entry.id, entry]));
  const installedPlugins = new Set(snapshot?.installed);
  function matchesStatus(entry: (typeof all)[number]) {
    if (status === "all") return true;
    const filterState =
      section === "plugins"
        ? installedPlugins.has(entry.id)
        : entry.availability.available;
    return status === (filterState ? "available" : "inactive");
  }
  useEffect(() => {
    setQuery("");
    setStatus("all");
    setDetail(initialEntryId ?? "");
    setTrail([]);
  }, [section, initialEntryId]);
  const entries = all.filter(
    (e) =>
      matchesCapabilityCategory(e, section, category) &&
      matchesStatus(e) &&
      (!query ||
        [
          display(e, e.name),
          display(e, e.summary),
          e.publisher,
          e.packageId && byId.get(e.packageId)?.name,
          tr(categoryLabel(e)),
        ]
          .join(" ")
          .toLocaleLowerCase()
          .includes(query.toLocaleLowerCase())),
  );
  const skillSources =
    section === "skills" ? skillChoiceSources(all, tr, entries) : undefined;
  const entry = byId.get(detailId);
  const [blockedRemoval, setBlockedRemoval] = useState("");
  useEffect(() => setBlockedRemoval(""), [detailId]);
  const usage = useCatalogUsage(
    entry?.section === "plugins" ? "plugin" : "skill",
    entry && (entry.section === "skills" || entry.section === "plugins")
      ? entry.id
      : undefined,
  );
  const parent = entry?.packageId ? byId.get(entry.packageId) : undefined;
  const owner = entry && isPluginSkill(entry) ? parent : undefined;
  const customConnector =
    entry?.section === "connectors" && entry.source?.kind === "http";
  const showProvider =
    !customConnector && (!owner || !!entry?.authoredInPlugin);
  const detailSource = entry?.source?.location ?? parent?.source?.location;
  const skillId = entry?.section === "skills" ? entry.id : undefined;
  const dependency =
    entry?.section === "skills" &&
    !entry.availability.available &&
    entry.availability.dependency
      ? byId.get(entry.availability.dependency)
      : undefined;
  const dependencyName = dependency ? display(dependency, dependency.name) : "";
  const dependencyMessage =
    dependency &&
    (dependency === parent
      ? tr(
          installedPlugins.has(dependency.id)
            ? "「{0}」已停用。"
            : "尚未添加「{0}」。",
          dependencyName,
        )
      : tr("此技能需要「{0}」。", dependencyName));
  const dependencyAction =
    dependency?.section === "plugins"
      ? "查看插件"
      : onManageOperation &&
          (dependency?.id === "browser-tools" ||
            dependency?.id === "desktop-tools")
        ? "查看设置"
        : "查看详情";
  const skillFile =
    skillId &&
    entry?.displayResources?.find(
      (value) =>
        typeof value !== "string" && !!value.path?.match(/(?:^|\/)SKILL\.md$/i),
    );
  const skillPath = typeof skillFile === "object" ? skillFile.path : undefined;
  const skillKey = skillPath
    ? JSON.stringify([skillId, skillPath, detailSource, locale])
    : undefined;
  const [loadedSkill, setLoadedSkill] = useState<{
    key: string;
    source?: string;
    error?: string;
  }>();
  const skillDocument = loadedSkill?.key === skillKey ? loadedSkill : undefined;
  const skillPurpose = skillDocument?.source
    ? skillFilePurpose(skillDocument.source)
    : "";
  useEffect(() => {
    if (!skillId || !skillPath || !skillKey) return;
    let active = true;
    void client
      .send({ type: "capabilities.resource", id: skillId, resource: skillPath })
      .then((result) => {
        if (!active) return;
        if (!result.ok) throw Error(result.error);
        if (!result.value.capabilityResource) throw Error("未能读取这份技能。");
        setLoadedSkill({
          key: skillKey,
          source: result.value.capabilityResource.content,
        });
      })
      .catch((cause) => {
        if (active)
          setLoadedSkill({
            key: skillKey,
            error: cause instanceof Error ? cause.message : String(cause),
          });
      });
    return () => {
      active = false;
    };
  }, [client, skillId, skillPath, skillKey]);

  function openSkillLink(href: string, source: string) {
    if (/^https?:\/\//i.test(href)) {
      void client.openExternal(href);
      return;
    }
    const builtin =
      !entry?.source && source.startsWith("resources/capabilities/");
    const resolved = resolveSkillLink(
      builtin ? builtinDocumentPath(source, locale) : source,
      href,
    );
    const target = builtin
      ? resolved?.replace(
          /^resources\/capabilities\/en\//,
          "resources/capabilities/",
        )
      : resolved;
    if (!target) return;
    const resource = Array.from(
      detailMain.current?.querySelectorAll<HTMLDetailsElement>(
        "[data-capability-resource-path]",
      ) ?? [],
    ).find((item) => item.dataset.capabilityResourcePath === target);
    if (resource) {
      resource.open = true;
      resource.querySelector("summary")?.focus({ preventScroll: true });
      resource.scrollIntoView({ block: "nearest" });
    }
  }
  const pluginAction =
    entry?.section === "plugins"
      ? !installedPlugins.has(entry.id)
        ? "install"
        : snapshot?.disabled.includes(entry.id)
          ? "enable"
          : "remove"
      : undefined;
  const github = entry?.id === "github" ? snapshot?.github : undefined;
  const tencentDocs =
    entry?.id === "tencent-docs" ? snapshot?.tencentDocs : undefined;
  const githubAction = useGitHubActions(
    !!github,
    (action) => command({ type: "capabilities.github", action }),
    confirm,
    setError,
  );
  const entryMethod =
    entry?.section === "skills" || entry?.section === "plugins";
  const connectorReference = entry?.section === "connectors" && !entry.source;
  const connectorStatus = connectorReference
    ? entry.availability.reason
    : undefined;
  const checkingConnector = customConnector && entry.availability.checking;
  const connectorNeedsCheck =
    entry?.section === "connectors" &&
    !!entry.source &&
    !entry.availability.available &&
    !snapshot?.disabled.includes(entry.id);
  const resourceGroups = entry
    ? capabilityResourceGroups(entry, tr("官方文档"))
    : null;
  const localFiles =
    resourceGroups?.local.filter(
      (resource) =>
        !skillPath ||
        typeof resource === "string" ||
        resource.path !== skillPath,
    ) ?? [];
  const localFileLabels = capabilityFileLabels(
    localFiles.flatMap((resource) =>
      typeof resource !== "string" && resource.path ? [resource.path] : [],
    ),
  );
  const skillFolder = entry?.section === "skills" &&
    entry.source?.kind === "directory" && (
      <CapabilityFolderAction
        key={entry.source.location}
        source={{ kind: "skill-folder", skillId: entry.id }}
        location={entry.source.location}
        disabled={disabled || pending}
        onFileAction={onFileAction}
      />
    );
  const pluginLocation =
    entry?.section === "plugins"
      ? entry.source?.kind === "directory"
        ? entry.source.location
        : entry.source?.kind === "repository"
          ? entry.installation?.directory
          : undefined
      : undefined;
  function resourceValue(value: CapabilityResourceValue) {
    return typeof value === "string" || !entry
      ? value
      : {
          ...value,
          title: display(entry, value.title),
          ...(value.description
            ? { description: display(entry, value.description) }
            : {}),
        };
  }
  function categoryLabel(e: CapabilityEntry) {
    if (isPluginSkill(e) && !e.authoredInPlugin) return undefined;
    return (
      capabilityCategories(e.section).find(
        (c) => c.id === capabilityCategory(e),
      )?.label || (e.source ? "自定义" : "SelfMe")
    );
  }
  function mark(e: CapabilityEntry, large = false) {
    const illustrated = e.section === "skills" || e.section === "plugins";
    const icon = e.icon as DesignIconName;
    return (
      <span
        className={
          "capability-mark" +
          (e.logo
            ? " capability-mark--brand"
            : illustrated
              ? " capability-mark--illustrated"
              : "") +
          (large ? " capability-mark--large" : "")
        }
        data-category={capabilityCategory(e)}
        aria-hidden="true"
      >
        {e.logo ? (
          <img src={e.logo} alt="" decoding="async" />
        ) : illustrated ? (
          <CapabilityIllustration id={e.id} fallback={icon} />
        ) : (
          <DesignIcon name={icon} />
        )}
      </span>
    );
  }
  function state(e: (typeof all)[number]) {
    return (
      <span
        className="capability-state"
        data-available={e.availability.available}
        data-failed={
          e.section === "connectors" &&
          !!e.source &&
          !e.availability.available &&
          !!e.availability.reason
        }
      >
        {tr(e.availability.label)}
      </span>
    );
  }
  async function command(c: RendererCommand) {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const r = await onCommand(c);
      if (!r) throw Error("操作未能完成，请重试。");
      return r;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  async function sendEditor(c: RendererCommand) {
    const result = await onCommand(c);
    if (!result) throw Error("操作未能完成，请重试。");
    return result;
  }
  async function openMethod(mode: CapabilityEditorMode, entryId?: string) {
    const source = entryId
      ? all.find((item) => item.id === entryId)
      : undefined;
    const kind = entryId
      ? source?.section === "skills"
        ? "skill"
        : source?.section === "plugins"
          ? "plugin"
          : undefined
      : methodKind;
    if (!kind) return;
    onDialogOpen?.();
    const result = await command({
      type: "capabilities.editor.open",
      kind,
      mode,
      ...(entryId && { source: { kind: "entry", id: entryId } }),
    });
    if (!result?.capabilityEditor) return;
    setBlockedRemoval("");
    const document = result.capabilityEditor;
    const name = source
      ? display(source, document.content.name)
      : document.content.name;
    const taken = (candidate: string) =>
      all.some(
        (item) =>
          item.section === (kind === "skill" ? "skills" : "plugins") &&
          !isPluginSkill(item) &&
          capabilityNameKey(item.name) === capabilityNameKey(candidate),
      );
    setMethodEditor({
      mode,
      entryId,
      document:
        mode === "copy"
          ? {
              ...document,
              content: {
                ...document.content,
                name: availableCreationCopyName(
                  kind,
                  name,
                  taken,
                  locale === "en",
                ),
                summary:
                  source && kind === "plugin"
                    ? display(source, document.content.summary)
                    : document.content.summary,
              },
            }
          : document,
    });
  }
  function closeMethod(id: string) {
    setMethodEditor(undefined);
    void onCommand({ type: "capabilities.editor.close", id }).catch(() => {});
  }
  async function loadSkillFolder(id: string) {
    const picked = (await client.chooseAttachments?.("folder"))?.[0];
    if (!picked) return;
    const result = await sendEditor({
      type: "capabilities.editor.open",
      kind: "skill",
      mode: "new",
      source: { kind: "folder", path: picked.path },
    });
    if (!result.capabilityEditor) throw Error("未能读取文件夹信息，请重试。");
    setMethodEditor({ mode: "new", document: result.capabilityEditor });
    void onCommand({ type: "capabilities.editor.close", id }).catch(() => {});
  }
  async function change(
    e: CapabilityEntry,
    action:
      | "enable"
      | "disable"
      | "install"
      | "remove"
      | "connect"
      | "disconnect"
      | "retry"
      | "remove-custom",
  ) {
    const connection = e.section === "connectors" && e.source?.kind === "http";
    const stopAutoConnect =
      action === "disconnect" && connection && connectorNeedsCheck;
    if (action === "remove-custom" && usage) {
      setError("");
      setBlockedRemoval(e.id);
      return;
    }
    const affected =
      usage && (action === "disable" || action === "remove")
        ? usageCounts(usage.uses, tr, locale === "en" ? ", " : "、")
        : undefined;
    if (
      (affected ||
        ["remove", "remove-custom", "disconnect"].includes(action)) &&
      !(await confirm({
        title: stopAutoConnect
          ? "停止自动连接？"
          : action === "disable"
            ? "停用技能？"
            : action === "disconnect"
              ? "断开连接？"
              : connection
                ? "移除连接器？"
                : action === "remove"
                  ? "移除插件？"
                  : e.section === "plugins"
                    ? "删除插件记录？"
                    : "移除这项能力？",
        subject: e.name,
        description: affected
          ? tr(
              action === "disable"
                ? "{0}引用了这项技能。停用后将暂时无法使用它，重新启用即可恢复。"
                : "{0}引用了这个插件或其中的技能。移除后将暂时无法使用，重新添加即可恢复。",
              affected,
            )
          : connection
            ? action === "disconnect"
              ? "下次启动时不会自动连接。你可以随时重新连接。"
              : "已有对话会保留。本机保存的连接信息和访问凭据将被清除。"
            : "保留来源文件与原有对话。",
        confirm: stopAutoConnect
          ? "停止自动连接"
          : action === "disable"
            ? "停用"
            : action === "disconnect"
              ? "断开连接"
              : action === "remove-custom" && e.section === "plugins"
                ? "删除插件记录"
                : "移除",
      }))
    )
      return;
    const r = await command({
      type: "capabilities.change",
      id: e.id,
      action,
      expectedRevision: snapshot?.revision ?? 0,
    });
    if (r?.connectorCheck?.state === "authorization")
      setConnectorEditor({ entry: e, needsAuthorization: true });
    if (r && action === "remove-custom") setDetail("");
  }
  function related(id: string) {
    if (
      onManageOperation &&
      (id === "browser-tools" || id === "desktop-tools")
    ) {
      setDetail("");
      onManageOperation(id === "browser-tools" ? "browser" : "desktop");
      return;
    }
    setTrail((t) => [...t, detailId]);
    setDetail(id);
  }
  const included =
    entry?.section === "plugins"
      ? [
          ...new Set([
            ...(entry.components || []),
            ...(entry.tools || []),
            ...entry.dependencies,
            ...all.filter((e) => e.packageId === entry.id).map((e) => e.id),
          ]),
        ]
      : [];
  return (
    <section
      className="settings-page catalog-page"
      id="capabilities-page"
      aria-label={tr(definition.title)}
    >
      <CatalogHeader
        title={tr(definition.title)}
        description={tr(definition.description)}
        query={query}
        onQueryChange={setQuery}
        searchLabel={tr("搜索 ") + tr(definition.title)}
        addLabel={tr(
          section === "connectors"
            ? "添加连接器"
            : section === "plugins"
              ? "添加插件"
              : "添加技能",
        )}
        addDisabled={disabled || pending}
        creation={
          onCreate && methodKind
            ? { onCreate, manualLabel: tr("手动新建") }
            : undefined
        }
        onAdd={
          methodKind
            ? () => void openMethod("new")
            : () => {
                setError("");
                onDialogOpen?.();
                setConnectorEditor({});
              }
        }
      />
      <div className="capabilities-toolbar">
        <span className="capabilities-count">
          {entries.length}
          {section === "skills"
            ? tr(" 项技能")
            : section === "plugins"
              ? tr(" 套插件")
              : tr(" 个连接器")}
        </span>
        <div
          className="capability-filters"
          role="group"
          aria-label={tr("使用状态")}
        >
          {[
            ["all", tr("全部状态")],
            [
              "available",
              section === "connectors"
                ? tr("已连接")
                : section === "plugins"
                  ? tr("已添加")
                  : tr("可用"),
            ],
            [
              "inactive",
              section === "connectors"
                ? tr("未连接")
                : section === "plugins"
                  ? tr("未添加")
                  : tr("不可用"),
            ],
          ].map(([id, label]) => (
            <button
              key={id}
              className="capability-filter"
              type="button"
              aria-pressed={status === id}
              data-filter-value={id}
              onClick={() => setStatus(id)}
            >
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>
      <div
        className={"capabilities-grid capabilities-grid--" + section}
        aria-label={tr(definition.title) + " · " + tr("列表")}
        aria-live="polite"
      >
        {entries.map((e) => {
          const skillCount = e.components?.length ?? 0;
          const toolCount = e.tools?.length ?? 0;
          const skillSource = skillSources?.get(e.id);
          const label = skillSource
            ? tr("来自 {0}", skillSource)
            : tr(categoryLabel(e));
          const caption =
            e.section === "plugins"
              ? [
                  skillCount ? `${skillCount} ${tr("项技能")}` : "",
                  toolCount ? `${toolCount} ${tr("项工具")}` : "",
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "";
          return (
            <button
              key={e.id}
              type="button"
              className="catalog-card capability-card"
              data-capability-id={e.id}
              aria-label={[tr("查看 ") + display(e, e.name), skillSource]
                .filter(Boolean)
                .join(" · ")}
              onClick={() => {
                setError("");
                onDialogOpen?.();
                setTrail([]);
                setDetail(e.id);
              }}
            >
              <span className="capability-card-top">
                {mark(e)}
                <strong className="catalog-card-title capability-card-name">
                  {display(e, e.name)}
                </strong>
                {state(e)}
              </span>
              <span className="catalog-card-summary capability-card-summary">
                {display(e, e.summary) ||
                  (e.section === "connectors" &&
                    e.source?.kind === "http" &&
                    URL.canParse(e.source.location) &&
                    new URL(e.source.location).host)}
              </span>
              <span className="capability-card-foot">
                {label && (
                  <span title={skillSource ? label : undefined}>{label}</span>
                )}
                {caption && <span>{caption}</span>}
                <DesignIcon name="chevron-right" />
              </span>
            </button>
          );
        })}
        {!entries.length && (
          <div className="capability-empty">
            <DesignIcon name={query ? "search" : "extension"} />
            <strong>
              {query ? tr("没有找到匹配内容") : tr("这里还没有内容")}
            </strong>
            <p>
              {query
                ? tr("换个关键词，或调整分类与筛选。")
                : status !== "all"
                  ? tr("切换到全部，查看可添加或连接的内容。")
                  : tr("添加自己的方法、扩展包或平台连接。")}
            </p>
          </div>
        )}
      </div>
      {entry && github && (
        <CapabilityDialog
          title={display(entry, entry.name)}
          busy={pending}
          compact
          onClose={() => setDetail("")}
        >
          <div className="capability-detail-body">
            <div className="capability-detail-hero">
              {mark(entry, true)}
              <div>
                <p>{display(entry, entry.purpose)}</p>
                {state(entry)}
              </div>
            </div>
            <GitHubConnection
              view={github}
              busy={pending || disabled}
              action={githubAction}
            />
            {resourceGroups?.references.map((reference) => (
              <div className="github-connection-reference" key={reference.url}>
                <CapabilityResource
                  id={entry.id}
                  value={resourceValue(reference)}
                />
              </div>
            ))}
            {error && (
              <ErrorNotice error={error} className="ui-error" role="alert" />
            )}
          </div>
          <footer className="ui-dialog-footer">
            <GitHubConnectionButtons
              view={github}
              busy={pending || disabled}
              action={githubAction}
            />
          </footer>
        </CapabilityDialog>
      )}
      {entry && tencentDocs && (
        <CapabilityDialog
          title={display(entry, entry.name)}
          busy={pending}
          compact
          onClose={() => setDetail("")}
        >
          <TencentDocsConnection
            view={tencentDocs}
            busy={pending || disabled}
            error={error}
            onEdit={() => setError("")}
            send={async (value) => !!(await command(value))}
            confirm={confirm}
          >
            <div className="capability-detail-hero">
              {mark(entry, true)}
              <div>
                <div role="status">{state(entry)}</div>
                <p>{display(entry, entry.purpose)}</p>
              </div>
            </div>
          </TencentDocsConnection>
        </CapabilityDialog>
      )}
      {entry && !github && !tencentDocs && (
        <CapabilityDialog
          compact={customConnector}
          title={display(entry, entry.name)}
          busy={pending}
          onClose={() => setDetail("")}
        >
          <div
            className="capability-detail-body"
            data-custom-connector={customConnector || undefined}
          >
            <div className="capability-detail-hero">
              {mark(entry, true)}
              <div>
                {skillId ? (
                  <div className="capability-skill-purpose">
                    <h3>{tr("用途")}</h3>
                    <p>
                      {skillPurpose ||
                        (skillDocument?.error
                          ? display(entry, entry.summary)
                          : "")}
                    </p>
                  </div>
                ) : (
                  entry.summary && <p>{display(entry, entry.summary)}</p>
                )}
                {dependency ? (
                  <div className="capability-skill-blocker">
                    <span role="status">{dependencyMessage}</span>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => related(dependency.id)}
                    >
                      {tr(dependencyAction)}
                      <DesignIcon name="chevron-right" />
                    </button>
                  </div>
                ) : (
                  <div className="capability-detail-status">
                    {state(entry)}
                    {entry.availability.available &&
                      entry.toolCount !== undefined && (
                        <span>{tr("{0} 项可用工具", entry.toolCount)}</span>
                      )}
                    {customConnector &&
                      entry.availability.available &&
                      entry.authenticated && (
                        <span>{tr("已保存访问凭据")}</span>
                      )}
                  </div>
                )}
              </div>
            </div>
            {!!trail.length && (
              <button
                type="button"
                className="collaboration-link capability-detail-back"
                onClick={() => {
                  setDetail(trail.at(-1)!);
                  setTrail((t) => t.slice(0, -1));
                }}
              >
                <DesignIcon name="chevron-left" />
                {tr("返回上一级")}
              </button>
            )}
            <div className="capability-detail-layout">
              <div className="capability-detail-main" ref={detailMain}>
                {skillId && (
                  <section className="capability-section">
                    <h3>{tr("技能正文")}</h3>
                    {skillDocument?.source !== undefined ? (
                      <>
                        <SkillDocument
                          body={splitSkillFile(skillDocument.source).body}
                          onOpenLink={
                            skillPath
                              ? (href) => openSkillLink(href, skillPath)
                              : undefined
                          }
                        />
                        <details className="creation-source-details capability-skill-source">
                          <summary>
                            <DesignIcon name="file" />
                            {tr("SKILL.md 原文")}
                            <DesignIcon name="chevron-down" />
                          </summary>
                          <pre className="creation-file-source" tabIndex={0}>
                            {skillDocument.source}
                          </pre>
                        </details>
                      </>
                    ) : skillDocument?.error || !skillPath ? (
                      <ErrorNotice
                        error={skillDocument?.error ?? "未能读取这份技能。"}
                        role="alert"
                      />
                    ) : (
                      <p className="ui-hint" role="status">
                        {tr("正在读取…")}
                      </p>
                    )}
                    {!localFiles.length && skillFolder}
                  </section>
                )}
                {entry.section !== "skills" &&
                  (entry.example || (!entry.source && entry.purpose)) && (
                    <section className="capability-section">
                      <h3>
                        {entry.section === "plugins"
                          ? tr("可以这样使用")
                          : entry.section === "connectors"
                            ? tr("使用示例")
                            : tr("用途")}
                      </h3>
                      <p>{display(entry, entry.example || entry.purpose)}</p>
                    </section>
                  )}
                {entry.section !== "skills" &&
                  (connectorStatus || (!entry.source && entry.method)) && (
                    <section className="capability-section">
                      <h3>
                        {connectorStatus
                          ? tr("连接状态")
                          : entry.section === "connectors"
                            ? tr("连接方式")
                            : tr("工作方式")}
                      </h3>
                      <p>
                        {connectorStatus
                          ? tr(connectorStatus)
                          : display(entry, entry.method)}
                      </p>
                    </section>
                  )}
                {entry.scope && (
                  <section className="capability-section">
                    <h3>{tr(connectorStatus ? "资料类型" : "可接入的资料")}</h3>
                    <ul className="capability-check-list">
                      {entry.scope.map((s) => (
                        <li key={s}>
                          <DesignIcon name="check" />
                          <span>{display(entry, s)}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {!!included.length && (
                  <section className="capability-section">
                    <h3>{tr("包含的方法与工具")}</h3>
                    {included.map((id) => {
                      const child = byId.get(id);
                      const reference = entry.skillRefs?.includes(id);
                      if (!child || (reference && child.section !== "skills")) {
                        const skill =
                          reference || entry.components?.includes(id);
                        return (
                          <div
                            key={id}
                            className="capability-component capability-component--missing"
                          >
                            <DesignIcon name={skill ? "skills" : "connector"} />
                            <span className="capability-component-name">
                              {tr(skill ? "技能已移除" : "工具已移除")}
                            </span>
                          </div>
                        );
                      }
                      const summary = display(child, child.summary);
                      return (
                        <button
                          key={child.id}
                          type="button"
                          className="capability-component"
                          data-capability-related={child.id}
                          onClick={() => related(child.id)}
                        >
                          <DesignIcon name={child.icon as DesignIconName} />
                          <span className="ui-item-copy">
                            <span className="capability-component-name">
                              {display(child, child.name)}
                            </span>
                            {summary && <small>{summary}</small>}
                          </span>
                          {child.id === "browser-tools" ||
                          child.id === "desktop-tools" ? (
                            <DesignIcon
                              name="chevron-right"
                              className="capability-settings-arrow"
                            />
                          ) : child.section === "skills" ? (
                            <span className="capability-component-status">
                              {state(child)}
                            </span>
                          ) : (
                            state(child)
                          )}
                        </button>
                      );
                    })}
                  </section>
                )}
                {!!localFiles.length && (
                  <section
                    className="capability-section"
                    data-capability-resources="local"
                  >
                    <h3>{tr(skillId ? "配套文件" : "方法与资源")}</h3>
                    {localFiles.map((resource, index) => (
                      <CapabilityResource
                        key={`${locale}:${entry.id}:${detailSource ?? ""}:${index}`}
                        id={entry.id}
                        value={resourceValue(resource)}
                        fileLabel={
                          typeof resource !== "string" && resource.path
                            ? localFileLabels.get(resource.path)
                            : undefined
                        }
                        onOpenLink={
                          entry.section === "skills" ? openSkillLink : undefined
                        }
                      />
                    ))}
                    {skillFolder}
                  </section>
                )}
                {entry.section !== "skills" &&
                  !!resourceGroups?.references.length && (
                    <section
                      className="capability-section"
                      data-capability-resources="references"
                    >
                      <h3>{tr("参考资料")}</h3>
                      {resourceGroups.references.map((reference) => (
                        <CapabilityResource
                          key={entry.id + ":reference:" + reference.url}
                          id={entry.id}
                          value={resourceValue(reference)}
                        />
                      ))}
                    </section>
                  )}
                {pluginLocation ? (
                  <section className="capability-section">
                    <h3>{tr("来源")}</h3>
                    <CapabilityFolderAction
                      key={pluginLocation}
                      source={{ kind: "plugin-folder", pluginId: entry.id }}
                      location={pluginLocation}
                      disabled={disabled || pending}
                      onFileAction={onFileAction}
                    />
                  </section>
                ) : (
                  entry.source &&
                  !skillFolder && (
                    <section className="capability-section">
                      <h3>{tr(customConnector ? "MCP 服务地址" : "来源")}</h3>
                      <code>{entry.source.location}</code>
                    </section>
                  )
                )}
              </div>
              {(showProvider || entry.identityHint) && (
                <aside className="capability-detail-aside">
                  {showProvider && (
                    <section className="capability-section">
                      <h3>
                        {tr(
                          entry.source && entry.publisher
                            ? "原始提供方"
                            : "提供方",
                        )}
                      </h3>
                      <p>
                        {entry.publisher ||
                          (entry.source || entry.authoredInPlugin
                            ? tr("自定义")
                            : "SelfMe")}
                      </p>
                    </section>
                  )}
                  {entry.section !== "skills" &&
                    !customConnector &&
                    entry.version && (
                      <section className="capability-section">
                        <h3>{tr("版本")}</h3>
                        <p>{entry.version}</p>
                      </section>
                    )}
                  {entry.identityHint && (
                    <section className="capability-section">
                      <h3>{tr("身份与范围")}</h3>
                      <p>{display(entry, entry.identityHint)}</p>
                    </section>
                  )}
                </aside>
              )}
            </div>
            {error ? (
              <ErrorNotice error={error} className="ui-error" role="alert" />
            ) : (
              customConnector &&
              !entry.availability.available &&
              entry.availability.reason && (
                <ErrorNotice
                  error={entry.availability.reason}
                  className="ui-error"
                  role="status"
                />
              )
            )}
          </div>
          {blockedRemoval === entry.id && (
            <CatalogUsageNotice
              usage={usage}
              blocked
              busy={disabled || pending}
              onLeave={() => setDetail("")}
            />
          )}
          <footer className="ui-dialog-footer">
            {entry.source && (
              <button
                type="button"
                className="ui-button ui-button--ghost"
                disabled={pending || disabled}
                onClick={() => void change(entry, "remove-custom")}
              >
                {tr(entry.section === "plugins" ? "删除插件记录" : "移除")}
              </button>
            )}
            <span className="capability-footer-spacer" />
            {owner?.editablePackage && (
              <button
                type="button"
                className="ui-button"
                disabled={pending || disabled}
                onClick={() => void openMethod("edit", owner.id)}
              >
                <DesignIcon name="edit" />
                {tr("在插件中编辑")}
              </button>
            )}
            {entryMethod && (
              <button
                type="button"
                className="ui-button"
                disabled={pending || disabled}
                onClick={() => void openMethod("copy", entry.id)}
              >
                <DesignIcon name="copy" />
                {tr("创建副本")}
              </button>
            )}
            {((entryMethod && entry.editablePackage) ||
              (entry.section === "connectors" &&
                entry.source?.kind === "http")) && (
              <button
                type="button"
                className="ui-button"
                disabled={pending || disabled}
                onClick={() =>
                  entryMethod
                    ? void openMethod("edit", entry.id)
                    : setConnectorEditor({ entry })
                }
              >
                <DesignIcon name="edit" />
                {tr("编辑")}
              </button>
            )}
            {connectorNeedsCheck && (
              <button
                type="button"
                className="ui-button ui-button--ghost"
                disabled={pending || disabled}
                onClick={() => void change(entry, "disconnect")}
              >
                {tr(customConnector ? "停止自动连接" : "断开连接")}
              </button>
            )}
            {!connectorReference && !checkingConnector && (
              <button
                type="button"
                className={
                  customConnector
                    ? "ui-button ui-button--primary"
                    : "ui-button ui-button--primary ui-button--small"
                }
                disabled={pending || disabled}
                onClick={() =>
                  entry.availability.dependency
                    ? related(entry.availability.dependency)
                    : void change(
                        entry,
                        entry.section === "connectors" ||
                          entry.section === "mcp"
                          ? entry.availability.available
                            ? entry.source
                              ? "disconnect"
                              : "connect"
                            : "connect"
                          : (pluginAction ??
                              (entry.availability.available
                                ? "disable"
                                : "enable")),
                      )
                }
              >
                {pending
                  ? tr("处理中…")
                  : entry.availability.dependency
                    ? tr("查看所需能力")
                    : entry.section === "mcp" && !entry.source
                      ? tr("检测连接")
                      : entry.section === "connectors" ||
                          entry.section === "mcp"
                        ? entry.availability.available
                          ? tr("断开连接")
                          : connectorNeedsCheck
                            ? tr("重新连接")
                            : tr("连接")
                        : pluginAction
                          ? tr(pluginActionLabels[pluginAction])
                          : entry.availability.available
                            ? tr("停用")
                            : tr("启用")}
              </button>
            )}
          </footer>
        </CapabilityDialog>
      )}
      {!entry && error && <ErrorNotice error={error} role="alert" />}
      {methodEditor && (
        <CreationMethodEditor
          key={methodEditor.document.id}
          draft={methodEditor.document}
          initial={methodEditor.document.content}
          capabilities={snapshot}
          disabled={disabled}
          directory={{
            title:
              methodEditor.mode === "copy"
                ? "创建副本"
                : methodEditor.document.content.kind === "skill"
                  ? methodEditor.mode === "edit"
                    ? "编辑技能"
                    : "新建技能"
                  : methodEditor.mode === "edit"
                    ? "编辑插件"
                    : "新建插件",
            saveLabel:
              methodEditor.mode === "edit"
                ? "保存修改"
                : methodEditor.mode === "copy"
                  ? "创建副本"
                  : undefined,
            skillHeaders: methodEditor.document.skillHeaders,
            skillOrigins: methodEditor.document.skillOrigins,
            skillAssets: methodEditor.document.skillAssets,
            skillExternalFiles: methodEditor.document.skillExternalFiles,
            entryId:
              methodEditor.mode === "edit" ? methodEditor.entryId : undefined,
            chooseSource:
              methodEditor.mode === "new" &&
              methodEditor.document.content.kind === "skill"
                ? () => loadSkillFolder(methodEditor.document.id)
                : undefined,
          }}
          chooseFiles={async () =>
            ((await client.chooseAttachments?.("file")) ?? []).map(
              (item) => item.path,
            )
          }
          readSkill={(skillId, file) =>
            sendEditor({
              type: "capabilities.editor.skill",
              id: methodEditor.document.id,
              skillId,
              file,
            })
          }
          readManifest={async (value) => {
            const { capabilityEditorFile } = await sendEditor({
              type: "capabilities.editor.preview",
              id: methodEditor.document.id,
              content: capabilityMethodContentSchema.parse(value),
            });
            if (!capabilityEditorFile) throw Error("未能读取插件清单。");
            return capabilityEditorFile;
          }}
          readFile={async (path, selectedFile) => {
            const result = await sendEditor({
              type: "capabilities.editor.file",
              id: methodEditor.document.id,
              path,
              selectedFile,
            });
            if (!result.capabilityEditorFile)
              throw Error("这份文件已无法打开。");
            return result.capabilityEditorFile;
          }}
          save={async (value) => {
            const content = capabilityMethodContentSchema.parse(value);
            const result = await sendEditor({
              type: "capabilities.editor.save",
              id: methodEditor.document.id,
              content,
            });
            if (!result.capabilityEntryId)
              throw Error("操作未能完成，请重试。");
            setMethodEditor(undefined);
            setTrail([]);
            setDetail(result.capabilityEntryId);
          }}
          removeEmpty={
            methodEditor.mode === "edit" &&
            methodEditor.document.content.kind === "plugin" &&
            methodEditor.entryId
              ? async () => {
                  await sendEditor({
                    type: "capabilities.change",
                    id: methodEditor.entryId!,
                    action: "remove-custom",
                    expectedRevision: snapshot?.revision ?? 0,
                  });
                  closeMethod(methodEditor.document.id);
                  setTrail([]);
                  setDetail("");
                }
              : undefined
          }
          close={() => closeMethod(methodEditor.document.id)}
          confirm={confirm}
        />
      )}
      {connectorEditor && (
        <ConnectorEditor
          entry={connectorEditor.entry}
          needsAuthorization={connectorEditor.needsAuthorization}
          revision={snapshot?.revision ?? 0}
          send={sendEditor}
          openExternal={async (url) => {
            const result = await client.openExternal(url);
            if (result && !result.ok) throw Error(result.error);
          }}
          close={() => setConnectorEditor(undefined)}
          saved={(id) => {
            setConnectorEditor(undefined);
            setTrail([]);
            setDetail(id);
          }}
          confirm={confirm}
        />
      )}
    </section>
  );
}
function CapabilityFolderAction({
  source,
  location,
  disabled,
  onFileAction,
}: {
  source: Extract<
    ResourceFileSource,
    { kind: "skill-folder" | "plugin-folder" }
  >;
  location: string;
  disabled: boolean;
  onFileAction?: RunFileAction;
}) {
  const tr = useT();
  const [showPath, setShowPath] = useState(false);
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<{ message: string; error?: boolean }>();
  const pathLabel = useRef<HTMLElement>(null);
  const plugin = source.kind === "plugin-folder";

  useLayoutEffect(() => {
    pathLabel.current?.scrollIntoView({ block: "nearest" });
  }, [showPath]);

  async function openFolder() {
    if (!onFileAction || opening) return;
    setOpening(true);
    setNotice(undefined);
    try {
      await onFileAction({ source, action: "open" });
    } catch (cause) {
      setNotice({
        message:
          cause instanceof Error ? cause.message : "操作未能完成，请重试。",
        error: true,
      });
    } finally {
      setOpening(false);
    }
  }

  return (
    <div className="capability-skill-folder">
      <div className="capability-skill-folder-actions">
        <button
          type="button"
          className="ui-button ui-button--ghost ui-button--small"
          disabled={disabled || !onFileAction || opening}
          onClick={() => void openFolder()}
        >
          <DesignIcon name="folder-open" />
          {tr(plugin ? "打开插件文件夹" : "打开技能文件夹")}
        </button>
        <ResourceMenu
          target={tr(plugin ? "插件文件夹" : "技能文件夹")}
          disabled={disabled || opening}
          actions={[
            {
              label: showPath ? "收起路径" : "查看路径",
              icon: showPath ? "eye-off" : "eye",
              run: () => {
                setNotice(undefined);
                setShowPath(!showPath);
              },
            },
            {
              label: "复制路径",
              icon: "copy",
              run: async () => {
                if (onFileAction)
                  await onFileAction({ source, action: "copy" });
                else await copyResourceText(location);
                setNotice({ message: "已复制路径。" });
              },
            },
          ]}
          onNotice={(message, kind) =>
            setNotice({ message, error: kind === "error" })
          }
        />
        {notice && !notice.error && (
          <span className="ui-hint" role="status">
            {tr(notice.message)}
          </span>
        )}
      </div>
      {showPath && (
        <code
          ref={pathLabel}
          tabIndex={0}
          className="capability-skill-folder-path"
          aria-label={tr(plugin ? "插件文件夹路径" : "技能文件夹路径")}
        >
          {location}
        </code>
      )}
      {notice?.error && <ErrorNotice error={notice.message} role="alert" />}
    </div>
  );
}

function CapabilityResource({
  id,
  value,
  fileLabel,
  onOpenLink,
}: {
  id: string;
  value: CapabilityResourceValue;
  fileLabel?: CapabilityFileLabel;
  onOpenLink?(href: string, source: string): void;
}) {
  const client = useAppClient();
  const [content, setContent] = useState<
      | string
      | Extract<ResourceView, { kind: "asset" | "archive" }>
      | { kind: "unavailable" }
      | null
    >(null),
    [expanded, setExpanded] = useState(false),
    [error, setError] = useState("");
  if (typeof value === "string") return <p>{value}</p>;
  if (value.url)
    return (
      <div className="capability-reference">
        <a
          className="collaboration-link"
          href={value.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          <span>{value.title}</span>
          <DesignIcon name="external" />
        </a>
        {value.description && <p>{value.description}</p>}
      </div>
    );
  if (!value.path) return <p>{value.title}</p>;
  const fileName =
    fileLabel?.name ?? value.path.split(/[\\/]/).pop() ?? value.path;
  return (
    <details
      className="capability-resource"
      data-capability-resource-path={value.path}
      onToggle={async (e) => {
        if (e.target !== e.currentTarget) return;
        setExpanded(e.currentTarget.open);
        if (!e.currentTarget.open || content !== null) return;
        setError("");
        try {
          const response = await client.send({
            type: "capabilities.resource",
            id,
            resource: value.path!,
          });
          if (!response.ok) throw Error(response.error);
          const resource = response.value.resource;
          if (resource?.kind === "asset")
            setContent({ ...resource, title: fileName });
          else if (resource?.kind === "archive") setContent(resource);
          else if (resource?.kind === "file")
            setContent({ kind: "unavailable" });
          else if (response.value.capabilityResource)
            setContent(response.value.capabilityResource.content);
          else throw Error("未能读取这份资源，请重试。");
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }}
    >
      <summary title={value.path}>
        <DesignIcon name="file" />
        <span className="ui-item-copy">
          <span>{fileName}</span>
          {fileLabel?.directory && <small>{fileLabel.directory}</small>}
        </span>
        <DesignIcon name="chevron-down" />
      </summary>
      {error ? (
        <ErrorNotice
          error={error}
          className="ui-error capability-resource-error"
          fallback="未能预览此文件。"
          role="alert"
        />
      ) : content === null ? (
        <ResourcePreviewNotice inline />
      ) : typeof content !== "string" ? (
        content.kind === "unavailable" ? (
          <ResourcePreviewNotice inline message="此文件无法在这里预览。" />
        ) : content.kind === "archive" ? (
          <ArchivePreview archive={content} />
        ) : (
          <div className="capability-resource-document">
            <AssetPreview asset={content} visible={expanded} />
          </div>
        )
      ) : (
        <article className="capability-resource-content">
          <Markdown
            text={content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")}
            onOpenLink={onOpenLink && ((href) => onOpenLink(href, value.path!))}
          />
        </article>
      )}
    </details>
  );
}
