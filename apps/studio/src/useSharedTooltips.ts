import { useLocale } from "./localization.tsx";
import { useEffect } from "react";
import "./design-ui-runtime.js";
import type { FocusReturnRecord } from "./focus-modality.ts";
import { watchWindowHover } from "./window-hover.ts";

type TooltipState = {
  target: HTMLElement | null;
  pending: HTMLElement | null;
  element: HTMLElement | null;
};
type Controller = {
  hide(): void;
  schedule(target: HTMLElement, delay: number): void;
  dispose(): void;
};
declare global {
  interface Window {
    SelfMeUIRuntime: {
      toasts: {
        create(adapter: {
          icon(name: string): SVGSVGElement;
          captureFocus(): FocusReturnRecord;
          restoreFocus(record: FocusReturnRecord): unknown;
        }): {
          show(
            message: string,
            tone: string,
            options: {
              actionLabel?: string;
              onAction?: () => unknown;
              onDismiss?: () => void;
              duration?: number;
            },
          ): { dismiss(): void; visible(): boolean };
          sync(): void;
          dispose(): void;
        };
      };
      popupPosition(
        anchor: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
        bounds: Pick<DOMRect, "width" | "height">,
        viewport: { width: number; height: number },
        alignEnd: boolean,
      ): { left: number; top: number };
      resizeTextarea(input: HTMLTextAreaElement): void;
      tooltips: {
        create(options: {
          blocked(target: HTMLElement): boolean;
          change(state: TooltipState): void;
        }): Controller;
      };
    };
  }
}

/** Both surfaces use the same renderer/placement code and canonical tooltip CSS. */
export function useSharedTooltips() {
  const locale = useLocale();
  useEffect(() => {
    let state: TooltipState = { target: null, pending: null, element: null },
      suppressed: HTMLElement | null = null;
    const controller = window.SelfMeUIRuntime.tooltips.create({
      blocked: (target) =>
        !(
          target.hasAttribute("data-popup-hint") && target.closest(".ui-popup")
        ) &&
        !!Array.from(document.querySelectorAll<HTMLElement>(".ui-popup")).find(
          (e) => !e.hidden && e.getClientRects().length,
        ),
      change: (next) => {
        state = next;
      },
    });
    const target = (event: Event) =>
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-tooltip]")
        : null;
    const schedule = (node: HTMLElement | null, delay: number) => {
      if (node && node !== suppressed) controller.schedule(node, delay);
    };
    const over = (event: PointerEvent) => {
      const node = target(event);
      if (
        node &&
        !(
          event.relatedTarget instanceof Node &&
          node.contains(event.relatedTarget)
        )
      )
        schedule(node, 450);
    };
    const out = (event: PointerEvent) => {
      const node = target(event);
      if (
        node &&
        !(
          event.relatedTarget instanceof Node &&
          node.contains(event.relatedTarget)
        )
      ) {
        suppressed = null;
        controller.hide();
      }
    };
    const focus = (event: FocusEvent) => {
      const node = target(event);
      if (node?.dataset.focusReturn === "pointer") controller.hide();
      else schedule(node, 250);
    };
    const blur = () => {
      suppressed = null;
      controller.hide();
    };
    const down = () => {
      suppressed = state.target;
      controller.hide();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") down();
    };
    const close = (event: Event) => {
      if (
        event.target instanceof HTMLDialogElement &&
        (event.target.contains(state.target) ||
          event.target.contains(state.pending) ||
          event.target.contains(state.element))
      )
        controller.hide();
    };
    const unwatch = watchWindowHover(over, blur);
    document.addEventListener("pointerout", out);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", blur);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    document.addEventListener("close", close, true);
    document.addEventListener("scroll", blur, true);
    window.addEventListener("resize", blur);
    return () => {
      unwatch();
      document.removeEventListener("pointerout", out);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", blur);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("close", close, true);
      document.removeEventListener("scroll", blur, true);
      window.removeEventListener("resize", blur);
      controller.dispose();
    };
  }, [locale]);
}
