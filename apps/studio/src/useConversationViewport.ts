import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type UIEventHandler,
} from "react";
import * as Viewport from "../../../packages/contracts/src/conversation-viewport.ts";
import {
  selectReadingAnchor,
  restoreReadingAnchor,
  readingScrollDisposition,
  createNativeReadingIntent,
  readingAnchorTargets,
  type ReadingAnchor,
} from "./reading-anchor.ts";

type Reader = ReadingAnchor & {
  /** Keep a direct node while mounted, and its stable ID across pane remounts. */
  element?: HTMLElement;
  fallback?: ReadingAnchor;
};

type ReadingState = Viewport.ConversationViewportState & {
  reader: Reader | null;
};
type Binding = {
  key: string;
  viewport: HTMLDivElement;
  content: HTMLDivElement;
  spacer: HTMLDivElement;
  turnElement: HTMLElement | null;
  geometry: string;
  composerResizing: boolean;
  nativeScroll: ReturnType<typeof createNativeReadingIntent>;
  detach: () => void;
};
export type ConversationViewportOptions = {
  gap?: number;
  /** The canonical default is free/top; use bottom when first opening history. */
  initialMode?: "free" | "bottom";
};

function messageElement(binding: Binding, id: string): HTMLElement | null {
  if (!id) return null;
  const node = binding.viewport.ownerDocument.getElementById(id);
  if (node && binding.content.contains(node)) return node;
  // A queued message can change which run owns it without moving in the transcript.
  return id.startsWith("sending-")
    ? binding.content.querySelector(
        `[data-submission-anchor="${CSS.escape(id)}"]`,
      )
    : null;
}

function contentTop(node: HTMLElement, viewport: HTMLElement): number {
  return (
    node.getBoundingClientRect().top -
    viewport.getBoundingClientRect().top +
    viewport.scrollTop
  );
}

export function conversationReadingInset(height: number): number {
  return Math.min(112, height / 5);
}

function visibleReadingElement(
  binding: Binding,
  element: HTMLElement,
): boolean {
  if (
    !element.isConnected ||
    !binding.content.contains(element) ||
    !element.getClientRects().length
  )
    return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function readingPoint(
  binding: Binding,
  preferred?: HTMLElement,
): Reader | null {
  const top = binding.viewport.getBoundingClientRect().top;
  if (preferred && visibleReadingElement(binding, preferred)) {
    const owner = preferred.closest<HTMLElement>('[id^="message-"]');
    return {
      id: preferred.id || "",
      element: preferred,
      offset: preferred.getBoundingClientRect().top - top,
      ...(owner && owner !== preferred
        ? {
            fallback: {
              id: owner.id,
              offset: owner.getBoundingClientRect().top - top,
            },
          }
        : {}),
    };
  }
  return selectReadingAnchor(
    Array.from(
      binding.content.querySelectorAll<HTMLElement>(
        '[id^="message-"], [data-reading-anchor]',
      ),
    )
      .filter((node) => visibleReadingElement(binding, node))
      .map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          id: node.id,
          parentId:
            node.parentElement?.closest<HTMLElement>(
              '[id^="message-"], [data-reading-anchor]',
            )?.id ?? null,
          top: rect.top,
          bottom: rect.bottom,
        };
      }),
    top,
    binding.viewport.clientHeight,
  );
}

function readerElement(
  binding: Binding,
  reader: Reader | null,
): { node: HTMLElement; anchor: ReadingAnchor } | null {
  if (!reader) return null;
  if (reader.element && visibleReadingElement(binding, reader.element))
    return { node: reader.element, anchor: reader };
  // A row inside a collapsed disclosure has a zero rect. Treat it as missing,
  // rather than feeding that zero position into scroll restoration.
  for (const anchor of readingAnchorTargets(reader)) {
    const node = messageElement(binding, anchor.id);
    if (node && visibleReadingElement(binding, node)) return { node, anchor };
  }
  return null;
}

function geometryOf(binding: Pick<Binding, "viewport" | "content">): string {
  return [
    binding.viewport.clientWidth,
    binding.viewport.clientHeight,
    binding.content.offsetWidth,
    binding.content.offsetHeight,
  ].join(":");
}

function hasKeyAction(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !!target.closest(
      'input, textarea, select, button, a[href], summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="textbox"]',
    )
  );
}

/**
 * DOM adapter for the workbench's canonical conversation-viewport algorithm.
 * Render contentRef around natural messages and spacerRef as its last sibling
 * inside viewportRef, with no layout gap between them. The spacer must not flex
 * shrink. Only onScroll needs wiring; native input listeners cover wheel,
 * scrollbar dragging, touch, and keyboard scrolling.
 */
export function useConversationViewport(
  key: string,
  options: ConversationViewportOptions = {},
) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const spacerRef = useRef<HTMLDivElement>(null);
  const states = useRef(new Map<string, ReadingState>());
  const activeKey = useRef(key);
  const config = useRef(options);
  const binding = useRef<Binding | null>(null);
  const frame = useRef<number | null>(null);
  const [showJump, setShowJump] = useState(false);
  const jump = useRef(false);

  const stateFor = useCallback((stateKey: string): ReadingState => {
    let state = states.current.get(stateKey);
    if (!state) {
      state = { ...Viewport.create(), reader: null };
      if (config.current.initialMode === "bottom") Viewport.bottom(state);
      states.current.set(stateKey, state);
    }
    return state;
  }, []);

  const updateJump = useCallback((element: HTMLDivElement | null) => {
    const next =
      !!element &&
      element.clientHeight > 0 &&
      element.scrollHeight - element.clientHeight - element.scrollTop >= 100;
    if (jump.current !== next) {
      jump.current = next;
      setShowJump(next);
    }
  }, []);

  const apply = useCallback(
    (restore = false) => {
      const current = binding.current;
      if (!current || current.key !== activeKey.current) return;
      const { viewport, content, spacer } = current;
      if (!viewport.clientHeight) return; // Do not consume a hidden pane's state.
      const state = stateFor(current.key);
      const preservePosition = current.composerResizing;
      // An external scrollIntoView or a native gesture may precede its scroll
      // event. Respect that position before a pending ResizeObserver layout.
      // A key/DOM switch instead restores the saved conversation's position.
      if (
        !restore &&
        !preservePosition &&
        state.mode === "manual" &&
        Math.abs(viewport.scrollTop - state.scrollTop) > 1 &&
        readingScrollDisposition(
          viewport.scrollTop - state.scrollTop,
          current.geometry !== geometryOf(current),
          current.nativeScroll.peek(),
        ) === "read"
      ) {
        state.scrollTop = viewport.scrollTop;
        state.reader = readingPoint(current);
      }
      const turn = messageElement(current, state.turn);
      const reader = readerElement(current, state.reader);
      const paddingBottom =
        Number.parseFloat(getComputedStyle(viewport).paddingBottom) || 0;
      const naturalHeight =
        contentTop(content, viewport) + content.offsetHeight + paddingBottom;
      const desired =
        reader &&
        (preservePosition || (state.mode !== "turn" && state.mode !== "bottom"))
          ? restoreReadingAnchor(
              reader.anchor,
              reader.node.getBoundingClientRect().top,
              viewport.getBoundingClientRect().top,
              viewport.scrollTop,
              reader.node.getBoundingClientRect().bottom,
            )
          : state.scrollTop;
      const result = Viewport.layout(state, {
        viewportHeight: viewport.clientHeight,
        naturalHeight,
        turnTop: turn ? contentTop(turn, viewport) : undefined,
        gap: config.current.gap,
        scrollTop: desired,
        preservePosition,
      });
      spacer.style.height = `${result.spare}px`;
      viewport.scrollTop = result.top;
      // Store the browser's actual value before its async scroll event so our
      // own writes never turn a turn/bottom mode into manual mode.
      state.scrollTop = viewport.scrollTop;
      // Keep the target offset through our own writes. Fractional native
      // clamping is not a new reading position and must not accumulate drift.
      if (state.mode !== "manual" || !reader)
        state.reader = readingPoint(current);
      current.turnElement = turn;
      current.composerResizing = false;
      current.geometry = geometryOf(current);
      updateJump(viewport);
    },
    [stateFor, updateJump],
  );

  const schedule = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      apply();
    });
  }, [apply]);

  const manual = useCallback(
    (
      settings: {
        clearSpare?: boolean;
        nativeScroll?: boolean;
        anchor?: HTMLElement;
      } = {},
    ) => {
      const state = stateFor(activeKey.current);
      Viewport.manual(state);
      const current = binding.current;
      if (settings.clearSpare) state.spare = 0;
      if (!current || current.key !== activeKey.current) return;
      if (settings.nativeScroll === false) current.nativeScroll.clear();
      else current.nativeScroll.arm();
      current.composerResizing = false;
      if (settings.clearSpare) current.spacer.style.height = "0px";
      state.scrollTop = current.viewport.scrollTop;
      state.reader = readingPoint(current, settings.anchor);
      updateJump(current.viewport);
      // Do not scroll here: a wheel/key/touch event's native scroll happens
      // after this listener, and source navigation may call scrollIntoView next.
    },
    [stateFor, updateJump],
  );

  const onScroll = useCallback<UIEventHandler<HTMLDivElement>>(
    (event) => {
      const current = binding.current;
      if (
        !current ||
        current.key !== activeKey.current ||
        event.currentTarget !== current.viewport ||
        !current.viewport.clientHeight
      )
        return;
      const state = stateFor(current.key);
      if (current.composerResizing) return;
      const moved = current.viewport.scrollTop - state.scrollTop;
      const disposition = readingScrollDisposition(
        moved,
        current.geometry !== geometryOf(current),
        current.nativeScroll.take(moved),
      );
      // Removing a permission card or shrinking the viewport contents can
      // clamp scrollTop before ResizeObserver runs. Native wheel/key/scrollbar
      // handlers already mark intentional reading as manual; a geometry-only
      // clamp must keep the existing follow intent.
      if (disposition === "layout") {
        schedule();
        return;
      }
      if (disposition === "none") {
        updateJump(current.viewport);
        return;
      }
      if (Math.abs(moved) > 1) {
        if (
          moved > 0 &&
          current.viewport.scrollHeight -
            current.viewport.clientHeight -
            current.viewport.scrollTop <=
            3
        ) {
          Viewport.bottom(state);
          state.reader = null;
        } else Viewport.manual(state);
      }
      if (state.mode === "manual") {
        state.scrollTop = current.viewport.scrollTop;
        state.reader = readingPoint(
          current,
          Math.abs(moved) <= 1 ? state.reader?.element : undefined,
        );
        // A passive wheel listener can already observe the compositor's new
        // scrollTop. Its manual() call then saves that same value before this
        // scroll event: equality does not mean tail space was reclaimed yet.
        // Reclaim on this scroll event, rather than coalescing several positions
        // into one frame: a following downward scroll cannot restore that tail.
        apply();
      }
      updateJump(current.viewport);
    },
    [apply, schedule, stateFor, updateJump],
  );

  const sent = useCallback(
    (messageId: string, targetKey = activeKey.current) => {
      const state = stateFor(targetKey);
      if (targetKey === activeKey.current)
        binding.current?.nativeScroll.clear();
      Viewport.sent(state, messageId);
      state.reader = null;
      // A successful first send can create a conversation and change its key.
      // Record the turn on that target key without moving the current pane.
      if (targetKey === activeKey.current) schedule();
    },
    [schedule, stateFor],
  );

  const removeTurnAnchor = useCallback(
    (messageId: string, targetKey: string) => {
      const state = states.current.get(targetKey);
      if (state?.mode !== "turn" || state.turn !== messageId) return;
      Viewport.bottom(state);
      state.reader = null;
      const current = binding.current;
      if (current?.key === targetKey) {
        current.composerResizing = false;
        current.nativeScroll.clear();
        schedule();
      }
    },
    [schedule],
  );

  const toBottom = useCallback(() => {
    if (binding.current) {
      binding.current.composerResizing = false;
      binding.current.nativeScroll.clear();
    }
    const state = stateFor(activeKey.current);
    Viewport.bottom(state);
    state.reader = null;
    apply();
  }, [apply, stateFor]);

  const locateMessage = useCallback(
    (id: string) => {
      const current = binding.current;
      if (!current || current.key !== activeKey.current) return false;
      const node = messageElement(current, id);
      if (!node || !visibleReadingElement(current, node)) return false;
      current.spacer.style.height = "0px";
      current.viewport.scrollTop =
        contentTop(node, current.viewport) -
        conversationReadingInset(current.viewport.clientHeight);
      // Record the final position before the browser delivers its scroll event.
      manual({ anchor: node, clearSpare: true, nativeScroll: false });
      node.focus({ preventScroll: true });
      return true;
    },
    [manual],
  );

  // Inspect refs after every commit because a settings page may unmount the
  // viewport without changing the conversation key. Layout only on a key/DOM
  // change or when a pending turn's anchor first mounts, never on each token.
  useLayoutEffect(() => {
    const previous = binding.current;
    const changedKey = activeKey.current !== key;
    activeKey.current = key;
    const previousGap = config.current.gap;
    config.current = options;
    const viewport = viewportRef.current;
    const content = contentRef.current;
    const spacer = spacerRef.current;
    if (
      !changedKey &&
      previous?.viewport === viewport &&
      previous.content === content &&
      previous.spacer === spacer
    ) {
      const state = stateFor(key);
      const turn = messageElement(previous, state.turn);
      if (
        previousGap !== options.gap ||
        (state.mode === "turn" && turn !== previous.turnElement)
      )
        apply();
      return;
    }
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    previous?.detach();
    binding.current = null;
    if (!viewport || !content || !spacer) {
      updateJump(null);
      return;
    }
    const overflowAnchor = viewport.style.overflowAnchor;
    const scrollBehavior = viewport.style.scrollBehavior;
    viewport.style.overflowAnchor = "none";
    viewport.style.scrollBehavior = "auto";
    const innerScroll = (target: EventTarget | null) => {
      let node = target instanceof Element ? target : null;
      while (node && node !== viewport) {
        const style = getComputedStyle(node);
        if (
          /(auto|scroll)/.test(style.overflowY) &&
          node.scrollHeight > node.clientHeight + 1
        )
          return true;
        node = node.parentElement;
      }
      return false;
    };
    const atBottom = () =>
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 3;
    const wheel = (event: WheelEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        !event.deltaY ||
        innerScroll(event.target)
      )
        return;
      if (event.deltaY < 0) {
        if (viewport.scrollTop > 0) manual();
      } else if (atBottom()) {
        const state = stateFor(key);
        if (state.mode === "manual") {
          current.nativeScroll.clear();
          Viewport.bottom(state);
          state.reader = null;
          schedule();
        }
      } else manual();
    };
    let scrollbarPointer: number | null = null;
    type Pan = {
      id: number;
      x: number;
      y: number;
      top: number;
      moved: boolean;
    };
    let pen: Pan | null = null;
    let touch: Pan | null = null;
    const pointer = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      if (event.pointerType === "pen") {
        if (!innerScroll(event.target))
          pen = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            top: viewport.scrollTop,
            moved: false,
          };
        return;
      }
      // Clicking a message/control does not interrupt anchoring. The actual
      // scrollbar is on the viewport; include overlay scrollbars in this hitbox.
      if (event.target !== viewport) return;
      const rect = viewport.getBoundingClientRect();
      const width = Math.max(16, viewport.offsetWidth - viewport.clientWidth);
      const rtl = getComputedStyle(viewport).direction === "rtl";
      if (
        event.clientX >= rect.right - width ||
        (rtl && event.clientX <= rect.left + width)
      ) {
        manual();
        current.nativeScroll.begin();
        scrollbarPointer = event.pointerId;
      }
    };
    const pointerMove = (event: PointerEvent) => {
      if (scrollbarPointer === event.pointerId) current.nativeScroll.arm();
      if (!pen || pen.id !== event.pointerId || event.defaultPrevented) return;
      if (
        Math.abs(event.clientY - pen.y) > 3 &&
        Math.abs(event.clientY - pen.y) >= Math.abs(event.clientX - pen.x)
      ) {
        pen.moved = true;
        manual();
        current.nativeScroll.begin();
      }
    };
    const pointerEnd = (event: PointerEvent) => {
      if (scrollbarPointer === event.pointerId) {
        scrollbarPointer = null;
        current.nativeScroll.end();
      }
      if (pen?.id === event.pointerId) {
        if (
          pen.moved &&
          (Math.abs(viewport.scrollTop - pen.top) <= 1 ||
            viewport.scrollTop <= 0 ||
            atBottom())
        )
          current.nativeScroll.end();
        pen = null;
      }
    };
    const touchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1 || innerScroll(event.target)) return;
      const point = event.touches[0];
      touch = {
        id: point.identifier,
        x: point.clientX,
        y: point.clientY,
        top: viewport.scrollTop,
        moved: false,
      };
    };
    const touchMove = (event: TouchEvent) => {
      if (!touch || event.defaultPrevented || innerScroll(event.target)) return;
      const point = Array.from(event.touches).find(
        (point) => point.identifier === touch!.id,
      );
      if (
        point &&
        Math.abs(point.clientY - touch.y) > 3 &&
        Math.abs(point.clientY - touch.y) >= Math.abs(point.clientX - touch.x)
      ) {
        touch.moved = true;
        manual();
        current.nativeScroll.begin();
      }
    };
    const touchEnd = () => {
      // Keep inertial scrolling native until scrollend. At a boundary no scroll
      // event/end is guaranteed, so release that gesture immediately.
      if (
        touch?.moved &&
        (Math.abs(viewport.scrollTop - touch.top) <= 1 ||
          viewport.scrollTop <= 0 ||
          atBottom())
      )
        current.nativeScroll.end();
      touch = null;
    };
    const scrollEnd = () => {
      if (scrollbarPointer === null && !pen) current.nativeScroll.clear();
    };
    const cancelGestures = () => {
      scrollbarPointer = null;
      pen = null;
      touch = null;
      current.nativeScroll.clear();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        hasKeyAction(event.target) ||
        innerScroll(event.target)
      )
        return;
      if (event.key === "End") {
        event.preventDefault();
        current.nativeScroll.clear();
        Viewport.bottom(stateFor(key));
        stateFor(key).reader = null;
        schedule();
      } else if (["PageUp", "Home", "ArrowUp"].includes(event.key)) manual();
      else if (
        ["PageDown", "ArrowDown", " "].includes(event.key) &&
        !atBottom()
      )
        manual();
    };
    const disclosure = (event: MouseEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      const summary = event.target.closest("summary"),
        details = summary?.parentElement;
      if (details instanceof HTMLDetailsElement && viewport.contains(details)) {
        manual({ nativeScroll: false });
        // Capture the visible summary before either toggle direction. On open,
        // children are still hidden; on close, an old reader may become hidden.
        // Pending groups also have a summary before any public message exists.
        stateFor(key).reader = readingPoint(current, summary as HTMLElement);
      }
    };
    viewport.addEventListener("wheel", wheel, { passive: true });
    viewport.addEventListener("pointerdown", pointer);
    viewport.ownerDocument.addEventListener("pointermove", pointerMove);
    viewport.ownerDocument.addEventListener("pointerup", pointerEnd);
    viewport.ownerDocument.addEventListener("pointercancel", pointerEnd);
    viewport.addEventListener("touchstart", touchStart, { passive: true });
    viewport.addEventListener("touchmove", touchMove, { passive: true });
    viewport.addEventListener("touchend", touchEnd);
    viewport.addEventListener("touchcancel", touchEnd);
    viewport.addEventListener("scrollend", scrollEnd);
    viewport.ownerDocument.defaultView?.addEventListener(
      "blur",
      cancelGestures,
    );
    viewport.addEventListener("keydown", keyboard);
    viewport.addEventListener("click", disclosure, true);
    const beforeComposerResize = (event: Event) => {
      const detail = (
        event as CustomEvent<{ previousHeight: number; nextHeight: number }>
      ).detail;
      if (
        !(event.target instanceof HTMLTextAreaElement) ||
        !viewport.closest(".collaboration")?.contains(event.target) ||
        !viewport.clientHeight ||
        !detail
      )
        return;
      const delta = detail.previousHeight - detail.nextHeight;
      if (!Number.isFinite(delta) || Math.abs(delta) <= 0.5) return;
      const state = stateFor(key);
      const turn = messageElement(current, state.turn);
      // Sending intentionally anchors a new turn; composer shrink from clearing
      // that draft must not override the newly submitted message's position.
      if (state.mode === "turn" && turn !== current.turnElement) return;
      // Composer geometry is not new output. Capture the reader before either
      // direction of resize; shrinking also needs space before native clamping.
      state.scrollTop = viewport.scrollTop;
      state.reader = readingPoint(current, state.reader?.element);
      current.composerResizing = true;
      if (delta > 0) {
        state.spare += delta;
        spacer.style.height = `${state.spare}px`;
      }
    };
    const afterComposerResize = (event: Event) => {
      if (
        event.target instanceof HTMLTextAreaElement &&
        viewport.closest(".collaboration")?.contains(event.target) &&
        (current.composerResizing || current.geometry !== geometryOf(current))
      )
        schedule();
    };
    viewport.ownerDocument.addEventListener(
      "ui:beforetextarearesize",
      beforeComposerResize,
    );
    viewport.ownerDocument.addEventListener(
      "ui:textarearesized",
      afterComposerResize,
    );
    const observer = new ResizeObserver(() => {
      if (
        binding.current === current &&
        (current.composerResizing || current.geometry !== geometryOf(current))
      )
        schedule();
    });
    observer.observe(viewport);
    observer.observe(content);
    const current: Binding = {
      key,
      viewport,
      content,
      spacer,
      turnElement: null,
      geometry: "",
      composerResizing: false,
      nativeScroll: createNativeReadingIntent(
        requestAnimationFrame,
        cancelAnimationFrame,
      ),
      detach: () => {
        current.nativeScroll.clear();
        const reading = stateFor(key).reader;
        if (reading?.element) {
          const { element: _element, ...saved } = reading;
          stateFor(key).reader = readingAnchorTargets(saved).length
            ? saved
            : null;
        }
        observer.disconnect();
        viewport.removeEventListener("wheel", wheel);
        viewport.removeEventListener("pointerdown", pointer);
        viewport.ownerDocument.removeEventListener("pointermove", pointerMove);
        viewport.ownerDocument.removeEventListener("pointerup", pointerEnd);
        viewport.ownerDocument.removeEventListener("pointercancel", pointerEnd);
        viewport.removeEventListener("touchstart", touchStart);
        viewport.removeEventListener("touchmove", touchMove);
        viewport.removeEventListener("touchend", touchEnd);
        viewport.removeEventListener("touchcancel", touchEnd);
        viewport.removeEventListener("scrollend", scrollEnd);
        viewport.ownerDocument.defaultView?.removeEventListener(
          "blur",
          cancelGestures,
        );
        viewport.removeEventListener("keydown", keyboard);
        viewport.removeEventListener("click", disclosure, true);
        viewport.ownerDocument.removeEventListener(
          "ui:beforetextarearesize",
          beforeComposerResize,
        );
        viewport.ownerDocument.removeEventListener(
          "ui:textarearesized",
          afterComposerResize,
        );
        viewport.style.overflowAnchor = overflowAnchor;
        viewport.style.scrollBehavior = scrollBehavior;
      },
    };
    binding.current = current;
    apply(true);
  });

  useLayoutEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      binding.current?.detach();
      binding.current = null;
    },
    [],
  );

  return {
    viewportRef,
    contentRef,
    spacerRef,
    onScroll,
    sent,
    removeTurnAnchor,
    manual,
    toBottom,
    locateMessage,
    showJump,
  };
}
