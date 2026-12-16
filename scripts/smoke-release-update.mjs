import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  readdir,
  rm,
} from "node:fs/promises";
import path, { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { generateKeyPairSync, createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { DevTools } from "./ui-devtools.ts";
import {
  releaseConfig,
  directBuildEnvironment,
  assemble,
  source,
} from "./build-release.mjs";
import { signedNotes } from "./release-signing.mjs";
// Build a disposable predecessor with the current updater and an ephemeral
// release key. Its only feed points to this checkout's real candidate DMG.
// Neither the signing key nor test transport is part of the candidate.
assert.equal(process.platform, "darwin");
const root = path.resolve(import.meta.dirname, "..");
assert.equal(process.cwd(), root);
const qa = join(root, ".cache", "release-smoke");
await mkdir(qa, { recursive: true });
const version = JSON.parse(await readFile(join(root, "package.json"))).version;
const dir = join(root, "release/candidates", version);
const manifest = JSON.parse(await readFile(join(dir, "release-index.json")));
const cpu = process.argv[2] || process.arch;
const timeout = cpu === "x64" && process.arch === "arm64" ? 150000 : 35000;
assert.ok(["arm64", "x64"].includes(cpu));
await assemble(dir, source(), true);
const base = await mkdtemp(join(tmpdir(), "selfme-qa-update-"));
const target = join(
    base,
    "output",
    cpu === "x64" ? "mac" : "mac-arm64",
    "SelfMe.app",
  ),
  exe = join(target, "Contents/MacOS/SelfMe");
const profile = join(base, "TestProfile"),
  fixtures = join(base, "fixtures");
const installer = join(
  dir,
  "installers",
  manifest.files.find((f) => f.arch === cpu && f.platform === "darwin").name,
);
const sums = await readFile(join(dir, "installers", "SHA256SUMS"));
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pk = publicKey.export({ format: "der", type: "spki" }).toString("base64");
const copy = `## 简体中文

更新可在应用内完成。

### 软件更新

- 下载完成后可随时重启安装。
- 安装前将检查正在运行的任务。

<!-- selfme-details -->
### 仅供安装参考

## English

Download updates in SelfMe.

### Software updates

- Restart when you are ready.
- Check for active work before installing.

<!-- selfme-details -->
### Manual instructions`;
const body = signedNotes(manifest, copy, privateKey, pk);
const assets = [
  ...manifest.files,
  {
    name: "SHA256SUMS",
    bytes: sums.length,
    sha256: createHash("sha256").update(sums).digest("hex"),
  },
].map((f) => ({
  name: f.name,
  state: "uploaded",
  digest: "sha256:" + f.sha256,
  size: f.bytes,
  browser_download_url:
    manifest.repository + "/releases/download/v" + version + "/" + f.name,
}));
const feed = {
  version,
  revision: "7".repeat(40),
  fingerprint: "1".repeat(64),
  update: {
    draft: false,
    prerelease: false,
    assets,
    body,
    tag_name: "v" + version,
    published_at: "2026-12-17T00:00:00Z",
  },
};
let owned, bridge;
const match = () =>
  execFileSync("/bin/ps", ["-axww", "-o", "pid=,comm="], { encoding: "utf8" })
    .split("\n")
    .find((s) =>
      s
        .trim()
        .replace("/private/var/", "/var/")
        .endsWith(" " + exe.replace("/private/var/", "/var/")),
    )
    ?.trim()
    .split(/\s+/)[0];
async function until(cb, ms = timeout) {
  const start = Date.now();
  while (Date.now() < start + ms) {
    const res = await cb();
    if (res) return res;
    await delay(150);
  }
  throw Error("Timeout " + String(cb).slice(0, 155));
}
async function stop() {
  bridge?.close();
  bridge = null;
  if (owned && owned.exitCode === null && !owned.signalCode)
    owned.kill("SIGTERM");
  const pid = match();
  if (pid) process.kill(Number(pid), "SIGTERM");
  await until(() => !match(), 20000);
}
const query = (s) => bridge.evaluate(s);
const state = () => query("window.selfme.updates.read()");
const click = (sel) =>
  query("document.querySelector(" + JSON.stringify(sel) + ").click()");
const status = (s) =>
  until(async () => {
    const v = await state();
    if (v.status.endsWith("error"))
      throw Error(JSON.stringify([v.status, v.error, v.errorDetail]));
    return v.status === s;
  });
async function snap(selector, name) {
  await delay(370);
  const box = await query(
    "(()=>{const el=document.querySelector(" +
      JSON.stringify(selector) +
      ");const {x,y,width,height}=el.getBoundingClientRect();return {x,y,width,height,horz:el.scrollWidth-el.clientWidth}})()",
  );
  console.log(name, box);
  assert.ok(box.horz < 3);
  const shot = await bridge.request("Page.captureScreenshot", {
    format: "png",
    clip: {
      x: box.x - 4,
      y: box.y - 4,
      width: box.width + 8,
      height: box.height + 8,
      scale: 0.7,
    },
  });
  await writeFile(join(qa, name + ".png"), Buffer.from(shot.data, "base64"));
}
async function launch() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  owned = spawn(
    exe,
    [
      "--remote-debugging-port=" + port,
      "--remote-debugging-address=127.0.0.1",
      "--user-data-dir=" + profile,
      "--disable-backgrounding-occluded-windows",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
    ],
    {
      env: {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: base,
        TMPDIR: base,
        SELFME_DATA_DIR: profile,
        LANG: "zh_CN.UTF-8",
      },
      cwd: base,
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  owned.stderr.resume();
  const page = await until(async () => {
    assert.equal(owned.exitCode, null);
    assert.equal(owned.signalCode, null);
    try {
      const l = await (
        await fetch("http://127.0.0.1:" + port + "/json/list")
      ).json();
      return l.find(
        (t) =>
          t.type === "page" &&
          t.url.includes(
            "SelfMe.app/Contents/Resources/app.asar/dist/renderer/",
          ),
      );
    } catch {}
  });
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await once(socket, "open");
  bridge = new DevTools(socket);
  await until(() =>
    query("!!window.selfme && !!document.querySelector('.rail-settings')"),
  );
  await until(() =>
    query("!!document.querySelector('.update-notice-actions button')"),
  );
  await click(".update-notice-actions button");
  await until(() => query("!!document.querySelector('.update-action')"));
}
try {
  await mkdir(profile);
  await mkdir(fixtures);
  await writeFile(join(profile, "test-continuity"), "retain");
  await writeFile(
    join(fixtures, "boot.cjs"),
    `
 const fs=require('node:fs'), {Readable}=require('node:stream');
 global.fetch=async (url,opts)=>{
 if(url==='https://selfme.ai/release-state.json')return Response.json(${JSON.stringify(feed)});
 if(url===${JSON.stringify(assets.find((a) => a.name === path.basename(installer)).browser_download_url)}) {
   fs.appendFileSync(${JSON.stringify(join(base, "gets"))},'1');
   const stream=fs.createReadStream(${JSON.stringify(installer)},{signal:opts.signal,highWaterMark:262144});
   return new Response(Readable.toWeb(stream));
 }
 throw Error('Unexpected egress in isolated test')
 };
 require('./main.cjs')
 `,
  );
  const config = releaseConfig("darwin");
  directBuildEnvironment(process.env);
  const builder = (await import("node:module")).createRequire(import.meta.url)(
    "electron-builder",
  );
  config.extraMetadata = {
    version: "0.0.0",
    main: "dist/desktop/boot.cjs",
    selfmeDistribution: {
      ...config.extraMetadata.selfmeDistribution,
      updateKey: pk,
    },
  };
  config.files = [
    ...config.files,
    { from: fixtures, to: "dist/desktop", filter: ["boot.cjs"] },
  ];
  config.directories.output = join(base, "output");
  await builder.build({
    projectDir: root,
    targets: builder.Platform.MAC.createTarget(["dir"], builder.Arch[cpu]),
    publish: "never",
    config,
  });
  await launch();
  await status("available");
  console.log(
    "isolated test baseline",
    (await state()).currentVersion,
    "target",
    (await state()).version,
  );
  await query('window.selfme.preferences.setLanguage("zh-CN")');
  await snap(".update-settings", "settings");
  await click(".update-notes-link");
  await snap(".release-notes-dialog", "notes");
  assert.match(
    await query('document.querySelector(".release-notes-content").innerText'),
    /安装前/,
  );
  assert.doesNotMatch(
    await query('document.querySelector(".release-notes-content").innerText'),
    /Manual instructions|仅供安装参考|Software updates/,
  );
  await bridge.request("Emulation.setDeviceMetricsOverride", {
    width: 830,
    height: 560,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await snap(".release-notes-dialog", "notes-small");
  await query('window.selfme.preferences.setLanguage("en")');
  await query('window.selfme.setTheme("dark")');
  await snap(".release-notes-dialog", "notes-en");
  assert.match(
    await query('document.querySelector(".release-notes-content").innerText'),
    /Restart when/,
  );
  assert.doesNotMatch(
    await query('document.querySelector(".release-notes-content").innerText'),
    /Manual instructions|安装前/,
  );
  await query('window.selfme.preferences.setLanguage("zh-CN")');
  await query('window.selfme.setTheme("light")');
  await query(
    'document.querySelector(".release-notes-dialog .ui-icon-button").click()',
  );
  await bridge.request("Emulation.clearDeviceMetricsOverride");
  await click(".update-action");
  await until(async () => {
    const s = await state();
    return s.status === "downloading" && s.progress > 0;
  });
  await click(".update-download button");
  await status("available");
  console.log("cancelled, original running");
  await click(".update-action");
  await status("ready");
  await snap(".update-settings", "ready");
  await stop();
  await launch();
  await status("ready");
  assert.equal((await readFile(join(base, "gets"), "utf8")).length, 2);
  console.log("cache verified after normal quit");
  await click(".update-action");
  await until(() => query("!!document.querySelector('[role=alertdialog]')"));
  await click("[role=alertdialog] button[data-dialog-initial-focus]");
  await status("ready");
  await click(".update-action");
  await until(() => query("!!document.querySelector('[role=alertdialog]')"));
  await click("[role=alertdialog] .ui-button--primary");
  await until(async () => {
    if (owned.exitCode !== null || owned.signalCode) return true;
    const v = await state().catch(() => null);
    if (v && v.status.endsWith("error"))
      throw Error(JSON.stringify([v.status, v.error, v.errorDetail]));
  }, 195000);
  console.log("confirmed and exited");
  bridge.close();
  bridge = null;
  const pid = await until(() => match(), Math.max(timeout, 45000));
  await delay(6000);
  console.log("new app launched at exact path", pid);
  const installedVersion = execFileSync(
    "/usr/bin/plutil",
    [
      "-extract",
      "CFBundleShortVersionString",
      "raw",
      join(target, "Contents/Info.plist"),
    ],
    { encoding: "utf8" },
  ).trim();
  assert.equal(installedVersion, version);
  assert.equal(match(), pid);
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", target]);
  assert.equal(
    await readFile(join(profile, "test-continuity"), "utf8"),
    "retain",
  );
  await until(
    async () => !(await readdir(join(profile, "installer-cache"))).length,
    timeout,
  );
  console.log(
    "PASS: macOS " +
      cpu +
      " authentic " +
      version +
      " DMG; app replaced, reopened and payload removed, profile intact",
  );
} finally {
  await stop();
  if (!match()) await rm(base, { recursive: true, force: true });
}
