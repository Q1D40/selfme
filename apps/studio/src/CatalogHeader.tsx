import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DesignIcon } from "./DesignIcon.tsx";
import { useT } from "./localization.tsx";

function CreationMenu({
  label,
  disabled,
  onAdd,
  manualLabel,
  onCreate,
}: {
  label: string;
  disabled: boolean;
  onAdd(): void;
  manualLabel: string;
  onCreate(): void;
}) {
  const tr = useT(),
    id = useId();
  const trigger = useRef<HTMLButtonElement>(null),
    popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const visible = open && !disabled;
  useLayoutEffect(() => {
    if (!visible || !trigger.current || !popup.current) return;
    const anchor = trigger.current,
      menu = popup.current;
    const place = () => {
      const position = window.SelfMeUIRuntime.popupPosition(
        anchor.getBoundingClientRect(),
        menu.getBoundingClientRect(),
        { width: innerWidth, height: innerHeight },
        true,
      );
      menu.style.left = `${position.left}px`;
      menu.style.top = `${position.top}px`;
    };
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !anchor.contains(event.target) &&
        !menu.contains(event.target)
      )
        setOpen(false);
    };
    place();
    menu.querySelector("button")?.focus({ preventScroll: true });
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [visible]);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="ui-button ui-button--ghost ui-button--small"
        data-catalog-add=""
        aria-haspopup="menu"
        aria-expanded={visible}
        aria-controls={id}
        disabled={disabled}
        onClick={() => setOpen(!visible)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <DesignIcon name="plus" />
        <span>{label}</span>
      </button>
      {visible &&
        createPortal(
          <div
            ref={popup}
            id={id}
            className="ui-popup"
            role="menu"
            aria-label={label}
            onKeyDown={(event) => {
              if (event.key === "Escape" || event.key === "Tab") {
                if (event.key === "Escape") event.preventDefault();
                event.stopPropagation();
                setOpen(false);
                trigger.current?.focus({ preventScroll: true });
              } else if (
                ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)
              ) {
                event.preventDefault();
                const items = event.currentTarget.querySelectorAll("button");
                const next =
                  event.key === "Home"
                    ? items[0]
                    : event.key === "End"
                      ? items[1]
                      : document.activeElement === items[0]
                        ? items[1]
                        : items[0];
                next?.focus({ preventScroll: true });
              }
            }}
          >
            <button
              type="button"
              role="menuitem"
              className="ui-popup-item"
              data-catalog-author
              onClick={() => {
                setOpen(false);
                onCreate();
              }}
            >
              <DesignIcon name="sparkles" />
              {tr("让 SelfMe 创建")}
            </button>
            <button
              type="button"
              role="menuitem"
              className="ui-popup-item"
              data-catalog-manual
              onClick={() => {
                setOpen(false);
                trigger.current?.focus({ preventScroll: true });
                onAdd();
              }}
            >
              <DesignIcon name="plus" />
              {manualLabel}
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}

type CatalogHeaderProps = {
  title: string;
  description?: string;
  query: string;
  onQueryChange: (value: string) => void;
  searchLabel: string;
  searchPlaceholder?: string;
} & (
  | {
      addLabel: string;
      addDisabled: boolean;
      onAdd: () => void;
      creation?: { manualLabel: string; onCreate(): void };
    }
  | { addLabel?: never; addDisabled?: never; onAdd?: never; creation?: never }
);

export function CatalogHeader({
  title,
  description,
  query,
  onQueryChange,
  searchLabel,
  searchPlaceholder,
  addLabel,
  addDisabled,
  onAdd,
  creation,
}: CatalogHeaderProps) {
  return (
    <header className="catalog-header">
      <div className="catalog-heading">
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      <div className="catalog-header-tools">
        <div className="ui-search catalog-search">
          <DesignIcon name="search" />
          <input
            type="search"
            aria-label={searchLabel}
            placeholder={searchPlaceholder ?? searchLabel + "…"}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
        </div>
        {onAdd &&
          (creation ? (
            <CreationMenu
              label={addLabel}
              disabled={addDisabled}
              onAdd={onAdd}
              {...creation}
            />
          ) : (
            <button
              type="button"
              className="ui-button ui-button--ghost ui-button--small"
              data-catalog-add=""
              disabled={addDisabled}
              onClick={onAdd}
            >
              <DesignIcon name="plus" />
              <span>{addLabel}</span>
            </button>
          ))}
      </div>
    </header>
  );
}
