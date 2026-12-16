import assert from "node:assert/strict";
import test from "node:test";
import { createFocusModality } from "../apps/studio/src/focus-modality.ts";

class Control extends EventTarget {
  tagName: string;
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  id: string;
  disabled = false;
  isConnected = true;
  isContentEditable = false;
  visible = true;
  constructor(
    readonly ownerDocument: FocusDocument,
    id: string,
    tag = "button",
  ) {
    super();
    this.id = id;
    this.tagName = tag.toUpperCase();
    ownerDocument.nodes.set(id, this);
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  getClientRects() {
    return this.visible ? [{}] : [];
  }
  focus() {
    const previous = this.ownerDocument.activeElement;
    if (previous === this) return;
    if (previous) this.ownerDocument.send("focusout", previous);
    this.ownerDocument.activeElement = this;
    this.ownerDocument.send("focusin", this);
  }
}
class FocusDocument extends EventTarget {
  nodes = new Map<string, Control>();
  activeElement: Control | null = null;
  getElementById(id: string) {
    return this.nodes.get(id) ?? null;
  }
  send(kind: string, target: Control, values: Record<string, unknown> = {}) {
    const event = new Event(kind, { cancelable: true });
    for (const [name, value] of Object.entries({ target, ...values }))
      Object.defineProperty(event, name, { value });
    this.dispatchEvent(event);
  }
}
function setup() {
  const doc = new FocusDocument();
  const trigger = new Control(doc, "trigger"),
    menu = new Control(doc, "menu"),
    search = new Control(doc, "search", "input");
  search.attributes.type = "search";
  const controller = createFocusModality(doc as unknown as Document);
  const node = (value: Control) => value as unknown as HTMLElement;
  return { doc, trigger, menu, search, controller, node };
}
test("pointer opening followed by Escape returns focus without a navigation ring", () => {
  const { doc, trigger, menu, controller, node } = setup();
  doc.send("pointerdown", trigger);
  trigger.focus();
  const record = controller.capture(node(trigger));
  menu.focus();
  doc.send("keydown", menu, { key: "Escape" });
  assert.equal(controller.restore(record), true);
  assert.equal(doc.activeElement, trigger);
  assert.equal(trigger.dataset.focusReturn, "pointer");
  doc.send("keydown", trigger, { key: "Tab" });
  assert.equal(trigger.dataset.focusReturn, undefined);
  menu.focus();
  assert.equal(menu.dataset.focusReturn, undefined);
  controller.dispose();
});
test("actual menu navigation supersedes the pointer opening origin", () => {
  const { doc, trigger, menu, controller, node } = setup();
  doc.send("pointerdown", trigger);
  trigger.focus();
  const record = controller.capture(node(trigger));
  menu.focus();
  doc.send("keydown", menu, { key: "ArrowDown" });
  doc.send("keydown", menu, { key: "Escape" });
  controller.restore(record);
  assert.equal(trigger.dataset.focusReturn, undefined);
  controller.dispose();
});
test("typing in a search field preserves pointer return; search-arrow navigation changes it", () => {
  const { doc, trigger, search, controller, node } = setup();
  doc.send("pointerdown", trigger);
  trigger.focus();
  const record = controller.capture(node(trigger));
  search.focus();
  assert.equal(search.dataset.focusReturn, undefined);
  doc.send("keydown", search, { key: "你" });
  doc.send("keydown", search, { key: "Escape" });
  controller.restore(record);
  assert.equal(trigger.dataset.focusReturn, "pointer");
  search.focus();
  doc.send("keydown", search, { key: "ArrowDown" });
  controller.restore(record);
  assert.equal(trigger.dataset.focusReturn, undefined);
  controller.dispose();
});
test("a keyboard shortcut captured at open remains keyboard-origin even without Tab", () => {
  const { doc, trigger, search, controller, node } = setup();
  doc.send("keydown", trigger, { key: "k", metaKey: true });
  const record = controller.capture(node(trigger));
  search.focus();
  controller.restore(record);
  assert.equal(record.origin, "keyboard");
  assert.equal(trigger.dataset.focusReturn, undefined);
  controller.dispose();
});
test("composition and Escape do not masquerade as keyboard navigation", () => {
  const { doc, trigger, menu, controller, node } = setup();
  doc.send("pointerdown", trigger);
  trigger.focus();
  const record = controller.capture(node(trigger));
  menu.focus();
  doc.send("keydown", menu, { key: "Tab", isComposing: true });
  doc.send("keydown", menu, { key: "Escape" });
  controller.restore(record);
  assert.equal(trigger.dataset.focusReturn, "pointer");
  controller.dispose();
});
test("restore respects changed focus, disabled controls, hidden surfaces and rerendered IDs", () => {
  const { doc, trigger, menu, search, controller, node } = setup();
  trigger.focus();
  const record = controller.capture(node(trigger));
  search.focus();
  assert.equal(controller.restore(record, { ifCurrent: node(menu) }), false);
  trigger.disabled = true;
  assert.equal(controller.restore(record), false);
  trigger.disabled = false;
  trigger.visible = false;
  assert.equal(controller.restore(record), false);
  trigger.isConnected = false;
  const replacement = new Control(doc, "trigger");
  assert.equal(controller.restore(record), true);
  assert.equal(doc.activeElement, replacement);
  controller.dispose();
  assert.equal(replacement.dataset.focusReturn, undefined);
});
test("automatic focus tracking also covers existing direct-focus menu implementations", () => {
  const { doc, trigger, menu, search, controller } = setup();
  doc.send("pointerdown", trigger);
  trigger.focus();
  menu.focus();
  doc.send("keydown", menu, { key: "Escape" });
  trigger.focus();
  assert.equal(trigger.dataset.focusReturn, "pointer");
  doc.send("keydown", trigger, { key: "Tab" });
  search.focus();
  doc.send("keydown", search, { key: "a" });
  menu.focus();
  assert.equal(menu.dataset.focusReturn, undefined);
  controller.dispose();
});
