import { useId, useLayoutEffect, useRef, useState } from "react";
import { CatalogUsageNotice, useCatalogUsage } from "./CatalogUsage.tsx";
import {
  agentRoles,
  expertCardSummary,
  expertInstructions,
  expertIdsForDefinition,
  expertDefaultModel,
  expertDefaultTool,
  expertDefaultTuning,
  EXPERT_INSTRUCTIONS_LIMIT,
  EXPERT_SUMMARY_LIMIT,
  builtinExpertName,
  isBuiltinExpert,
  isCustomExpert,
  roleDisplayName,
  roleNameAliases,
  type AgentRole,
  type AgentRoles,
} from "../../../packages/contracts/src/agent-roles.ts";
import type {
  RendererCommand,
  Snapshot,
} from "../../../packages/contracts/src/contracts.ts";
import type { AgentToolId } from "../../../packages/contracts/src/ui-services.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT, useLocale } from "./localization.tsx";
import {
  OrganizationModal,
  type Confirmation,
} from "./OrganizationDialogs.tsx";
import { roleModelLabel } from "./role-models.ts";
import { RoleConfiguration } from "./RoleConfiguration.tsx";
import { RoleAvatar, RoleTool } from "./ConversationExperts.tsx";
import {
  expertDirectoryCategories,
  expertDirectorySections,
  type ExpertDirectoryCategory,
} from "./expert-directory.ts";
import { expertRemovalInSnapshot } from "../../../packages/contracts/src/expert-membership.ts";
import { BuiltinExpertDetails } from "./BuiltinExpertDetails.tsx";
import { CatalogHeader } from "./CatalogHeader.tsx";

function sameConfiguration(a: AgentRole, b: AgentRole) {
  return (
    a.tool === b.tool &&
    a.model === b.model &&
    a.tuning?.effort === b.tuning?.effort &&
    a.tuning?.speed === b.tuning?.speed
  );
}

export function RoleSettings({
  roles = agentRoles(null),
  mode,
  category = "all",
  onCreate,
  creation,
  onSelectCategory,
  initialRoleId,
  initialAssistantFocus = false,
  defaultTool,
  tools,
  toolSettings,
  disabled,
  send,
  confirm,
  membership,
}: {
  roles?: AgentRoles;
  category?: ExpertDirectoryCategory;
  onSelectCategory?: (category: ExpertDirectoryCategory) => void;
  initialRoleId?: string;
  initialAssistantFocus?: boolean;
  onCreate?: () => void;
  creation?: {
    role: AgentRole;
    targetId?: string;
    title?: string;
    saveLabel?: string;
    save(role: AgentRole): Promise<void>;
    trial(role: AgentRole): Promise<void>;
    close(): void;
  };
  defaultTool: AgentToolId;
  tools?: Snapshot["tools"];
  toolSettings?: Snapshot["toolSettings"];
  disabled: boolean;
  send?: (command: RendererCommand) => Promise<unknown>;
  membership?: Pick<
    Snapshot,
    "runs" | "agentRuns" | "conversations" | "workbenches"
  >;
} & (
  | { mode: "experts"; confirm: (value: Confirmation) => Promise<boolean> }
  | { mode: "assistant"; confirm?: (value: Confirmation) => Promise<boolean> }
  | { mode: "creation"; confirm: (value: Confirmation) => Promise<boolean> }
)) {
  const locale = useLocale();
  const tr = useT(),
    formId = useId();
  const [editing, setEditing] = useState<{
    role: AgentRole;
    initial: AgentRole;
    revision: number;
    cloneSourceId?: string;
  } | null>(() => {
    const role =
      creation?.role ??
      roles.experts.find((expert) => expert.id === initialRoleId);
    return role ? { role, initial: role, revision: roles.revision } : null;
  });
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [bindingSaved, setBindingSaved] = useState(false);
  const assistantControl = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (initialAssistantFocus)
      assistantControl.current?.querySelector("button")?.focus();
  }, [initialAssistantFocus]);
  const confirmingDismiss = useRef(false);
  const nameField = useRef<HTMLInputElement>(null);
  const cloneButton = useRef<HTMLButtonElement>(null);
  const previousSource = useRef<string | undefined>(undefined);
  const cloneSourceId = editing?.cloneSourceId;
  useLayoutEffect(() => {
    if (cloneSourceId) {
      nameField.current?.focus({ preventScroll: true });
      nameField.current?.select();
    } else if (previousSource.current) {
      cloneButton.current?.focus({ preventScroll: true });
    }
    previousSource.current = cloneSourceId;
  }, [cloneSourceId]);
  const locked = disabled || saving || (!send && !creation);
  const expertsTool = expertDefaultTool(roles, defaultTool);
  const expertsModel = expertDefaultModel(roles);
  const expertsTuning = expertDefaultTuning(roles);
  const en = locale === "en";
  const configurationLabel = en ? "Configuration" : "执行配置";
  const configurationProps = {
    settings: toolSettings,
    tools,
    disabled: locked,
  };
  function expertConfiguration(
    role: AgentRole,
    onChange: (role: AgentRole) => void,
  ) {
    const tool = role.tool === "inherit" ? expertsTool : role.tool;
    return (
      <div className="role-configuration-slot" data-expert-configuration>
        <RoleConfiguration
          {...configurationProps}
          scope="profile"
          name={roleDisplayName(role, tr).trim() || tr("新建专家")}
          binding={role.tool}
          tool={tool}
          model={role.tool === "inherit" ? expertsModel : role.model}
          tuning={role.tool === "inherit" ? expertsTuning : role.tuning}
          onSelect={(next, model, tuning) =>
            onChange({
              ...role,
              tool: next,
              model: next === "inherit" ? undefined : model,
              tuning: next === "inherit" ? undefined : tuning,
            })
          }
        />
      </div>
    );
  }
  async function save(command: RendererCommand, close = false) {
    if (locked || !send) return;
    setError("");
    setBindingSaved(false);
    setSaving(true);
    try {
      await send(command);
      if (close) setEditing(null);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }
  async function useDraft(action: "save" | "trial") {
    if (
      locked ||
      !editing ||
      !creation ||
      !editing.role.name.trim() ||
      !editing.role.summary?.trim() ||
      !editing.role.instructions.trim()
    )
      return;
    setError("");
    setSaving(true);
    try {
      await creation[action](editing.role);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }
  function edit(role?: AgentRole) {
    setError("");
    setBindingSaved(false);
    const draft: AgentRole = role ?? {
      id: crypto.randomUUID(),
      name: "",
      summary: "",
      instructions: "",
      tool: "inherit",
    };
    setEditing({
      revision: roles.revision,
      role: draft,
      initial: draft,
    });
  }
  function startCopy(template: AgentRole) {
    const origin = template.builtin;
    if (!origin) return;
    const baseName = tr("{0}副本", tr(builtinExpertName(origin)));
    const names = new Set(
      roles.experts
        .flatMap(roleNameAliases)
        .map((name) => name.trim().normalize("NFKC").toLowerCase()),
    );
    let name = baseName;
    for (
      let index = 2;
      names.has(name.normalize("NFKC").toLowerCase());
      index++
    )
      name = `${baseName} ${index}`;
    setError("");
    setBindingSaved(false);
    const draft: AgentRole = {
      id: crypto.randomUUID(),
      sourceRoleId: origin,
      name,
      instructions: expertInstructions(template, locale),
      summary: template.builtin
        ? tr(expertCardSummary(template))
        : expertCardSummary(template),
      tool: template.tool,
      model: template.model,
      tuning: template.tuning,
    };
    setEditing({
      cloneSourceId: template.id,
      revision: roles.revision,
      role: draft,
      initial: draft,
    });
  }
  const dirty =
    !!editing &&
    (editing.role.name !== editing.initial.name ||
      editing.role.summary !== editing.initial.summary ||
      editing.role.instructions !== editing.initial.instructions ||
      !sameConfiguration(editing.role, editing.initial));
  async function dismissEditor() {
    if (saving || confirmingDismiss.current) return;
    if (dirty && confirm) {
      confirmingDismiss.current = true;
      try {
        const discard = await confirm({
          title: "放弃未保存的修改？",
          description: "本次填写不会保存。",
          confirm: "放弃修改",
          cancel: "继续编辑",
          danger: true,
        });
        if (!discard) return;
      } finally {
        confirmingDismiss.current = false;
      }
    }
    const source =
      cloneSourceId && roles.experts.find((role) => role.id === cloneSourceId);
    if (source) edit(source);
    else if (creation) creation.close();
    else setEditing(null);
    setError("");
  }
  const persisted =
    !creation &&
    editing &&
    roles.experts.some((role) => role.id === editing.role.id);
  const template =
    editing && isBuiltinExpert(editing.role)
      ? roles.experts.find(
          (role) => role.id === editing.role.id && isBuiltinExpert(role),
        )
      : undefined;
  const origin = editing?.role.sourceRoleId;
  const removalReason =
    persisted && !template && membership
      ? expertRemovalInSnapshot(membership, editing.role.id)
      : undefined;
  const affectedConversations =
    persisted && !template
      ? (membership?.conversations.filter(
          (c) =>
            !c.deletedAt && expertIdsForDefinition(c, editing.role.id).length,
        ).length ?? 0)
      : 0;
  const target =
    creation?.targetId ??
    (persisted && !template ? editing.role.id : undefined);
  const original = target && roles.experts.find((role) => role.id === target);
  const toolOnly =
    !!original &&
    !!editing &&
    !sameConfiguration(editing.role, original) &&
    editing.role.name === original.name &&
    editing.role.summary === original.summary &&
    editing.role.instructions === original.instructions;
  const usage = useCatalogUsage("expert", target, toolOnly);
  const directory = expertDirectorySections(roles.experts, query, category);
  const categoryTitle = expertDirectoryCategories.find(
    ({ id }) => id === category,
  )?.title;
  return (
    <div className="role-settings">
      {mode === "assistant" && (
        <section
          className="ui-group role-defaults"
          aria-label={tr("默认配置")}
          data-role-defaults
        >
          <div className="ui-setting-row">
            <span className="ui-setting-title">SelfMe</span>
            <div
              className="role-configuration-slot"
              ref={assistantControl}
              data-assistant-configuration
            >
              <RoleConfiguration
                {...configurationProps}
                scope="assistant"
                name="SelfMe"
                binding={defaultTool}
                tool={defaultTool}
                model={roles.assistant.model}
                tuning={roles.assistant.tuning}
                onSelect={(tool, model, tuning) => {
                  if (tool === "inherit") return;
                  if (tool !== defaultTool)
                    return save({ type: "tool.select", id: tool });
                  return save({
                    type: "role.save",
                    role: { ...roles.assistant, tool, model, tuning },
                    expectedRevision: roles.revision,
                  });
                }}
              />
            </div>
          </div>
          <div className="ui-setting-row">
            <span className="ui-setting-title">{tr("专家")}</span>
            <div
              className="role-configuration-slot"
              data-expert-default-configuration
            >
              <RoleConfiguration
                {...configurationProps}
                scope="experts"
                name={tr("专家")}
                binding={roles.expertDefaultTool}
                tool={expertsTool}
                model={expertsModel}
                tuning={expertsTuning}
                onSelect={(tool, model, tuning) =>
                  save({
                    type: "role.expert-default",
                    tool,
                    model: tool === "inherit" ? undefined : model,
                    tuning: tool === "inherit" ? undefined : tuning,
                    expectedRevision: roles.revision,
                  })
                }
              />
            </div>
          </div>
        </section>
      )}
      {mode === "experts" && (
        <section
          className="role-experts expert-directory"
          aria-label={tr("专家")}
        >
          <CatalogHeader
            title={tr(category === "all" ? "专家" : categoryTitle)}
            query={query}
            onQueryChange={setQuery}
            searchLabel={tr("查找专家")}
            searchPlaceholder={tr("按名称或职责查找…")}
            addLabel={tr("新建专家")}
            addDisabled={locked}
            onAdd={() => edit()}
            creation={
              onCreate ? { onCreate, manualLabel: tr("手动新建") } : undefined
            }
          />
          {directory.length ? (
            <div className="expert-directory-sections">
              {directory.map(({ title, roles: entries }, index) => {
                const Group = title ? "section" : "div";
                const headingId = title
                  ? `${formId}-section-${index}`
                  : undefined;
                return (
                  <Group key={title ?? "results"} aria-labelledby={headingId}>
                    {title && (
                      <h2 id={headingId} className="expert-directory-heading">
                        {tr(title)}
                      </h2>
                    )}
                    <div className="expert-directory-grid">
                      {entries.map((role) => {
                        const tool =
                          role.tool === "inherit" ? expertsTool : role.tool;
                        const model = roleModelLabel(
                          toolSettings?.[tool],
                          role.tool === "inherit" ? expertsModel : role.model,
                        );
                        const source = role.sourceRoleId;
                        const profile = source
                          ? "copy"
                          : isBuiltinExpert(role)
                            ? "builtin"
                            : "custom";
                        const originLabel = source
                          ? tr("源自{0}", tr(builtinExpertName(source)))
                          : profile === "custom" && !title && category === "all"
                            ? tr("自定义专家")
                            : undefined;
                        const name = roleDisplayName(role, tr);
                        const summary = expertCardSummary(role);
                        return (
                          <button
                            className="catalog-card expert-directory-card"
                            data-expert-role={role.id}
                            data-expert-profile={profile}
                            key={role.id}
                            type="button"
                            disabled={locked}
                            onClick={() => edit(role)}
                          >
                            <span className="expert-card-heading">
                              <RoleAvatar id={role.id} name={name} />
                              <strong className="catalog-card-title">
                                {name}
                              </strong>
                              <DesignIcon name="chevron-right" />
                            </span>
                            <span className="catalog-card-summary expert-card-duty">
                              {isCustomExpert(role) ? summary : tr(summary)}
                            </span>
                            <span className="expert-card-meta">
                              <RoleTool id={tool} />
                              {model && (
                                <span
                                  className="expert-card-model"
                                  data-tooltip={model}
                                >
                                  {model}
                                </span>
                              )}
                              {originLabel && (
                                <span className="expert-card-origin">
                                  {originLabel}
                                </span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </Group>
                );
              })}
            </div>
          ) : (
            <p className="settings-subtitle">
              {tr(query ? "没有匹配的专家" : "还没有专家")}
            </p>
          )}
        </section>
      )}
      {!editing && error && <ErrorNotice error={error} role="alert" />}
      {editing && (
        <OrganizationModal
          title={
            creation
              ? tr(creation.title ?? "专家草稿")
              : template
                ? tr("内置专家")
                : tr(
                    cloneSourceId
                      ? "创建专家副本"
                      : persisted
                        ? "编辑专家"
                        : "新建专家",
                  )
          }
          configuration
          className="role-settings-dialog expert-profile-dialog"
          busy={saving}
          onClose={dismissEditor}
        >
          {template ? (
            <>
              <BuiltinExpertDetails
                role={template}
                toolLabel={configurationLabel}
                bindingSaved={bindingSaved}
                toolPicker={expertConfiguration(template, async (role) => {
                  const saved = await save({
                    type: "role.save",
                    role,
                    expectedRevision: roles.revision,
                  });
                  if (saved) setBindingSaved(true);
                })}
              />
              <footer className="dialog-actions expert-profile-actions">
                {error && <ErrorNotice error={error} role="alert" />}
                <button
                  className="ui-button ui-button--primary"
                  type="button"
                  data-action="clone-expert"
                  disabled={locked}
                  ref={cloneButton}
                  onClick={() => startCopy(template)}
                >
                  <DesignIcon name="copy" />
                  {tr("创建副本")}
                </button>
              </footer>
            </>
          ) : (
            <form
              className="role-editor"
              data-custom-expert
              data-expert-copy={origin || undefined}
              onSubmit={async (event) => {
                event.preventDefault();
                if (creation) {
                  await useDraft("save");
                  return;
                }
                const { role, revision } = editing;
                const saved = await save(
                  cloneSourceId
                    ? {
                        type: "role.clone",
                        sourceRoleId: cloneSourceId,
                        role: {
                          id: role.id,
                          name: role.name,
                          summary: role.summary,
                          instructions: role.instructions,
                          tool: role.tool,
                          model: role.model,
                          tuning: role.tuning,
                        },
                        expectedRevision: revision,
                      }
                    : { type: "role.save", role, expectedRevision: revision },
                  true,
                );
                if (
                  saved &&
                  !persisted &&
                  category !== "all" &&
                  category !== "custom"
                ) {
                  setQuery("");
                  onSelectCategory?.("custom");
                }
              }}
            >
              <div className="role-editor-fields">
                {origin && (
                  <p className="expert-copy-origin" data-expert-origin={origin}>
                    <DesignIcon name="copy" />
                    {tr("源自{0}", tr(builtinExpertName(origin)))}
                  </p>
                )}
                <div className="expert-editor-field">
                  <label className="ui-label" htmlFor={formId + "-name"}>
                    {tr("名称")}
                  </label>
                  <input
                    id={formId + "-name"}
                    ref={nameField}
                    className="ui-input"
                    data-dialog-initial-focus
                    required
                    maxLength={60}
                    value={editing.role.name}
                    disabled={locked}
                    onChange={(event) =>
                      setEditing({
                        ...editing,
                        role: { ...editing.role, name: event.target.value },
                      })
                    }
                  />
                </div>
                <div className="expert-editor-field">
                  <label className="ui-label" htmlFor={formId + "-summary"}>
                    {tr("专家职责")}
                  </label>
                  <input
                    id={formId + "-summary"}
                    className="ui-input"
                    required
                    maxLength={EXPERT_SUMMARY_LIMIT}
                    placeholder={tr("帮读者找出说明书里跟不上的步骤。")}
                    value={editing.role.summary ?? ""}
                    disabled={locked}
                    onChange={(event) =>
                      setEditing({
                        ...editing,
                        role: { ...editing.role, summary: event.target.value },
                      })
                    }
                  />
                </div>
                <div className="expert-editor-field">
                  <label
                    className="ui-label"
                    htmlFor={formId + "-instructions"}
                  >
                    {tr("工作指令")}
                  </label>
                  <textarea
                    id={formId + "-instructions"}
                    className="ui-input"
                    rows={6}
                    required
                    maxLength={EXPERT_INSTRUCTIONS_LIMIT}
                    placeholder={tr(
                      "以第一次使用的读者身份按步骤试走，指出第一个卡住的位置。",
                    )}
                    value={editing.role.instructions}
                    disabled={locked}
                    onChange={(event) =>
                      setEditing({
                        ...editing,
                        role: {
                          ...editing.role,
                          instructions: event.target.value,
                        },
                      })
                    }
                  />
                </div>
                <div className="role-editor-tool">
                  <span className="ui-label">{configurationLabel}</span>
                  {expertConfiguration(editing.role, (role) =>
                    setEditing({ ...editing, role }),
                  )}
                </div>
                {error && <ErrorNotice error={error} role="alert" />}
              </div>
              <CatalogUsageNotice
                usage={usage}
                dirty={dirty}
                busy={locked}
                onLeave={creation?.close ?? (() => setEditing(null))}
              />
              <footer className="dialog-actions role-editor-actions">
                {creation && (
                  <button
                    type="button"
                    className="ui-button ui-button--ghost"
                    onClick={() => void useDraft("trial")}
                    data-tooltip={
                      en
                        ? "Try the instructions using this conversation’s configuration"
                        : "用当前对话的执行配置试用工作指令"
                    }
                    disabled={
                      locked ||
                      !editing.role.name.trim() ||
                      !editing.role.summary?.trim() ||
                      !editing.role.instructions.trim()
                    }
                  >
                    {tr("试用")}
                  </button>
                )}
                {persisted && confirm && (
                  <button
                    className="ui-icon-button role-remove"
                    type="button"
                    disabled={locked}
                    aria-disabled={removalReason ? true : undefined}
                    aria-label={tr("删除专家")}
                    data-tooltip={tr(removalReason ?? "删除专家")}
                    onClick={async () => {
                      if (removalReason) {
                        setError(removalReason);
                        return;
                      }
                      if (
                        await confirm({
                          title: "删除专家",
                          subject: editing.role.name,
                          description: affectedConversations
                            ? tr(
                                "将从 {0} 段对话中移除这位专家。已有的工作记录仍可查阅。",
                                affectedConversations,
                              )
                            : "已有的工作记录仍可查阅。",
                          confirm: "删除",
                          danger: true,
                        })
                      )
                        void save(
                          {
                            type: "role.remove",
                            roleId: editing.role.id,
                            expectedRevision: editing.revision,
                          },
                          true,
                        );
                    }}
                  >
                    <DesignIcon name="trash" />
                  </button>
                )}
                <button
                  className="ui-button"
                  type="button"
                  disabled={saving}
                  onClick={dismissEditor}
                >
                  {tr("取消")}
                </button>
                <button
                  className="ui-button ui-button--primary"
                  type="submit"
                  disabled={
                    locked ||
                    (persisted && !dirty) ||
                    !editing.role.name.trim() ||
                    !editing.role.summary?.trim() ||
                    !editing.role.instructions.trim()
                  }
                >
                  {tr(
                    creation
                      ? (creation.saveLabel ?? "保存专家")
                      : cloneSourceId
                        ? "创建副本"
                        : persisted
                          ? "保存修改"
                          : "创建专家",
                  )}
                </button>
              </footer>
            </form>
          )}
        </OrganizationModal>
      )}
    </div>
  );
}
