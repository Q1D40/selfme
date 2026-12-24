// Run on an unlocked Windows desktop with Edge and the native helper built.
// node --import tsx scripts/smoke-awaken-windows.mjs --local-only
// New offline windows only. Never write a screenshot or send it to a model.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { AwakenNativeChannel } from "../apps/desktop/src/awaken-native.ts";

async function main() {
  assert.ok(
    process.platform === "win32" && process.argv.includes("--local-only"),
  );
  const helper = resolve(
    process.env.AW_BIN ?? `dist/awaken/win32/${process.arch}/SelfMeAwaken.exe`,
  );
  const host = new AwakenNativeChannel(helper, () => {}, 30000);
  const browser = await chromium.launch({
    channel: "msedge",
    chromiumSandbox: true,
    headless: false,
    args: ["--start-maximized", "--disable-sync", "--no-first-run"],
  });
  let display = { x: 0, y: 0, width: 1280, height: 800 };
  const read = (operation, extra = {}) =>
    host.call({ operation, display, ...extra });
  const focused = async (page) =>
    assert.ok(await page.evaluate(() => document.hasFocus()));
  const frame = async (page) => {
    for (let i = 0; i < 10; i++) {
      await focused(page);
      try {
        const f = await read("visualFrame", { follow: true });
        if (f.foregroundDisplay) display = f.foregroundDisplay;
        else if (!f.held) {
          assert.equal(f.application.toLowerCase(), "msedge");
          await focused(page);
          return f;
        }
      } catch (error) {
        if (error.code !== "changed") throw error;
      }
      await wait(150);
    }
    throw Error("Unstable foreground");
  };
  const colors = async (page, f, points) =>
    page.evaluate(
      async ({ jpeg, points }) => {
        const im = new Image();
        im.src = "data:image/jpeg;base64," + jpeg;
        await im.decode();
        const c = document.createElement("canvas");
        c.width = im.width;
        c.height = im.height;
        const ctx = c.getContext("2d");
        ctx.drawImage(im, 0, 0);
        return points.map(([x, y]) =>
          [...ctx.getImageData(x * c.width, y * c.height, 1, 1).data].slice(
            0,
            3,
          ),
        );
      },
      { jpeg: f.jpeg, points },
    );
  const window = () => browser.newContext({ viewport: null, offline: true });
  const open = async (ctx, title, color) => {
    const p = await ctx.newPage();
    await p.setContent(
      `<title>${title}</title><body style="background:${color}">`,
    );
    await p.bringToFront();
    return p;
  };
  try {
    const bg = await open(await window(), "Background", "cyan");
    await wait(800);
    const probe = [0.9, 0.65];
    const [[r, g, b]] = await colors(bg, await frame(bg), [probe]);
    assert.ok(r < 25 && g > 220 && b > 220, "Background control color");
    await bg.evaluate(() => {
      document.title = "Mock credential";
    });
    await wait(500);
    await assert.rejects(frame(bg), { code: "private" });
    const ctx = await window();
    const one = await open(ctx, "First", "lime");
    const two = await open(ctx, "Second", "lime");
    const session = await ctx.newCDPSession(two);
    const { windowId } = await session.send("Browser.getWindowForTarget");
    const resize = (bounds) =>
      session.send("Browser.setWindowBounds", { windowId, bounds });
    await resize({ windowState: "normal" });
    await wait(250);
    const size = await two.evaluate(() => ({
      left: screen.availLeft + 20,
      top: screen.availTop + 30,
      width: Math.round(screen.availWidth * 0.69),
      height: Math.round(screen.availHeight * 0.8),
    }));
    await resize(size);
    await wait(750);
    const f = await frame(two);
    const rect = f.windowBounds;
    assert.ok(rect.x + rect.width + 15 < display.x + display.width * probe[0]);
    const middle = [
      (rect.x + rect.width / 2 - display.x) / display.width,
      (rect.y + rect.height * 0.7 - display.y) / display.height,
    ];
    const [[red, green, blue], masked] = await colors(two, f, [middle, probe]);
    assert.ok(red < 25 && green > 220 && blue < 25, "Missing foreground");
    assert.ok(
      masked.every((v) => v < 15),
      "Unmasked background",
    );
    console.log("QA foreground-visible-background-masked");
    const envelope = (f, action) => ({
      focus: f.focus,
      stamp: f.stamp,
      action,
    });
    let current = two;
    for (const [page, title] of [
      [one, "First"],
      [two, "Second"],
    ]) {
      const fresh = await frame(current);
      assert.equal(fresh.windowRef, f.windowRef);
      const surface = await read(
        "visualTarget",
        envelope(fresh, { kind: "inspectSurface" }),
      );
      const tab = surface.tabs.find((t) => t.title.includes(title));
      assert.ok(tab && !tab.selected);
      const action = {
        kind: "useTab",
        owner: surface.owner,
        ref: tab.ref,
        title: tab.title,
        point: { x: tab.x, y: tab.y },
        closing: false,
      };
      await assert.rejects(
        read("visualInput", envelope(fresh, { ...action, title: "Stale" })),
        { code: "aim_moved" },
      );
      await focused(current);
      await read("visualInput", envelope(fresh, action));
      await wait(550);
      await focused(page);
      current = page;
    }
    console.log("QA tabs-round-trip-stale-rejected");
  } finally {
    host.close();
    await browser.close();
    await host.whenClosed();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
