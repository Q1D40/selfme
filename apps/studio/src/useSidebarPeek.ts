import { useT } from "./localization.tsx";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import {
  captureAppFocus,
  restoreAppFocus,
  type FocusReturnRecord,
} from "./focus-modality.ts";
import "./sidebar-peek.css";
import { watchWindowHover } from "./window-hover.ts";

export type CapabilitySection =
  "skills" | "mcp" | "plugins" | "connectors" | "enhancements";
export type SidebarView =
  "projects" | "settings" | "experts" | "workbenches" | CapabilitySection;
export interface SidebarPeekOptions {
  open: boolean;
  overlayOnly?: boolean;
  view: SidebarView;
  onOpenChange: (open: boolean) => void;
  onViewChange: (view: SidebarView) => void;
  /** Allows isolated verification without observing another application window. */
  rootSelector?: string;
}
export const SIDEBAR_PEEK_OPEN_DELAY = 170;
export const SIDEBAR_PEEK_CLOSE_DELAY = 320;
const popupSelector = '[data-sidebar-popup="true"]';
const triggerSelector = ".activity-rail [data-sidebar-view], .sidebar-toggle";
const hintId = "sidebar-keyboard-hint";

/** Temporary navigation never writes the persistent module or sidebar state. */
export function useSidebarPeek(options: SidebarPeekOptions) {
  const tr = useT();
  const [peekView, setPeekView] = useState<SidebarView | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const peekRef = useRef<SidebarView | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const returnFocus = useRef<FocusReturnRecord | null>(null);
  const pendingTrigger = useRef<HTMLButtonElement | null>(null);
  const suppressedTrigger = useRef<HTMLButtonElement | null>(null);
  const keyboardInside = useRef(false);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusFrame = useRef<number | null>(null);
  const activation = useRef<SidebarView | null>(null);
  const previousView = useRef(options.view);

  const root = useCallback(
    () =>
      document.querySelector<HTMLElement>(
        optionsRef.current.rootSelector ?? ".desktop",
      ),
    [],
  );
  const sidebar = useCallback(
    () => root()?.querySelector<HTMLElement>("#secondary-sidebar") ?? null,
    [root],
  );
  const popups = useCallback(
    () =>
      Array.from(document.querySelectorAll<HTMLElement>(popupSelector)).filter(
        (popup) => popup.getClientRects().length > 0,
      ),
    [],
  );
  const inSidebar = useCallback(
    (target: EventTarget | null) =>
      target instanceof Node &&
      (!!sidebar()?.contains(target) ||
        popups().some((popup) => popup.contains(target))),
    [sidebar, popups],
  );
  const triggerFor = useCallback(
    (target: EventTarget | null) => {
      if (!(target instanceof Element)) return null;
      const trigger = target.closest<HTMLButtonElement>(triggerSelector);
      return trigger && root()?.contains(trigger) ? trigger : null;
    },
    [root],
  );
  const triggerView = useCallback(
    (trigger: HTMLButtonElement): SidebarView | null => {
      if (trigger.classList.contains("sidebar-toggle"))
        return optionsRef.current.view;
      const view = trigger.dataset.sidebarView;
      return view === "projects" ||
        view === "settings" ||
        view === "experts" ||
        view === "workbenches" ||
        view === "skills" ||
        view === "mcp" ||
        view === "plugins" ||
        view === "connectors" ||
        view === "enhancements"
        ? view
        : null;
    },
    [],
  );
  const hasModal = useCallback(
    () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          'dialog[open], [role="dialog"][aria-modal="true"]',
        ),
      ).some((dialog) => dialog.getClientRects().length > 0),
    [],
  );
  const clearClose = useCallback(() => {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);
  const cancelOpen = useCallback(() => {
    if (openTimer.current !== null) clearTimeout(openTimer.current);
    openTimer.current = null;
    pendingTrigger.current = null;
  }, []);
  const editing = useCallback(
    () =>
      inSidebar(document.activeElement) &&
      document.activeElement instanceof HTMLElement &&
      (document.activeElement.matches("input,textarea") ||
        document.activeElement.isContentEditable),
    [inSidebar],
  );
  const pointerInside = useCallback(
    () =>
      !!sidebar()?.matches(":hover") ||
      !!triggerRef.current?.matches(":hover") ||
      popups().some((popup) => popup.matches(":hover")),
    [sidebar, popups],
  );
  const closePopups = useCallback(
    () => document.dispatchEvent(new CustomEvent("selfme:sidebar-close")),
    [],
  );

  const close = useCallback(
    (restoreFocus = false) => {
      cancelOpen();
      clearClose();
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
      focusFrame.current = null;
      if (!peekRef.current) return;
      const trigger = triggerRef.current;
      const focused = inSidebar(document.activeElement);
      peekRef.current = null;
      triggerRef.current = null;
      closePopups();
      setPeekView(null);
      if (restoreFocus && focused)
        restoreAppFocus(returnFocus.current, {
          target: trigger?.isConnected
            ? trigger
            : root()?.querySelector<HTMLButtonElement>(".sidebar-toggle"),
        });
      returnFocus.current = null;
    },
    [cancelOpen, clearClose, closePopups, inSidebar, root],
  );

  const scheduleClose = useCallback(() => {
    clearClose();
    if (!peekRef.current) return;
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      if (
        pointerInside() ||
        popups().length ||
        editing() ||
        (keyboardInside.current && inSidebar(document.activeElement))
      )
        return;
      close(true);
    }, SIDEBAR_PEEK_CLOSE_DELAY);
  }, [clearClose, pointerInside, popups, editing, inSidebar, close]);

  const openPeek = useCallback(
    (trigger: HTMLButtonElement, focusContent: boolean) => {
      if (optionsRef.current.open || hasModal()) return;
      const next = triggerView(trigger);
      if (!next) return;
      cancelOpen();
      clearClose();
      if (peekRef.current && peekRef.current !== next && popups().length)
        closePopups();
      peekRef.current = next;
      triggerRef.current = trigger;
      returnFocus.current = captureAppFocus(trigger);
      setPeekView(next);
      if (focusContent) {
        keyboardInside.current = true;
        if (focusFrame.current !== null)
          cancelAnimationFrame(focusFrame.current);
        focusFrame.current = requestAnimationFrame(() => {
          focusFrame.current = null;
          const panel = sidebar();
          const target =
            panel?.querySelector<HTMLElement>(
              '[aria-current="page"], [aria-pressed="true"]',
            ) ??
            panel?.querySelector<HTMLElement>(
              "button:not(:disabled), input:not(:disabled), a[href]",
            ) ??
            panel?.querySelector<HTMLElement>(".sidebar-heading h1");
          target?.focus({ preventScroll: true });
        });
      }
    },
    [
      hasModal,
      triggerView,
      cancelOpen,
      clearClose,
      popups,
      closePopups,
      sidebar,
    ],
  );

  const scheduleOpen = useCallback(
    (trigger: HTMLButtonElement) => {
      if (
        optionsRef.current.open ||
        (optionsRef.current.overlayOnly &&
          trigger.classList.contains("sidebar-toggle")) ||
        trigger === suppressedTrigger.current ||
        hasModal()
      )
        return;
      const next = triggerView(trigger);
      if (
        !next ||
        (peekRef.current &&
          peekRef.current !== next &&
          (editing() || popups().length))
      )
        return;
      clearClose();
      if (peekRef.current === next) {
        triggerRef.current = trigger;
        return;
      }
      if (pendingTrigger.current === trigger) return;
      cancelOpen();
      pendingTrigger.current = trigger;
      openTimer.current = setTimeout(
        () => openPeek(trigger, false),
        SIDEBAR_PEEK_OPEN_DELAY,
      );
    },
    [hasModal, triggerView, editing, popups, clearClose, cancelOpen, openPeek],
  );

  const toggle = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (optionsRef.current.overlayOnly) {
        if (peekRef.current) {
          suppressedTrigger.current = event.currentTarget;
          close(true);
        } else {
          openPeek(event.currentTarget, event.detail === 0);
        }
        return;
      }
      const open = !optionsRef.current.open;
      if (!open && inSidebar(document.activeElement))
        restoreAppFocus(
          root()?.querySelector<HTMLButtonElement>(".sidebar-toggle") ?? null,
        );
      close(false);
      if (!open) closePopups();
      const trigger =
        root()?.querySelector<HTMLButtonElement>(".sidebar-toggle") ?? null;
      suppressedTrigger.current =
        !open && trigger?.matches(":hover") ? trigger : null;
      optionsRef.current.onOpenChange(open);
    },
    [inSidebar, root, close, closePopups, openPeek],
  );

  /** A rail click changes the main module; it never pins the temporary sidebar open. */
  const activateView = useCallback(
    (view: SidebarView, event: MouseEvent<HTMLButtonElement>) => {
      activation.current = view;
      optionsRef.current.onViewChange(view);
      if (!optionsRef.current.open) {
        suppressedTrigger.current = null;
        openPeek(event.currentTarget, event.detail === 0);
      }
    },
    [openPeek],
  );

  useLayoutEffect(() => {
    if (options.open) close(false);
  }, [options.open, close]);
  useLayoutEffect(() => {
    if (previousView.current === options.view) return;
    previousView.current = options.view;
    if (activation.current === options.view) {
      activation.current = null;
      return;
    }
    activation.current = null;
    if (!peekRef.current) return;
    if (inSidebar(document.activeElement)) {
      peekRef.current = options.view;
      setPeekView(options.view);
    } else close(false);
  }, [options.view, close, inSidebar]);

  useEffect(() => {
    const hint = document.createElement("span");
    hint.id = hintId;
    hint.className = "sidebar-peek-keyboard-hint";
    hint.textContent = tr(
      "侧栏收起时，按右方向键可临时展开二级导航，Esc 收起。",
    );
    document.body.append(hint);
    function pointerOver(event: PointerEvent) {
      if (event.pointerType === "touch" || optionsRef.current.open) return;
      const trigger = triggerFor(event.target);
      if (trigger) {
        scheduleOpen(trigger);
        return;
      }
      if (inSidebar(event.target)) {
        clearClose();
        return;
      }
      cancelOpen();
      scheduleClose();
    }
    function pointerOut(event: PointerEvent) {
      if (event.pointerType === "touch") return;
      const trigger = triggerFor(event.target);
      if (
        trigger &&
        !(
          event.relatedTarget instanceof Node &&
          trigger.contains(event.relatedTarget)
        )
      ) {
        if (suppressedTrigger.current === trigger)
          suppressedTrigger.current = null;
        if (pendingTrigger.current === trigger) cancelOpen();
      }
      if (
        optionsRef.current.open ||
        inSidebar(event.relatedTarget) ||
        triggerFor(event.relatedTarget)
      )
        return;
      scheduleClose();
    }
    function pointerDown(event: PointerEvent) {
      keyboardInside.current = false;
      if (
        peekRef.current &&
        !inSidebar(event.target) &&
        !triggerFor(event.target)
      )
        close(false);
    }
    function focusIn(event: FocusEvent) {
      if (!peekRef.current) return;
      if (inSidebar(event.target)) {
        clearClose();
        return;
      }
      if (keyboardInside.current && !triggerFor(event.target)) close(false);
      else scheduleClose();
    }
    function keys(event: KeyboardEvent) {
      if (event.defaultPrevented || hasModal()) return;
      const trigger = triggerFor(event.target);
      if (!optionsRef.current.open && trigger && event.key === "ArrowRight") {
        event.preventDefault();
        suppressedTrigger.current = null;
        openPeek(trigger, true);
        return;
      }
      if (peekRef.current && event.key === "Escape") {
        event.preventDefault();
        suppressedTrigger.current = triggerRef.current?.matches(":hover")
          ? triggerRef.current
          : null;
        close(true);
        return;
      }
      if (peekRef.current && inSidebar(event.target))
        keyboardInside.current = true;
    }
    function blurred() {
      close(false);
    }
    function resized() {
      close(false);
    }
    const observer = new MutationObserver(() => {
      if (!peekRef.current) return;
      if (popups().length) clearClose();
      else scheduleClose();
    });
    // React portals are body children; streaming reply mutations do not retrigger this observer.
    observer.observe(document.body, { childList: true });
    const unwatch = watchWindowHover(pointerOver, blurred);
    document.addEventListener("pointerout", pointerOut);
    document.addEventListener("pointerdown", pointerDown);
    document.addEventListener("focusin", focusIn);
    // Surface/menu Escape handling runs at document first and may consume the key.
    window.addEventListener("keydown", keys);
    window.addEventListener("resize", resized);
    return () => {
      cancelOpen();
      clearClose();
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
      observer.disconnect();
      hint.remove();
      unwatch();
      document.removeEventListener("pointerout", pointerOut);
      document.removeEventListener("pointerdown", pointerDown);
      document.removeEventListener("focusin", focusIn);
      window.removeEventListener("keydown", keys);
      window.removeEventListener("resize", resized);
    };
  }, [
    cancelOpen,
    clearClose,
    close,
    hasModal,
    inSidebar,
    openPeek,
    popups,
    scheduleClose,
    scheduleOpen,
    triggerFor,
    tr,
  ]);

  const railProps = useCallback(
    (view: SidebarView) => ({
      "data-sidebar-view": view,
      "aria-controls": options.open ? undefined : "secondary-sidebar",
      "aria-expanded": options.open ? undefined : peekView === view,
      "aria-describedby": options.open ? undefined : hintId,
    }),
    [options.open, peekView],
  );
  return {
    peekView,
    sidebarView: peekView ?? options.view,
    visible: options.open || peekView !== null,
    railProps,
    activateView,
    toggle,
    close,
  };
}
