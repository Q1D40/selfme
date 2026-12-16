import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type { UserInput } from "../../../packages/contracts/src/contracts.ts";
import {
  attachmentName,
  splitComposerAttachments,
} from "./attachment-paths.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { useT } from "./localization.tsx";
import { inputSourceAnchor } from "./source-navigation.ts";
import { conversationReadingInset } from "./useConversationViewport.ts";
import "./conversation-message-navigation.css";

const maxVisibleSlots = 14;
const compactWidth = 540;
const compactHeight = 240;
const menuInset = 8;
const compactSlot = "all-messages";

function navigationSlots(inputs: readonly UserInput[], capacity: number) {
  if (inputs.length <= capacity) return inputs.map((input) => [input]);
  // Keep the ends directly reachable and share the remaining space across the middle.
  const middle = capacity - 2,
    remainder = inputs.length - 2;
  return [
    [inputs[0]],
    ...Array.from({ length: middle }, (_, index) =>
      inputs.slice(
        1 + Math.floor((index * remainder) / middle),
        1 + Math.floor(((index + 1) * remainder) / middle),
      ),
    ),
    [inputs[inputs.length - 1]],
  ];
}

function previewMessage(input: UserInput, attachmentLabel: string) {
  const { text, paths } = splitComposerAttachments(input.text);
  const original =
    text.trim() ||
    [
      ...paths.map(attachmentName),
      ...(input.sampleMaterials ?? []).map((material) => material.label),
    ].join(" · ") ||
    attachmentLabel;
  const lines = original.split(/\r?\n/, 3);
  const snippet = lines.slice(0, 2).join("\n");
  const characters = [...snippet.slice(0, 181)];
  return characters.length > 90 || lines.length > 2
    ? characters.slice(0, 90).join("").trimEnd() + "…"
    : snippet;
}

function moveFocus(
  event: KeyboardEvent,
  buttons: readonly HTMLButtonElement[],
) {
  const index = buttons.findIndex(
    (button) => button === document.activeElement,
  );
  if (index < 0) return;
  const directions = { ArrowUp: -1, ArrowDown: 1 };
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? buttons.length - 1
        : event.key === "ArrowUp" || event.key === "ArrowDown"
          ? (index + directions[event.key] + buttons.length) % buttons.length
          : null;
  if (next === null) return;
  event.preventDefault();
  buttons[next]?.focus();
}

export function ConversationMessageNavigation({
  inputs,
  scrollRef,
  contentRef,
  onLocate,
}: {
  inputs: readonly UserInput[];
  scrollRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  onLocate(input: UserInput): void;
}) {
  const tr = useT();
  const popupId = useId();
  const root = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const liveInputs = useRef(inputs);
  const requestMeasure = useRef<() => void>(() => {});
  const [layout, setLayout] = useState({
    width: 0,
    height: 0,
    top: 0,
    current: "",
  });
  const [focusedSlot, setFocusedSlot] = useState<string>();
  const [open, setOpen] = useState<{
    slot: string;
    button: HTMLButtonElement;
  }>();

  useLayoutEffect(() => {
    const previous = liveInputs.current;
    liveInputs.current = inputs;
    if (
      previous.length !== inputs.length ||
      previous.some(
        (input, index) =>
          input.id !== inputs[index].id || input.runId !== inputs[index].runId,
      )
    )
      requestMeasure.current();
  }, [inputs]);

  useLayoutEffect(() => {
    const scroll = scrollRef.current,
      content = contentRef.current;
    if (!scroll || !content) return;
    let frame = 0;
    const measure = () => {
      const height = scroll.clientHeight,
        top = scroll.offsetTop;
      // Only the transcript counts. The viewport's send-response spacer is its sibling.
      const width =
        height && content.offsetHeight >= height * 3 ? scroll.clientWidth : 0;
      const messages = liveInputs.current;
      let current = "";
      if (width && scroll.scrollHeight - height - scroll.scrollTop <= 3) {
        current = messages.at(-1)?.id ?? "";
      } else if (width) {
        const readingLine =
          scroll.getBoundingClientRect().top +
          conversationReadingInset(height) +
          4;
        let first = 0,
          last = messages.length - 1;
        current = messages[0]?.id ?? "";
        while (first <= last) {
          const middle = Math.floor((first + last) / 2);
          const message = messages[middle];
          const node = document.getElementById(inputSourceAnchor(message));
          if (!node || !content.contains(node)) break;
          if (node.getBoundingClientRect().top <= readingLine) {
            current = message.id;
            first = middle + 1;
          } else last = middle - 1;
        }
      }
      setLayout((previous) =>
        previous.width === width &&
        previous.height === height &&
        previous.top === top &&
        previous.current === current
          ? previous
          : { width, height, top, current },
      );
    };
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    requestMeasure.current = schedule;
    const observer = new ResizeObserver(schedule);
    observer.observe(scroll);
    observer.observe(content);
    scroll.addEventListener("scroll", schedule, { passive: true });
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      scroll.removeEventListener("scroll", schedule);
    };
  }, [scrollRef, contentRef]);

  const compact = layout.width < compactWidth || layout.height < compactHeight;
  const slots = !layout.width
    ? []
    : compact
      ? [{ id: compactSlot, messages: inputs }]
      : navigationSlots(inputs, maxVisibleSlots).map((messages) => ({
          id: messages[0].id,
          messages,
        }));
  const currentSlot = slots.find((slot) =>
    slot.messages.some((message) => message.id === layout.current),
  );
  const tabSlot = slots.some((slot) => slot.id === focusedSlot)
    ? focusedSlot
    : (currentSlot?.id ?? slots[0]?.id);
  const menu =
    open &&
    slots.find(
      (slot) => slot.id === open.slot && (compact || slot.messages.length > 1),
    );
  const menuVisible = !!menu;

  useEffect(() => {
    if (!open) return;
    if (!menuVisible) {
      setOpen(undefined);
      return;
    }
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(undefined);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open, menuVisible]);

  useLayoutEffect(() => {
    if (!open || !popup.current || !scrollRef.current || !root.current) return;
    const panel = popup.current;
    const track = root.current.getBoundingClientRect(),
      pane = scrollRef.current.getBoundingClientRect();
    const trigger = open.button.getBoundingClientRect();
    panel.style.maxWidth = `${Math.max(0, pane.right - track.right - menuInset * 2)}px`;
    panel.style.maxHeight = `${Math.min(348, pane.height - menuInset * 2)}px`;
    const centered =
      trigger.top + trigger.height / 2 - track.top - panel.offsetHeight / 2;
    panel.style.top = `${Math.max(menuInset, Math.min(centered, pane.height - panel.offsetHeight - menuInset))}px`;
  }, [open, layout.width, layout.height, menu?.messages.length, scrollRef]);

  useLayoutEffect(() => {
    if (!open || !popup.current) return;
    const row =
      popup.current.querySelector<HTMLButtonElement>('[aria-current="true"]') ??
      popup.current.querySelector<HTMLButtonElement>("button");
    row?.focus();
  }, [open]);

  if (!slots.length) return null;
  const label = tr("消息定位");
  const excerpt = (input: UserInput) => previewMessage(input, tr("附件"));
  const locate = (input: UserInput) => {
    setOpen(undefined);
    onLocate(input);
  };
  return (
    <div
      className="conversation-message-navigation"
      ref={root}
      data-compact={compact}
      style={{ top: layout.top, height: layout.height }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setOpen(undefined);
      }}
    >
      <div
        className="message-navigation-track"
        role="toolbar"
        aria-label={label}
        aria-orientation="vertical"
        onKeyDown={(event) =>
          moveFocus(event, [...event.currentTarget.querySelectorAll("button")])
        }
      >
        {slots.map(({ id, messages }) => {
          const input = messages[0];
          const grouped = compact || messages.length > 1;
          const title = compact
            ? label
            : grouped
              ? tr("{0} 条消息", messages.length)
              : excerpt(input);
          return (
            <button
              key={id}
              type="button"
              className="message-navigation-marker"
              tabIndex={id === tabSlot ? 0 : -1}
              onFocus={() => setFocusedSlot(id)}
              aria-label={grouped ? title : tr("定位消息：{0}", title)}
              aria-current={
                id === currentSlot?.id && !compact ? true : undefined
              }
              aria-haspopup={grouped ? "menu" : undefined}
              aria-expanded={grouped ? open?.slot === id : undefined}
              aria-controls={open?.slot === id ? popupId : undefined}
              data-tooltip={
                !grouped || compact ? title : `${title}\n${excerpt(input)}`
              }
              data-tooltip-side="right"
              data-tooltip-preview={!compact ? "message" : undefined}
              data-group={grouped && !compact}
              onClick={(event) =>
                grouped
                  ? setOpen(
                      open?.slot === id
                        ? undefined
                        : { slot: id, button: event.currentTarget },
                    )
                  : locate(input)
              }
            >
              {compact ? (
                <DesignIcon name="list" />
              ) : (
                <span aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>
      {menu && (
        <div
          ref={popup}
          id={popupId}
          role="menu"
          aria-label={label}
          className="ui-popup message-navigation-popup"
          onKeyDown={(event) => {
            if (event.key === "Escape" || event.key === "Tab") {
              if (event.key === "Escape") event.preventDefault();
              event.stopPropagation();
              open.button.focus({ preventScroll: true });
              setOpen(undefined);
            } else
              moveFocus(event, [
                ...event.currentTarget.querySelectorAll("button"),
              ]);
          }}
        >
          {menu.messages.map((input) => (
            <button
              key={input.id}
              type="button"
              tabIndex={-1}
              role="menuitem"
              className="ui-popup-item"
              aria-current={input.id === layout.current || undefined}
              onClick={() => locate(input)}
            >
              <span dir="auto">{excerpt(input)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
