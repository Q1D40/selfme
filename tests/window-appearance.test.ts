import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  nativeWindowOptions,
  parseWindowTheme,
  windowAppearance,
} from "../apps/desktop/src/window-appearance.ts";

test("native platform options keep Mac traffic lights and enable only Windows caption overlay", () => {
  assert.deepEqual(nativeWindowOptions("darwin", false), {
    backgroundColor: "#f6f7f8",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 17, y: 16 },
  });
  assert.deepEqual(nativeWindowOptions("win32", true), {
    backgroundColor: "#28282a",
    titleBarStyle: "hidden",
    titleBarOverlay: {
      height: 44,
      color: "#28282a",
      symbolColor: "#efefef",
    },
    autoHideMenuBar: true,
  });
  for (const platform of ["linux", "freebsd"])
    assert.deepEqual(nativeWindowOptions(platform, true), {
      backgroundColor: "#28282a",
      titleBarStyle: "default",
    });
});

test("theme IPC accepts only the three exact modes before changing native appearance", () => {
  for (const value of ["system", "dark", "light"])
    assert.equal(parseWindowTheme(value), value);
  for (const value of [
    undefined,
    null,
    true,
    1,
    "",
    "Dark",
    " dark",
    "light ",
    ["dark"],
    { theme: "dark" },
    { color: "#ff0000" },
  ])
    assert.throws(() => parseWindowTheme(value), /界面主题/);
});

test("resolved native colors match the canonical shell and text tokens in both themes", () => {
  const css = readFileSync(
    new URL("../apps/studio/src/design-tokens.css", import.meta.url),
    "utf8",
  );
  for (const dark of [false, true]) {
    const selector = dark ? ':root[data-theme="dark"]' : ":root";
    const start = css.indexOf(selector + " {");
    assert.ok(start >= 0);
    const block = css.slice(start, css.indexOf("}", start));
    const token = (name: string) => {
      const color = block.match(
        new RegExp(`--color-${name}:\\s*(#[a-f0-9]{6});`),
      );
      assert.ok(color, `canonical ${name} token must be a CSS hex color`);
      return color[1];
    };
    const colors = windowAppearance(dark);
    assert.equal(colors.backgroundColor, token("shell"));
    assert.equal(colors.symbolColor, token("text"));
    const options = nativeWindowOptions("win32", dark);
    assert.equal(typeof options.titleBarOverlay, "object");
    assert.deepEqual(options.titleBarOverlay, {
      height: 44,
      color: token("shell"),
      symbolColor: token("text"),
    });
  }
});
