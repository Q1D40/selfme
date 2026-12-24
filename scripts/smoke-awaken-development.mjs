// Exercise the first-party interaction adapter on the packaged renderer.
// This owns its app, data directory and query. It neither requests system
// permissions nor starts an API session or reads an existing profile.
import { appRoot } from "./ui-source.mjs";
import { _electron } from "playwright-core";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { build } from "esbuild";
const windows = process.platform === "win32";
assert.ok(
  windows || process.platform === "darwin",
  "Use a macOS or Windows development build",
);
const exe = path.join(
  appRoot,
  "release",
  (windows ? "win-" : "mac-") + process.arch,
  windows ? "SelfMe Dev.exe" : "SelfMe Dev.app/Contents/MacOS/SelfMe Dev",
);
const data = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "sm-awaken-package-")),
);
const entry = path.join(data, "awaken-workspace.cjs");
let child;
try {
  await build({
    entryPoints: [path.join(appRoot, "apps/desktop/src/awaken-studio.ts")],
    outfile: entry,
    format: "cjs",
    platform: "node",
    target: "node24",
    external: ["electron"],
    bundle: true,
  });
  const env = {
    HOME: data,
    TMPDIR: data,
    SELFME_DATA_DIR: data,
    ...(windows
      ? {
          SystemRoot: process.env.SystemRoot,
          USERPROFILE: data,
          APPDATA: data,
          LOCALAPPDATA: data,
          TEMP: data,
          TMP: data,
          Path: path.join(process.env.SystemRoot, "System32"),
        }
      : { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" }),
  };
  child = await _electron.launch({
    executablePath: exe,
    args: [
      "--disable-background-networking",
      "--mute-audio",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
    ],
    env,
    timeout: 15000,
  });
  const w = await child.firstWindow({ timeout: 14000 });
  w.setDefaultTimeout(9000);
  const errors = [];
  w.on("pageerror", (err) => errors.push(err.name));
  await w.locator(".sidebar-search-trigger").waitFor();
  // Exercise the installed main process and renderer bridge together. An
  // unfinished connection probe has no microphone, credential or remote peer.
  // Emit events only in this disposable child, never lock the user's machine.
  const beginProbe = () =>
    w.evaluate(async () => {
      const id = crypto.randomUUID();
      const { awaken } = window.selfme;
      const events = (window.probeEvents = []);
      const unsubscribe = awaken.subscribe((event) => {
        if (event.id !== id) return;
        events.push(event.signal);
        unsubscribe();
      });
      const result = await awaken.command({ type: "begin", mode: "probe", id });
      if (!result.ok) unsubscribe();
      return { ok: result.ok, error: result.error, id };
    });
  const emitPowerEvent = (name) =>
    child.evaluate(({ powerMonitor }, name) => powerMonitor.emit(name), name);
  for (const [name, signal] of [
    ["lock-screen", "locked"],
    ["suspend", "lost"],
  ]) {
    // A new profile is not ready for screen work until the core has
    // acknowledged the initial lock state (or the last unlock).
    const deadline = Date.now() + 4000;
    let probe = await beginProbe();
    while (probe.error === "locked" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      probe = await beginProbe();
    }
    assert.equal(probe.ok, true, name + " " + probe.error);
    assert.equal(await emitPowerEvent(name), true);
    await w.waitForFunction((s) => window.probeEvents?.includes(s), signal, {
      timeout: 4000,
    });
    if (name === "lock-screen") {
      assert.equal((await beginProbe()).error, "locked");
      await emitPowerEvent("unlock-screen");
    } else await emitPowerEvent("resume");
    // A delayed ready from the old session must not reactivate it.
    await w.waitForFunction(
      async (id) => {
        const r = await window.selfme.awaken.command({ type: "ready", id });
        return !r.ok && r.error === "cancelled";
      },
      probe.id,
      { timeout: 4000 },
    );
  }
  console.log("Power events in the packaged child invalidated stale probes.");
  const exercise = async (kind, selector, text = "test workspace") => {
    const point = selector
      ? await w.locator(selector).evaluate((element) => {
          const r = element.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        })
      : null;
    return await child.evaluate(
      async (
        { BrowserWindow, app, screen },
        { point, kind, entry, data, text },
      ) => {
        const w = BrowserWindow.getAllWindows().find((w) =>
          w.webContents.getURL().includes("/index.html"),
        );
        if (app.getPath("userData") !== data || !w)
          throw Error("Fixture required");
        const { StudioSurface } = process
          .getBuiltinModule("module")
          .createRequire(entry)(entry);
        const surface = new StudioSurface(w, () => true);
        const rect = w.getContentBounds(),
          win = process.platform === "win32";
        const b = win ? screen.dipToScreenRect(w, rect) : rect;
        let frame;
        try {
          frame = await surface.capture({ bounds: b, stamp: "fixture" });
        } catch (e) {
          return e.code ?? e.name;
        }
        if (kind === "capture") return "captured";
        let a;
        if (kind === "click") {
          const p = {
            x: Math.round(rect.x + point.x),
            y: Math.round(rect.y + point.y),
          };
          a = { kind, point: win ? screen.dipToScreenPoint(p) : p };
        } else a = { kind, text };
        const hit = await surface.hit(frame, a);
        await surface.input(frame, a, hit);
        return "success";
      },
      { point, kind, entry, data, text },
    );
  };
  assert.equal(await exercise("click", ".sidebar-search-trigger"), "success");
  await w.locator(".global-search-input").waitFor();
  assert.equal(await exercise("click", ".global-search-input"), "success");
  assert.equal(await exercise("type"), "success");
  assert.equal(
    await w.locator(".global-search-input").inputValue(),
    "test workspace",
  );
  await w.keyboard.press("Escape");
  const draft = ".composer-editor textarea[data-awaken-draft]";
  await w.locator(draft).waitFor();
  assert.equal(await exercise("click", draft), "success");
  assert.equal(await exercise("type", null, "核对标题"), "success");
  assert.equal(await exercise("type", null, "\nPart two"), "success");
  await w.locator(draft).blur();
  assert.equal(await w.locator(draft).inputValue(), "核对标题\nPart two");
  await w.locator(".awaken-trigger").click();
  await w.locator(".awaken-panel").waitFor();
  assert.equal(await w.locator(".awaken-panel .aw-check").count(), 4);
  assert.equal(await w.locator(".awaken-panel .aw-key").count(), 0);
  const badge = w.locator(".awaken-panel header .awaken-beta");
  assert.equal(await badge.innerText(), "Beta");
  assert.ok(await badge.isVisible());
  assert.ok(await w.locator(".awaken-start").isDisabled());
  assert.match(
    await w.locator(".awaken-panel p").first().textContent(),
    /整块屏幕|entire display/,
  );
  await w.locator(".awaken-panel header button").click();
  await w.locator(".aw-key").waitFor();
  assert.equal(await w.locator(".awaken-panel").count(), 0);
  assert.equal(await exercise("capture"), "access");
  console.log(
    "Real SelfMe UI verified: project search, search input, multiline draft continuation, settings protected.",
  );
  assert.deepEqual(errors, []);
  console.log(
    "Packaged development app passed: fresh isolated profile, 4 readiness rows, full screen notice, no credential in panel, start disabled until ready, dedicated settings, no page errors.",
  );
} finally {
  if (child) await child.close();
  await rm(data, { recursive: true, force: true });
}
