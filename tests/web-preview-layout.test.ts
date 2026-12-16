import { test } from "node:test";
import assert from "node:assert/strict";
import {
  previewBounds,
  rectanglesOverlap,
  previewCovered,
} from "../apps/studio/src/web-preview-layout.ts";

test("native preview bounds follow the rendered viewport and never create negative guest dimensions", () => {
  assert.deepEqual(
    previewBounds({ x: 231.4, y: 102.6, width: 470.4, height: 520.8 }),
    { x: 231, y: 103, width: 470, height: 521 },
  );
  assert.deepEqual(previewBounds({ x: 0, y: 0, width: -0.1, height: 0 }), {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });
});
test("a modal backdrop covers the native page even when the dialog itself is outside its rectangle", () => {
  const beforeDocument = globalThis.document,
    beforeStyle = globalThis.getComputedStyle;
  let modal = true,
    visible = true;
  const overlay = {
    getClientRects: () => (visible ? [{}] : []),
    matches: () => modal,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 50 }),
  };
  const stage = {
    contains: () => false,
    getBoundingClientRect: () => ({
      left: 500,
      top: 100,
      right: 1000,
      bottom: 800,
    }),
  } as unknown as HTMLElement;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { querySelectorAll: () => [overlay] },
  });
  Object.defineProperty(globalThis, "getComputedStyle", {
    configurable: true,
    value: () => ({ visibility: "visible", display: "block", opacity: "1" }),
  });
  try {
    assert.equal(previewCovered(stage), true);
    modal = false;
    assert.equal(previewCovered(stage), false);
    modal = true;
    visible = false;
    assert.equal(previewCovered(stage), false);
  } finally {
    if (beforeDocument)
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: beforeDocument,
      });
    else Reflect.deleteProperty(globalThis, "document");
    if (beforeStyle)
      Object.defineProperty(globalThis, "getComputedStyle", {
        configurable: true,
        value: beforeStyle,
      });
    else Reflect.deleteProperty(globalThis, "getComputedStyle");
  }
});
test("an adjacent menu does not blank the native page, while a real overlapping overlay yields to the renderer", () => {
  const page = { left: 500, top: 100, right: 1000, bottom: 800 };
  assert.equal(
    rectanglesOverlap(page, { left: 300, top: 100, right: 500, bottom: 400 }),
    false,
  );
  assert.equal(
    rectanglesOverlap(page, { left: 650, top: 700, right: 900, bottom: 810 }),
    true,
  );
  assert.equal(
    rectanglesOverlap(page, { left: 0, top: 810, right: 1000, bottom: 900 }),
    false,
  );
});

test("nonmodal memory dialogs cover only an overlapping native preview", () => {
  const beforeDocument = globalThis.document,
    beforeStyle = globalThis.getComputedStyle;
  let right = 429;
  const overlay = {
    getClientRects: () => [{}],
    matches: () => false,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 65, top: 400, right, bottom: 780 }),
  };
  const stage = {
    contains: () => false,
    getBoundingClientRect: () => ({
      left: 324,
      top: 100,
      right: 1000,
      bottom: 800,
    }),
  } as unknown as HTMLElement;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      querySelectorAll: (selector: string) => {
        assert.ok(selector.includes('[role="dialog"]'));
        return [overlay];
      },
    },
  });
  Object.defineProperty(globalThis, "getComputedStyle", {
    configurable: true,
    value: () => ({ visibility: "visible", display: "block", opacity: "1" }),
  });
  try {
    assert.equal(previewCovered(stage), true);
    right = 324;
    assert.equal(previewCovered(stage), false);
  } finally {
    if (beforeDocument)
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: beforeDocument,
      });
    else Reflect.deleteProperty(globalThis, "document");
    if (beforeStyle)
      Object.defineProperty(globalThis, "getComputedStyle", {
        configurable: true,
        value: beforeStyle,
      });
    else Reflect.deleteProperty(globalThis, "getComputedStyle");
  }
});
