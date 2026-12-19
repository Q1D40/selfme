import {
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import type { ComposerReferenceSource } from "../../../packages/contracts/src/composer-references.ts";
import { discussionSelectionLimit } from "../../../packages/contracts/src/discussion-notes.ts";
import { messageReference } from "./message-actions.ts";
import { copyResourceText } from "./ResourceMenu.tsx";
import { DesignIcon } from "./DesignIcon.tsx";
import { useT } from "./localization.tsx";
import "./composer-quote-selection.css";

const quoteLimit = 800;
export function quoteExcerpt(text: string) {
  const value = text.trim();
  return value.length <= quoteLimit
    ? value
    : value
        .slice(0, quoteLimit - 1)
        .replace(/[\uD800-\uDBFF]$/u, "")
        .trimEnd() + "…";
}

export function rangeElement(node: Node): Element | null {
  return node instanceof Element ? node : node.parentElement;
}

type RangeResolver = (range: Range) => ComposerReferenceSource | undefined;
interface Props {
  container: RefObject<HTMLElement | null>;
  onQuote: (source: ComposerReferenceSource) => void;
  resolve: RangeResolver;
  onDiscuss?: (
    source: ComposerReferenceSource,
    text: string,
    type: "input" | "item",
  ) => void;
  notice?: (text: string) => void;
}

/** A selection belongs to one source. Preserve normal text selection and copying. */
export function ComposerQuoteSelection({
  container,
  onQuote,
  resolve,
  onDiscuss,
  notice,
}: Props) {
  const tr = useT();
  const resolver = useRef(resolve);
  resolver.current = resolve;
  const button = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<{
    source: ComposerReferenceSource;
    x: number;
    y: number;
    bottom: number;
  }>();
  useLayoutEffect(() => {
    const el = button.current;
    if (!el || !target) return;
    el.style.left =
      Math.max(8, Math.min(window.innerWidth - 8 - el.offsetWidth, target.x)) +
      "px";
    el.style.top =
      Math.max(
        8,
        target.y > el.offsetHeight + 12
          ? target.y - el.offsetHeight - 6
          : Math.min(
              window.innerHeight - 8 - el.offsetHeight,
              target.bottom + 6,
            ),
      ) + "px";
  }, [target]);
  useEffect(() => {
    let frame = 0;
    let dragging = false;
    let dismissed = false;
    const inspect = () => {
      const host = container.current;
      const selection = window.getSelection();
      if (!host || selection?.rangeCount !== 1 || selection.isCollapsed)
        return setTarget(undefined);
      const range = selection.getRangeAt(0);
      if (!host.contains(range.commonAncestorContainer))
        return setTarget(undefined);
      const rects = range.getClientRects();
      const area = host.getBoundingClientRect();
      const box = Array.from(rects).find(
        (rect) =>
          rect.width > 0 &&
          rect.height > 0 &&
          rect.bottom >= Math.max(0, area.top) &&
          rect.top <= Math.min(window.innerHeight, area.bottom),
      );
      if (!box) return setTarget(undefined);
      const source = resolver.current(range);
      if (!source?.excerpt) return setTarget(undefined);
      setTarget({
        source,
        x: box.left,
        y: box.top,
        bottom: box.bottom,
      });
    };
    const refresh = () => {
      cancelAnimationFrame(frame);
      if (!dragging && !dismissed) frame = requestAnimationFrame(inspect);
    };
    const selectionChanged = () => {
      dismissed = false;
      refresh();
    };
    const down = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        button.current?.contains(event.target)
      )
        return;
      dragging = true;
      cancelAnimationFrame(frame);
      setTarget(undefined);
    };
    const up = () => {
      dragging = false;
      refresh();
    };
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && button.current) {
        // Keep the text selected for keyboard copy without reopening on scroll.
        dismissed = true;
        cancelAnimationFrame(frame);
        setTarget(undefined);
      }
    };
    document.addEventListener("selectionchange", selectionChanged);
    document.addEventListener("pointerdown", down);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    document.addEventListener("keydown", key);
    document.addEventListener("scroll", refresh, true);
    window.addEventListener("resize", refresh);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", selectionChanged);
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      document.removeEventListener("keydown", key);
      document.removeEventListener("scroll", refresh, true);
      window.removeEventListener("resize", refresh);
    };
  }, [container]);
  const useSelection = (action: "copy" | "quote" | "discuss") => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed)
      return setTarget(undefined);
    const range = selection.getRangeAt(0);
    const source = container.current?.contains(range.commonAncestorContainer)
      ? resolver.current(range)
      : undefined;
    if (
      !source?.excerpt ||
      source.id !== target?.source.id ||
      source.runId !== target?.source.runId
    ) {
      setTarget(undefined);
      return;
    }
    const text = selection.toString();
    if (action === "copy") {
      void copyResourceText(text, notice).catch(() =>
        notice?.("暂时无法复制，请重试。"),
      );
    } else if (onDiscuss && text.trim().length > discussionSelectionLimit) {
      notice?.("选中的内容太长，请分段选择。");
      return;
    } else if (action === "discuss") {
      const input = rangeElement(range.startContainer)?.closest(
        ".user-message",
      );
      onDiscuss?.(source, text.trim(), input ? "input" : "item");
    }
    selection.removeAllRanges();
    if (action === "quote") onQuote(source);
    setTarget(undefined);
  };
  return (
    target &&
    createPortal(
      <div
        ref={button}
        className="composer-quote-selection"
        role="group"
        aria-label={tr("选中文字")}
        onMouseDown={(e) => e.preventDefault()}
      >
        {onDiscuss && (
          <button type="button" onClick={() => useSelection("copy")}>
            <DesignIcon name="copy" />
            {tr("复制")}
          </button>
        )}
        <button type="button" onClick={() => useSelection("quote")}>
          <DesignIcon name="link" />
          {tr("引用到对话")}
        </button>
        {onDiscuss && (
          <button type="button" onClick={() => useSelection("discuss")}>
            <DesignIcon name="clock" />
            {tr("加入讨论清单")}
          </button>
        )}
      </div>,
      document.body,
    )
  );
}

export function ConversationQuoteSelection({
  container,
  conversationId,
  projectId,
  onQuote,
  onDiscuss,
  notice,
}: {
  container: Props["container"];
  conversationId?: string | null;
  projectId?: string | null;
  onQuote: Props["onQuote"];
  onDiscuss: NonNullable<Props["onDiscuss"]>;
  notice: NonNullable<Props["notice"]>;
}) {
  if (!conversationId) return null;
  return (
    <ComposerQuoteSelection
      container={container}
      onQuote={onQuote}
      onDiscuss={onDiscuss}
      notice={notice}
      resolve={(range) => {
        const body = rangeElement(range.startContainer)?.closest(
          ".user-message, .assistant-message .markdown",
        );
        if (!body?.contains(range.endContainer)) return;
        const nonMessage = ".composer-source-detail,.composer-attachments";
        if (
          rangeElement(range.startContainer)?.closest(nonMessage) ||
          rangeElement(range.endContainer)?.closest(nonMessage)
        )
          return;
        if (
          body.querySelector(nonMessage) &&
          [...body.querySelectorAll(nonMessage)].some((el) =>
            range.intersectsNode(el),
          )
        )
          return;
        const owner = body.closest<HTMLElement>(
          "[data-quote-id][data-quote-run]",
        );
        if (!owner?.dataset.quoteId || !owner.dataset.quoteRun) return;
        return messageReference(
          {
            id: owner.dataset.quoteId,
            runId: owner.dataset.quoteRun,
            conversationId,
            projectId,
          },
          window.getSelection()?.toString() ?? range.toString(),
        );
      }}
    />
  );
}
