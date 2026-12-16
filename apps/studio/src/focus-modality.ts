/** Pointer-opened surfaces retain focus without acquiring a keyboard-only ring. */
export type FocusOrigin = "pointer" | "keyboard";
export interface FocusReturnRecord {
  readonly target: HTMLElement | null;
  readonly id: string;
  readonly origin: FocusOrigin;
  readonly navigationSequence: number;
}
export interface FocusRestoreOptions {
  target?: HTMLElement | null;
  origin?: FocusOrigin;
  preventScroll?: boolean;
  /** An asynchronous completion must not take focus from another control. */
  ifCurrent?: Element | null;
}
export interface FocusModality {
  capture(target?: HTMLElement | null): FocusReturnRecord;
  restore(
    value: FocusReturnRecord | HTMLElement | null,
    options?: FocusRestoreOptions,
  ): boolean;
  dispose(): void;
}
function isTextTarget(target: EventTarget | null): boolean {
  if (!target || !("tagName" in target)) return false;
  const element = target as HTMLElement;
  const tag = String(element.tagName).toUpperCase();
  const editable = element.getAttribute("contenteditable");
  return (
    ["INPUT", "TEXTAREA", "SELECT"].includes(tag) ||
    element.isContentEditable ||
    (editable !== null && editable !== "false")
  );
}
function asElement(target: EventTarget | null): HTMLElement | null {
  return target && "tagName" in target && "focus" in target
    ? (target as HTMLElement)
    : null;
}
function isRecord(
  value: FocusReturnRecord | HTMLElement | null,
): value is FocusReturnRecord {
  return !!value && "target" in value && "origin" in value;
}

/** Exported separately from React so the actual event-order rules can be tested. */
export function createFocusModality(doc: Document): FocusModality {
  let inputOrigin: FocusOrigin = "pointer",
    navigationOrigin: FocusOrigin = "pointer",
    navigationSequence = 0;
  let explicitFocusOrigin: FocusOrigin | null = null;
  const suppressed = new Set<HTMLElement>();
  function clear(target: HTMLElement) {
    delete target.dataset.focusReturn;
    suppressed.delete(target);
  }
  function clearAll() {
    for (const target of suppressed) clear(target);
  }
  function mark(target: HTMLElement, origin: FocusOrigin) {
    clear(target);
    if (origin === "pointer" && !isTextTarget(target)) {
      target.dataset.focusReturn = "pointer";
      suppressed.add(target);
    }
  }
  function pointer() {
    inputOrigin = navigationOrigin = "pointer";
    navigationSequence++;
    clearAll();
  }
  function keyboard(event: KeyboardEvent) {
    if (
      event.isComposing ||
      event.keyCode === 229 ||
      typeof event.key !== "string" ||
      ["Shift", "Control", "Alt", "Meta"].includes(event.key)
    )
      return;
    inputOrigin = "keyboard";
    const target = asElement(event.target);
    const searchArrow =
      target?.tagName.toUpperCase() === "INPUT" &&
      target.getAttribute("type") === "search" &&
      ["ArrowUp", "ArrowDown"].includes(event.key);
    // Escape closes a surface. Typing into an editor does not change navigation intent.
    if (
      event.key === "Tab" ||
      searchArrow ||
      (!isTextTarget(event.target) &&
        ([
          "ArrowUp",
          "ArrowDown",
          "ArrowLeft",
          "ArrowRight",
          "Home",
          "End",
          "PageUp",
          "PageDown",
          "Enter",
          " ",
        ].includes(event.key) ||
          (event.key.length === 1 &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey)))
    ) {
      navigationOrigin = "keyboard";
      navigationSequence++;
      clearAll();
    }
  }
  function focus(event: FocusEvent) {
    const target = asElement(event.target);
    if (target) mark(target, explicitFocusOrigin ?? navigationOrigin);
  }
  function blur(event: FocusEvent) {
    const target = asElement(event.target);
    if (target) clear(target);
  }
  doc.addEventListener("pointerdown", pointer, true);
  doc.addEventListener("keydown", keyboard, true);
  doc.addEventListener("focusin", focus, true);
  doc.addEventListener("focusout", blur, true);
  return {
    capture(target = asElement(doc.activeElement)) {
      return Object.freeze({
        target,
        id: target?.id ?? "",
        origin:
          target?.dataset.focusReturn === "pointer" ? "pointer" : inputOrigin,
        navigationSequence,
      });
    },
    restore(value, options = {}) {
      if (
        options.ifCurrent !== undefined &&
        doc.activeElement !== options.ifCurrent
      )
        return false;
      const record = isRecord(value) ? value : null;
      let target =
        options.target ?? record?.target ?? (isRecord(value) ? null : value);
      const id = record?.id ?? target?.id;
      if ((!target || !target.isConnected) && id)
        target = doc.getElementById(id);
      if (
        !target ||
        !target.isConnected ||
        ("disabled" in target && target.disabled) ||
        !target.getClientRects().length
      )
        return false;
      let origin = options.origin ?? record?.origin ?? inputOrigin;
      if (
        !options.origin &&
        record &&
        navigationSequence > record.navigationSequence
      )
        origin = navigationOrigin;
      mark(target, origin);
      explicitFocusOrigin = origin;
      try {
        target.focus({ preventScroll: options.preventScroll !== false });
      } finally {
        explicitFocusOrigin = null;
      }
      return true;
    },
    dispose() {
      doc.removeEventListener("pointerdown", pointer, true);
      doc.removeEventListener("keydown", keyboard, true);
      doc.removeEventListener("focusin", focus, true);
      doc.removeEventListener("focusout", blur, true);
      clearAll();
    },
  };
}

const controllers = new WeakMap<
  Document,
  { controller: FocusModality; users: number }
>();
function documentController(doc: Document) {
  let value = controllers.get(doc);
  if (!value) {
    value = { controller: createFocusModality(doc), users: 0 };
    controllers.set(doc, value);
  }
  return value;
}
/** Mount once in the app root; repeated mounts and React Strict Mode are safe. */
export function installAppFocusModality(doc: Document = document): () => void {
  const value = documentController(doc);
  value.users++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--value.users === 0) {
      value.controller.dispose();
      controllers.delete(doc);
    }
  };
}
export function captureAppFocus(
  target?: HTMLElement | null,
): FocusReturnRecord {
  const doc = target?.ownerDocument ?? document;
  return documentController(doc).controller.capture(target);
}
export function restoreAppFocus(
  value: FocusReturnRecord | HTMLElement | null,
  options?: FocusRestoreOptions,
): boolean {
  const target = options?.target ?? (isRecord(value) ? value.target : value);
  return documentController(
    target?.ownerDocument ?? document,
  ).controller.restore(value, options);
}
