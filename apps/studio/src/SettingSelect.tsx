import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { DesignIcon } from "./DesignIcon.tsx";
interface Choice {
  value: string;
  label: string;
  separator?: boolean;
  description?: string;
  disabled?: boolean;
}

export function SettingSelect({
  label,
  value,
  options,
  onSelect,
  onOpen,
  popupClassName = "",
  disabled = false,
}: {
  label: string;
  value: string;
  options: readonly Choice[];
  onSelect: (value: string) => void;
  onOpen?: () => void;
  popupClassName?: string;
  disabled?: boolean;
}) {
  const id = useId(),
    trigger = useRef<HTMLButtonElement>(null),
    triggerLabel = useRef<HTMLSpanElement>(null),
    popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false),
    [truncated, setTruncated] = useState(false),
    [position, setPosition] = useState({ top: 0, left: 0 });
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  const shown =
    options.find((option) => option.value === value)?.label ?? value;
  useLayoutEffect(() => {
    const text = triggerLabel.current;
    if (!text) return;
    const measure = () => setTruncated(text.scrollWidth > text.clientWidth);
    const resize = new ResizeObserver(measure);
    measure();
    resize.observe(text);
    return () => resize.disconnect();
  }, [shown]);
  const close = (focus = false) => {
    setOpen(false);
    if (focus) trigger.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const button = trigger.current,
      list = popup.current;
    if (!open || !button || !list) return;
    const place = () => {
      const next = window.SelfMeUIRuntime.popupPosition(
        button.getBoundingClientRect(),
        list.getBoundingClientRect(),
        { width: innerWidth, height: innerHeight },
        true,
      );
      setPosition((previous) =>
        previous.left === next.left && previous.top === next.top
          ? previous
          : next,
      );
    };
    place();
    const focused =
      list.querySelector<HTMLButtonElement>(
        '[aria-selected="true"]:not(:disabled)',
      ) ??
      list.querySelector<HTMLButtonElement>('[role="option"]:not(:disabled)');
    focused?.focus({ preventScroll: true });
    focused?.scrollIntoView({ block: "nearest" });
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
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !popup.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        close();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(
        popup.current?.querySelectorAll<HTMLButtonElement>(
          '[role="option"]:not(:disabled)',
        ) ?? [],
      ),
      current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
            items.length;
    items[next]?.focus({ preventScroll: true });
    items[next]?.scrollIntoView({ block: "nearest" });
  }
  function show() {
    if (disabled) return;
    setOpen(true);
    onOpen?.();
  }
  return (
    <>
      <button
        disabled={disabled}
        className="ui-select"
        type="button"
        ref={trigger}
        aria-label={`${label}，${shown}`}
        data-tooltip={!open && truncated ? shown : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => (open ? close(true) : show())}
        onKeyDown={(event) => {
          if (["ArrowDown", "ArrowUp"].includes(event.key)) {
            event.preventDefault();
            show();
          }
        }}
      >
        <span ref={triggerLabel} data-select-label>
          {shown}
        </span>
        <DesignIcon name="chevron-down" />
      </button>
      {open &&
        createPortal(
          <div
            className={`ui-popup app-settings-popup ${popupClassName}`}
            role="listbox"
            aria-label={label}
            id={id}
            ref={popup}
            style={position}
            onKeyDown={keys}
          >
            {options.map((option) => (
              <div key={option.value} role="presentation">
                {option.separator && (
                  <div className="ui-popup-separator" role="separator" />
                )}
                <button
                  className="ui-popup-item"
                  type="button"
                  role="option"
                  data-option-value={option.value}
                  aria-selected={value === option.value}
                  disabled={option.disabled}
                  onClick={() => {
                    close(true);
                    onSelect(option.value);
                  }}
                >
                  <span className="ui-item-copy setting-option-content">
                    <span data-option-label>{option.label}</span>
                    {option.description && (
                      <span className="setting-option-description">
                        {option.description}
                      </span>
                    )}
                  </span>
                  <DesignIcon name="check" className="ui-check" />
                </button>
              </div>
            ))}
          </div>,
          trigger.current?.closest("dialog[open]") ?? document.body,
        )}
    </>
  );
}
