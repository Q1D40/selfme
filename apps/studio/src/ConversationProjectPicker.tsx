import { useT } from "./localization.tsx";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import type { Project } from "../../../packages/contracts/src/contracts.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { projectMeta } from "../../../packages/contracts/src/display-identity.ts";
import "./conversation-project-picker.css";

export function ConversationProjectPicker({
  projects,
  projectId,
  disabled,
  onChange,
  onCreateProject,
}: {
  projects: Project[];
  projectId: string | null;
  disabled?: boolean;
  onChange: (id: string | null) => void;
  onCreateProject: () => void;
}) {
  const tr = useT();
  const menuId = useId();
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(""),
    [position, setPosition] = useState<CSSProperties>({});
  const root = useRef<HTMLDivElement>(null),
    menu = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  const project = projects.find((p) => p.id === projectId),
    available = projects.filter(
      (p) => !p.archivedAt && !p.internal && !p.removedAt,
    ),
    choices = available.filter((p) =>
      `${p.name} ${p.directories?.join(" ") ?? p.path}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
    );
  const close = (focus = false) => {
    setOpen(false);
    if (focus) trigger.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!open || !root.current || !menu.current) return;
    const locate = () => {
      if (!trigger.current || !menu.current) return;
      setPosition(
        window.SelfMeUIRuntime.popupPosition(
          trigger.current.getBoundingClientRect(),
          menu.current.getBoundingClientRect(),
          { width: innerWidth, height: innerHeight },
          false,
        ),
      );
    };
    locate();
    window.addEventListener("resize", locate);
    return () => window.removeEventListener("resize", locate);
  }, [open, query, choices.length]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target) &&
        !menu.current?.contains(event.target)
      )
        close();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return (
    <div
      className="conversation-project-control"
      ref={root}
      data-has-project={!!project}
    >
      {project && (
        <button
          className="conversation-project-clear"
          type="button"
          aria-label={tr("取消项目选择")}
          data-tooltip={tr("取消项目选择")}
          disabled={disabled}
          onClick={() => {
            onChange(null);
            close();
          }}
        >
          <DesignIcon
            name="folder"
            className="conversation-project-folder-icon"
          />
          <DesignIcon name="x" className="conversation-project-remove-icon" />
        </button>
      )}
      <button
        className="conversation-project-trigger"
        type="button"
        ref={trigger}
        aria-haspopup="menu"
        aria-controls={menuId}
        aria-expanded={open}
        aria-label={tr("对话归属，{0}", project?.name ?? tr("选择项目"))}
        disabled={disabled}
        onClick={() => {
          setQuery("");
          setOpen((v) => !v);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
            requestAnimationFrame(() => {
              const selected = menu.current?.querySelector<HTMLButtonElement>(
                '[role="menuitemradio"][aria-checked="true"]',
              );
              const choices = menu.current?.querySelectorAll<HTMLButtonElement>(
                '[role="menuitemradio"]',
              );
              (
                selected ??
                (event.key === "ArrowUp"
                  ? choices?.[Math.max(0, choices.length - 1)]
                  : choices?.[0])
              )?.focus({ preventScroll: true });
            });
          }
        }}
        title={project?.name}
      >
        <DesignIcon name="folder" />
        <span>{project?.name ?? tr("选择项目")}</span>
        <DesignIcon name="chevron-down" />
      </button>
      {open &&
        createPortal(
          <div
            className="ui-popup conversation-project-menu"
            id={menuId}
            role="menu"
            aria-label={tr("对话归属")}
            ref={menu}
            style={position}
            onKeyDown={(event) => {
              if (
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229
              )
                return;
              if (event.key === "Tab") {
                close();
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                close(true);
              }
              if (
                ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) &&
                !(
                  event.target instanceof HTMLInputElement &&
                  ["Home", "End"].includes(event.key)
                )
              ) {
                event.preventDefault();
                const items = Array.from(
                    menu.current!.querySelectorAll<HTMLButtonElement>("button"),
                  ),
                  index = items.indexOf(
                    document.activeElement as HTMLButtonElement,
                  );
                items[
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? items.length - 1
                      : (index +
                          (event.key === "ArrowDown" ? 1 : -1) +
                          items.length) %
                        items.length
                ]?.focus();
              }
            }}
          >
            <input
              hidden={available.length <= 8}
              className="ui-input organization-project-search"
              type="search"
              placeholder={tr("搜索项目…")}
              aria-label={tr("搜索项目")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="organization-project-choices conversation-project-choices">
              {choices.map((p) => (
                <button
                  className="ui-popup-item"
                  type="button"
                  role="menuitemradio"
                  aria-checked={p.id === projectId}
                  key={p.id}
                  title={p.directories?.join("\n") || p.path}
                  onClick={() => {
                    onChange(p.id);
                    close(true);
                  }}
                >
                  <DesignIcon name="folder" />
                  <span className="organization-project-option-copy">
                    <span>{p.name}</span>
                    {!!projectMeta(p, available) && (
                      <small>{projectMeta(p, available)}</small>
                    )}
                  </span>
                  <DesignIcon name="check" className="ui-check" />
                </button>
              ))}
              {!choices.length && (
                <p className="ui-popup-label">
                  {available.length ? tr("没有匹配的项目") : tr("暂无项目")}
                </p>
              )}
            </div>
            <div className="ui-popup-separator" role="separator" />
            <button
              className="ui-popup-item"
              type="button"
              role="menuitem"
              onClick={() => {
                close();
                onCreateProject();
              }}
            >
              <DesignIcon name="plus" />
              <span>{tr("新建项目…")}</span>
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}
