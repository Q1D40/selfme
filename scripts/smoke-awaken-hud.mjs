// Exercise the native host with a blank studio, real sandboxed preloads and
// synthetic replies. Never ask for OS permissions or open a Live connection.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { build } from "esbuild";
import { _electron } from "playwright-core";
import { setTimeout as delay } from "node:timers/promises";
const root = await mkdtemp(path.join(os.tmpdir(), "selfme-awaken-ui-"));
let app;
try {
  await build({
    entryPoints: {
      "awaken-desktop": "apps/desktop/src/awaken-desktop.ts",
      "awaken-hud": "apps/desktop/src/awaken-hud.ts",
      "awaken-hud-preload": "apps/desktop/src/awaken-hud-preload.ts",
      "awaken-studio": "apps/desktop/src/awaken-studio.ts",
      "awaken-guide": "apps/desktop/src/awaken-guide.ts",
      "awaken-pointer": "apps/desktop/src/awaken-pointer.ts",
    },
    outdir: root,
    outExtension: { ".js": ".cjs" },
    target: "node24",
    bundle: true,
    format: "cjs",
    platform: "node",
    external: ["electron"],
  });
  const main = path.join(root, "test.cjs");
  await writeFile(
    main,
    `
 const {app,BrowserWindow,screen,nativeImage}=require("electron")
 const {targetChanged}=require("./awaken-desktop.cjs")
 const {AwakenHud}=require("./awaken-hud.cjs")
 const {StudioSurface}=require("./awaken-studio.cjs")
 const {AwakenGuide}=require("./awaken-guide.cjs")
 const {AwakenPointerOverlay}=require("./awaken-pointer.cjs")
 app.setPath("userData", __dirname)
 app.setPath("sessionData", __dirname)
 app.commandLine.appendSwitch("mute-audio")
 app.commandLine.appendSwitch("disable-audio-output")
 app.whenReady().then(async()=>{
   const win=new BrowserWindow({width:460,height:330,show:false})
   const log=[]
   const hud=new AwakenHud(win,v=>{log.push(v);if(v==="stop")hud.set(null,false,true)},{file:__dirname+"/anchor",icon:nativeImage.createEmpty(),restore(){win.showInactive()},avoid(){return {x:260,y:130}}})
   globalThis.fixture={hud,win,log,targetChanged,nativeImage,guide:new AwakenGuide(),surface:new StudioSurface(win,()=>true),pointer:new AwakenPointerOverlay()}
   await win.loadURL("data:text/html,<title>SelfMe</title>")
   win.showInactive()
 })
 `,
  );
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron"),
    args: [main, "--mute-audio", "--disable-audio-output"],
    timeout: 14000,
  });
  const mainPage = await app.firstWindow();
  await mainPage.waitForLoadState();
  const evidence = await app.evaluate(() => {
    const { nativeImage, targetChanged } = globalThis.fixture;
    const pixels = Buffer.alloc(300 * 200 * 4, 255);
    const sample = () => ({
      jpeg: nativeImage
        .createFromBitmap(pixels, { width: 300, height: 200 })
        .toJPEG(88)
        .toString("base64"),
      width: 300,
      height: 200,
      bounds: { x: -300, y: 50, width: 300, height: 200 },
      windowBounds: { x: -280, y: 100, width: 230, height: 125 },
    });
    const initial = sample();
    pixels.fill(0, 0, 300 * 4 * 20);
    const clock = sample();
    for (let r = 100; r < 116; r++)
      pixels.fill(0, (r * 300 + 100) * 4, (r * 300 + 119) * 4);
    return [targetChanged(initial, clock), targetChanged(initial, sample())];
  });
  assert.deepEqual(
    evidence,
    [false, true],
    "Only a visible change inside the target establishes progress",
  );
  const next = app.waitForEvent("window", { timeout: 7000 });
  await app.evaluate(() =>
    globalThis.fixture.hud.set("listening", false, true, 0.7, true),
  );
  const top = await next;
  top.setDefaultTimeout(4000);
  await top.locator(".ao-eye").waitFor();
  assert.ok(await app.evaluate(() => globalThis.fixture.hud.waitForControls()));
  await delay(150);
  const info = () =>
    app.evaluate(() => {
      const { hud, win, log } = globalThis.fixture;
      return {
        icon: hud.icon,
        visible: win.isVisible() && !win.isMinimized(),
        top: hud.controls?.getBounds(),
        focusable: hud.controls?.isFocusable(),
        pinned: hud.controls?.isAlwaysOnTop(),
        bubble: hud.reply?.getBounds(),
        log,
      };
    });
  const activated = await info();
  assert.equal(activated.visible, false);
  assert.equal(activated.pinned, true);
  assert.equal(activated.focusable, false);
  assert.equal(activated.icon, true);
  const click = async (selector) =>
    top.locator(selector).evaluate((el) => el.click());
  assert.equal(await top.locator(".ao-interrupt").isVisible(), false);
  assert.equal(await top.locator(".ao-mic").isVisible(), false);
  assert.equal(await top.locator(".ao-pause").count(), 0);
  const mutedIndicator = top.locator(".ao-write svg");
  assert.equal(await mutedIndicator.isVisible(), false);
  await click(".ao-status");
  await delay(200);
  assert.ok((await info()).top.width > activated.top.width);
  assert.equal((await info()).focusable, true);
  await top.locator("input").fill("操作测试");
  await top.keyboard.press("Enter");
  await delay(300);
  assert.deepEqual((await info()).log, [{ type: "type", text: "操作测试" }]);
  assert.equal((await info()).focusable, false);
  // User can reveal the studio without ending the session. Only controls
  // on the visible first-party workspace can receive visual navigation.
  await app.evaluate(() => {
    const { win } = globalThis.fixture;
    win.show();
    win.focus();
  });
  await mainPage.evaluate(() => {
    document.body.innerHTML =
      '<main class="work-surface"><button class="sidebar-search-trigger">Find</button><button class="composer-send">Send</button></main>';
    document.querySelector(".sidebar-search-trigger").onclick = () => {
      document.querySelector(".work-surface").innerHTML =
        '<div role="dialog" class="selfme-search-dialog"><input class="global-search-input"/></div>';
    };
  });
  await mainPage.bringToFront();
  await delay(180);
  const verified = await app.evaluate(async ({ screen }) => {
    const { surface, win, hud } = globalThis.fixture;
    const b = screen.getDisplayMatching(win.getBounds()).bounds;
    const bounds =
      process.platform === "win32" ? screen.dipToScreenRect(win, b) : b;
    const base = { bounds, stamp: "sample", focus: "work" };
    const frame = await surface.capture(base);
    const on = async (selector) => {
      const [x, y] = await win.webContents.executeJavaScript(
        "(()=>{const b=document.querySelector(" +
          JSON.stringify(selector) +
          ").getBoundingClientRect();return [b.x+4,b.y+4]})()",
      );
      const p = {
        x: x + win.getContentBounds().x,
        y: y + win.getContentBounds().y,
      };
      return {
        kind: "click",
        point: process.platform === "win32" ? screen.dipToScreenPoint(p) : p,
      };
    };
    const blocked = await surface.hit(frame, await on(".composer-send")).then(
      () => false,
      () => true,
    );
    for (const selector of [
      ".sidebar-search-trigger",
      ".global-search-input",
    ]) {
      const a = await on(selector);
      await surface.input(frame, a, await surface.hit(frame, a));
    }
    const type = { kind: "type", text: "visible query" };
    await surface.input(frame, type, await surface.hit(frame, type));
    const input = await win.webContents.executeJavaScript(
      'document.querySelector("input").value',
    );
    await win.webContents.executeJavaScript(
      'document.querySelector("main").classList.add("app-settings-page")',
    );
    const masked = await surface.capture(base).then(
      () => false,
      () => true,
    );
    win.hide();
    return [
      hud.controls.isVisible(),
      frame.studio,
      frame.jpeg.length > 0,
      blocked,
      input,
      masked,
    ];
  });
  assert.deepEqual(verified, [true, true, true, true, "visible query", true]);
  const show = app.waitForEvent("window", { timeout: 7000 });
  await app.evaluate(() =>
    globalThis.fixture.hud.set("thinking", false, true, 0, true, {
      turn: 1,
      text: "<img> 这是一个独立的屏幕回复。",
      awaitingAnswer: true,
    }),
  );
  const bubble = await show;
  await bubble.locator(".ao-message").waitFor({ timeout: 4000 });
  assert.equal(await bubble.locator("img").count(), 0);
  assert.equal(
    await bubble.locator(".ao-message").textContent(),
    "<img> 这是一个独立的屏幕回复。",
  );
  await delay(800);
  const paper = bubble.locator(".ao-paper");
  // Tile two logical displays inside one real work area. Only this isolated
  // Electron fixture sees the topology, never change the OS display settings.
  // Both the indicator and the bubble are real, separate BrowserWindows.
  const screens = await app.evaluate(({ screen }) => {
    const primary = screen.getPrimaryDisplay();
    const a = primary.workArea;
    if (a.width < 900 || a.height < 450) return;
    const half = Math.floor(a.width / 2);
    const left = { ...primary, id: -10, workArea: { ...a, width: half } };
    const right = {
      ...primary,
      id: -11,
      workArea: { ...a, x: a.x + half, width: a.width - half },
    };
    return [left, right];
  });
  if (screens) {
    try {
      for (const display of [screens[1], screens[0], screens[1]]) {
        await app.evaluate(
          (_, dest) => globalThis.fixture.hud.placeOnDisplay(dest),
          display,
        );
        await delay(210);
        const { top: bounds, bubble: wrapper } = await info();
        const area = display.workArea;
        assert.deepEqual(wrapper, area);
        assert.ok(
          bounds.x >= area.x &&
            bounds.x + bounds.width <= area.x + area.width &&
            Math.abs(bounds.y - area.y) <= 1,
        );
        const content = await paper.boundingBox();
        assert.ok(
          content &&
            content.x >= 0 &&
            content.x + content.width <= area.width + 1 &&
            content.y >= 0 &&
            content.y + content.height <= area.height + 1,
        );
        assert.equal(
          await bubble.locator(".ao-message").textContent(),
          "<img> 这是一个独立的屏幕回复。",
        );
      }
      assert.equal(
        await app.evaluate(() => globalThis.fixture.hud.followDisplay(-12)),
        false,
      );
    } finally {
      await app.evaluate(() => globalThis.fixture.hud.refreshDisplay());
    }
    await delay(260);
    const restored = await info();
    assert.deepEqual(restored.top, activated.top);
    assert.deepEqual(
      restored.bubble,
      await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea),
    );
    console.log(
      "Indicator and reply followed both logical regions and returned together after removal",
    );
  }
  // The restored panel may still be in its last animation frame, e.g.
  // after a display change while the machine is busy compiling. Check the
  // settled style instead of sampling on a presumed frame boundary.
  const waitForPaper = () =>
    bubble.waitForFunction(
      () => {
        const el = document.querySelector(".ao-paper");
        return el && getComputedStyle(el).opacity === "1";
      },
      undefined,
      { timeout: 2000 },
    );
  await waitForPaper();
  if (process.platform === "darwin" && process.argv.includes("--fullscreen")) {
    // A full-screen window owned by the same Electron process is not
    // evidence of visibility in a different application's Space.
    const fixture = path.join(root, "space-owner");
    const run = promisify(execFile);
    await run(
      "xcrun",
      ["swiftc", "scripts/awaken-space-owner.swift", "-o", fixture],
      { timeout: 45000 },
    );
    const host = await app.evaluate(() => process.pid);
    const { stdout } = await run(fixture, [String(host)], { timeout: 16000 });
    assert.deepEqual(stdout.trim().split("\n"), [
      "windowed",
      "entered",
      "settled",
      "restored",
    ]);
    await waitForPaper();
    console.log(
      "The eye and reply are both on screen above another app in its full-screen Space. The other app retains keyboard focus.",
    );
    // Switch only a throwaway window. Do not change the user's Spaces,
    // display settings or other open applications.
    const transitions = await app.evaluate(async ({ BrowserWindow }) => {
      const { hud } = globalThis.fixture;
      const stage = new BrowserWindow({
        width: 680,
        height: 410,
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true },
      });
      const change = async (value) => {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(Error("Full screen transition stalled")),
            5000,
          );
          stage.once(value ? "enter-full-screen" : "leave-full-screen", () => {
            clearTimeout(timer);
            resolve();
          });
          stage.setFullScreen(value);
        });
        return [
          stage.isFullScreen(),
          stage.isFocused(),
          ...[hud.controls, hud.reply].map(
            (w) =>
              w.isVisible() &&
              w.isVisibleOnAllWorkspaces() &&
              w.isAlwaysOnTop() &&
              !w.isFocused(),
          ),
        ];
      };
      try {
        await stage.loadURL(
          "data:text/html,<title>Awaken workspace check</title><h1>Workspace check</h1>",
        );
        stage.show();
        stage.focus();
        return [await change(true), await change(false)];
      } finally {
        stage.destroy();
      }
    });
    assert.deepEqual(transitions, [
      [true, true, true, true],
      [false, true, true, true],
    ]);
    await waitForPaper();
    assert.equal(
      await bubble.locator(".ao-message").textContent(),
      "<img> 这是一个独立的屏幕回复。",
    );
    console.log(
      "macOS full screen transition passed in both directions without losing the question or stealing focus.",
    );
  }
  const before = await paper.boundingBox();
  assert.ok(before.y >= 120 && before.y <= 170);
  assert.equal(await paper.evaluate((el) => getComputedStyle(el).opacity), "1");
  await app.evaluate(() =>
    globalThis.fixture.hud.set("thinking", false, true, 0, true, {
      turn: 1,
      text: "测试内容".repeat(180),
    }),
  );
  await delay(260);
  const after = await paper.boundingBox();
  assert.ok(
    Math.abs(before.x + before.width / 2 - after.x - after.width / 2) < 2,
  );
  assert.ok(after.height > before.height);
  assert.ok(
    await bubble
      .locator(".ao-message")
      .evaluate((el) => el.clientHeight < el.scrollHeight),
  );
  await app.evaluate(() =>
    globalThis.fixture.hud.set("listening", false, true, 0, true, {
      turn: 2,
      text: "要输入哪个值？",
      working: true,
      awaitingAnswer: true,
    }),
  );
  await delay(250);
  assert.equal(await bubble.locator(".ao-choice").isVisible(), false);
  assert.equal(
    await bubble.locator(".ao-message").textContent(),
    "要输入哪个值？",
  );
  await app.evaluate(() =>
    globalThis.fixture.hud.set("thinking", false, true, 0, true, {
      turn: 3,
      working: true,
    }),
  );
  await delay(105);
  const fade = await bubble.locator(".ao-drop").evaluate((el) => ({
    w: el.offsetWidth,
    opacity: Number(getComputedStyle(el).opacity),
  }));
  assert.ok(fade.opacity < 1 && fade.w < before.width);
  await delay(190);
  assert.equal(
    await app.evaluate(() => globalThis.fixture.hud.reply.isVisible()),
    false,
  );
  assert.equal(await mutedIndicator.isVisible(), false);
  await click(".ao-write");
  await click(".ao-mic");
  await click(".ao-collapse");
  await app.evaluate(() =>
    globalThis.fixture.hud.set("muted", true, true, 0, true),
  );
  await mutedIndicator.waitFor();
  assert.equal(await top.locator(".ao-status").textContent(), "麦克风已关");
  await click(".ao-status");
  await top.locator("input").fill("保留这段输入");
  await top.keyboard.press(
    process.platform === "darwin" ? "Meta+d" : "Control+d",
  );
  await delay(110);
  assert.equal((await info()).log.at(-1), "toggleMute");
  assert.equal(await top.locator("input").inputValue(), "保留这段输入");

  await app.evaluate(() =>
    globalThis.fixture.hud.set("muted", true, true, 0, true, {
      microphone: "opening",
    }),
  );
  await top.locator('.ao-mic[aria-busy="true"]').waitFor();
  await app.evaluate(() =>
    globalThis.fixture.hud.set("muted", true, true, 0, true, {
      microphone: "unavailable",
    }),
  );
  await top.locator('.ao-mic[aria-label="重试开启麦克风"]').waitFor();
  assert.equal(await top.locator("input").inputValue(), "保留这段输入");
  await click(".ao-collapse");
  await top.locator(".ao-status").waitFor();
  assert.equal(await top.locator(".ao-status").textContent(), "麦克风不可用");
  await app.evaluate(() => {
    const { hud } = globalThis.fixture;
    hud.set("thinking", false, true, 0, true, { working: true, turn: 2 });
    const top = hud.controls.getBounds();
    hud.look({ x: top.x + Math.floor(top.width / 2), y: top.y + 25 });
  });
  await top.locator(".ao-interrupt").waitFor();
  assert.equal(await mutedIndicator.isVisible(), false);
  assert.notEqual((await info()).top.x, activated.top.x);
  await top
    .locator(".ao-status", { hasText: "正在处理" })
    .waitFor({ state: "attached" });
  await app.evaluate(() =>
    globalThis.fixture.hud.set("acting", false, true, 0, true, {
      working: true,
      turn: 2,
    }),
  );
  await top
    .locator(".ao-status", { hasText: "正在操作" })
    .waitFor({ state: "attached" });
  const marks = await app.evaluate(async () => {
    const { guide } = globalThis.fixture;
    const checks = [];
    for (const kind of ["circle", "box", "arrow"]) {
      if (
        !(await guide.show(
          { kind, start: { x: 320, y: 355 }, end: { x: 507, y: 391 } },
          () => true,
        ))
      )
        return [];
      checks.push(
        !guide.panel.isFocusable() &&
          (await guide.panel.webContents.executeJavaScript(
            "document.querySelectorAll('svg g').length === 2",
          )),
      );
      const panel = guide.panel;
      const bounds = panel.getBounds();
      clearInterval(guide.timer);
      const point = await panel.webContents.executeJavaScript(
        "(()=>{const b=document.querySelector('button');return {x:parseInt(b.style.left),y:parseInt(b.style.top)}})()",
      );
      guide.checkPointer(panel, point, {
        x: bounds.x + bounds.width / 2,
        y: bounds.y + bounds.height / 2,
      });
      if (guide.interactive || !guide.hover) return [];
      guide.checkPointer(panel, point, {
        x: bounds.x + point.x + 12,
        y: bounds.y + point.y + 12,
      });
      if (!guide.interactive) return [];
      await panel.webContents.executeJavaScript(
        "if(!document.querySelector('button').hidden) setTimeout(()=>document.querySelector('button').click(),10)",
      );
      await new Promise((resolve) => setTimeout(resolve, 120));
      if (guide.panel) return [];
    }
    return checks;
  });
  assert.deepEqual(marks, [true, true, true]);
  await click(".ao-interrupt");
  await app.evaluate(() =>
    globalThis.fixture.hud.set("paused", false, true, 0, false, {
      turn: 3,
      text: "请先完成身份验证。",
      action: "resume",
    }),
  );
  await bubble.getByText("请先完成身份验证。").waitFor();
  assert.equal(await bubble.locator(".ao-choice").isVisible(), false);
  assert.equal(await top.locator(".ao-resume").textContent(), "继续");
  await click(".ao-resume");
  assert.equal(await top.locator(".ao-write").isVisible(), false);
  assert.equal(await top.locator(".ao-resume").isVisible(), true);
  await delay(120);
  assert.deepEqual((await info()).log.slice(1), [
    "toggleMute",
    "toggleMute",
    "interrupt",
    "resume",
  ]);
  await click(".ao-exit");
  await delay(220);
  const end = await info();
  assert.equal(end.icon, false);
  assert.equal(end.visible, true);
  assert.equal(end.top, undefined);
  assert.equal(end.bubble, undefined);
  assert.equal(end.log.at(-1), "stop");
  // Hit the title-bar area on the first move, then interrupt the next move.
  // This exercises the actual overlay without sending an input event.
  const aim = await app.evaluate(async ({ screen }) => {
    const { pointer } = globalThis.fixture;
    const area = screen.getPrimaryDisplay().workArea;
    const point = (x, y) => {
      const dip = { x: area.x + x, y: area.y + y };
      return process.platform === "win32" ? screen.dipToScreenPoint(dip) : dip;
    };
    const target = {
      runId: "test",
      sessionId: "test",
      point: point(13, 12),
      from: point(220, 110),
      click: true,
    };
    try {
      pointer.prepare();
      pointer.close(); // closing before the first paint must also be safe
      pointer.prepare();
      const surface = pointer.window;
      pointer.prepare();
      if (
        !(await pointer.loading) ||
        surface !== pointer.window ||
        surface.isVisible() ||
        surface.isFocused() ||
        pointer.last ||
        pointer.stamp
      )
        throw Error("Pointer preparation must stay hidden and inert");
      const arrived = await pointer.aim(target, () => true);
      if (pointer.window !== surface)
        throw Error("First movement did not reuse the prepared pointer");
      const visible = pointer.window.isVisible();
      pointer.feedback();
      await pointer.retreat(async () => ({ x: area.x + 175, y: area.y + 40 }));
      if (pointer.window.isVisible())
        throw Error("Pointer stayed after completion");
      await pointer.aim(target, () => true);
      const moving = pointer.aim(
        { ...target, point: point(330, 175) },
        () => true,
      );
      setTimeout(() => pointer.hide(), 45);
      return [arrived, visible, await moving, pointer.window.isVisible()];
    } finally {
      pointer.close();
    }
  });
  assert.deepEqual(aim, [true, true, false, false]);
  console.log(
    "Awaken HUD passed: native icon, hidden studio, top controls, focus, text, escaping, bubble sizing, question and reverse exit, target avoidance, handoff, studio navigation, protected surfaces, pointer flight, return and cancellation.",
  );
} finally {
  if (app) await app.close();
  await rm(root, { force: true, recursive: true });
}
