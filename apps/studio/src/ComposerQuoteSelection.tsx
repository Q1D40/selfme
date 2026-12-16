import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { ComposerReferenceSource } from "../../../packages/contracts/src/composer-references.ts";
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
}

/** A selection belongs to one source. Preserve normal text selection and copying. */
export function ComposerQuoteSelection({ container, onQuote, resolve }: Props) {
  const tr = useT();
  const resolver = useRef(resolve);
  resolver.current = resolve;
  const button = useRef<HTMLButtonElement>(null);
  const [target, setTarget] = useState<{
    source: ComposerReferenceSource;
    x: number;
    y: number;
  }>();
  useEffect(() => {
    let frame = 0;
    let dragging = false;
    const inspect = () => {
      const host = container.current;
      const selection = window.getSelection();
      if (!host || selection?.rangeCount !== 1 || selection.isCollapsed)
        return setTarget(undefined);
      const range = selection.getRangeAt(0);
      if (!host.contains(range.commonAncestorContainer))
        return setTarget(undefined);
      const rects = range.getClientRects();
      const box = rects[0];
      const area = host.getBoundingClientRect();
      if (
        !box ||
        !box.height ||
        box.bottom < Math.max(0, area.top) ||
        box.top > Math.min(window.innerHeight, area.bottom)
      )
        return setTarget(undefined);
      const source = resolver.current(range);
      if (!source?.excerpt) return setTarget(undefined);
      setTarget({
        source,
        x: Math.max(8, Math.min(window.innerWidth - 162, box.left)),
        y:
          box.top > 46
            ? box.top - 37
            : Math.min(window.innerHeight - 34, box.bottom + 5),
      });
    };
    const refresh = () => {
      cancelAnimationFrame(frame);
      if (!dragging) frame = requestAnimationFrame(inspect);
    };
    const down = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        button.current?.contains(event.target)
      )
        return;
      dragging = true;
      setTarget(undefined);
    };
    const up = () => {
      dragging = false;
      refresh();
    };
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setTarget(undefined);
    };
    document.addEventListener("selectionchange", refresh);
    document.addEventListener("pointerdown", down);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    document.addEventListener("keydown", key);
    document.addEventListener("scroll", refresh, true);
    window.addEventListener("resize", refresh);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", refresh);
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      document.removeEventListener("keydown", key);
      document.removeEventListener("scroll", refresh, true);
      window.removeEventListener("resize", refresh);
    };
  }, [container]);
  return (
    target &&
    createPortal(
      <button
        type="button"
        ref={button}
        className="composer-quote-selection"
        style={{ left: target.x, top: target.y }}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          const selection = window.getSelection();
          const range =
            selection?.rangeCount === 1 && !selection.isCollapsed
              ? selection.getRangeAt(0)
              : undefined;
          const source =
            range && container.current?.contains(range.commonAncestorContainer)
              ? resolver.current(range)
              : undefined;
          if (!source?.excerpt) {
            setTarget(undefined);
            return;
          }
          selection?.removeAllRanges();
          setTarget(undefined);
          onQuote(source);
        }}
      >
        <DesignIcon name="link" />
        {tr("引用到对话")}
      </button>,
      document.body,
    )
  );
}

export function ConversationQuoteSelection({
  container,
  conversationId,
  projectId,
  onQuote,
}: {
  container: Props["container"];
  conversationId?: string | null;
  projectId?: string | null;
  onQuote: Props["onQuote"];
}) {
  if (!conversationId) return null;
  return (
    <ComposerQuoteSelection
      container={container}
      onQuote={onQuote}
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
        const owner = body.closest<HTMLElement>(
          "[data-quote-id][data-quote-run]",
        );
        if (!owner?.dataset.quoteId || !owner.dataset.quoteRun) return;
        const excerpt = quoteExcerpt(range.toString());
        if (!excerpt) return;
        const caption = excerpt.replace(/\s+/gu, " ");
        return {
          kind: "message",
          id: owner.dataset.quoteId,
          runId: owner.dataset.quoteRun,
          conversationId,
          ...(projectId ? { projectId } : {}),
          label:
            caption.length > 48
              ? caption.slice(0, 47).trimEnd() + "…"
              : caption,
          excerpt,
        };
      }}
    />
  );
}
