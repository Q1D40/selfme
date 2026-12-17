import type { JSHandle } from "playwright-core";

export interface HoverWitness {
  node: Element;
  controller: AbortController;
  point: { x: number; y: number } | null;
  exits: number;
  outside: boolean;
  pressed: boolean;
  intervention: boolean;
  editingFocus: boolean;
  focusUntil: number;
  quietSince: number;
}

export async function releaseWitness(witness: JSHandle<HoverWitness>) {
  await witness.evaluate((w) => w.controller.abort()).catch(() => {});
  await witness.dispose().catch(() => {});
}
// Executed in the target document. Keep dependencies inside this function.
export function watchPageInput(node: Element): HoverWitness {
  const state: HoverWitness = {
    node,
    controller: new AbortController(),
    point: null,
    exits: 0,
    outside: false,
    pressed: false,
    intervention: false,
    editingFocus: false,
    focusUntil: 0,
    quietSince: 0,
  };
  const options = { capture: true, signal: state.controller.signal };
  let down: { x: number; y: number } | undefined;
  if (node !== document.documentElement) {
    node.addEventListener(
      "mousemove",
      (event) => {
        const mouse = event as MouseEvent;
        if (mouse.isTrusted) {
          state.point ??= { x: mouse.clientX, y: mouse.clientY };
          state.outside = false;
        }
      },
      options,
    );
    node.addEventListener(
      "mouseleave",
      (event) => {
        if (event.isTrusted && event.target === node && state.point) {
          state.exits++;
          state.outside = true;
          state.quietSince = performance.now();
        }
      },
      options,
    );
  }
  // Observe intent in this document only. Never retain keys, text or other page content.
  for (const name of [
    "pointerdown",
    "pointerup",
    "pointercancel",
    "pointermove",
    "click",
    "contextmenu",
    "auxclick",
    "dragstart",
    "paste",
    "cut",
    "drop",
    "compositionstart",
    "beforeinput",
    "input",
    "change",
    "submit",
    "keydown",
  ]) {
    window.addEventListener(
      name,
      (event) => {
        if (!event.isTrusted || state.intervention) return;
        const now = performance.now();
        if (name === "pointermove") {
          const pointer = event as PointerEvent;
          // A few pixels of movement during a click are normal. Never move
          // back while a button is down, even below the drag threshold.
          if (
            state.pressed &&
            pointer.buttons &&
            down &&
            Math.hypot(pointer.clientX - down.x, pointer.clientY - down.y) >= 4
          )
            state.intervention = true;
          state.quietSince = now;
          return;
        }
        state.quietSince = now;
        if (name === "pointerup" || name === "pointercancel") {
          state.pressed = false;
          down = undefined;
          return;
        }
        if (
          name === "keydown" &&
          ["Shift", "Control", "Meta", "Alt", "CapsLock"].includes(
            (event as KeyboardEvent).key,
          )
        )
          return;
        if (name === "pointerdown" || name === "click") {
          if (name === "pointerdown") {
            const pointer = event as PointerEvent;
            state.pressed = true;
            down = { x: pointer.clientX, y: pointer.clientY };
          }
          const path = event
            .composedPath()
            .filter((x): x is Element => x instanceof Element);
          if (
            path.some((el) =>
              el.matches(':disabled,[aria-disabled="true"],[inert]'),
            )
          )
            return;
          for (const element of path) {
            const field =
              element instanceof HTMLLabelElement ? element.control : element;
            if (
              field &&
              ((field instanceof HTMLInputElement &&
                ["text", "email", "search", "tel", "url", "password"].includes(
                  field.type,
                )) ||
                field instanceof HTMLTextAreaElement ||
                ((field as HTMLElement).isContentEditable &&
                  !field.closest("a[href],button,[role=button]")))
            ) {
              // Timed hover is read-only. Give a caret click a quiet window
              // for typing. A batch of clicks must still yield to focus.
              state.editingFocus = true;
              state.focusUntil = now + 1200;
              return;
            }
            if (
              element.matches(
                "a[href],button,input,select,textarea,summary,label,video,audio,canvas,[onclick],[tabindex]:not([tabindex='-1']),[role=button],[role=link],[role=checkbox],[role=menuitem],[role=tab],[role=switch],[role=option],[role=radio],[role=slider]",
              ) ||
              (element as HTMLElement).isContentEditable ||
              getComputedStyle(element).cursor === "pointer"
            ) {
              state.intervention = true;
              return;
            }
          }
          // Delegated controls can consume a click without a semantic role.
          queueMicrotask(() => {
            if (event.defaultPrevented) state.intervention = true;
          });
          return;
        }
        state.intervention = true;
      },
      options,
    );
  }
  return state;
}
