import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ASSISTANT_ROLE_ID,
  copyRoleTuning,
  type AgentRoleBinding,
  type RoleTuning,
} from "../../../packages/contracts/src/agent-roles.ts";
import type { Snapshot } from "../../../packages/contracts/src/contracts.ts";
import {
  isAgentToolId,
  type AgentToolId,
} from "../../../packages/contracts/src/ui-services.ts";
import {
  findToolModel,
  reconcileToolDefaults,
  resolveToolEffort,
  resolveToolSpeed,
  toolEffortLabel,
  toolModelSpeeds,
} from "../../../packages/contracts/src/tool-model-options.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { useLocale, useT } from "./localization.tsx";
import { useAppClient } from "./runtime.tsx";
import { APP_AI_TOOLS } from "./tool-catalog.ts";
import {
  fastSpeed,
  roleModelLabel,
  roleModelOptions,
  roleSpeedLabel,
} from "./role-models.ts";
import "./role-configuration.css";

interface Props {
  scope: "assistant" | "experts" | "profile" | "chat" | "member";
  name: string;
  binding: AgentRoleBinding;
  tool: AgentToolId;
  model?: string;
  tuning?: RoleTuning;
  settings?: Snapshot["toolSettings"];
  tools?: Snapshot["tools"];
  disabled?: boolean;
  onSelect: (
    tool: AgentRoleBinding,
    model?: string,
    tuning?: RoleTuning,
  ) => unknown;
  roleId?: string;
  rosterId?: string;
  coordinating?: boolean;
  running?: boolean;
}

type Field = "tool" | "model" | "effort" | "speed";
interface Option {
  value: string;
  label: string;
  disabled?: boolean;
  icon?: string;
  description?: string;
  hint?: string;
  detail?: string;
}
interface Row {
  field: Field;
  label: string;
  value?: string;
  resolved?: string;
  display: string;
  options: Option[];
  disabled?: boolean;
}
const explicit = (value?: string | null) =>
  value && value !== "inherit" ? value : undefined;

export function RoleConfiguration({
  scope,
  name,
  binding,
  tool,
  model,
  tuning,
  settings,
  tools,
  disabled,
  onSelect,
  roleId,
  rosterId,
  coordinating,
  running,
}: Props) {
  const tr = useT(),
    en = useLocale() === "en";
  const service = useAppClient().toolSettings;
  const [open, setOpen] = useState(false);
  const [field, setField] = useState<Field>();
  const [revision, refresh] = useState(0);
  useEffect(() => service?.onChange(() => refresh((v) => v + 1)), [service]);
  const selected = APP_AI_TOOLS.find((x) => x.id === tool)!;
  // The desktop bridge clones the entire model catalog on each read.
  const config =
    useMemo(() => service?.read(tool), [service, tool, revision]) ??
    settings?.[tool];
  const ready = config?.status === "ready" || tools?.[tool]?.status === "ready";
  const native = config?.effective;
  const models = config?.models ?? [];
  const modelId = model ?? explicit(native?.model);
  const choice = findToolModel(models, modelId);
  const isNative = choice && choice === findToolModel(models, native?.model);
  const loading = config?.modelStatus === "loading";
  const modelLabel =
    model && !choice && !loading
      ? tr("{0} · 未列出", model)
      : roleModelLabel(config, model);
  const fallback = tr("自动");
  const member = scope === "member",
    chat = scope === "chat",
    assistant = scope === "assistant";
  const follows = assistant
    ? !(model || tuning?.effort || tuning?.speed)
    : binding === "inherit";
  const local = member || chat;
  const source = assistant
    ? en
      ? `Use ${selected.name} settings`
      : `使用 ${selected.name} 的设置`
    : scope === "profile"
      ? en
        ? "Use settings for all experts"
        : "使用专家的统一设置"
      : scope === "experts" || roleId === ASSISTANT_ROLE_ID
        ? en
          ? "Use SelfMe settings"
          : "使用 SelfMe 的设置"
        : en
          ? "Use this expert’s settings"
          : "使用这位专家的设置";
  function toolOption({ id, name, icon }: (typeof APP_AI_TOOLS)[number]) {
    const status =
      id === tool
        ? config?.status
        : (service?.read(id) ?? settings?.[id])?.status;
    const available = status === "ready" || tools?.[id]?.status === "ready";
    const unavailable =
      status === "checking"
        ? tr("检测中")
        : status === "missing"
          ? tr("未找到")
          : status === "failed"
            ? tr("检测失败")
            : tr("不可用");
    return {
      value: id,
      label: name,
      icon,
      disabled: !available,
      description: !available ? unavailable : undefined,
    };
  }
  const canChooseModel = ready && models.some((x) => x.value !== "inherit");
  function withAutomatic(options: Option[], detail?: string): Option[] {
    // An actual CLI model can be named "auto". Keep it distinct from
    // leaving the parameter unset, even when both resolve to the same name.
    const automatic = tr("自动");
    const duplicate = options.some((option) => option.label === automatic);
    return [
      {
        value: "inherit",
        label: duplicate
          ? en
            ? `Use ${selected.name} settings`
            : `使用 ${selected.name} 的设置`
          : automatic,
        hint: en ? `Let ${selected.name} choose` : `由 ${selected.name} 决定`,
        detail: detail === automatic ? undefined : detail,
      },
      ...options,
    ];
  }
  const rows: Row[] = [
    {
      field: "tool",
      label: tr("AI 工具"),
      value: tool,
      display: selected.name,
      options: field === "tool" ? APP_AI_TOOLS.map(toolOption) : [],
    },
    {
      field: "model",
      label: tr("模型"),
      value: !model ? "inherit" : (choice?.value ?? modelId),
      display: modelLabel ?? (loading ? tr("正在加载…") : fallback),
      options:
        field === "model"
          ? withAutomatic(
              roleModelOptions(config, model, tr),
              roleModelLabel(config),
            )
          : [],
      disabled: !canChooseModel,
    },
  ];
  for (const field of ["effort", "speed"] as const) {
    const options = (
      field === "effort" ? (choice?.efforts ?? []) : toolModelSpeeds(choice)
    ).filter((option) => option.value !== "inherit");
    if (!options.length) continue;
    const resolve = field === "effort" ? resolveToolEffort : resolveToolSpeed;
    const saved = resolve(choice, tuning?.[field]);
    const implicit = isNative ? resolve(choice, native?.[field]) : undefined;
    const active = options.find((x) => x.value === (saved ?? implicit));
    const label = (option: Option) =>
      field === "speed"
        ? roleSpeedLabel(choice, option.value, tr)
        : tr(option.label);
    const automatic = options.find((option) => option.value === implicit);
    rows.push({
      field,
      label: field === "effort" ? tr(toolEffortLabel(choice)) : tr("速度"),
      value: saved ?? "inherit",
      resolved: active?.value,
      display: active ? label(active) : fallback,
      disabled: !ready,
      options: withAutomatic(
        options.map((option) => ({
          value: option.value,
          label: label(option),
          hint:
            field === "effort" && tool === "codex"
              ? option.value === "ultra"
                ? en
                  ? "Use maximum reasoning and delegate work to subagents."
                  : "使用最高推理强度，可自动分派子任务"
                : option.value === "persistent"
                  ? en
                    ? "Keep working through multiple stages of a task."
                    : "持续推进多阶段任务"
                  : undefined
              : undefined,
          description:
            field === "speed" && fastSpeed(option.value)
              ? tr("消耗更多用量或费用")
              : undefined,
        })),
        automatic && label(automatic),
      ),
    });
  }
  const extras = rows
    .slice(2)
    .filter(
      (row) =>
        row.resolved && (row.field !== "speed" || row.resolved !== "default"),
    );
  const summary = [
    selected.name,
    modelLabel,
    ...extras.map((row) => row.display),
  ]
    .filter(Boolean)
    .join(" · ");
  const accessible = [
    name,
    summary,
    follows && source,
    coordinating && tr("协调"),
  ]
    .filter(Boolean)
    .join(" · ");
  const notice = !ready
    ? tr("请先在 AI 工具中配置")
    : loading
      ? tr("正在加载…")
      : !canChooseModel
        ? en
          ? "Refresh the model list in AI Tools."
          : "暂无可选模型，可在 AI 工具中刷新列表。"
        : config?.modelStatus === "failed"
          ? en
            ? "Refresh failed. Showing the last model list."
            : "刷新失败，显示上次获取的模型。"
          : undefined;

  const id = useId();
  const active = rows.find((x) => x.field === field && !x.disabled);
  const toggle = useRef<HTMLButtonElement>(null);
  const portal = useRef<HTMLDivElement>(null),
    panel = useRef<HTMLDivElement>(null),
    choices = useRef<HTMLDivElement>(null);
  function close() {
    setOpen(false);
    setField(undefined);
    toggle.current?.focus({ preventScroll: true });
  }
  function back() {
    setField(undefined);
    panel.current
      ?.querySelector<HTMLButtonElement>('[data-field="' + field + '"]')
      ?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (
        event.target instanceof Node &&
        !portal.current?.contains(event.target) &&
        !toggle.current?.contains(event.target)
      ) {
        setOpen(false);
        setField(undefined);
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  useLayoutEffect(() => {
    const button = toggle.current,
      main = panel.current,
      sub = choices.current;
    if (!open || !button || !main) return;
    function place() {
      if (!button || !main) return;
      const anchor = button.getBoundingClientRect();
      const size = main.getBoundingClientRect();
      const next = window.SelfMeUIRuntime.popupPosition(
        anchor,
        size,
        { width: innerWidth, height: innerHeight },
        !chat,
      );
      const roster =
        member && button.closest(".expert-roster")?.getBoundingClientRect();
      if (roster && roster.left >= size.width + 16) {
        next.left = roster.left - size.width - 6;
        next.top = Math.max(
          10,
          Math.min(anchor.top - 8, innerHeight - size.height - 10),
        );
      }
      main.style.left = Math.round(next.left) + "px";
      main.style.top = Math.round(next.top) + "px";
      const row = main.querySelector<HTMLElement>(
        '[data-field="' + field + '"]',
      );
      if (!sub || !row) return;
      const rect = main.getBoundingClientRect(),
        group = sub.getBoundingClientRect();
      // A member picker sits beside the roster. Expand away from it when possible.
      const left = rect.left >= group.width + 16;
      const right =
        (!left || !member) && rect.right + group.width + 16 <= innerWidth;
      sub.dataset.compact = String(!right && !left);
      const x = right
        ? rect.right + 5
        : left
          ? rect.left - group.width - 5
          : rect.left;
      const y = right || left ? row.getBoundingClientRect().top - 6 : rect.top;
      sub.style.left =
        Math.round(Math.max(10, Math.min(x, innerWidth - group.width - 10))) +
        "px";
      sub.style.top =
        Math.round(Math.max(10, Math.min(y, innerHeight - group.height - 10))) +
        "px";
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(button);
    observer.observe(main);
    if (sub) observer.observe(sub);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [open, field, member, chat, active?.field]);
  useLayoutEffect(() => {
    if (!open) return;
    if (field && !active) {
      setField(undefined);
      return;
    }
    const menu = choices.current ?? panel.current;
    if (!menu || menu.contains(document.activeElement)) return;
    const target =
      menu.querySelector<HTMLButtonElement>(
        'button[aria-checked="true"]:enabled',
      ) ??
      menu.querySelector<HTMLButtonElement>(
        "button[data-field]:enabled,button[data-option-value]:enabled",
      ) ??
      menu.querySelector<HTMLButtonElement>("button[data-back]");
    target?.focus({ preventScroll: true });
    if (field) target?.scrollIntoView({ block: "nearest" });
  }, [open, field, active?.field, revision]);
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
      return;
    const key = event.key;
    if (key === "Escape" || (key === "ArrowLeft" && active)) {
      event.preventDefault();
      event.stopPropagation();
      if (active) back();
      else close();
      return;
    }
    if (key === "Tab") {
      event.stopPropagation();
      close();
      return;
    }
    const menu = choices.current ?? panel.current;
    if (!menu) return;
    const items = Array.from(
      menu.querySelectorAll<HTMLButtonElement>(
        "button:enabled:not([data-back])",
      ),
    );
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (key === "ArrowRight" && !active && items[index]?.dataset.field) {
      event.preventDefault();
      event.stopPropagation();
      items[index].click();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    const next =
      key === "Home"
        ? 0
        : key === "End"
          ? items.length - 1
          : (index + items.length + (key === "ArrowDown" ? 1 : -1)) %
            items.length;
    items[next]?.focus({ preventScroll: true });
    items[next]?.scrollIntoView({ block: "nearest" });
  }
  function choose(value: string) {
    if (!active || disabled) return;
    back();
    // A disappeared option is shown as automatic. Let its owner explicitly
    // clear the old value without pinning a role that follows its parent.
    const clearUnsupported =
      !follows &&
      value === "inherit" &&
      (active.field === "effort" || active.field === "speed") &&
      !!tuning?.[active.field];
    if (active.value === value && !clearUnsupported) return;
    if (active.field === "tool") {
      if (isAgentToolId(value)) onSelect(value);
      return;
    }
    // The catalog may have changed since the role was saved. An edit to
    // any field must not send a sibling option the CLI no longer supports.
    const { defaults } = reconcileToolDefaults(config, {
      model: model ?? "inherit",
      effort: tuning?.effort ?? "inherit",
      speed: tuning?.speed ?? "inherit",
      [active.field]: value,
    });
    onSelect(tool, explicit(defaults.model), copyRoleTuning(defaults));
  }

  const trigger = (
    <button
      type="button"
      ref={toggle}
      className={
        member
          ? "member-role-tool"
          : chat
            ? "composer-tool"
            : "role-config-trigger"
      }
      data-role-config={scope}
      data-inherited={follows}
      data-action={chat || member ? "role-tool" : undefined}
      aria-label={accessible}
      aria-expanded={open}
      aria-controls={open ? id : undefined}
      aria-haspopup="dialog"
      data-tooltip={open ? undefined : accessible}
      data-popup-hint={member ? "" : undefined}
      disabled={!!disabled && !open}
      onClick={() => (open ? close() : setOpen(true))}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
          return;
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }
      }}
    >
      <img
        width={member ? 13 : 16}
        height={member ? 13 : 16}
        src={selected.icon}
        alt=""
      />
      {chat && (
        <>
          <span className="composer-role-name">{name}</span>
          <span className="tool-separator" aria-hidden="true">
            ·
          </span>
        </>
      )}
      <span className="selected-role-tool">{selected.name}</span>
      {(modelLabel || ready) && (
        <span className="selected-role-model">· {modelLabel ?? fallback}</span>
      )}
      {!chat &&
        !member &&
        extras.map((row) => (
          <span className="role-config-extra" key={row.field}>
            · {row.display}
          </span>
        ))}
      {coordinating && (
        <span className="coordinator-label">· {tr("协调")}</span>
      )}
      {follows && !assistant && (
        <DesignIcon name="link" className="role-source" />
      )}
      <DesignIcon name="chevron-down" />
    </button>
  );
  return (
    <>
      {chat || member ? (
        <div className={member ? "member-tool-picker" : "composer-tool-picker"}>
          {trigger}
        </div>
      ) : (
        trigger
      )}
      {open &&
        createPortal(
          <div
            ref={portal}
            data-member-tool-owner={rosterId}
            data-role-tool-menu={roleId}
            className="role-config-portal"
            onKeyDown={keys}
          >
            <div
              ref={panel}
              id={id}
              role="dialog"
              aria-label={name}
              className="ui-popup role-config-panel"
              aria-busy={disabled}
            >
              <div className="role-config-head">
                <strong>{name}</strong>
                {local && <small>{en ? "This chat only" : "仅此对话"}</small>}
                {!follows && (
                  <button
                    type="button"
                    aria-disabled={disabled}
                    data-tooltip={source}
                    data-popup-hint=""
                    onClick={() => {
                      if (disabled) return;
                      setField(undefined);
                      panel.current
                        ?.querySelector<HTMLButtonElement>("[data-field]")
                        ?.focus({ preventScroll: true });
                      onSelect(assistant ? tool : "inherit");
                    }}
                  >
                    <DesignIcon name="rotate-ccw" />
                    {tr("恢复默认")}
                  </button>
                )}
              </div>
              {rows.map((row) => (
                <button
                  key={row.field}
                  type="button"
                  data-field={row.field}
                  disabled={row.disabled}
                  aria-disabled={disabled}
                  aria-haspopup="menu"
                  aria-expanded={active?.field === row.field}
                  className="ui-popup-item role-config-row"
                  onClick={() => {
                    if (!disabled)
                      setField(field === row.field ? undefined : row.field);
                  }}
                >
                  <DesignIcon
                    name={
                      row.field === "tool"
                        ? "terminal"
                        : row.field === "model"
                          ? "model"
                          : row.field === "effort"
                            ? "sliders"
                            : "clock"
                    }
                  />
                  <span>{row.label}</span>
                  <span className="role-config-value">
                    {row.field === "tool" && (
                      <img src={selected.icon} width={16} height={16} alt="" />
                    )}
                    <span>{row.display}</span>
                  </span>
                  <DesignIcon name="chevron-right" />
                </button>
              ))}
              {notice && (
                <div className="role-config-notice" role="status">
                  {notice}
                </div>
              )}
              {running && (
                <div className="role-config-notice">
                  {en
                    ? "Changes apply to the next task."
                    : "更改从下个任务开始生效。"}
                </div>
              )}
            </div>
            {active && (
              <div
                ref={choices}
                role="menu"
                aria-label={active.label}
                className="ui-popup role-config-options"
                key={active.field}
              >
                <button
                  type="button"
                  className="ui-popup-item"
                  data-back
                  onClick={back}
                >
                  <DesignIcon name="chevron-left" />
                  {active.label}
                </button>
                {active.options.map((option) => (
                  <button
                    type="button"
                    key={option.value}
                    className="ui-popup-item"
                    data-option-value={option.value}
                    data-tooltip={option.hint}
                    data-popup-hint={option.hint ? "" : undefined}
                    role="menuitemradio"
                    disabled={option.disabled}
                    aria-checked={active.value === option.value}
                    onClick={() => choose(option.value)}
                  >
                    {option.icon && (
                      <img src={option.icon} width="16" height="16" alt="" />
                    )}
                    <span>
                      {option.label}
                      {option.detail && (
                        <span className="role-auto-detail">
                          {" "}
                          · {option.detail}
                        </span>
                      )}
                      {option.description && (
                        <small>{option.description}</small>
                      )}
                    </span>
                    {active.value === option.value && (
                      <DesignIcon name="check" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>,
          toggle.current?.closest("dialog") ?? document.body,
        )}
    </>
  );
}
