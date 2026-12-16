import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright-core";
import { installedBrowser } from "../packages/engine/src/browser-policy.ts";
import { openBrowserPage } from "../packages/engine/src/browser-launch.ts";

// A test-owned browser observes only the ordinary URL handoff; no user profile is inspected.
const executable = installedBrowser("chrome");
assert.ok(executable, "Install Chrome before checking ordinary link opening.");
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
    assert.equal(browserProcess.exitCode, null, "Owned Chrome exited early.");
  }
  assert.ok(port, "Owned Chrome did not expose its verification endpoint.");
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
    noDefaults: true,
    timeout: 15000,
  });
  const context = browser.contexts()[0]!;
  const original = context.pages()[0]!;
  await original.waitForLoadState();
  // Let Chrome finish startup before exercising its existing-instance handoff.
  await delay(2500);
  const target = "https://example.com/";
  await openBrowserPage(executable, target, { userDataDirectory: scratch });
  let page = context.pages().find((candidate) => candidate.url() === target);
  for (let i = 0; i < 150 && !page; i++) {
    await delay(100);
    page = context.pages().find((candidate) => candidate.url() === target);
  }
  assert.ok(page, "Link launch opened the wrong page or browser profile.");
  assert.equal(original.isClosed(), false);
  assert.equal(original.url(), "about:blank");
  console.log(
    JSON.stringify({
      browser: browser.version(),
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
