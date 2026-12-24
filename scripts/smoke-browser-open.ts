import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright-core";
import { installedBrowser } from "../packages/engine/src/browser-policy.ts";
import { foregroundWeb } from "../apps/desktop/src/foreground-web.ts";
import { openBrowserPage } from "../packages/engine/src/browser-launch.ts";

// A test-owned browser observes only the ordinary URL handoff; no user profile is inspected.
const provider = process.argv.includes("--edge") ? "edge" : "chrome";
const useAwaken = process.argv.includes("--awaken");
const executable = installedBrowser(provider);
assert.ok(
  executable,
  "Install the selected browser before checking link opening.",
);
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-browser-open-")),
);
let browserProcess: ChildProcess | undefined;
let browser: Browser | undefined;
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  browserProcess = spawn(
    executable,
    [
      `--user-data-dir=${scratch}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--mute-audio",
      "--disable-sync",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  let port = "";
  for (let i = 0; i < 150; i++) {
    try {
      port = (
        await readFile(path.join(scratch, "DevToolsActivePort"), "utf8")
      ).split("\n")[0]!;
      if (port) break;
    } catch {
      // Wait for only this owned browser's endpoint.
    }
    await delay(100);
    assert.equal(browserProcess.exitCode, null, "Owned browser exited early.");
  }
  assert.ok(port, "Owned browser did not expose its verification endpoint.");
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
    noDefaults: true,
    timeout: 15000,
  });
  const context = browser.contexts()[0]!;
  const original = context.pages()[0]!;
  await original.waitForLoadState();
  // Let the browser finish startup before exercising its existing-instance handoff.
  await delay(2500);
  const target = "https://example.com/";
  if (useAwaken) {
    // Exercise the actual app preference -> provider -> OS association.
    // Only the test-owned profile is selectable. Never fall back to the
    // user's default profile, even on a machine with no installed browser.
    const web = foregroundWeb(
      () => provider,
      () => assert.fail("a named preference cannot open the default browser"),
      async () => assert.fail("the default handler must stay untouched"),
      installedBrowser,
      async (program, href) => {
        assert.equal(program, executable);
        assert.equal(href, target);
        await openBrowserPage(program, href, { userDataDirectory: scratch });
      },
    );
    const before = context.pages().length;
    const visit = web({ browser: "preferred", href: target });
    assert.ok(visit);
    await visit.open();
    for (let i = 0; i < 100 && context.pages().length === before; i++)
      await delay(100);
    assert.equal(context.pages().length, before + 1);
  } else {
    await openBrowserPage(executable, target, { userDataDirectory: scratch });
  }
  let page = context.pages().find((candidate) => candidate.url() === target);
  for (let i = 0; i < 150 && !page; i++) {
    await delay(100);
    page = context.pages().find((candidate) => candidate.url() === target);
  }
  assert.ok(page, "Link launch opened the wrong page or browser profile.");
  if (useAwaken) {
    await page.waitForLoadState("domcontentloaded", { timeout: 12000 });
    assert.equal(await page.title(), "Example Domain");
    assert.equal(
      context.pages().filter((other) => other.url() === target).length,
      1,
    );
  }
  assert.equal(original.isClosed(), false);
  assert.equal(original.url(), "about:blank");
  console.log(
    JSON.stringify({
      browser: browser.version(),
      provider,
      useAwaken,
      openedURL: page.url(),
      existingOwnedPagePreserved: true,
      realUserProfileTouched: false,
    }),
  );
} finally {
  await browser?.close().catch(() => {});
  if (browserProcess?.exitCode === null) {
    browserProcess.kill("SIGTERM");
    await Promise.race([once(browserProcess, "exit"), delay(4000)]);
    if (browserProcess.exitCode === null) {
      browserProcess.kill("SIGKILL");
      await Promise.race([once(browserProcess, "exit"), delay(2000)]);
    }
  }
  await rm(scratch, { recursive: true, force: true });
}
