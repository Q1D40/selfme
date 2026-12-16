import { copyBuiltinWorkbench } from "../../../packages/contracts/src/workbenches.ts";
import { useEffect, useId, useRef, useState } from "react";
import type { RendererCommand } from "../../../packages/contracts/src/contracts.ts";
import type { AppLocale } from "../../../packages/contracts/src/language.ts";
import {
  agentRoles,
  roleDisplayName,
  type AgentRoles,
} from "../../../packages/contracts/src/agent-roles.ts";
import { capabilityCatalog } from "../../../packages/contracts/src/capability-catalog.ts";
import {
  isPluginSkill,
  type CapabilitySnapshot,
} from "../../../packages/contracts/src/capabilities.ts";
import {
  WORKBENCH_LIMITS,
  resolveWorkbenchBinding,
  workbenchNameKey,
  type CustomWorkbench,
  type CustomWorkbenches,
  type WorkbenchSampleMaterial,
} from "../../../packages/contracts/src/workbenches.ts";
import { CatalogHeader } from "./CatalogHeader.tsx";
import { useCatalogUsage } from "./CatalogUsage.tsx";
import { DesignIcon, type DesignIconName } from "./DesignIcon.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { restoreAppFocus } from "./focus-modality.ts";
import {
  OrganizationModal,
  type Confirmation,
} from "./OrganizationDialogs.tsx";
import { useLocale, useT } from "./localization.tsx";
import {
  professionalWorkbenchCategories as categories,
  professionalWorkbenches as templates,
  type ProfessionalWorkbenchCategoryId,
} from "./professional-workbenches.ts";
import type { PreviewDocument, PreviewPanelProps } from "./PreviewPanel.tsx";
import { WorkflowDefinition } from "./WorkbenchWorkflow.tsx";
import {
  WorkbenchEditor,
  type WorkbenchEditorMode,
} from "./WorkbenchEditor.tsx";
import {
  emptyWorkbenchSetup,
  WorkbenchSampleMaterials,
  type WorkbenchOptions,
} from "./WorkbenchSetupFields.tsx";
import { skillChoiceSources } from "./skill-choice-sources.ts";
import "./professional-workbenches.css";

export type WorkbenchSelection =
  "all" | "custom" | ProfessionalWorkbenchCategoryId;

const categoryIcons: Record<WorkbenchSelection, DesignIconName> = {
  all: "grid",
  development: "terminal",
  design: "map-layout",
  content: "edit",
  analysis: "layers",
  personal: "compass",
  custom: "workbench",
};
const emptyCatalog: CustomWorkbenches = { revision: 0, items: [] };
const builtinExperts = agentRoles(undefined).experts;

export function WorkbenchesNav({
  selection,
  onSelect,
  catalog = emptyCatalog,
}: {
  selection: WorkbenchSelection;
  onSelect: (category: WorkbenchSelection) => void;
  catalog?: CustomWorkbenches;
}) {
  const locale = useLocale(),
    tr = useT();
  const entries = [...templates, ...catalog.items];
  const sections = [
    { id: "all" as const, label: tr("全部工作台"), count: entries.length },
    ...categories.map(({ id, label }) => ({
      id,
      label: label[locale],
      count: entries.filter((item) => item.category === id).length,
    })),
    {
      id: "custom" as const,
      label: tr("我的工作台"),
      count: catalog.items.length,
    },
  ];
  return (
    <nav className="sidebar-nav" aria-label={tr("工作台分类")}>
      {sections.map(({ id, label, count }) => (
        <button
          key={id}
          type="button"
          className={
            id === "custom"
              ? "ui-nav-item capability-nav-custom"
              : "ui-nav-item"
          }
          data-workbench-category={id}
          aria-current={selection === id ? "page" : undefined}
          onClick={() => onSelect(id)}
        >
          <DesignIcon name={categoryIcons[id]} />
          <span>{label}</span>
          <span className="ui-nav-meta capability-nav-count">{count}</span>
        </button>
      ))}
    </nav>
  );
}

type Entry = {
  content: CustomWorkbench;
  icon: DesignIconName;
  custom: boolean;
  searchText: string;
};

function directoryEntries(
  catalog: CustomWorkbenches,
  locale: AppLocale,
  roles?: AgentRoles,
): Entry[] {
  const builtin = templates.map((item) => {
    const binding = resolveWorkbenchBinding(item.id, catalog, roles, locale);
    return {
      content: {
        id: item.id,
        category: item.category,
        title: item.title[locale],
        description: item.description[locale],
        materials: item.materials[locale],
        deliverables: item.deliverables[locale],
        exampleTask: (binding?.exampleTask ?? item.exampleTask)[locale],
        composition: binding && {
          skills: [...binding.composition.skills],
          experts: [...binding.composition.experts],
          instructions: binding.composition.instructions,
        },
        workflow: binding?.workflow,
        workflowMode: binding?.workflowMode,
        sampleMaterials: binding ? [...binding.sampleMaterials] : [],
      },
      icon: item.icon,
      custom: false,
      searchText: [
        item.title,
        item.description,
        item.materials,
        item.deliverables,
      ]
        .flatMap(Object.values)
        .join(" "),
    };
  });
  return [
    ...catalog.items.map((item) => ({
      content: item,
      icon:
        templates.find(({ id }) => id === item.sourceId)?.icon ??
        categoryIcons[item.category ?? "custom"],
      custom: true,
      searchText: [
        item.title,
        item.description,
        item.materials,
        item.deliverables,
      ].join(" "),
    })),
    ...builtin,
  ];
}

function matchesSearch(entry: Entry, words: string[]) {
  const category = categories.find(({ id }) => id === entry.content.category);
  const text = workbenchNameKey(
    entry.searchText +
      " " +
      (category ? Object.values(category.label).join(" ") : ""),
  );
  return words.every((word) => text.includes(word));
}

function allNames(catalog: CustomWorkbenches, except?: string) {
  return new Set(
    [
      ...templates.flatMap(({ title }) => Object.values(title)),
      ...catalog.items
        .filter(({ id }) => id !== except)
        .map(({ title }) => title),
    ].map(workbenchNameKey),
  );
}

function copyTitle(
  source: string,
  names: ReadonlySet<string>,
  tr: ReturnType<typeof useT>,
) {
  for (let index = 1; ; index++) {
    const suffix = index === 1 ? "" : ` ${index}`;
    const room =
      WORKBENCH_LIMITS.title - tr("{0}副本", "").length - suffix.length;
    const shortened = source
      .slice(0, room)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd();
    const title = tr("{0}副本", shortened) + suffix;
    if (!names.has(workbenchNameKey(title))) return title;
  }
}

type EditorState = {
  mode: WorkbenchEditorMode;
  initial: CustomWorkbench;
  previousId?: string;
};
type PageProps = {
  selection: WorkbenchSelection;
  onSelect: (selection: WorkbenchSelection) => void;
  catalog?: CustomWorkbenches;
  capabilities?: CapabilitySnapshot;
  agentRoles?: AgentRoles;
  chooseSampleFiles: () => Promise<string[]>;
  onPreviewMaterial: (
    item: WorkbenchSampleMaterial,
  ) => Promise<PreviewDocument>;
  onFileAction?: PreviewPanelProps["onFileAction"];
  onUse: (workbenchId: string) => void;
  onCreate?: () => void;
  initialId?: string;
  send: (command: RendererCommand) => Promise<unknown>;
  disabled: boolean;
  confirm: (value: Confirmation) => Promise<boolean>;
};

function WorkbenchComposition({
  composition,
  options,
}: {
  composition: NonNullable<
    ReturnType<typeof resolveWorkbenchBinding>
  >["composition"];
  options: WorkbenchOptions;
}) {
  const locale = useLocale(),
    tr = useT(),
    id = useId();
  const groups = (["skills", "experts"] as const).filter(
    (group) => composition[group].length,
  );
  return (
    <section
      className="workbench-composition"
      aria-labelledby={id}
      data-workbench-setup
    >
      <h3 id={id}>{tr("工作台组成")}</h3>
      {groups.length > 0 && (
        <div className="workbench-composition-columns">
          {groups.map((group) => (
            <div
              key={group}
              className="workbench-composition-group"
              data-workbench-group={group}
            >
              <h4>
                <DesignIcon name={group} />
                {tr(group === "skills" ? "技能" : "专家")}
              </h4>
              <ul className="workbench-member-list">
                {composition[group].map(({ id }) => {
                  const option = options[group].find((item) => item.id === id);
                  return (
                    <li key={id} data-workbench-member={id}>
                      <span>
                        {option?.name ??
                          tr(group === "skills" ? "技能已移除" : "专家已移除")}
                      </span>
                      {option?.status && <small>{option.status}</small>}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
      {composition.instructions[locale] && (
        <div className="workbench-instructions">
          <h4>{tr("工作指令")}</h4>
          <p data-workbench-instructions>{composition.instructions[locale]}</p>
        </div>
      )}
    </section>
  );
}

export function WorkbenchesPage({
  selection,
  onSelect,
  catalog = emptyCatalog,
  capabilities,
  agentRoles: roles,
  onUse,
  onCreate,
  initialId,
  chooseSampleFiles,
  onPreviewMaterial,
  onFileAction,
  send,
  disabled,
  confirm,
}: PageProps) {
  const locale = useLocale(),
    tr = useT(),
    id = useId();
  const page = useRef<HTMLElement>(null);
  const [query, setQuery] = useState("");
  const [openedId, setOpenedId] = useState<string | null>(initialId ?? null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => setQuery(""), [selection]);

  const entries = directoryEntries(catalog, locale, roles);
  const opened = entries.find(({ content }) => content.id === openedId);
  const usage = useCatalogUsage(
    "workbench",
    opened?.custom ? (openedId ?? undefined) : undefined,
  );
  const experts = roles?.experts ?? builtinExperts;
  const binding =
    opened &&
    resolveWorkbenchBinding(opened.content.id, catalog, roles, locale);
  const capabilityEntries = capabilities?.entries ?? capabilityCatalog;
  const availability = new Map(
    capabilities?.entries.map(({ id, availability }) => [id, availability]),
  );
  const skillSources = skillChoiceSources(capabilityEntries, tr);
  const options: WorkbenchOptions = {
    skills: capabilityEntries
      .filter((item) => item.section === "skills" && !item.internal)
      .map((item) => {
        const state = availability.get(item.id);
        return {
          id: item.id,
          name: item.source || isPluginSkill(item) ? item.name : tr(item.name),
          status: state && !state.available ? tr(state.label) : undefined,
          source: skillSources.get(item.id),
        };
      }),
    experts: experts.map((role) => ({
      id: role.id,
      name: roleDisplayName(role, tr, experts),
    })),
  };
  const words = workbenchNameKey(query).split(/\s+/).filter(Boolean);
  const shown = entries.filter(
    (entry) =>
      (selection === "all" ||
        (selection === "custom"
          ? entry.custom
          : entry.content.category === selection)) &&
      matchesSearch(entry, words),
  );
  const category = categories.find((item) => item.id === selection);
  const groups = [
    { id: null, label: tr("未分类") },
    ...categories.map(({ id, label }) => ({ id, label: label[locale] })),
  ];
  const names = allNames(
    catalog,
    editor?.mode === "edit" ? editor.initial.id : undefined,
  );
  function openDetails(entryId: string) {
    setError("");
    setOpenedId(entryId);
  }
  function returnFocus(entryId?: string) {
    requestAnimationFrame(() => {
      const target =
        entryId &&
        page.current?.querySelector<HTMLElement>(
          `[data-workbench-id="${CSS.escape(entryId)}"]`,
        );
      restoreAppFocus(
        target ||
          page.current?.querySelector<HTMLElement>("[data-catalog-add]") ||
          null,
      );
    });
  }
  function beginNew() {
    setError("");
    setEditor({
      mode: "new",
      initial: {
        id: crypto.randomUUID(),
        title: "",
        description: "",
        category: category?.id ?? null,
        materials: "",
        deliverables: "",
        exampleTask: "",
        composition: emptyWorkbenchSetup(),
        sampleMaterials: [],
      },
    });
  }
  function beginCopy(content: CustomWorkbench, sourceId?: string) {
    setError("");
    const source =
      sourceId && entries.some((entry) => entry.content.id === sourceId)
        ? sourceId
        : undefined;
    if (templates.some((item) => item.id === content.id))
      content = copyBuiltinWorkbench(content, locale);
    const originalPreset = templates.find(
      (item) => item.id === content.sourceId,
    );
    setEditor({
      mode: "copy",
      previousId: source,
      initial: structuredClone({
        ...content,
        composition: content.composition ?? emptyWorkbenchSetup(),
        sampleMaterials: content.sampleMaterials ?? [],
        id: crypto.randomUUID(),
        sourceId: source ?? originalPreset?.id,
        title: copyTitle(content.title, allNames(catalog), tr),
      }),
    });
  }
  function closeEditor() {
    setEditor(null);
    setOpenedId(editor?.previousId ?? null);
    if (!editor?.previousId) returnFocus();
  }
  async function save(draft: CustomWorkbench) {
    if (!editor) return;
    const updating = editor.mode === "edit";
    // If a copy's source was deleted while the form was open, the snapshot
    // still contains everything the user is saving.
    const workbench =
      !updating &&
      draft.sourceId &&
      !entries.some(({ content }) => content.id === draft.sourceId)
        ? { ...draft, sourceId: undefined }
        : draft;
    await send({
      type: updating ? "workbench.update" : "workbench.create",
      workbench,
      expectedRevision: catalog.revision,
    });
    if (category && category.id !== workbench.category) onSelect("custom");
    const saved = {
      content: workbench,
      custom: true,
      icon: categoryIcons.custom,
      searchText: [
        workbench.title,
        workbench.description,
        workbench.materials,
        workbench.deliverables,
      ].join(" "),
    };
    if (!matchesSearch(saved, words)) setQuery("");
    setEditor(null);
    openDetails(workbench.id);
  }
  async function remove(entry: Entry) {
    if (removing || disabled) return;
    setRemoving(true);
    setError("");
    const revision = catalog.revision;
    try {
      if (
        !(await confirm({
          title: "删除工作台",
          subject: entry.content.title,
          description: usage
            ? tr(
                "删除后无法恢复。已选用它的 {0} 段对话保留原有流程。",
                usage.uses.length,
              )
            : "删除后无法恢复。",
          confirm: "删除",
          danger: true,
        }))
      )
        return;
      await send({
        type: "workbench.remove",
        id: entry.content.id,
        expectedRevision: revision,
      });
      setOpenedId(null);
      returnFocus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRemoving(false);
    }
  }

  return (
    <section
      ref={page}
      className="settings-page catalog-page workbench-directory"
      aria-label={tr("专业工作台")}
    >
      <CatalogHeader
        title={
          category?.label[locale] ??
          tr(selection === "custom" ? "我的工作台" : "专业工作台")
        }
        query={query}
        onQueryChange={setQuery}
        searchLabel={tr("查找工作台")}
        searchPlaceholder={tr("按名称、材料或成果查找…")}
        addLabel={tr("新建工作台")}
        addDisabled={disabled}
        onAdd={beginNew}
        creation={
          onCreate ? { onCreate, manualLabel: tr("手动新建") } : undefined
        }
      />
      {shown.length ? (
        <div className="workbench-sections">
          {groups.map((section) => {
            const items = shown.filter(
              ({ content }) => content.category === section.id,
            );
            if (!items.length) return null;
            const headingId = id + "-" + (section.id ?? "uncategorized");
            return (
              <section
                key={section.id ?? "uncategorized"}
                aria-label={category ? section.label : undefined}
                aria-labelledby={category ? undefined : headingId}
              >
                {!category && (
                  <h2 id={headingId} className="workbench-category-heading">
                    {section.label}
                  </h2>
                )}
                <div className="workbench-grid">
                  {items.map((entry) => (
                    <button
                      key={entry.content.id}
                      type="button"
                      className="catalog-card workbench-card"
                      data-workbench-id={entry.content.id}
                      data-category={entry.content.category ?? "custom"}
                      aria-haspopup="dialog"
                      onClick={() => openDetails(entry.content.id)}
                    >
                      <span className="workbench-card-heading">
                        <DesignIcon
                          name={entry.icon}
                          className="workbench-symbol"
                        />
                        <strong className="catalog-card-title">
                          {entry.content.title}
                        </strong>
                        <DesignIcon
                          name="chevron-right"
                          className="workbench-chevron"
                        />
                      </span>
                      <span className="catalog-card-summary">
                        {entry.content.description}
                      </span>
                      {!!entry.content.workflow?.length && (
                        <span className="workflow-card-path">
                          <DesignIcon name="list" />
                          <span>
                            {tr("{0} 步", entry.content.workflow.length)}
                            {" · "}
                            {entry.content.workflow[0].title[locale]}
                            {entry.content.workflow.length > 1 &&
                              " → " +
                                entry.content.workflow.at(-1)!.title[locale]}
                          </span>
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="workbench-empty">
          <p role="status">
            {tr(
              words.length
                ? "没有找到匹配的工作台"
                : "还没有自己的工作台。可以新建，也可以从内置工作台创建副本。",
            )}
          </p>
          {words.length > 0 && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setQuery("");
                page.current
                  ?.querySelector<HTMLInputElement>("[type=search]")
                  ?.focus();
              }}
            >
              {tr("清除搜索")}
            </button>
          )}
        </div>
      )}
      {editor ? (
        <WorkbenchEditor
          key={editor.initial.id}
          mode={editor.mode}
          initial={editor.initial}
          disabled={disabled}
          existing={catalog.items.find(({ id }) => id === editor.initial.id)}
          sourceName={
            entries.find(
              ({ content }) =>
                content.id ===
                (editor.mode === "copy"
                  ? (editor.previousId ?? editor.initial.sourceId)
                  : editor.initial.sourceId),
            )?.content.title
          }
          options={options}
          chooseSampleFiles={chooseSampleFiles}
          onPreviewMaterial={onPreviewMaterial}
          onFileAction={onFileAction}
          names={names}
          onSave={save}
          onClose={closeEditor}
          confirm={confirm}
          onRecover={(draft) => beginCopy(draft, editor.initial.id)}
        />
      ) : (
        opened && (
          <OrganizationModal
            title={opened.content.title}
            translateTitle={false}
            className={
              binding
                ? "workbench-profile workbench-profile--bound"
                : "workbench-profile"
            }
            configuration
            busy={removing}
            descriptionId={id + "-purpose"}
            onClose={() => {
              if (removing) return;
              setOpenedId(null);
              returnFocus(opened.content.id);
            }}
          >
            <div
              className="workbench-profile-body"
              data-category={opened.content.category ?? "custom"}
            >
              <p id={id + "-purpose"}>{opened.content.description}</p>
              {!!opened.content.workflow?.length && (
                <WorkflowDefinition
                  flow={opened.content.workflow}
                  mode={opened.content.workflowMode ?? "adaptive"}
                />
              )}
              {binding &&
                (!!binding.composition.skills.length ||
                  !!binding.composition.experts.length ||
                  !!binding.composition.instructions[locale]) && (
                  <WorkbenchComposition
                    composition={binding.composition}
                    options={options}
                  />
                )}
              {(opened.content.materials || opened.content.deliverables) && (
                <dl className="workbench-profile-fields">
                  {opened.content.materials && (
                    <div>
                      <dt>{tr("参考材料")}</dt>
                      <dd>{opened.content.materials}</dd>
                    </div>
                  )}
                  {opened.content.deliverables && (
                    <div>
                      <dt>{tr("产出示例")}</dt>
                      <dd>{opened.content.deliverables}</dd>
                    </div>
                  )}
                </dl>
              )}
              {(opened.content.exampleTask ||
                !!opened.content.sampleMaterials?.length) && (
                <details
                  className="workbench-optional workbench-example"
                  data-workbench-example
                >
                  <summary>
                    <span>{tr("任务示例")}</span>
                    <DesignIcon name="chevron-right" />
                  </summary>
                  {opened.content.exampleTask && (
                    <blockquote>{opened.content.exampleTask}</blockquote>
                  )}
                  {!!opened.content.sampleMaterials?.length && (
                    <div className="workbench-example-files">
                      <h4>{tr("示例材料")}</h4>
                      <WorkbenchSampleMaterials
                        items={opened.content.sampleMaterials}
                      />
                    </div>
                  )}
                </details>
              )}
              {error && <ErrorNotice error={error} role="alert" />}
            </div>
            <footer className="dialog-actions workbench-profile-actions">
              {opened.custom && (
                <button
                  className="ui-icon-button workbench-delete"
                  type="button"
                  aria-label={tr("删除工作台")}
                  data-tooltip={tr("删除工作台")}
                  disabled={disabled || removing}
                  onClick={() => void remove(opened)}
                >
                  <DesignIcon name="trash" />
                </button>
              )}
              <button
                className={
                  opened.custom || binding
                    ? "ui-button"
                    : "ui-button ui-button--primary"
                }
                type="button"
                disabled={disabled || removing}
                onClick={() => beginCopy(opened.content, opened.content.id)}
              >
                <DesignIcon name="copy" />
                {tr("创建副本")}
              </button>
              {opened.custom && (
                <button
                  className={
                    binding ? "ui-button" : "ui-button ui-button--primary"
                  }
                  type="button"
                  disabled={disabled || removing}
                  onClick={() =>
                    setEditor({
                      mode: "edit",
                      initial: opened.content,
                      previousId: opened.content.id,
                    })
                  }
                >
                  <DesignIcon name="edit" />
                  {tr("编辑")}
                </button>
              )}
              {binding && (
                <button
                  className="ui-button ui-button--primary"
                  type="button"
                  data-workbench-use={binding.id}
                  disabled={disabled || removing}
                  onClick={() => {
                    setOpenedId(null);
                    onUse(binding.id);
                  }}
                >
                  <DesignIcon name="compose" />
                  {tr("使用工作台")}
                </button>
              )}
            </footer>
          </OrganizationModal>
        )
      )}
    </section>
  );
}
