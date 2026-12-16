import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  canOpenLocalResource,
  type ResourceFileAction,
  type ResourceFileSource,
} from "../../../packages/contracts/src/resource-preview.ts";
import { DesignIcon, type DesignIconName } from "./DesignIcon.tsx";
import { useT } from "./localization.tsx";

export interface ResourceMenuAction {
  label: string;
  icon: DesignIconName;
  run: () => void | Promise<void>;
}
export type RunFileAction = (input: ResourceFileAction) => Promise<void>;

export async function copyResourceText(
  value: string,
  onNotice?: (message: string) => void,
) {
  try {
    await navigator.clipboard.writeText(value);
    onNotice?.("已复制");
  } catch {
    throw new Error("暂时无法复制，请重试。");
  }
}

export function localResourceActions(
  path: string,
  kind: "file" | "folder",
  source: ResourceFileSource | undefined,
  perform: RunFileAction | undefined,
  onNotice?: (message: string) => void,
  fileStamp?: string,
): ResourceMenuAction[] {
  const actions: ResourceMenuAction[] = [];
  if (source && perform) {
    if (canOpenLocalResource(path, kind))
      actions.push({
        label: kind === "folder" ? "打开文件夹" : "用系统应用打开",
        icon: kind === "folder" ? "folder-open" : "external",
        run: () => perform({ source, action: "open" }),
      });
    if (kind === "file" || !canOpenLocalResource(path, kind))
      actions.push({
        label: "在文件夹中显示",
        icon: "folder",
        run: () => perform({ source, action: "reveal" }),
      });
    if (kind === "file")
      actions.push({
        label: "另存为…",
        icon: "download",
        run: () =>
          perform({ source, action: "save", expectedStamp: fileStamp }),
      });
  }
  actions.push({
    label: "复制路径",
    icon: "copy",
    run: async () => {
      if (source && perform) {
        await perform({ source, action: "copy" });
        onNotice?.("已复制");
      } else await copyResourceText(path, onNotice);
    },
  });
  return actions;
}

export function ResourceMenu({
  actions,
  onNotice,
  disabled,
  target,
}: {
  actions: readonly ResourceMenuAction[];
  onNotice?: (message: string, kind?: "error") => void;
  disabled?: boolean;
  target?: string;
}) {
  const tr = useT();
  const id = useId();
  const label = target ? tr("{0}的更多操作", target) : tr("更多操作");
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const actionPending = useRef(false);
  const [pending, setPending] = useState(false);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = button.current;
      const anchor = trigger?.getBoundingClientRect();
      const popup = menu.current?.getBoundingClientRect();
      if (!anchor || !popup) return;
      const dialog = trigger?.closest("dialog[open]");
      const bounds = dialog?.getBoundingClientRect();
      const footerTop = dialog
        ?.querySelector(":scope > footer")
        ?.getBoundingClientRect().top;
      const left = Math.max(0, bounds?.left ?? 0) + 8;
      const right = Math.min(innerWidth, bounds?.right ?? innerWidth) - 8;
      const top = Math.max(0, bounds?.top ?? 0) + 8;
      const bottom =
        Math.min(innerHeight, footerTop ?? bounds?.bottom ?? innerHeight) - 8;
      const below = anchor.bottom + 5;
      setPosition({
        left: Math.max(left, Math.min(anchor.right, right) - popup.width),
        top:
          below + popup.height <= bottom
            ? below
            : Math.max(top, anchor.top - popup.height - 5),
      });
    };
    place();
    menu.current?.querySelector("button")?.focus({ preventScroll: true });
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !button.current?.contains(event.target) &&
        !menu.current?.contains(event.target)
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);

  async function select(action: ResourceMenuAction) {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
    if (actionPending.current) return;
    actionPending.current = true;
    setPending(true);
    try {
      await action.run();
    } catch (cause) {
      onNotice?.(
        cause instanceof Error ? cause.message : "操作未能完成，请重试。",
        "error",
      );
    } finally {
      actionPending.current = false;
      setPending(false);
    }
  }
  if (!actions.length) return null;
  return (
    <>
      <button
        ref={button}
        type="button"
        className="ui-icon-button resource-menu-trigger"
        aria-label={label}
        data-tooltip={tr("更多操作")}
        aria-haspopup="menu"
        aria-controls={id}
        aria-expanded={open}
        disabled={disabled || pending}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (["ArrowDown", "ArrowUp"].includes(event.key)) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <DesignIcon name="ellipsis" />
      </button>
      {open &&
        createPortal(
          <div
            className="ui-popup selfme-resource-menu"
            ref={menu}
            style={position}
            role="menu"
            id={id}
            aria-label={target ? label : tr("产物操作")}
            onKeyDown={(event) => {
              if (event.key === "Escape" || event.key === "Tab") {
                if (event.key === "Escape") event.preventDefault();
                event.stopPropagation();
                setOpen(false);
                button.current?.focus({ preventScroll: true });
                return;
              }
              if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key))
                return;
              event.preventDefault();
              const items = [...event.currentTarget.querySelectorAll("button")];
              const current = items.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? items.length - 1
                    : (current +
                        (event.key === "ArrowDown" ? 1 : -1) +
                        items.length) %
                      items.length;
              items[next]?.focus({ preventScroll: true });
            }}
          >
            {actions.map((action) => (
              <button
                key={action.label}
                type="button"
                tabIndex={-1}
                role="menuitem"
                className="ui-popup-item"
                onClick={() => void select(action)}
              >
                <DesignIcon name={action.icon} />
                <span>{tr(action.label)}</span>
              </button>
            ))}
          </div>,
          button.current?.closest("dialog[open]") ?? document.body,
        )}
    </>
  );
}
