import { EventEmitter } from "node:events";
import { waitForStudio } from "../apps/desktop/src/window-startup.ts";
import type { BrowserWindow, IpcMain } from "electron";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  launchTiming,
  launchView,
  savedWindowTheme,
} from "../apps/desktop/src/studio-startup.ts";

test("fast readiness bypasses every delay and late data never waits for a logo cycle", () => {
  const { mark, shell, recovery } = launchTiming;
  assert.ok(0 < mark && mark < shell && shell < recovery);
  for (const elapsed of [
    0,
    mark - 1,
    mark,
    mark + 1,
    shell - 1,
    shell,
    recovery,
    recovery + 1000,
  ])
    assert.equal(launchView("ready", elapsed), "ready");
  assert.equal(launchView("loading", mark - 1), "hidden");
  assert.equal(launchView("shell", mark - 1), "hidden");
  assert.equal(launchView("loading", mark), "mark");
  assert.equal(launchView("shell", mark), "mark");
});
test("no uninitialized screen when backup restore is slower than the UI", () => {
  assert.equal(launchView("loading", launchTiming.shell), "mark");
  assert.equal(launchView("shell", launchTiming.shell), "shell");
  assert.equal(launchView("shell", launchTiming.recovery - 1), "shell");
  for (const stage of ["shell", "loading"] as const)
    assert.equal(launchView(stage, launchTiming.recovery), "recovery");
});
test("use the saved light or dark choice before React, tolerating missing and blocked storage", () => {
  for (const theme of ["light", "dark", "system"])
    assert.equal(
      savedWindowTheme(() => JSON.stringify(theme)),
      theme,
    );
  for (const value of [null, "", "broken", "{}", "42", '"other"'])
    assert.equal(
      savedWindowTheme(() => value),
      "system",
    );
  assert.equal(
    savedWindowTheme(() => {
      throw Error("blocked");
    }),
    "system",
  );
});

function windowFixture() {
  const window = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
  });
  const events = new EventEmitter();
  const frame = {};
  let shows = 0;
  const ready = waitForStudio(
    window as unknown as BrowserWindow,
    events as IpcMain,
    (event) => {
      if (event !== frame) throw Error("untrusted");
    },
    () => {
      shows++;
    },
  );
  return { window, events, ready, frame, shows: () => shows };
}

test("only the trusted window can reveal a frame, and a logo alone cannot acknowledge an upgrade", async () => {
  const { window, events, ready, frame, shows } = windowFixture();
  events.emit("selfme:painted", {}, true);
  events.emit("selfme:painted", frame, "true");
  assert.equal(shows(), 0);
  events.emit("selfme:painted", frame, false);
  events.emit("selfme:painted", frame, false);
  assert.equal(shows(), 1);
  assert.equal(events.listenerCount("selfme:painted"), 1);
  events.emit("selfme:painted", frame, true);
  await ready;
  assert.equal(shows(), 1);
  assert.equal(events.listenerCount("selfme:painted"), 0);
  assert.equal(window.webContents.listenerCount("preload-error"), 0);
});

test("an unavailable preload or crashed renderer cannot leave a silent invisible launch", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const failure of [
    "preload-error",
    "render-process-gone",
    "closed",
    "timeout",
  ]) {
    const { window, events, ready, shows } = windowFixture();
    const rejected = assert.rejects(ready, /启动失败/);
    if (failure === "timeout") t.mock.timers.tick(20001);
    else if (failure === "closed") window.emit(failure);
    else window.webContents.emit(failure);
    await rejected;
    assert.equal(shows(), 0);
    assert.equal(events.listenerCount("selfme:painted"), 0);
  }
});
