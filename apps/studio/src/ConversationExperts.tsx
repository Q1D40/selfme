import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  ASSISTANT_NAME,
  ASSISTANT_ROLE_ID,
  expertDefinitionIdentity,
  expertMemberNameSchema,
  roleDisplayName,
  type AgentRole,
  type MemberExpert,
} from "../../../packages/contracts/src/agent-roles.ts";
import type { Snapshot } from "../../../packages/contracts/src/contracts.ts";
import { findToolModel } from "../../../packages/contracts/src/tool-model-options.ts";
import {
  modelLabelForId,
  recordedEffortLabel,
  roleSpeedLabel,
} from "./role-models.ts";
import { mentionNames } from "./role-mentions.tsx";
import {
  isWorkbenchExpert,
  type WorkbenchBinding,
} from "../../../packages/contracts/src/workbenches.ts";
import {
  agentToolName,
  type AgentToolId,
  type ExecutionConfiguration,
} from "../../../packages/contracts/src/ui-services.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { useLocale, useT } from "./localization.tsx";
import { APP_AI_TOOLS } from "./tool-catalog.ts";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { OrganizationModal } from "./OrganizationDialogs.tsx";

const normalized = (value: string) => value.normalize("NFKC").toLowerCase();

export function filterExperts(roles: readonly AgentRole[], query: string) {
  const needle = normalized(query.trim());
  return roles.filter(
    (role) =>
      !needle ||
      [...mentionNames(role), role.id].some((name) =>
        normalized(name).includes(needle),
      ),
  );
}

export function RoleAvatar({ id, name }: { id: string; name: string }) {
  const first = [...name.trim()][0]?.toUpperCase() ?? "·";
  const palette =
    Array.from(id).reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4;
  return (
    <span
      className="expert-avatar"
      data-tone={id === ASSISTANT_ROLE_ID ? "brand" : palette}
      aria-hidden="true"
    >
      {id === ASSISTANT_ROLE_ID ? <DesignIcon name="selfme" /> : first}
    </span>
  );
}

export function RoleTool({
  id,
  configuration,
  toolSettings,
}: {
  id: AgentToolId;
  configuration?: ExecutionConfiguration;
  toolSettings?: Snapshot["toolSettings"];
}) {
  const en = useLocale() === "en";
  const reported = configuration?.reportedModel;
  const tr = useT();
  const { model, effort, speed } = configuration?.effective ?? {};
  // Only look up labels. Historical replies must never inherit today's defaults.
  const models = toolSettings?.[id]?.models ?? [];
  const recorded = model && model !== "inherit" ? model : reported;
  const choice = findToolModel(models, recorded);
  const details = [
    modelLabelForId(models, recorded),
    effort && effort !== "inherit" && recordedEffortLabel(choice, effort, tr),
    speed && speed !== "inherit" && roleSpeedLabel(choice, speed, tr),
  ]
    .filter(Boolean)
    .join(" · ");
  const report =
    reported &&
    reported !== "inherit" &&
    reported !== recorded &&
    (!choice || choice !== findToolModel(models, reported))
      ? (en ? "Model reported by CLI · " : "CLI 返回的模型 · ") +
        (reported === "auto" ? "Auto" : reported)
      : undefined;
  const hint = details
    ? [tr("本轮配置"), details, report].filter(Boolean).join(" · ")
    : undefined;
  const tool = APP_AI_TOOLS.find((tool) => tool.id === id);
  return (
    <span
      className="expert-tool-identity"
      data-tooltip={hint}
      tabIndex={configuration && hint ? 0 : undefined}
      aria-label={
        configuration && hint ? agentToolName(id) + " · " + hint : undefined
      }
    >
      {tool && <img src={tool.icon} width="14" height="14" alt="" />}
      <span>{agentToolName(id)}</span>
    </span>
  );
}

function EditMemberName({
  role,
  onClose,
  onSave,
}: {
  role: MemberExpert;
  onClose: () => void;
  onSave: (alias: string | null) => Promise<void>;
}) {
  const tr = useT();
  const field = useId();
  const failure = useId();
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState(role.member?.alias ?? "");
  const defaultName = roleDisplayName(
    { ...role, member: role.member && { ...role.member, alias: undefined } },
    tr,
  );
  const close = () => {
    if (!savingRef.current) onClose();
  };
  return (
    <OrganizationModal title="修改称呼" onClose={close} busy={saving}>
      <form
        className="project-dialog-body"
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
          )
            event.preventDefault();
        }}
        onSubmit={async (event) => {
          event.preventDefault();
          if (savingRef.current) return;
          const alias = name.trim() || null;
          if (alias && !expertMemberNameSchema.safeParse(alias).success) {
            setError("称呼应为 1 到 60 个字符，且不能包含 @。");
            return;
          }
          savingRef.current = true;
          setSaving(true);
          setError("");
          try {
            await onSave(alias === defaultName ? null : alias);
            onClose();
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
          } finally {
            savingRef.current = false;
            setSaving(false);
          }
        }}
      >
        <div className="project-dialog-content">
          <div className="ui-field-stack">
            <div className="member-name-label">
              <label className="ui-label" htmlFor={field}>
                {tr("对话内称呼")}
              </label>
              {name && (
                <button
                  className="ui-button ui-button--ghost member-name-reset"
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    setName("");
                    setError("");
                  }}
                >
                  {tr("恢复默认称呼")}
                </button>
              )}
            </div>
            <input
              id={field}
              className="ui-input"
              data-dialog-initial-focus
              data-dialog-select-initial
              value={name}
              placeholder={defaultName}
              maxLength={60}
              disabled={saving}
              aria-invalid={!!error || undefined}
              aria-describedby={error ? failure : undefined}
              onChange={(event) => {
                setName(event.target.value);
                setError("");
              }}
            />
          </div>
        </div>
        <ErrorNotice
          error={error}
          className="ui-error project-dialog-error"
          id={failure}
          role="alert"
        />
        <div className="dialog-actions">
          <button
            className="ui-button ui-button--ghost"
            type="button"
            onClick={close}
            disabled={saving}
          >
            {tr("取消")}
          </button>
          <button
            className="ui-button ui-button--primary"
            type="submit"
            disabled={saving || name.trim() === (role.member?.alias ?? "")}
          >
            {tr(saving ? "正在保存…" : "保存")}
          </button>
        </div>
      </form>
    </OrganizationModal>
  );
}

export function ConversationExperts({
  joined,
  workbench,
  renderTool,
  disabled,
  removalReason,
  onMention,
  onRemove,
  onRename,
}: {
  joined: readonly MemberExpert[];
  workbench?: WorkbenchBinding;
  renderTool: (role: MemberExpert | null, rosterId: string) => ReactNode;
  disabled?: boolean;
  onMention: (role: MemberExpert | null) => void;
  onRemove: (role: MemberExpert) => Promise<boolean>;
  onRename: (role: MemberExpert, alias: string | null) => Promise<void>;
  removalReason: (roleId: string) => string | undefined;
}) {
  const tr = useT();
  const locale = useLocale();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const editing = joined.find((role) => role.id === renaming);
  const confirmingUnavailable =
    !!confirming &&
    (isWorkbenchExpert(workbench, confirming) ||
      !joined.some((role) => role.id === confirming) ||
      !!removalReason(confirming));
  const hasExperts = joined.length > 0;

  useEffect(() => {
    if (!hasExperts) setOpen(false);
  }, [hasExperts]);
  useEffect(() => {
    if (!open || disabled || confirmingUnavailable) setConfirming(null);
  }, [open, disabled, confirmingUnavailable]);
  useEffect(() => {
    if (!open || !hasExperts) return;
    panel.current?.focus({ preventScroll: true });
    function outside(event: Event) {
      if (
        event.target instanceof Element &&
        event.target.closest<HTMLElement>("[data-member-tool-owner]")?.dataset
          .memberToolOwner === id
      )
        return;
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open, hasExperts, id]);

  if (!hasExperts) return null;
  return (
    <div
      className="conversation-experts"
      ref={root}
      onPointerDownCapture={(event) => {
        if (
          !(event.target as Element).closest(
            '[data-action="confirm-remove-expert"]',
          )
        )
          setConfirming(null);
      }}
      onBlurCapture={(event) => {
        if (
          (event.target as Element).closest(
            '[data-action="confirm-remove-expert"]',
          )
        )
          setConfirming(null);
      }}
      onKeyDown={(event) => {
        if (
          open &&
          !editing &&
          event.key === "Escape" &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (confirming) {
            setConfirming(null);
            return;
          }
          setOpen(false);
          trigger.current?.focus({ preventScroll: true });
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="icon-button conversation-experts-trigger"
        aria-label={tr("对话成员")}
        data-tooltip={open ? undefined : tr("对话成员")}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        onClick={() => setOpen((previous) => !previous)}
      >
        <span className="expert-avatar-stack">
          <RoleAvatar id={ASSISTANT_ROLE_ID} name={ASSISTANT_NAME} />
          {joined.slice(0, 2).map((role) => (
            <RoleAvatar
              key={role.id}
              id={role.id}
              name={roleDisplayName(role, tr)}
            />
          ))}
          {joined.length > 2 && (
            <span className="expert-avatar expert-count" aria-hidden="true">
              +{joined.length - 2}
            </span>
          )}
        </span>
      </button>
      {open && (
        <section
          ref={panel}
          tabIndex={-1}
          id={id}
          className="ui-popup experts-popover expert-roster"
          role="dialog"
          aria-label={tr("对话成员")}
        >
          <header className="experts-popover-header">
            <strong>{tr("对话成员")}</strong>
            <span>{1 + joined.length}</span>
          </header>
          <div className="expert-picker-scroll">
            {[null, ...joined].map((role) => {
              const roleId = role?.id ?? ASSISTANT_ROLE_ID;
              const name = role ? roleDisplayName(role, tr) : ASSISTANT_NAME;
              const definition =
                role?.member &&
                roleDisplayName(expertDefinitionIdentity(role), tr);
              const source =
                role && workbench && isWorkbenchExpert(workbench, roleId)
                  ? tr("来自「{0}」", workbench.title[locale])
                  : "";
              const reason = role && !source && removalReason(roleId);
              const confirm = confirming === roleId && !reason;
              return (
                <div
                  key={roleId}
                  className="expert-picker-row"
                  data-member-id={roleId}
                  data-joined="true"
                >
                  <RoleAvatar id={roleId} name={name} />
                  <div className="expert-picker-name">
                    <button
                      type="button"
                      className="expert-member-identity"
                      data-action="mention-expert"
                      disabled={disabled}
                      aria-label={tr("提及 {0}", name)}
                      title={name}
                      onClick={() => {
                        setOpen(false);
                        onMention(role);
                      }}
                    >
                      <strong>{name}</strong>
                      <DesignIcon
                        className="expert-mention-cue"
                        name="mention"
                      />
                    </button>
                    <div className="expert-member-meta">
                      {definition && definition !== name && (
                        <span
                          className="expert-member-definition"
                          title={definition}
                        >
                          {definition}
                        </span>
                      )}
                      {renderTool(role, id)}
                    </div>
                  </div>
                  {source && (
                    <span
                      className="expert-member-source"
                      title={source}
                      data-member-workbench={workbench?.id}
                    >
                      {source}
                    </span>
                  )}
                  {role && !disabled && (
                    <button
                      type="button"
                      className="ui-icon-button expert-member-action"
                      data-action="rename-expert-member"
                      aria-label={tr("修改 {0} 的称呼", name)}
                      data-tooltip={tr("修改称呼")}
                      onClick={() => {
                        setConfirming(null);
                        setRenaming(role.id);
                      }}
                    >
                      <DesignIcon name="edit" />
                    </button>
                  )}
                  {role && !source && !disabled && (
                    <button
                      type="button"
                      className={
                        confirm
                          ? "expert-member-confirm"
                          : "ui-icon-button expert-member-action"
                      }
                      data-action={
                        confirm ? "confirm-remove-expert" : "remove-expert"
                      }
                      disabled={removing}
                      aria-disabled={reason ? true : undefined}
                      aria-label={
                        reason
                          ? name + " · " + tr(reason)
                          : tr(confirm ? "确认移除 {0}" : "移除 {0}", name)
                      }
                      data-tooltip={
                        reason
                          ? tr(reason)
                          : confirm
                            ? undefined
                            : tr("从对话移除")
                      }
                      onKeyDown={(event) => {
                        if (event.repeat && ["Enter", " "].includes(event.key))
                          event.preventDefault();
                      }}
                      onClick={async () => {
                        if (reason) return;
                        if (!confirm) {
                          setConfirming(roleId);
                          return;
                        }
                        setConfirming(null);
                        panel.current?.focus({ preventScroll: true });
                        setRemoving(true);
                        try {
                          await onRemove(role);
                        } finally {
                          setRemoving(false);
                        }
                      }}
                    >
                      {confirm ? (
                        tr("确认移除")
                      ) : (
                        <DesignIcon name={reason ? "lock" : "x"} />
                      )}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {editing && (
        <EditMemberName
          role={editing}
          onClose={() => setRenaming(null)}
          onSave={(name) => onRename(editing, name)}
        />
      )}
    </div>
  );
}
