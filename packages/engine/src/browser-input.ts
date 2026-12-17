import type { JSHandle } from "playwright-core";

export interface HoverWitness {
  node: Element;
  controller: AbortController;
  point: { x: number; y: number } | null;
  exits: number;
  outside: boolean;
  pressed: boolean;
  intervention: boolean;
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
    quietSince: 0,
  };
  const options = { capture: true, signal: state.controller.signal };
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
    "dragstart",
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
        state.quietSince = performance.now();
        if (name === "pointermove") {
          if (state.pressed && (event as PointerEvent).buttons)
            state.intervention = true;
          return;
        }
        if (name === "pointerup" || name === "pointercancel") {
          state.pressed = false;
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
          state.pressed = name === "pointerdown";
          for (const element of event.composedPath()) {
            if (!(element instanceof Element)) continue;
            if (element.matches(':disabled,[aria-disabled="true"],[inert]'))
              return;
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
