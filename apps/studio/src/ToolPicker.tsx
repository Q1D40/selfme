import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import type { Snapshot } from "../../../packages/contracts/src/contracts.ts";
import type { AgentRoleBinding } from "../../../packages/contracts/src/agent-roles.ts";
import {
  agentToolName,
  type AgentToolId,
  type ExecutionConfiguration,
} from "../../../packages/contracts/src/ui-services.ts";
import { findToolModel } from "../../../packages/contracts/src/tool-model-options.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { useT } from "./localization.tsx";
import { useAppClient } from "./runtime.tsx";
import { APP_AI_TOOLS } from "./tool-catalog.ts";
import "./tool-picker.css";

export function ToolPicker({
  roleId,
  roleName,
  selected,
  binding,
  defaultTool,
  coordinating,
  rosterId,
  disabled,
  running,
  configuration,
  onSelect,
  onManage,
  manageLabel,
  tools,
}: {
  roleId: string;
  roleName: string;
  selected: AgentToolId;
  tools?: Snapshot["tools"];
  binding: AgentRoleBinding;
  defaultTool: AgentToolId;
  coordinating?: boolean;
  rosterId?: string;
  disabled?: boolean;
  running?: boolean;
  configuration?: ExecutionConfiguration;
  onSelect: (value: AgentRoleBinding) => Promise<boolean>;
  onManage: () => void;
  manageLabel: string;
}) {
  const tr = useT();
  const settings = useAppClient().toolSettings;
  const [, refresh] = useState(0);
  const [changing, setChanging] = useState(false);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const title = tr("{0} 在此对话使用的 CLI", roleName);
  const selectedTool = APP_AI_TOOLS.find((tool) => tool.id === selected)!;
  const ready = (id: AgentToolId) =>
    settings?.read(id).status === "ready" || tools?.[id]?.status === "ready";
  function availability(id: AgentToolId) {
    const status = settings?.read(id).status;
    if (status === "checking") return tr("检测中");
    if (status === "missing") return tr("未找到");
    if (status === "failed") return tr("检测失败");
    return tr("不可用");
  }
  const choices = APP_AI_TOOLS.filter(
    (tool) => ready(tool.id) || tool.id === binding,
  );
  const effective = configuration?.effective;
  const nativeModelName =
    effective?.model &&
    findToolModel(
      settings?.read(configuration?.tool ?? selected).models ?? [],
      effective.model,
    )?.label;
  const configurationLabel = effective?.model
    ? [
        effective.model === "auto"
          ? "Auto"
          : nativeModelName || effective.model,
        effective.effort === "on"
          ? tr("思考开启")
          : effective.effort === "off"
            ? tr("思考关闭")
            : effective.effort,
        effective.speed === "priority" || effective.speed === "fast"
          ? "Fast"
          : effective.speed === "default"
            ? tr("标准")
            : effective.speed,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  useEffect(() => settings?.onChange(() => refresh((v) => v + 1)), [settings]);
  useEffect(() => {
    if (disabled && !changing) setOpen(false);
  }, [disabled, changing]);
  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (
        event.target instanceof Node &&
        !menu.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  useLayoutEffect(() => {
    const button = trigger.current,
      list = menu.current;
    if (!open || !button || !list) return;
    const place = () => {
      const anchor = button.getBoundingClientRect(),
        bounds = list.getBoundingClientRect();
      const next = window.SelfMeUIRuntime.popupPosition(
        anchor,
        bounds,
        { width: innerWidth, height: innerHeight },
        !!rosterId,
      );
      const roster =
        rosterId && button.closest(".expert-roster")?.getBoundingClientRect();
      if (roster && roster.left - bounds.width >= 16) {
        next.left = roster.left - bounds.width - 5;
        next.top = Math.max(
          10,
          Math.min(anchor.top - 8, innerHeight - bounds.height - 10),
        );
      }
      setPosition((previous) =>
        previous.left === next.left && previous.top === next.top
          ? previous
          : next,
      );
    };
    place();
    const selectedRow =
      list.querySelector<HTMLButtonElement>(
        'button[aria-checked="true"]:not(:disabled)',
      ) ?? list.querySelector<HTMLButtonElement>("button:not(:disabled)");
    selectedRow?.focus({ preventScroll: true });
    const resize = new ResizeObserver(place);
    resize.observe(button);
    resize.observe(list);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [open, rosterId]);

  function close(focus = false) {
    setOpen(false);
    if (focus) trigger.current?.focus({ preventScroll: true });
  }
  function keys(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
      return;
    if (open && (event.key === "Escape" || event.key === "Tab")) {
      if (event.key === "Escape") event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!open) {
      setOpen(true);
      return;
    }
    const items = Array.from(
      menu.current?.querySelectorAll<HTMLButtonElement>(
        "button:not(:disabled)",
      ) ?? [],
    );
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) %
            items.length;
    items[next]?.focus({ preventScroll: true });
    items[next]?.scrollIntoView({ block: "nearest" });
  }
  async function choose(value: AgentRoleBinding) {
    if (value === binding) {
      close(true);
      return;
    }
    if (changing || disabled) return;
    setChanging(true);
    try {
      if (await onSelect(value)) close(true);
    } finally {
      setChanging(false);
    }
  }
  return (
    <div className={rosterId ? "member-tool-picker" : "composer-tool-picker"}>
      <button
        className={rosterId ? "member-role-tool" : "composer-tool"}
        type="button"
        ref={trigger}
        disabled={disabled && !changing}
        data-action="role-tool"
        aria-label={[title, selectedTool.name, coordinating && tr("协调")]
          .filter(Boolean)
          .join(" · ")}
        aria-haspopup="menu"
        aria-controls={menuId}
        aria-expanded={open}
        data-tooltip={
          open
            ? undefined
            : configurationLabel
              ? tr("本轮配置：{0}", configurationLabel)
              : title
        }
        onClick={() => setOpen((v) => !v)}
        onKeyDown={keys}
      >
        <img
          src={selectedTool.icon}
          width={rosterId ? 13 : 16}
          height={rosterId ? 13 : 16}
          alt=""
        />
        {!rosterId && (
          <>
            <span className="composer-role-name">{roleName}</span>
            <span className="tool-separator" aria-hidden="true">
              ·
            </span>
          </>
        )}
        <span className="selected-role-tool">{selectedTool.name}</span>
        {coordinating && (
          <span className="coordinator-label">· {tr("协调")}</span>
        )}
        <DesignIcon name="chevron-down" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            className="ui-popup collaboration-tool-menu composer-tool-menu"
            id={menuId}
            role="menu"
            aria-label={title}
            data-role-tool-menu={roleId}
            data-member-tool-owner={rosterId}
            style={position}
            onKeyDown={keys}
          >
            <div className="role-tool-menu-heading">{title}</div>
            {running && (
              <div className="role-tool-menu-hint">
                {tr("对下一条新任务生效")}
              </div>
            )}
            <button
              className="ui-popup-item"
              type="button"
              role="menuitemradio"
              data-tool-choice="inherit"
              aria-checked={binding === "inherit"}
              disabled={changing}
              onClick={() => void choose("inherit")}
            >
              <DesignIcon name="link" />
              <span>{tr("跟随默认（{0}）", agentToolName(defaultTool))}</span>
              {!ready(defaultTool) && (
                <small className="composer-tool-status">
                  {availability(defaultTool)}
                </small>
              )}
              <DesignIcon name="check" className="ui-check" />
            </button>
            {!!choices.length && (
              <div className="ui-popup-separator" role="separator" />
            )}
            {choices.map((tool) => {
              return (
                <button
                  className="ui-popup-item"
                  type="button"
                  role="menuitemradio"
                  key={tool.id}
                  data-tool-choice={tool.id}
                  aria-checked={binding === tool.id}
                  disabled={changing || !ready(tool.id)}
                  onClick={() => void choose(tool.id)}
                >
                  <img src={tool.icon} width="18" height="18" alt="" />
                  <span>{tool.name}</span>
                  {!ready(tool.id) && (
                    <small className="composer-tool-status">
                      {availability(tool.id)}
                    </small>
                  )}
                  <DesignIcon name="check" className="ui-check" />
                </button>
              );
            })}
            {configurationLabel && (
              <div
                className="composer-tool-configuration"
                title={configurationLabel}
              >
                <span>{tr("本轮配置")}</span>
                <span>{configurationLabel}</span>
              </div>
            )}
            <div className="ui-popup-separator" role="separator" />
            <button
              className="ui-popup-item collaboration-tool-manage"
              type="button"
              role="menuitem"
              onClick={() => {
                close();
                onManage();
              }}
            >
              <DesignIcon name="settings" />
              <span>{tr(manageLabel)}</span>
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}
