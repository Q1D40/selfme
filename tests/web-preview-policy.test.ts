import { test } from "node:test";
import assert from "node:assert/strict";
import {
  previewURL,
  previewBounds,
} from "../apps/desktop/src/web-preview-policy.ts";
import { webPreviewCommandSchema } from "../packages/contracts/src/contracts.ts";
test("embedded and external page boundaries accept only ordinary credential-free web addresses", () => {
  for (const value of [
    "javascript:alert(1)",
    "file:///tmp/a.html",
    "data:text/html,<script>x</script>",
    "https://user:secret@example.com/",
    "selfme:command",
    "",
  ])
    assert.equal(previewURL(value), null);
  assert.equal(
    previewURL("http://127.0.0.1:8765/page"),
    "http://127.0.0.1:8765/page",
  );
  assert.equal(
    previewURL("https://example.com/a?q=1"),
    "https://example.com/a?q=1",
  );
});
test("native page rectangles remain inside the owning window at normal and zoomed scale", () => {
  assert.deepEqual(
    previewBounds({ x: -30, y: 40, width: 1000, height: 800 }, 800, 600),
    { x: 0, y: 40, width: 800, height: 560 },
  );
  assert.deepEqual(
    previewBounds({ x: 100, y: 50, width: 200, height: 100 }, 800, 600, 1.5),
    { x: 150, y: 75, width: 300, height: 150 },
  );
  assert.equal(
    webPreviewCommandSchema.safeParse({
      type: "open",
      id: "a",
      url: "https://example.com",
      bounds: { x: 0, y: 0, width: Infinity, height: 100 },
      visible: true,
    }).success,
    false,
  );
  assert.equal(
    webPreviewCommandSchema.safeParse({
      type: "layout",
      id: "a",
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      visible: false,
      preload: "file:///bad",
    }).success,
    false,
  );
});
