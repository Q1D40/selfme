import { useT, useLocale } from "./localization.tsx";
import { useAppClient, useAppStorage } from "./runtime.tsx";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { DesignIcon } from "./DesignIcon.tsx";
import {
  createCompassRepository,
  readCompassState,
  COMPASS_STORAGE_KEY,
} from "./compass-model.ts";
import { claimCompassQuote } from "../../../packages/contracts/src/compass-consumer.ts";
import type { CompassDisplayQuote } from "../../../packages/contracts/src/compass.ts";
import "./compass.css";

/** Mount once in the title bar; route/project changes must not remount this component. */
export function Compass() {
  const tr = useT();
  const locale = useLocale(),
    client = useAppClient();
  const storage = useAppStorage();
  const repository = useMemo(
    () => createCompassRepository({ storage, locks: navigator.locks }),
    [storage],
  );
  const [expanded, setExpanded] = useState(false),
    [quote, setQuote] = useState<CompassDisplayQuote | null>(null);
  const displayText =
    quote?.source === "generated" ? quote.text : tr(quote?.text ?? "");
  const root = useRef<HTMLDivElement>(null),
    content = useRef<HTMLElement>(null);
  const pending = useRef(false),
    mounted = useRef(false),
    open = useRef(false);
  const animations = useRef<Animation[]>([]);
  const transition = useRef<{ width: number; opacity: number } | null>(null);

  useLayoutEffect(() => {
    const node = root.current;
    const titlebar = node?.closest<HTMLElement>(".titlebar");
    if (!node || !titlebar || typeof ResizeObserver !== "function") return;
    let previousHalfWidth = -1;
    const update = () => {
      const halfWidth = node.getBoundingClientRect().width / 2;
      if (halfWidth > 0 && halfWidth !== previousHalfWidth) {
        previousHalfWidth = halfWidth;
        titlebar.style.setProperty("--principle-half-width", `${halfWidth}px`);
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => {
      observer.disconnect();
      titlebar.style.removeProperty("--principle-half-width");
    };
  }, []);

  const cancel = () => {
    animations.current.forEach((animation) => animation.cancel());
    animations.current = [];
  };
  const settle = () => {
    cancel();
    if (root.current) {
      root.current.style.width = "";
      root.current.style.willChange = "";
    }
    if (content.current) content.current.hidden = !open.current;
  };
  useLayoutEffect(() => {
    mounted.current = true;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const changed = () => {
      if (motion.matches) settle();
    };
    motion.addEventListener("change", changed);
    return () => {
      mounted.current = false;
      motion.removeEventListener("change", changed);
      cancel();
    };
  }, []);
  useLayoutEffect(() => {
    const node = root.current,
      text = content.current,
      previous = transition.current;
    transition.current = null;
    if (!node || !text) return;
    cancel();
    text.hidden = false;
    node.style.width = "";
    const to = node.getBoundingClientRect().width;
    if (
      !previous ||
      matchMedia("(prefers-reduced-motion: reduce)").matches ||
      typeof node.animate !== "function"
    ) {
      settle();
      return;
    }
    node.style.width = `${to}px`;
    node.style.willChange = "width";
    const size = node.animate(
      [{ width: `${previous.width}px` }, { width: `${to}px` }],
      {
        duration: expanded ? 300 : 240,
        easing: "cubic-bezier(.2,.75,.2,1)",
        fill: "both",
      },
    );
    const fade = text.animate(
      [{ opacity: previous.opacity }, { opacity: expanded ? 1 : 0 }],
      {
        duration: expanded ? 180 : 100,
        delay: expanded ? 50 : 0,
        easing: "ease-out",
        fill: "both",
      },
    );
    animations.current = [size, fade];
    size.onfinish = () => {
      if (animations.current[0] === size) settle();
    };
  }, [expanded, quote, tr]);

  async function toggle() {
    if (pending.current || !root.current || !content.current) return;
    const next = !open.current;
    let nextQuote = quote;
    if (next) {
      pending.current = true;
      try {
        let legacy = null;
        try {
          legacy = readCompassState(
            storage?.getItem(COMPASS_STORAGE_KEY) ?? null,
          );
        } catch {
          /* Local fallback storage may be unavailable. */
        }
        nextQuote = await claimCompassQuote({
          locale,
          send: (command) => client.send(command),
          fallback: () => repository.claim(),
          legacy,
        });
      } finally {
        pending.current = false;
      }
      if (!mounted.current) return;
    }
    transition.current = {
      width: root.current.getBoundingClientRect().width,
      opacity: content.current.hidden
        ? 0
        : Number(getComputedStyle(content.current).opacity),
    };
    open.current = next;
    setQuote(nextQuote);
    setExpanded(next);
  }
  return (
    <div
      className="workbench-principle app-compass"
      role="note"
      aria-label={tr("指南针")}
      data-compass-source={quote?.source}
      ref={root}
    >
      <button
        className="workbench-principle-toggle"
        id="principle-toggle"
        type="button"
        aria-label={expanded ? tr("收起指南针") : tr("展开指南针")}
        title={expanded ? undefined : tr("展开指南针")}
        aria-expanded={expanded}
        aria-controls="principle-content"
        aria-describedby={expanded ? "principle-content" : undefined}
        onClick={() => {
          void toggle();
        }}
      >
        <span className="workbench-principle-mark" aria-hidden="true">
          <DesignIcon name="compass" />
        </span>
        <strong
          id="principle-content"
          ref={content}
          aria-live="polite"
          aria-atomic="true"
          hidden={!expanded}
        >
          {displayText}
        </strong>
      </button>
    </div>
  );
}
