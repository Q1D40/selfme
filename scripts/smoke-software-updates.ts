import assert from "node:assert/strict";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { createReadStream } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { Store } from "../packages/engine/src/store.ts";
import { DevTools } from "./ui-devtools.ts";
import type { SoftwareUpdateView } from "../packages/contracts/src/ui-services.ts";
import type { Snapshot } from "../packages/contracts/src/contracts.ts";

/** Actual packaged app, updater, HTTP bytes and Squirrel verification; no model tasks.
 * Every process, bundle identity, cache, project and database belongs to this run.
 * Native signature enforcement stays enabled, including for the ad-hoc build. */
assert.equal(process.platform, "darwin");
assert.ok(process.arch === "arm64" || process.arch === "x64");
const execute = promisify(execFile),
  sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const root = path.resolve(import.meta.dirname, ".."),
  scratch = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-update-ui-")),
  );
const identity = "ai.selfme.update-qa." + randomUUID(),
  cacheName = "selfme-update-qa-" + randomUUID();
const installed = path.join(scratch, "Installed", "SelfMe.app"),
  data = path.join(scratch, "Data"),
  output = path.join(scratch, "release");
const appPath = path.join(installed, "Contents/MacOS/SelfMe");
const metadata = JSON.parse(
  await readFile(path.join(root, "package.json"), "utf8"),
);
const parts = metadata.version.split(".").map(Number),
  targetVersion = `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
let mode: "latest" | "current" | "failure" | "corrupt" = "failure",
  manifest = "",
  zip = "",
  downloads = 0;
let child: ChildProcess | null = null,
  bridge: DevTools | null = null,
  stderr = "";
const checks: string[] = [];
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname === "/latest-mac.yml") {
      if (mode === "failure") {
        res.writeHead(503);
        res.end("try later");
        return;
      }
      const body =
        mode === "current"
          ? manifest.replace(/^version:.*$/m, `version: ${metadata.version}`)
          : manifest;
      res.writeHead(200, {
        "Content-Type": "text/yaml",
        "Cache-Control": "no-store",
      });
      res.end(body);
      return;
    }
    if (decodeURIComponent(pathname) === "/" + path.basename(zip)) {
      downloads++;
      const bytes = (await import("node:fs/promises")).stat;
      const stat = await bytes(zip);
      res.writeHead(200, {
        "Content-Type": "application/zip",
        "Content-Length": stat.size,
      });
      const stream = createReadStream(zip, { highWaterMark: 256 * 1024 });
      res.on("close", () => stream.destroy());
      let first = true;
      for await (const chunk of stream) {
        if (res.destroyed) break;
        if (mode === "corrupt" && first) chunk[0] ^= 0xff;
        first = false;
        res.write(chunk);
        await sleep(8);
      }
      res.end();
      return;
    }
    res.writeHead(404);
    res.end("not found");
  } catch {
    res.destroy();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const feed = `http://127.0.0.1:${address.port}/`;
async function port() {
  const s = createNetServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const a = s.address();
  assert.ok(a && typeof a !== "string");
  await new Promise<void>((r) => s.close(() => r()));
  return a.port;
}
async function connect(p: number) {
  for (let n = 0; n < 300; n++) {
    try {
      const targets = (await (
        await fetch(`http://127.0.0.1:${p}/json/list`)
      ).json()) as Array<{ webSocketDebuggerUrl: string }>;
      if (targets[0]?.webSocketDebuggerUrl) {
        const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
        await once(ws, "open");
        return new DevTools(ws);
      }
    } catch {
      /* Own process is still starting. */
    }
    if (child && (child.exitCode !== null || child.signalCode !== null))
      throw new Error(
        stderr.slice(-3000) ||
          `Owned app exited: ${child.exitCode ?? child.signalCode}`,
      );
    await sleep(50);
  }
  throw new Error("Owned QA debugger did not start");
}
async function until(check: () => Promise<boolean>, timeout = 30000) {
  const end = Date.now() + timeout;
  for (;;) {
    try {
      if (await check()) return;
    } catch {
      /* An intentional renderer reload can briefly remove its context. */
    }
    assert.ok(Date.now() < end, "Update QA did not reach the expected state");
    await sleep(60);
  }
}
function evaluate<T>(source: string) {
  assert.ok(bridge);
  return bridge.evaluate<T>(source);
}
const state = () =>
  evaluate<SoftwareUpdateView>("window.selfme.updates.read()");
async function click(selector: string) {
  const point = await evaluate<{ x: number; y: number }>(
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled)throw Error('Missing enabled '+${JSON.stringify(selector)});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`,
  );
  await bridge!.pointerMove(point.x, point.y);
  await bridge!.pointerClick(point.x, point.y);
  await sleep(80);
}
async function settings() {
  await click(".rail-settings");
  await evaluate(
    "[...document.querySelectorAll('#secondary-sidebar button')].find(e=>e.textContent.trim()==='软件更新').click()",
  );
  await until(() => evaluate("!!document.querySelector('.update-action')"));
}
async function capture(name: string) {
  if (process.env.SELFME_REVIEW_DIR) {
    await mkdir(process.env.SELFME_REVIEW_DIR, { recursive: true });
    await bridge!.capture(
      path.join(process.env.SELFME_REVIEW_DIR, name + ".png"),
    );
  }
}
async function stop() {
  bridge?.close();
  bridge = null;
  if (child && child.exitCode === null && child.signalCode === null) {
    const ended = once(child, "exit");
    child.kill("SIGTERM");
    await Promise.race([ended, sleep(20000)]);
    if (child.exitCode === null && child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      await Promise.race([ended, sleep(3000)]);
    }
  }
  child = null;
}
async function launch() {
  const browserPort = await port();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SELFME_DATA_DIR: data,
    SELFME_CODEX_PATH: path.join(scratch, "no-cli"),
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SELFME_RENDERER_URL;
  child = spawn(
    appPath,
    [
      `--remote-debugging-port=${browserPort}`,
      "--remote-debugging-address=127.0.0.1",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
    ],
    { cwd: scratch, env, detached: true, stdio: ["ignore", "ignore", "pipe"] },
  );
  child.stderr!.on("data", (b) => {
    stderr = (stderr + String(b)).slice(-8000);
  });
  bridge = await connect(browserPort);
  try {
    const w = await bridge.request<{ windowId: number }>(
      "Browser.getWindowForTarget",
    );
    await bridge.request("Browser.setWindowBounds", {
      windowId: w.windowId,
      bounds: { windowState: "minimized" },
    });
  } catch {
    /* Some Electron builds do not implement the browser-window CDP domain. */
  }
  await until(() =>
    evaluate(
      "!!window.selfme?.updates&&!!document.querySelector('.composer textarea')",
    ),
  );
}
function checked(label: string) {
  checks.push(label);
  console.log(JSON.stringify({ check: label }));
}
try {
  await mkdir(data, { recursive: true });
  const project = path.join(scratch, "project");
  await mkdir(project);
  const projectId = randomUUID(),
    conversationId = randomUUID();
  const store = new Store(path.join(data, "selfme.sqlite"));
  store.putProject({
    id: projectId,
    name: "Update continuity",
    path: project,
    directories: [project],
    createdAt: new Date().toISOString(),
  });
  store.putConversation({
    id: conversationId,
    projectId,
    scopeId: projectId,
    cwd: project,
    threadId: null,
    nativeSessions: {},
    title: "Update continuity",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  store.close();
  await writeFile(
    path.join(data, "updates.json"),
    JSON.stringify({ autoDownload: false }),
  );
  const builder = createRequire(import.meta.url)(
    "electron-builder",
  ) as typeof import("electron-builder");
  const config = (await import(path.join(root, "electron-builder.config.mjs")))
    .default;
  await builder.build({
    projectDir: root,
    targets: builder.Platform.MAC.createTarget(
      ["zip"],
      builder.Arch[process.arch],
    ),
    publish: "never",
    config: {
      ...config,
      appId: identity,
      productName: metadata.productName,
      electronDist: path.join(root, "node_modules/electron/dist"),
      directories: { ...config.directories, output },
      extraMetadata: { version: targetVersion },
      publish: { provider: "generic", url: feed },
    },
  });
  zip = path.join(
    output,
    (await readdir(output)).find((f) => f.endsWith(".zip"))!,
  );
  manifest = await readFile(path.join(output, "latest-mac.yml"), "utf8");
  assert.match(
    manifest,
    new RegExp(`version: ${targetVersion.replaceAll(".", "\\.")}`),
  );
  // Both ends of this native-updater exercise are disposable. Direct
  // releases use the signed installer path and have their own smoke test.
  const baseline = path.join(scratch, "native-base");
  await builder.build({
    projectDir: root,
    targets: builder.Platform.MAC.createTarget(
      ["dir"],
      builder.Arch[process.arch],
    ),
    publish: "never",
    config: {
      ...config,
      appId: identity,
      productName: metadata.productName,
      electronDist: path.join(root, "node_modules/electron/dist"),
      directories: { ...config.directories, output: baseline },
      extraMetadata: { version: metadata.version },
      publish: null,
    },
  });
  await cp(
    path.join(
      baseline,
      process.arch === "arm64" ? "mac-arm64" : "mac",
      "SelfMe.app",
    ),
    installed,
    {
      recursive: true,
      verbatimSymlinks: true,
    },
  );
  await writeFile(
    path.join(installed, "Contents/Resources/app-update.yml"),
    `provider: generic\nurl: ${feed}\nupdaterCacheDirName: ${cacheName}\n`,
  );
  await execute("/usr/bin/codesign", ["--force", "--sign", "-", installed]);
  await execute("/usr/bin/codesign", [
    "--verify",
    "--deep",
    "--strict",
    installed,
  ]);
  await launch();
  await evaluate(
    "(()=>{const e=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'更新时保留的草稿');e.dispatchEvent(new Event('input',{bubbles:true}));})()",
  );
  await sleep(300);
  await settings();
  await until(async () => (await state()).status === "check-error");
  assert.equal((await state()).autoDownload, false);
  checked(
    "startup failure is visible without claiming the installed version is latest",
  );
  mode = "current";
  await click(".update-action");
  await until(async () => (await state()).status === "current");
  checked(
    "a real update feed confirms no newer version and retry recovers from network failure",
  );
  mode = "latest";
  await click(".update-action");
  await until(async () => (await state()).status === "available");
  assert.equal((await state()).version, targetVersion);
  await capture("update-available");
  await click(".update-notes-link");
  await until(() => evaluate("!!document.querySelector('.ui-dialog[open]')"));
  await click('[aria-label="关闭更新内容"]');
  await click(".update-action");
  await until(async () => (await state()).progress > 0);
  await capture("update-downloading");
  await evaluate(
    "[...document.querySelectorAll('.update-download button')].find(e=>e.textContent.includes('取消下载')).click()",
  );
  await until(async () => (await state()).status === "available");
  checked(
    "real ZIP transfer reports bytes and supports cancellation before retry",
  );
  mode = "corrupt";
  await click(".update-action");
  await until(async () => (await state()).status === "download-error", 120000);
  assert.match((await state()).error, /校验/);
  await capture("update-checksum-error");
  checked(
    "corrupted bytes fail native SHA-512 validation and cannot be installed",
  );
  mode = "latest";
  await click(".update-action");
  await until(async () => (await state()).status === "ready", 120000);
  await capture("update-ready");
  const transfers = downloads;
  await stop();
  const versionBefore = (
    await execute("/usr/libexec/PlistBuddy", [
      "-c",
      "Print :CFBundleShortVersionString",
      path.join(installed, "Contents/Info.plist"),
    ])
  ).stdout.trim();
  assert.equal(versionBefore, metadata.version);
  await launch();
  await settings();
  await until(async () => (await state()).status === "available");
  await click(".update-action");
  await until(async () => (await state()).status === "ready", 60000);
  assert.equal(downloads, transfers);
  checked(
    "normal quit does not install; reopening revalidates and reuses the verified native cache",
  );
  await click(".update-action");
  await until(() => evaluate("!!document.querySelector('[role=alertdialog]')"));
  await capture("update-restart-confirmation");
  await click('[role="alertdialog"] button[data-dialog-initial-focus]');
  assert.equal((await state()).status, "ready");
  await click(".update-action");
  await until(() => evaluate("!!document.querySelector('[role=alertdialog]')"));
  await click('[role="alertdialog"] .ui-button--primary');
  await until(
    async () =>
      child!.exitCode !== null || (await state()).status === "install-error",
    90000,
  );
  let nativeInstall: string;
  if (child!.exitCode === null) {
    assert.equal((await state()).status, "install-error");
    const snapshot = await evaluate<Snapshot>(
      "window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot)",
    );
    assert.ok(snapshot.projects.some((p) => p.id === projectId));
    assert.ok(snapshot.conversations.some((c) => c.id === conversationId));
    await click('.rail-item[aria-label="SelfMe"]');
    await until(() =>
      evaluate("!!document.querySelector('.composer textarea')"),
    );
    assert.equal(
      await evaluate("document.querySelector('.composer textarea').value"),
      "更新时保留的草稿",
    );
    await settings();
    await capture("update-native-install-error");
    nativeInstall =
      "native-signature-refusal-preserved-version-and-restored-core";
    checked(
      "native installation refusal retains the current app and restores its core, project and conversation",
    );
  } else {
    await stop();
    await launch();
    assert.equal((await state()).currentVersion, targetVersion);
    nativeInstall = "installed-and-reopened";
    checked(
      "native installer replaced only the isolated app and reopened its saved workspace",
    );
  }
  console.log(
    JSON.stringify({
      softwareUpdates: true,
      checks,
      nativeInstall,
      publicRelease: false,
      modelTasks: 0,
      isolatedData: true,
    }),
  );
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error));
  console.error(stderr.slice(-6000));
  throw error;
} finally {
  await stop();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await rm(path.join(os.homedir(), "Library/Caches", cacheName), {
    recursive: true,
    force: true,
  });
  await rm(path.join(os.homedir(), "Library/Caches", identity + ".ShipIt"), {
    recursive: true,
    force: true,
  });
  await rm(scratch, { recursive: true, force: true });
}
