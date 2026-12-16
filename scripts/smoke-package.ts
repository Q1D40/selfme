import { distinctBrowserActivities } from "../apps/studio/src/conversation-activity-model.ts";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { createServer } from "node:net";
import { createServer as createHTTPServer } from "node:http";
import {
  mkdir,
  mkdtemp,
  copyFile,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { listPackage } from "@electron/asar";
import { verifyOrganizationUI } from "./organization-ui-check.ts";
import { verifyShellUI } from "./shell-ui-check.ts";
import { DevTools } from "./ui-devtools.ts";
import { publicReadPrompt } from "./public-research-approval.ts";
import { ownedToolName } from "../packages/contracts/src/tool-identity.ts";
import {
  apiSamples,
  builtinWorkbenches,
  businessExampleCorrection,
  businessSamples,
  campaignExampleChange,
  campaignSamples,
  interviewSamples,
  jobSamples,
  manualExampleUrl,
  studySamples,
  travelSamples,
} from "../packages/contracts/src/professional-workbench-catalog.ts";
import { cells, wordBody } from "../packages/engine/src/workflow-evidence.ts";
import { AGENT_TOOL_IDS } from "../packages/contracts/src/ui-services.ts";
import { Store } from "../packages/engine/src/store.ts";
import {
  voiceErrors,
  voiceSampleRate,
} from "../packages/contracts/src/voice-input.ts";
import type {
  CommandResult,
  CoreCommand,
  Reply,
  Snapshot,
  RunView,
} from "../packages/contracts/src/contracts.ts";

const execute = promisify(execFile);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const startedAt = Date.now();
if (process.platform !== "darwin") throw new Error("DMG 安装实测需要 macOS。");
const metadata = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };
const args = process.argv.slice(2);
const shellOnly = args.includes("--shell-only");
const voiceOnly = args.includes("--voice");
const fileCitations = args.includes("--file-citations");
const publicResearch = args.includes("--public-research");
// These checks exercise the installed UI and local resources without starting a model.
const needsAgent = !shellOnly && !voiceOnly && !fileCitations;
if (!needsAgent && args.filter((arg) => arg.startsWith("--")).length !== 1)
  throw new Error("离线验收请单独选择一种模式，不能与其他任务同时运行。");
const appDevelopment = args.includes("--app-development");
const apiIntegration = args.includes("--api-integration");
const jobApplication = args.includes("--job-application");
const studyPlanning = args.includes("--study-planning");
const browserTask = args.includes("--browser-task");
const releaseFunction = args.includes("--release-function");
const freeEngine = releaseFunction && args.includes("--free-engine");
let browserFixture: ReturnType<typeof createHTTPServer> | undefined;
const dmg = path.resolve(
  args.find((value) => !value.startsWith("--")) ||
    `release/candidates/${metadata.version}/installers/SelfMe-${metadata.version}-macOS-${process.arch}.dmg`,
);
await stat(dmg);
const translated = process.arch === "arm64" && dmg.endsWith("-x64.dmg");
const temporary = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-package-")),
);
const mount = path.join(temporary, "mount");
const installed = path.join(temporary, "Installed Apps", "SelfMe.app");
const data = path.join(temporary, "Data Store");
const project = path.join(temporary, "sample-project");
let projectId = "";
let cdpPort = 0;
let mounted = false;
let child: ChildProcess | null = null;
let bridge: DevTools | null = null;
let stderr = "";

async function stop(): Promise<void> {
  bridge?.close();
  bridge = null;
  const owned = child;
  if (!owned || owned.exitCode !== null || owned.signalCode !== null) {
    child = null;
    return;
  }
  const exited = once(owned, "exit");
  owned.kill("SIGTERM");
  let timer: NodeJS.Timeout | undefined;
  try {
    const graceful = await Promise.race([
      exited.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), 20000);
      }),
    ]);
    clearTimeout(timer);
    if (!graceful) {
      try {
        if (owned.pid) process.kill(-owned.pid, "SIGKILL");
      } catch {
        /* May already have exited. */
      }
      await Promise.race([
        exited,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(new Error("测试应用未能退出，不能继续重开或清理数据。")),
            5000,
          );
        }),
      ]);
    }
    child = null;
  } finally {
    clearTimeout(timer);
  }
}

async function launch(): Promise<void> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  cdpPort = port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SELFME_DATA_DIR: data,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    ...(releaseFunction && {
      npm_config_cache: path.join(temporary, "empty-npm-cache"),
    }),
    ...(freeEngine && { REA_ANALYSIS_PROVIDER: "ghidra" }),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SELFME_RENDERER_URL;
  delete env.SELFME_CODEX_PATH;
  child = spawn(
    path.join(installed, "Contents/MacOS/SelfMe"),
    [
      `--remote-debugging-port=${port}`,
      "--remote-debugging-address=127.0.0.1",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      ...(voiceOnly
        ? [
            "--use-fake-device-for-media-stream",
            "--autoplay-policy=no-user-gesture-required",
          ]
        : []),
    ],
    {
      cwd: temporary,
      env,
      detached: true,
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  child.stderr?.on("data", (chunk) => {
    stderr = (stderr + String(chunk)).slice(-14000);
  });
  let target: { webSocketDebuggerUrl: string } | undefined;
  const deadline = Date.now() + (translated ? 150000 : 35000);
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error("安装的应用提前退出：" + stderr);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = (await response.json()) as Array<{
        type: string;
        url: string;
        webSocketDebuggerUrl: string;
      }>;
      target = targets.find(
        (item) => item.type === "page" && item.url.startsWith("file:"),
      );
      if (target) break;
    } catch {
      /* Startup has not opened the owned endpoint yet. */
    }
    await sleep(200);
  }
  assert.ok(target, "打包后的窗口未启动。" + stderr);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open");
  bridge = new DevTools(socket);
  // Only this isolated QA window may be foregrounded. An occluded renderer
  // can suspend requestAnimationFrame even while its IPC remains responsive.
  await bridge.request("Page.bringToFront");
  if (translated) {
    const deadline = Date.now() + 60000;
    while (!(await bridge.evaluate("!!window.selfme"))) {
      if (Date.now() >= deadline) throw Error("转译窗口未加载预加载桥。");
      await sleep(200);
    }
  }
  const ui = await bridge.evaluate<{
    url: string;
    preload: boolean;
    mounted: boolean;
  }>(
    "({url:location.href,preload:!!window.selfme,mounted:!!document.querySelector('main.workspace')})",
  );
  assert.ok(
    ui.url.includes("app.asar/dist/renderer/index.html"),
    "必须从生产 ASAR 的 file: 页面启动，不能依赖 Vite。",
  );
  assert.ok(ui.preload, "生产预加载桥未加载。");
  const readyDeadline = Date.now() + 20000;
  for (;;) {
    const snapshot = await current();
    const tool = publicResearch ? snapshot.tools?.minimax : snapshot.tool;
    if (
      (!needsAgent || tool?.status === "ready") &&
      (await bridge.evaluate<boolean>(
        "!!document.querySelector('main.workspace')",
      ))
    )
      break;
    if (needsAgent && tool?.status === "unavailable")
      throw new Error("打包后的本机 CLI 连接失败：" + tool.error);
    if (Date.now() > readyDeadline)
      throw new Error(
        (needsAgent && tool?.status !== "ready"
          ? "打包后的本机 CLI 初始化超时。"
          : "打包后的界面初始化超时。") + stderr,
      );
    await sleep(200);
  }
  console.log(
    JSON.stringify({
      phase: "installed-started",
      fileProtocol: true,
      asar: true,
      isolatedData: true,
      minimalPath: true,
      cdpPort: port,
    }),
  );
}

async function command(command: CoreCommand): Promise<CommandResult> {
  assert.ok(bridge);
  const reply = await bridge.evaluate<Reply<CommandResult>>(
    `window.selfme.send(${JSON.stringify(command)})`,
  );
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}
async function current(): Promise<Snapshot> {
  return (await command({ type: "snapshot" })).snapshot;
}
async function untilUI(expression: string) {
  const deadline = Date.now() + (translated ? 60000 : 15000);
  while (Date.now() < deadline) {
    if (await bridge!.evaluate(expression)) return;
    await sleep(50);
  }
  if (process.env.SELFME_REVIEW_DIR) {
    await bridge!.capture(
      path.join(process.env.SELFME_REVIEW_DIR, "installed-browser-failed.png"),
    );
    console.error(
      JSON.stringify({
        browser: (await current()).browser,
        ui: await bridge!.evaluate(
          "({text:document.querySelector('.app-settings-page')?.textContent, row:document.querySelectorAll('.browser-settings .ui-setting-row').length})",
        ),
      }),
    );
  }
  throw Error("安装包浏览器界面未就绪：" + expression);
}
async function until(
  runId: string,
  predicate: (run: RunView) => boolean,
  timeout = 240000,
): Promise<RunView> {
  const deadline = Date.now() + timeout;
  let previous = "";
  while (Date.now() < deadline) {
    const run = (await current()).runs.find((value) => value.id === runId)!;
    assert.ok(run);
    const state = `${run.status}:${run.activity.label}`;
    if (state !== previous) {
      previous = state;
      console.log(JSON.stringify({ phase: "progress", runId, state }));
    }
    if (predicate(run)) return run;
    if (
      run.prompts.length ||
      ["failed", "paused", "recoverable", "awaiting_input"].includes(run.status)
    )
      throw new Error(
        `${run.status}: ${run.error || run.summary || run.prompts.map((value) => value.title).join("；")}`,
      );
    await sleep(350);
  }
  throw new Error("安装包中的真实 CLI 验证超时。");
}

async function finishPublicWorkflow(runId: string) {
  for (;;) {
    const run = await until(
      runId,
      (value) => value.status === "completed" || value.prompts.length > 0,
      900000,
    );
    if (run.status === "completed") return;
    for (const prompt of run.prompts) {
      const workflow =
        !prompt.command &&
        ownedToolName(prompt.operation?.name ?? prompt.summary) ===
          "selfme_workflow";
      assert.ok(
        publicReadPrompt(prompt, run.items) || workflow,
        "Unexpected permission during public research: " + prompt.title,
      );
      const once = prompt.choices?.find((choice) => choice.kind === "once");
      assert.ok(!prompt.choices?.length || once);
      await command({
        type: "prompt.answer",
        runId,
        promptId: prompt.id,
        ...(once ? { decisionKey: once.key } : { decision: "accept" as const }),
        commandId: randomUUID(),
      });
    }
  }
}

async function finishCampaign(runId: string) {
  for (;;) {
    const run = await until(
      runId,
      (view) => view.status === "completed" || view.prompts.length > 0,
      420000,
    );
    if (run.status === "completed") return run;
    for (const prompt of run.prompts) {
      const tool = ownedToolName(prompt.operation?.name ?? prompt.summary);
      assert.ok(
        !prompt.command &&
          (tool === "selfme_workflow" || publicReadPrompt(prompt, run.items)),
        `Unexpected campaign permission: ${prompt.operation?.kind ?? prompt.kind} ${prompt.operation?.name ?? prompt.title} ${prompt.summary ?? ""}`,
      );
      const once = prompt.choices?.find((choice) => choice.kind === "once");
      assert.ok(!prompt.choices?.length || once);
      await command({
        type: "prompt.answer",
        runId,
        promptId: prompt.id,
        ...(once ? { decisionKey: once.key } : { decision: "accept" }),
        commandId: randomUUID(),
      });
    }
  }
}

async function finishPrivateWorkbench(runId: string) {
  for (;;) {
    const run = await until(
      runId,
      (view) => view.status === "completed" || view.prompts.length > 0,
      420000,
    );
    if (run.status === "completed") return run;
    for (const prompt of run.prompts) {
      const tool = ownedToolName(prompt.operation?.name ?? prompt.summary);
      assert.ok(
        !prompt.command &&
          [
            "selfme_workflow",
            "selfme_capabilities",
            "selfme_capability_read",
          ].includes(tool ?? ""),
        `Unexpected source-analysis permission: ${prompt.operation?.kind ?? prompt.kind} ${prompt.operation?.name ?? prompt.title} ${prompt.summary ?? ""}`,
      );
      const once = prompt.choices?.find((choice) => choice.kind === "once");
      assert.ok(!prompt.choices?.length || once);
      await command({
        type: "prompt.answer",
        runId,
        promptId: prompt.id,
        ...(once ? { decisionKey: once.key } : { decision: "accept" }),
        commandId: randomUUID(),
      });
    }
  }
}

async function startWorkbenchSample(
  id: string,
  name: string,
  members: string[],
  scope?: string[],
  finish?: (runId: string) => Promise<RunView>,
) {
  const preset = builtinWorkbenches.find((workbench) => workbench.id === id);
  assert.ok(preset && "workflow" in preset);
  const config = (await current()).toolSettings?.codex;
  const model = config?.models.find(
    (entry) => entry.value === config.effective?.model,
  );
  if (model?.efforts?.some((option) => option.value === "low"))
    await command({
      type: "tool.defaults",
      id: "codex",
      defaults: { model: "inherit", effort: "low", speed: "inherit" },
    });
  projectId = (
    await command({
      type: "project.create",
      name,
      directories: [project],
      commandId: randomUUID(),
    })
  ).projectId!;
  const newChat =
    "document.querySelector(" +
    JSON.stringify('button[aria-label="在' + name + '中新建对话"]') +
    ")";
  await untilUI("!!" + newChat);
  await bridge!.evaluate(newChat + ".click()");
  await bridge!.evaluate(
    "document.querySelector('.activity-rail [data-sidebar-view=workbenches]').click()",
  );
  const card = "document.querySelector('[data-workbench-id=" + id + "]')";
  await untilUI("!!" + card);
  await bridge!.evaluate(card + ".click()");
  await untilUI(
    "document.querySelectorAll('dialog[open] [data-workbench-flow] li').length === " +
      preset.workflow.length,
  );
  assert.deepEqual(
    await bridge!.evaluate(
      "Array.from(document.querySelectorAll('dialog[open] [data-workbench-member]'), el => el.dataset.workbenchMember)",
    ),
    members,
  );
  await bridge!.evaluate(
    "document.querySelector('[data-workbench-use=" + id + "]').click()",
  );
  await untilUI(
    "!!document.querySelector('.workbench-sample-action:not([disabled])')",
  );
  await bridge!.evaluate(
    "document.querySelector('.workbench-sample-action').click()",
  );
  await untilUI(
    "document.querySelector('.composer textarea')?.value === " +
      JSON.stringify(preset.exampleTask["zh-CN"]),
  );
  await untilUI(
    "!!document.querySelector('.composer .send-button:not([disabled])')",
  );
  await bridge!.evaluate(
    "document.querySelector('.composer .send-button').click()",
  );
  await untilUI("!!document.querySelector('[data-conversation-id]')");
  const run = (await current()).runs.find(
    (r) => r.projectId === projectId && r.goal === preset.exampleTask["zh-CN"],
  );
  assert.ok(
    run,
    "The installed app should send the actual sample from the selected project",
  );
  const finished = finish
    ? await finish(run.id)
    : await until(run.id, (r) => r.status === "completed", 900000);
  const job = (await current()).workbenchAssignments?.find(
    (assignment) => assignment.conversationId === run.conversationId,
  );
  assert.ok(
    job && job.scope.every((step) => job.records[step]?.state === "done"),
    JSON.stringify(job?.records ?? finished.summary),
  );
  assert.deepEqual(job.scope, scope ?? preset.workflow.map((step) => step.id));
  return { run, finished, job };
}

async function assertNoFinderMetadata(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    assert.notEqual(
      entry.name,
      ".DS_Store",
      `发布应用包含 Finder 元数据：${filename}`,
    );
    // Framework links can point outside the installed bundle; inspect real directories only.
    if (entry.isDirectory()) await assertNoFinderMetadata(filename);
  }
}

try {
  await mkdir(mount);
  await mkdir(path.dirname(installed));
  await mkdir(project);
  if (!appDevelopment && !apiIntegration && !jobApplication && !studyPlanning) {
    await writeFile(
      path.join(project, "package.json"),
      JSON.stringify({ name: "packaged-smoke", private: true, type: "module" }),
    );
    await writeFile(
      path.join(project, "sum.js"),
      "export const sum = (a, b) => a - b;\n",
    );
    await writeFile(
      path.join(project, "sum.test.js"),
      "import {test} from 'node:test';import assert from 'node:assert/strict';import {sum} from './sum.js';test('sum',()=>{assert.equal(sum(2,3),5);assert.equal(sum(-2,3),1)});\n",
    );
    await writeFile(
      path.join(project, "README.md"),
      "# Packaged Smoke\n\n本地求和检查。\n",
    );
  }
  await execute("hdiutil", ["verify", dmg]);
  await execute("hdiutil", [
    "attach",
    "-nobrowse",
    "-readonly",
    "-mountpoint",
    mount,
    dmg,
  ]);
  mounted = true;
  await execute("ditto", [path.join(mount, "SelfMe.app"), installed]);
  await execute("hdiutil", ["detach", mount]);
  mounted = false;
  await execute("codesign", ["--verify", "--deep", "--strict", installed]);
  const resources = path.join(installed, "Contents", "Resources");
  assert.ok(
    !(await readdir(resources)).includes("default_app.asar"),
    "发布应用仍包含 Electron 默认示例。",
  );
  await assertNoFinderMetadata(installed);
  const { stdout: plistJSON } = await execute("plutil", [
    "-convert",
    "json",
    "-o",
    "-",
    path.join(installed, "Contents", "Info.plist"),
  ]);
  const plist = JSON.parse(plistJSON) as {
    ElectronAsarIntegrity?: Record<string, unknown>;
    NSMicrophoneUsageDescription?: string;
  };
  assert.ok(
    plist.ElectronAsarIntegrity &&
      typeof plist.ElectronAsarIntegrity === "object" &&
      !Array.isArray(plist.ElectronAsarIntegrity),
    "发布应用缺少 ASAR 完整性清单。",
  );
  assert.ok(
    Object.hasOwn(plist.ElectronAsarIntegrity, "Resources/app.asar"),
    "完整性清单缺少真实 app.asar。",
  );
  assert.ok(
    !Object.keys(plist.ElectronAsarIntegrity).some(
      (entry) =>
        path.posix.basename(entry.replaceAll("\\", "/")) === "default_app.asar",
    ),
    "完整性清单仍引用已废弃的 Electron 默认示例。",
  );
  const installedArchive = path.join(installed, "Contents/Resources/app.asar");
  if (process.env.SELFME_EXPECT_ASAR) {
    assert.deepEqual(
      await readFile(installedArchive),
      await readFile(path.resolve(process.env.SELFME_EXPECT_ASAR)),
      "安装包内容与指定的应用构建不一致。",
    );
  }
  const entries = listPackage(installedArchive, { isPack: false });
  assert.ok(entries.some((entry) => entry.endsWith("/dist/desktop/core.cjs")));
  assert.ok(entries.some((entry) => entry.includes("/node_modules/zod/")));
  assert.ok(entries.some((entry) => entry.includes("/node_modules/ajv/")));
  assert.ok(
    !entries.some(
      (entry) =>
        path.posix.basename(entry.replaceAll("\\", "/")) === ".DS_Store",
    ),
    "app.asar 仍包含 Finder 元数据。",
  );
  assert.ok(
    !entries.some(
      (entry) =>
        /^\/(?:src|tests|scripts|\.review)\//.test(entry) ||
        entry.endsWith(".map"),
    ),
    "测试源码或调试产物不应进入应用包。",
  );
  await launch();
  if (
    !voiceOnly &&
    !appDevelopment &&
    !apiIntegration &&
    !jobApplication &&
    !studyPlanning
  ) {
    // Keep Chromium input scoped to the QA renderer when macOS leaves its window unfocused.
    await bridge!.request("Emulation.setFocusEmulationEnabled", {
      enabled: true,
    });
    await verifyShellUI({
      evaluate: (expression) => bridge!.evaluate(expression),
      pointerMove: (x, y) => bridge!.pointerMove(x, y),
      pointerClick: (x, y) => bridge!.pointerClick(x, y),
      capture: process.env.SELFME_REVIEW_DIR
        ? async (name) => {
            const directory = path.resolve(process.env.SELFME_REVIEW_DIR!);
            await mkdir(directory, { recursive: true });
            await bridge!.capture(path.join(directory, `${name}.png`));
          }
        : undefined,
    });
    await bridge!.request("Emulation.setFocusEmulationEnabled", {
      enabled: false,
    });
  }
  if (voiceOnly) {
    assert.ok(plist.NSMicrophoneUsageDescription);
    assert.ok(
      entries.some((entry) => entry.endsWith("/dist/desktop/voice-worker.cjs")),
    );
    const worklet = entries.find((entry) =>
      /\/assets\/voice-capture-worklet-[^/]+\.js$/.test(entry),
    );
    assert.ok(worklet, "The packaged renderer is missing its audio processor");
    const capture = await bridge!.evaluate<{
      size: number;
      level: number;
      tracks: number;
    }>(`(async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const tracks = stream.getAudioTracks();
      tracks.forEach(track => track.stop());
      const context = new AudioContext();
      try {
        await context.audioWorklet.addModule(new URL(${JSON.stringify("./assets/" + path.posix.basename(worklet))}, location.href));
        const processor = new AudioWorkletNode(context, "selfme-voice-capture");
        const tone = context.createOscillator();
        tone.connect(processor).connect(context.destination);
        const frame = new Promise(resolve => {
          const timer = setTimeout(() => resolve({ size: 0, level: 0, tracks: tracks.length }), 2500);
          processor.port.onmessage = ({ data }) => {
            if (data.type !== "audio") return;
            clearTimeout(timer);
            resolve({ size: data.pcm.byteLength, level: data.level, tracks: tracks.length });
          };
        });
        tone.start();
        await context.resume();
        return await frame;
      } finally { await context.close(); }
    })()`);
    assert.equal(capture.tracks, 1);
    assert.equal(capture.size, (voiceSampleRate * 2) / 10);
    assert.ok(
      capture.level > 0.1,
      "The microphone level should reflect actual input samples",
    );

    async function speech(voice: string, words: string) {
      const aiff = path.join(temporary, `${voice}-voice-test.aiff`);
      const wav = path.join(temporary, `${voice}-voice-test.wav`);
      await execute("/usr/bin/say", ["-v", voice, "-o", aiff, words]);
      await execute("/usr/bin/afconvert", [
        "-f",
        "WAVE",
        "-d",
        "LEI16@16000",
        "-c",
        "1",
        aiff,
        wav,
      ]);
      const file = await readFile(wav);
      assert.equal(file.toString("ascii", 0, 4), "RIFF");
      for (let offset = 12; offset + 8 <= file.length;) {
        const size = file.readUInt32LE(offset + 4);
        if (size && file.toString("ascii", offset, offset + 4) === "data") {
          const encoded = file
            .subarray(offset + 8, offset + 8 + size)
            .toString("base64");
          return `Uint8Array.from(atob(${JSON.stringify(encoded)}), value => value.charCodeAt(0))`;
        }
        offset += 8 + size + (size % 2);
      }
      throw new Error("The synthetic voice fixture is missing PCM");
    }
    function transcribe(audio: string, waitForText = false) {
      return bridge!.evaluate<{
        reply: Reply<string>;
        previews: string[];
      }>(`(async () => {
        const host = window.selfme.voiceInput;
        const id = crypto.randomUUID();
        const samples = ${audio};
        const previews = [];
        const unsubscribe = host.subscribe(event => {
          if (event.id === id && event.type === "text") previews.push(event.text + event.partial);
        });
        try {
          const ready = await host.start(id);
          if (!ready.ok) return { reply: ready, previews };
          for (let offset = 0; offset < samples.length; offset += 3200)
            host.write(id, samples.subarray(offset, Math.min(samples.length, offset + 3200)));
          if (${waitForText}) {
            const deadline = Date.now() + 5000;
            while (!previews.some(Boolean) && Date.now() < deadline)
              await new Promise(resolve => setTimeout(resolve, 20));
          }
          const beforeStop = previews.slice();
          return { reply: await host.finish(id), previews: beforeStop };
        } finally {
          unsubscribe();
          await host.cancel(id);
        }
      })()`);
    }
    const { reply: quiet } = await transcribe("new Uint8Array(16_000)");
    assert.ok(!quiet.ok);
    assert.equal(quiet.error, voiceErrors.quiet);
    const hum = await transcribe(`(() => {
      const samples = new Int16Array(16_000);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i * (2 * Math.PI * 110 / 16000)) * 1600;
      return new Uint8Array(samples.buffer);
    })()`);
    assert.deepEqual(
      hum.reply,
      quiet,
      "A recording with no speech should not produce text",
    );
    assert.equal(
      await bridge!.evaluate(`(async () => {
      const host = window.selfme.voiceInput;
      const id = crypto.randomUUID();
      const ready = await host.start(id);
      if (!ready.ok) throw new Error(ready.error);
      host.write(id, new Uint8Array(3200));
      await host.cancel(id);
      return (await host.finish(id)).cancelled;
    })()`),
      true,
    );
    const started = Date.now();
    const results: string[] = [];
    const phrases = [
      [
        "Samantha",
        "Review the draft and send the updated notes to the team.",
        /review the draft.*updated notes.*team/i,
      ],
      [
        "Tingting",
        "我们先整理这周的开发进度，然后检查语音输入有没有问题。",
        /开发进度.*语音输入有没有问题/,
      ],
    ] as const;
    for (const [voice, words, expected] of phrases) {
      const sample = await speech(voice, words);
      const { reply, previews } = await transcribe(sample, true);
      assert.ok(
        previews.some(Boolean),
        "Recognition should produce text before the user stops speaking",
      );
      assert.ok(reply.ok, !reply.ok ? reply.error : "");
      assert.match(reply.value, expected);
      results.push(reply.value);
    }
    assert.ok(
      await bridge!.evaluate(`!!document.querySelector(".voice-input-button")`),
    );
    console.log(
      JSON.stringify({
        phase: "installed-live-dictation",
        milliseconds: Date.now() - started,
        text: results,
      }),
    );
  } else if (fileCitations) {
    // Replay saved replies from a different installation. This exercises the shared
    // conversation UI and real preview IPC without asking providers to spend tokens.
    await stop();
    const store = new Store(path.join(data, "selfme.sqlite"));
    const createdAt = new Date(Date.now() - 60_000).toISOString();
    const paths = travelSamples.map(
      (file) =>
        "/previous-install/SelfMe.app/Contents/Resources/app.asar.unpacked/dist/" +
        file.path.slice("resources/".length),
    );
    const refs = paths
      .map(
        (file) =>
          ":codex-file-citation{path=" +
          JSON.stringify(file) +
          ' purpose="source"}',
      )
      .join("　");
    const projectId = "saved-file-sources";
    try {
      store.putProject({
        id: projectId,
        name: "回复中的资料",
        path: project,
        createdAt,
      });
      for (const toolId of AGENT_TOOL_IDS) {
        const conversationId = "sources-" + toolId,
          id = "run-" + toolId;
        const goal = "核对附件 · " + toolId;
        store.putConversation({
          id: conversationId,
          projectId,
          toolId,
          title: goal,
          threadId: null,
          createdAt,
          updatedAt: createdAt,
        });
        store.putRun({
          id,
          projectId,
          conversationId,
          toolId,
          cwd: project,
          goal,
          revision: 1,
          status: "completed",
          threadId: null,
          turnId: null,
          createdAt,
          updatedAt: createdAt,
          summary: "已核对。",
          error: null,
          continuationCount: 0,
          emptyContinuations: 0,
          question: null,
          prompts: [],
          handoff: null,
        });
        store.putInput({
          id: "input-" + toolId,
          runId: id,
          text: goal,
          kind: "goal",
          revision: 1,
          delivery: "delivered",
          createdAt,
          sampleMaterials: travelSamples,
        });
        const text =
          "核对完成 · " +
          toolId +
          "\n\n" +
          refs +
          "\n\n[住宿原件](<" +
          paths[0] +
          '>)　:codex-file-citation{path="/other/未附上的文件.pdf" purpose="source"}';
        store.putItem(
          id,
          "turn-" + toolId,
          {
            id: "reply-" + toolId,
            type: "agentMessage",
            status: "completed",
            text,
          },
          true,
        );
      }
    } finally {
      store.close();
    }
    await launch();
    await untilUI(
      "!!document.querySelector('[data-project-id=saved-file-sources]')",
    );
    await bridge!.evaluate(
      "document.querySelector('[data-project-id=saved-file-sources][aria-expanded=false]')?.click()",
    );
    const reply = "document.querySelector('.assistant-message .markdown')";
    for (const toolId of AGENT_TOOL_IDS) {
      const row =
        "document.querySelector('[data-conversation-id=sources-" +
        toolId +
        "]')";
      await untilUI("!!" + row);
      await bridge!.evaluate(row + ".click()");
      await untilUI(
        reply + "?.textContent.includes('核对完成 · " + toolId + "')",
      );
      const content = await bridge!.evaluate<string>(reply + ".textContent");
      assert.doesNotMatch(
        content,
        /codex-file-citation|previous-install|app\.asar|purpose=/,
      );
      assert.match(content, /未附上的文件\.pdf/);
      const buttons = reply + ".querySelectorAll('button.message-file-source')";
      assert.deepEqual(
        await bridge!.evaluate(
          "Array.from(" + buttons + ", node => node.textContent)",
        ),
        [...travelSamples.map((file) => file.label), "住宿原件"],
      );
      for (const index of [0, 1, 2]) {
        await bridge!.evaluate(buttons + "[" + index + "].click()");
        await untilUI(
          index === 1
            ? "document.querySelector('.preview-slot .resource-image img')?.naturalWidth > 0"
            : "document.querySelector('.preview-slot .resource-pdf .textLayer')?.textContent.includes('360')",
        );
        await bridge!.evaluate(
          "document.querySelector('.preview-slot [aria-selected=true]').closest('.preview-tab').querySelector('.preview-tab-close').click()",
        );
        await untilUI(
          "!document.querySelector('.preview-slot [aria-selected=true]')",
        );
      }
    }
    console.log(
      "Saved replies verified in the installed app for " +
        AGENT_TOOL_IDS.join(", ") +
        ": native citations, Markdown links, PDF text and image pixels.",
    );
  } else if (publicResearch) {
    const added = await command({
      type: "project.create",
      name: "公开来源实测",
      directories: [project],
      commandId: randomUUID(),
    });
    projectId = added.projectId!;
    const url = "https://todomvc.com/examples/react/dist/";
    const started = await command({
      type: "conversation.start",
      projectId,
      toolId: "minimax",
      commandId: randomUUID(),
      text:
        "请用 SelfMe 的公开网页读取工具读 " +
        url +
        "，核对页面有没有 todos 标题，在对话里回复。只读，无需操作网页。",
    });
    const deadline = Date.now() + 195000;
    let finished: RunView;
    for (;;) {
      const run = await until(
        started.runId!,
        (value) => value.status === "completed" || value.prompts.length > 0,
        deadline - Date.now(),
      );
      if (run.status === "completed") {
        finished = run;
        break;
      }
      for (const p of run.prompts) {
        assert.ok(
          publicReadPrompt(p, run.items),
          "Unexpected permission in a public read: " + p.title,
        );
        const once = p.choices?.find((choice) => choice.kind === "once");
        assert.ok(!p.choices?.length || once);
        await command({
          type: "prompt.answer",
          runId: run.id,
          promptId: p.id,
          ...(once
            ? { decisionKey: once.key }
            : { decision: "accept" as const }),
          commandId: randomUUID(),
        });
      }
    }
    const verified = finished.items.some((item) => {
      const raw = JSON.parse(item.details);
      if (item.status !== "completed" || raw.source !== "selfme.web")
        return false;
      const page = JSON.parse(raw.contentItems[0].text);
      return (
        page.url === url &&
        page.transport === "rendered" &&
        page.sourceKind === "page" &&
        /^todos$/im.test(page.snapshot)
      );
    });
    assert.ok(
      verified,
      "The packaged main process and core did not return the rendered original",
    );
    const browser = (await current()).browser!;
    assert.equal(browser.status, "idle");
    assert.equal(browser.pages.length, 0);
    console.log(
      JSON.stringify({
        packagedPublicRead: true,
        transport: "rendered",
        externalBrowser: "idle",
        pages: 0,
      }),
    );
  } else if (releaseFunction) {
    const recipe = path.join(
      resources,
      "app.asar.unpacked/dist/capabilities/plugins/software-engineering/rea",
    );
    for (const name of ["package.json", "npm-shrinkwrap.json"])
      await stat(path.join(recipe, name));
    const source = path.join(temporary, "pricing.c");
    await writeFile(
      source,
      "int ticket_total(int n){return n>0 ? n*7+3 : 0;} int main(void){return ticket_total(2);}",
    );
    await execute("cc", ["-O0", source, "-o", path.join(project, "ticket")]);
    await rm(source);
    projectId = (
      await command({
        type: "project.create",
        name: "计价程序核对",
        directories: [project],
        commandId: randomUUID(),
      })
    ).projectId!;
    const run = (
      await command({
        type: "conversation.start",
        projectId,
        workbenchId: "rea",
        toolId: "codex",
        commandId: randomUUID(),
        text: "请用 SelfMe 的本机分析工具核对本项目自有程序 ticket 的 ticket_total 函数，交接正数和零的计价规则。保留实际反编译的函数出处并记到工作台，供我复核。只需静态检查。",
      })
    ).runId!;
    const seen = new Set<string>();
    for (;;) {
      const state = await until(
        run,
        (r) => r.status === "completed" || r.prompts.length > 0,
        freeEngine ? 75 * 60_000 : 300000,
      );
      if (state.status === "completed") break;
      const p = state.prompts[0];
      assert.ok(
        (p.releaseSetup === "rea" ||
          (freeEngine && p.releaseSetup === "engine")) &&
          !seen.has(p.releaseSetup),
        "Unexpected request in the isolated package smoke",
      );
      seen.add(p.releaseSetup);
      await command({
        type: "prompt.answer",
        runId: run,
        promptId: p.id,
        decision: "accept",
        commandId: randomUUID(),
      });
    }
    const job = (await current()).workbenchAssignments?.find(
      (j) => j.createdRunId === run,
    );
    const fn = job?.records.inspect?.functions?.[0];
    assert.ok(
      fn?.procedure && fn.excerpt.includes("7"),
      "The packaged workbench did not keep original pseudocode for the pricing function",
    );
    if (freeEngine) {
      assert.match(fn.provider, /ghidra/i);
      assert.ok(
        seen.has("engine"),
        "The fresh installation must request setup of the free engine",
      );
    }
    const { verifyReleaseInspection } =
      await import("../packages/engine/src/reconstruction-evidence.ts");
    await verifyReleaseInspection(
      project,
      [fn.report, fn.file],
      fn.excerpt.trim().split("\n")[0],
      true,
      fn.procedure,
      true,
    );
    console.log(
      JSON.stringify({
        phase: "installed-release-function",
        provider: fn.provider,
        procedure: fn.procedure,
        setupPrompts: seen.size,
      }),
    );
  } else if (args.includes("--comparison")) {
    const preset = builtinWorkbenches.find(
      (w) => w.id === "competitive-research",
    )!;
    const configuration = (await current()).toolSettings?.codex;
    const model = configuration?.models.find(
      (entry) => entry.value === configuration.effective?.model,
    );
    if (model?.efforts?.some((option) => option.value === "low")) {
      // Keep this preference in the isolated QA store.
      await command({
        type: "tool.defaults",
        id: "codex",
        defaults: { model: "inherit", effort: "low", speed: "inherit" },
      });
    }
    projectId = (
      await command({
        type: "project.create",
        name: "竞品研究实测",
        directories: [project],
        commandId: randomUUID(),
      })
    ).projectId!;
    const newChat =
      "document.querySelector('button[aria-label=\"在竞品研究实测中新建对话\"]')";
    await untilUI("!!" + newChat);
    await bridge!.evaluate(newChat + ".click()");
    await bridge!.evaluate(
      "document.querySelector('.activity-rail [data-sidebar-view=workbenches]').click()",
    );
    await untilUI(
      "!!document.querySelector('[data-workbench-id=competitive-research]')",
    );
    await bridge!.evaluate(
      "document.querySelector('[data-workbench-id=competitive-research]').click()",
    );
    await untilUI(
      "document.querySelectorAll('dialog[open] [data-workbench-flow] li').length === 4",
    );
    assert.deepEqual(
      await bridge!.evaluate(
        "Array.from(document.querySelectorAll('dialog[open] [data-workbench-member]'), el => el.dataset.workbenchMember)",
      ),
      ["source-research", "comparison-research", "research", "evaluation"],
    );
    await bridge!.evaluate(
      "document.querySelector('[data-workbench-use=competitive-research]').click()",
    );
    await untilUI(
      "!!document.querySelector('.workbench-sample-action:not([disabled])')",
    );
    await bridge!.evaluate(
      "document.querySelector('.workbench-sample-action').click()",
    );
    await untilUI(
      "document.querySelector('.composer textarea')?.value === " +
        JSON.stringify(preset.exampleTask["zh-CN"]),
    );
    assert.equal(
      await bridge!.evaluate(
        "document.querySelectorAll('[data-composer-sample-material]').length",
      ),
      0,
    );
    await untilUI(
      "!!document.querySelector('.composer .send-button:not([disabled])')",
    );
    await bridge!.evaluate(
      "document.querySelector('.composer .send-button').click()",
    );
    await untilUI("!!document.querySelector('[data-conversation-id]')");
    const run = (await current()).runs.find(
      (r) =>
        r.projectId === projectId && r.goal === preset.exampleTask["zh-CN"],
    );
    assert.ok(run, "The sample must start in the selected QA project");
    await finishPublicWorkflow(run.id);
    const job = (await current()).workbenchAssignments?.find(
      (j) => j.conversationId === run.conversationId,
    );
    const initial = job?.records.compare?.comparison;
    assert.ok(
      initial && job.records.compare.state === "done",
      job?.records.compare?.verificationError ?? "Missing comparison",
    );
    const decision = initial.projectDecision;
    assert.ok(
      decision?.checks.length,
      "Expected a launch decision and an assumption to validate",
    );
    const competitors = decision.options.filter(
      (option) => option.kind === "competitor",
    );
    assert.ok(
      competitors.length >= 2,
      "Expected independently discovered photography competitors",
    );
    assert.ok(
      decision.options.some((option) => option.kind === "alternative"),
      "Expected an existing-workflow alternative",
    );
    for (const product of competitors) {
      assert.ok(
        initial.findings.some(
          (finding) =>
            finding.option === product.name &&
            finding.kind === "documented" &&
            initial.sources.some(
              (source) =>
                finding.sources.includes(source.id) &&
                source.url &&
                source.origin === "web",
            ),
        ),
        "Missing published evidence for " + product.name,
      );
    }
    const detail = "document.querySelector('[data-workflow-progress]')";
    await untilUI("!!" + detail);
    await bridge!.evaluate(
      "if (!" +
        detail +
        ".open) " +
        detail +
        ".querySelector('summary').click()",
    );
    await untilUI(
      "!!document.querySelector('[data-workflow-progress] .workflow-source')",
    );
    await bridge!.evaluate(
      "document.querySelector('[data-workflow-progress] .workflow-source').click()",
    );
    await untilUI(
      "document.querySelector('.preview-slot .docs-content')?.textContent.includes(" +
        JSON.stringify(initial.conclusion) +
        ")",
    );
    const headings = await bridge!.evaluate<string[]>(
      "Array.from(document.querySelectorAll('.preview-slot .docs-content h2'), el => el.textContent)",
    );
    assert.ok(
      ["立项判断", "竞品与替代方案", "先验证什么"].every((title) =>
        headings.includes(title),
      ),
    );
    const links = await bridge!.evaluate<string[]>(
      "Array.from(document.querySelectorAll('.preview-slot .docs-content a[href]'), a => a.href)",
    );
    const originals = [...new Set(links)];
    assert.ok(
      new Set(originals.map((url) => new URL(url).hostname)).size >= 2,
      "The report should open originals from multiple publishers",
    );
    await stop();
    await launch();
    const restored = (await current()).workbenchAssignments?.find(
      (j) => j.id === job.id,
    );
    assert.deepEqual(restored?.records.compare.comparison, initial);
    console.log(
      "Packaged comparison verified: competitor discovery, an alternative, a sourced launch decision, and restart.",
      {
        recommendation: decision.recommendation,
        nextStep: decision.nextStep,
        options: decision.options,
        checks: decision.checks.map((check) => check.assumption),
        sources: originals,
      },
    );
  } else if (args.includes("--interviews")) {
    const { run, job } = await startWorkbenchSample(
      "customer-research",
      "付款犹豫访谈实测",
      ["source-research", "data-validation", "materials", "research"],
      ["frame", "themes", "report"],
      finishPrivateWorkbench,
    );
    assert.deepEqual(run.inputs[0].sampleMaterials, interviewSamples);
    const proof = job.records.report.interview!;
    assert.equal(proof.participants, 8);
    assert.equal(proof.records, 8);
    assert.ok(proof.themes.length >= 2 && proof.excerpts >= 8);
    assert.ok(
      proof.themes.some(
        (theme) =>
          theme.contrasting > 0 &&
          theme.passages.some(
            (quote) =>
              quote.participant === "P07" && quote.stance === "counter",
          ),
      ),
    );
    assert.ok(
      proof.themes.some(
        (theme) =>
          theme.passages.filter(
            (quote) =>
              quote.participant === "P01" && quote.stance === "support",
          ).length >= 2,
      ),
    );
    for (const theme of proof.themes) {
      for (const stance of ["support", "counter"] as const) {
        const speakers = new Set(
          theme.passages
            .filter((quote) => quote.stance === stance)
            .map((quote) => quote.participant),
        );
        assert.equal(
          stance === "support" ? theme.supporting : theme.contrasting,
          speakers.size,
        );
      }
    }
    const progress = "document.querySelector('[data-workflow-progress]')";
    await untilUI("!!" + progress);
    await bridge!.evaluate(
      "if (!" +
        progress +
        ".open) " +
        progress +
        ".querySelector('summary').click()",
    );
    await untilUI("!!document.querySelector('[data-open-interview]')");
    await bridge!.evaluate(
      "document.querySelector('[data-open-interview]').click()",
    );
    await untilUI("!!document.querySelector('.preview-slot')");
    const { resource } = await command({
      type: "resource.open",
      projectId,
      href: encodeURI(path.join(project, proof.report)),
    });
    assert.equal(resource?.kind, "web");
    const response = await fetch(resource.url);
    assert.ok(response.ok);
    const html = await response.text();
    assert.doesNotMatch(html, /P0[1-8] 访谈记录\.txt/);
    for (const quote of proof.themes.flatMap((theme) => theme.passages)) {
      assert.ok(
        html.includes(`href="#quote-${quote.id}"`) &&
          html.includes(`id="quote-${quote.id}"`),
      );
      const transcript = await readFile(
        path.resolve(
          interviewSamples.find((item) =>
            item.label.startsWith(quote.participant),
          )!.path,
        ),
        "utf8",
      );
      assert.ok(
        transcript.split(/\r?\n/u)[quote.line - 1].includes(quote.quote),
      );
    }
    await stop();
    await launch();
    const restored = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.deepEqual(restored?.records.report.interview, proof);
    if (process.env.SELFME_INTERVIEW_CAPTURE_DIR) {
      const output = await realpath(process.env.SELFME_INTERVIEW_CAPTURE_DIR);
      await writeFile(path.join(output, "report.html"), html, { flag: "wx" });
      await writeFile(
        path.join(output, "receipt.json"),
        JSON.stringify(
          { interview: proof, files: job.records.report.files },
          null,
          2,
        ) + "\n",
        { flag: "wx" },
      );
    }
    await writeFile(
      path.join(project, proof.report),
      html + "\n<!-- source changed after verification -->",
    );
    await command({
      type: "workbench.checkEvidence",
      assignmentId: job.id,
      conversationId: run.conversationId!,
    });
    const latest = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.equal(latest?.records.report.state, "stale");
    console.log(
      "Installed interview analysis verified eight sources, specific passages, contrasting evidence, deduplicated counts and restart.",
    );
  } else if (args.includes("--business")) {
    const { run, job } = await startWorkbenchSample(
      "business-performance",
      "门店毛利实测",
      ["spreadsheet-analysis", "data-validation", "analysis", "verification"],
      ["basis", "report"],
      finishPrivateWorkbench,
    );
    assert.deepEqual(run.inputs[0].sampleMaterials, businessSamples);
    const initial = job.records.report.business!;
    assert.deepEqual(initial.periods, ["2026-08", "2026-09"]);
    assert.equal(initial.rowCount, 23);
    assert.deepEqual(
      initial.totals.map((row) => [row.revenue, row.profit]),
      [
        [624300, 438420],
        [669000, 374760],
      ],
    );
    assert.equal(initial.factors.change, -63660);
    assert.equal(
      initial.factors.change,
      initial.factors.volume +
        initial.factors.price +
        initial.factors.cost +
        initial.factors.singlePeriod +
        initial.factors.remainder,
    );
    const html = await readFile(path.join(project, initial.report), "utf8");
    const original = await readFile(path.join(project, initial.workbook));
    const driver = initial.drivers.find(
      (item) => item.store === "松桥店" && item.sku === "MUG-01",
    )!;
    assert.ok(
      html.includes(`href="#${driver.id}"`) &&
        html.includes(`id="${driver.id}"`),
    );
    assert.match(html, /栖野门店单位成本\.csv \/ 8 · D8/);
    const progress = "document.querySelector('[data-workflow-progress]')";
    await untilUI("!!" + progress);
    await bridge!.evaluate(
      "if (!" +
        progress +
        ".open) " +
        progress +
        ".querySelector('summary').click()",
    );
    await untilUI("!!document.querySelector('[data-open-business]')");
    await bridge!.evaluate(
      "document.querySelector('[data-open-business]').click()",
    );
    await untilUI(
      "!!document.querySelector('.preview-slot .content-web-frame')",
    );
    await bridge!.evaluate(
      "document.querySelector('[data-open-business-workbook]').click()",
    );
    await untilUI(
      "document.querySelector('.preview-slot .resource-data-table')?.textContent.includes('3747.6')",
    );
    const next = await command({
      type: "conversation.message",
      conversationId: run.conversationId!,
      text: businessExampleCorrection["zh-CN"],
      commandId: randomUUID(),
    });
    await finishPrivateWorkbench(next.runId!);
    const revised = (await current()).workbenchAssignments?.filter(
      (assignment) => assignment.conversationId === run.conversationId,
    );
    assert.equal(revised?.length, 1);
    assert.equal(revised![0].id, job.id);
    const revision = revised![0].records.change;
    assert.equal(
      revision?.state,
      "done",
      revision?.verificationError ?? "Missing verified revision",
    );
    const update = revision.business!;
    assert.equal(update.totals[1].profit, 386380);
    assert.equal(update.factors.change, -52040);
    assert.equal(update.previous?.report, initial.report);
    assert.equal(update.previous?.profitChange, 11620);
    assert.equal(update.previous?.changedCount, 1);
    assert.deepEqual(
      await readFile(path.join(project, initial.workbook)),
      original,
    );
    assert.equal(
      await readFile(path.join(project, initial.report), "utf8"),
      html,
    );
    await stop();
    await launch();
    const reopened = (await current()).workbenchAssignments?.find(
      (assignment) => assignment.id === job.id,
    );
    assert.deepEqual(reopened?.records.change.business, update);
    if (process.env.SELFME_BUSINESS_CAPTURE_DIR) {
      const capture = await realpath(process.env.SELFME_BUSINESS_CAPTURE_DIR);
      const reproducible = ({
        authorizedInputs: _authorized,
        ...proof
      }: typeof initial) => ({ ...proof, authorizedInputs: [] });
      await writeFile(
        path.join(capture, "receipts.json"),
        JSON.stringify(
          { initial: reproducible(initial), revised: reproducible(update) },
          null,
          2,
        ) + "\n",
        { flag: "wx" },
      );
      for (const [version, proof] of [
        ["initial", initial],
        ["revised", update],
      ] as const) {
        const folder = path.join(capture, version);
        await mkdir(folder);
        await copyFile(
          path.join(project, proof.report),
          path.join(folder, "毛利分析.html"),
        );
        await copyFile(
          path.join(project, proof.workbook),
          path.join(folder, "毛利对账.xlsx"),
        );
        const { resource } = await command({
          type: "resource.open",
          projectId,
          href: encodeURI(path.join(project, proof.workbook)),
        });
        assert.equal(resource?.kind, "text");
        assert.ok(resource.tableSheet);
        await writeFile(path.join(folder, "summary.csv"), resource.content, {
          flag: "wx",
        });
      }
    }
    await writeFile(
      path.join(project, update.report),
      "Edited after verification",
    );
    await command({
      type: "workbench.checkEvidence",
      assignmentId: job.id,
      conversationId: run.conversationId!,
    });
    const changed = (await current()).workbenchAssignments?.find(
      (assignment) => assignment.id === job.id,
    );
    assert.equal(changed?.records.change.state, "stale");
    console.log(
      "Installed gross-profit reconciliation verified 23 source rows, editable Excel, a 116.20 cost correction in the same assignment, older files and restart.",
    );
  } else if (args.includes("--campaign")) {
    const { run, job } = await startWorkbenchSample(
      "campaign-content",
      "陶艺课文案实测",
      ["product-writing", "office-documents", "creative-planning"],
      ["brief", "copy", "handoff"],
      finishCampaign,
    );
    assert.deepEqual(run.inputs[0].sampleMaterials, campaignSamples);
    const original = job.records.handoff.campaign!;
    const oldTime = "2027年1月16日14:00–16:00",
      newTime = "2027年1月17日14:00–16:00";
    const normalized = (value: string) =>
      value.normalize("NFKC").replace(/\s+/gu, "");
    const oldDocument = await readFile(path.join(project, original.document));
    const oldSchedule = await readFile(
      path.join(project, original.schedule!),
      "utf8",
    );
    const originalCopy = normalized(await wordBody(oldDocument));
    assert.ok(
      originalCopy.includes(oldTime) &&
        originalCopy.includes("围裙") &&
        originalCopy.includes("168元"),
    );
    assert.equal(original.drafts.length, 3);
    assert.equal(cells(oldSchedule.replace(/^\uFEFF/u, "")).length, 4);
    assert.ok(
      original.facts.some(
        (fact) => fact.source.file === campaignSamples[0].label,
      ),
    );
    const progress = "document.querySelector('[data-workflow-progress]')";
    await untilUI("!!" + progress);
    await bridge!.evaluate(
      "if (!" +
        progress +
        ".open) " +
        progress +
        ".querySelector('summary').click()",
    );
    await untilUI("!!document.querySelector('[data-open-campaign]')");
    await bridge!.evaluate(
      "document.querySelector('[data-open-campaign]').click()",
    );
    await untilUI(
      "!!document.querySelector('.preview-slot .resource-word-frame')",
    );
    await bridge!.evaluate(
      "document.querySelector('[data-open-campaign-schedule]').click()",
    );
    await untilUI(
      "document.querySelectorAll('.preview-slot [role=cell], .preview-slot td').length >= 9",
    );

    const next = await command({
      type: "conversation.message",
      conversationId: run.conversationId!,
      text: campaignExampleChange["zh-CN"],
      commandId: randomUUID(),
    });
    await finishCampaign(next.runId!);
    const revised = (await current()).workbenchAssignments?.find(
      (assignment) => assignment.id === job.id,
    );
    assert.equal(
      revised?.records.change?.state,
      "done",
      revised?.records.change?.verificationError ?? "Missing verified revision",
    );
    const update = revised!.records.change.campaign!;
    assert.equal(update.previous?.document, original.document);
    assert.equal(update.changes.channels.length, 3);
    assert.ok(update.changes.schedule);
    assert.ok(
      update.changes.facts.some(
        (fact) =>
          fact.before &&
          fact.after &&
          normalized(fact.before).includes(oldTime) &&
          normalized(fact.after).includes(newTime),
      ),
    );
    assert.equal(revised!.scope.length, 4);
    const nextCopy = normalized(
      await wordBody(await readFile(path.join(project, update.document))),
    );
    assert.ok(
      nextCopy.split(newTime).length >= 4 &&
        nextCopy.includes("围裙") &&
        !nextCopy.includes(oldTime),
    );
    assert.deepEqual(
      await readFile(path.join(project, original.document)),
      oldDocument,
    );
    assert.equal(
      await readFile(path.join(project, original.schedule!), "utf8"),
      oldSchedule,
    );
    await stop();
    await launch();
    const reopened = (await current()).workbenchAssignments?.find(
      (assignment) => assignment.id === job.id,
    );
    assert.deepEqual(reopened?.records.change.campaign, update);
    if (process.env.SELFME_CAMPAIGN_CAPTURE_DIR) {
      const output = await realpath(process.env.SELFME_CAMPAIGN_CAPTURE_DIR);
      await writeFile(
        path.join(output, "receipts.json"),
        JSON.stringify({ initial: original, revised: update }, null, 2) + "\n",
        { flag: "wx" },
      );
      for (const [version, receipt] of [
        ["initial", original],
        ["revised", update],
      ] as const) {
        const folder = path.join(output, version);
        await mkdir(folder);
        await copyFile(
          path.join(project, receipt.document),
          path.join(folder, path.basename(receipt.document)),
        );
        await copyFile(
          path.join(project, receipt.schedule!),
          path.join(folder, path.basename(receipt.schedule!)),
        );
      }
    }
    await writeFile(
      path.join(project, update.document),
      "Changed after verification",
    );
    await command({
      type: "workbench.checkEvidence",
      assignmentId: job.id,
      conversationId: run.conversationId!,
    });
    const changed = (await current()).workbenchAssignments?.find(
      (assignment) => assignment.id === job.id,
    );
    assert.equal(changed?.records.change.state, "stale");
    console.log(
      "Installed campaign verified editable Word copy, three schedule rows, one commission through rescheduling, original preservation and restart.",
    );
  } else if (args.includes("--manual")) {
    const { run, job } = await startWorkbenchSample(
      "product-documentation",
      "产品手册实测",
      ["technical-writing", "documentation", "verification"],
      ["readers", "write", "walkthrough"],
    );
    assert.ok(run.inputs.every((input) => !input.sampleMaterials?.length));
    const proof = job.records.walkthrough.manual!;
    assert.equal(proof.entry, manualExampleUrl);
    assert.ok(proof.web?.checkedAt && proof.steps.length >= 3);
    assert.ok(
      proof.steps.every(
        (step) => step.outcomes.length > 0 && step.pictureDigest,
      ),
    );
    const progress = "document.querySelector('[data-workflow-progress]')";
    await untilUI("!!" + progress);
    await bridge!.evaluate(
      "if (!" +
        progress +
        ".open) " +
        progress +
        ".querySelector('summary').click()",
    );
    await untilUI("!!document.querySelector('[data-open-manual]')");
    await bridge!.evaluate(
      "document.querySelector('[data-open-manual]').click()",
    );
    await untilUI("!!document.querySelector('.preview-slot')");
    const { resource } = await command({
      type: "resource.open",
      projectId,
      href: encodeURI(path.join(project, proof.guide)),
    });
    assert.equal(resource?.kind, "web");
    const response = await fetch(resource.url);
    assert.ok(response.ok);
    const guide = await response.text();
    assert.equal(
      (guide.match(/data:image\/png;base64,iVBORw0KGgo/g) ?? []).length,
      proof.steps.length,
    );
    assert.ok(guide.includes(`href="${manualExampleUrl}"`));
    assert.equal(
      job.records.walkthrough.files.some(
        (file) => /\.html?$/.test(file.path) && file.path !== proof.guide,
      ),
      false,
    );
    await stop();
    await launch();
    const restored = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.deepEqual(restored?.records.walkthrough.manual, proof);
    await writeFile(
      path.join(project, proof.guide),
      guide + "\n<!-- changed after delivery -->",
    );
    await command({
      type: "workbench.checkEvidence",
      conversationId: run.conversationId!,
      assignmentId: job.id,
    });
    const changedCurrent = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.equal(changedCurrent?.records.walkthrough.state, "stale");
    console.log(
      "Installed product guide exercised the public URL and preserved the guide, screenshots and receipt after restart.",
      { address: proof.entry, steps: proof.steps.length },
    );
  } else if (args.includes("--presentation")) {
    const { run, finished, job } = await startWorkbenchSample(
      "presentation-design",
      "演示文稿实测",
      [
        "presentation-design",
        "data-validation",
        "documentation",
        "visual-design",
      ],
    );
    const proof = job.records.handoff.presentation!;
    assert.ok(
      proof.previewPdf &&
        proof.rendered >= 4 &&
        proof.rendered === proof.slides.length,
    );
    assert.ok(
      proof.chartEdit && proof.slides.every((slide) => slide.notes.trim()),
    );
    assert.equal(
      proof.textEditSlide,
      proof.slides.length,
      "The sample should edit the budget on the closing slide",
    );
    assert.ok(finished.artifacts?.some((item) => item.path?.endsWith(".pptx")));
    assert.ok(finished.artifacts?.some((item) => item.path?.endsWith(".pdf")));
    const progress = "document.querySelector('[data-workflow-progress]')";
    await untilUI("!!" + progress);
    await bridge!.evaluate(
      "if (!" +
        progress +
        ".open) " +
        progress +
        ".querySelector('summary').click()",
    );
    await untilUI(
      "!!document.querySelector('[data-open-presentation-preview]')",
    );
    await bridge!.evaluate(
      "document.querySelector('[data-open-presentation-preview]').click()",
    );
    await untilUI("!!document.querySelector('.preview-slot')");
    const pdf = await command({
      type: "resource.open",
      projectId,
      href: path.join(project, proof.previewPdf),
    });
    assert.ok(pdf.resource?.kind === "asset" && pdf.resource.format === "pdf");
    const pptx = await command({
      type: "resource.open",
      projectId,
      href: path.join(project, proof.deck),
    });
    assert.ok(
      pptx.resource?.kind === "file" && pptx.resource.path.endsWith(".pptx"),
    );
    await bridge!.evaluate(
      "document.querySelector('[data-open-presentation-source]').click()",
    );
    await untilUI(
      "Array.from(document.querySelectorAll('[role=tab][aria-selected=true]')).some(tab => tab.textContent.includes('.pptx')) && " +
        "!!document.querySelector('.resource-preview-notice button')",
    );
    await stop();
    await launch();
    const restored = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.deepEqual(restored?.records.handoff.presentation, proof);
    const updated = path.join(project, proof.previewPdf);
    await writeFile(
      updated,
      Buffer.concat([
        await readFile(updated),
        Buffer.from("\n% changed after delivery\n"),
      ]),
    );
    await command({
      type: "workbench.checkEvidence",
      conversationId: run.conversationId!,
      assignmentId: job.id,
    });
    const stale = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.equal(stale?.records.handoff.state, "stale");
    console.log(
      "Installed presentation verified the editable source, its viewing copy, notes, data edits, restart and recheck.",
      { slides: proof.rendered, chart: proof.chartEdit },
    );
  } else if (args.includes("--brand")) {
    const { run, finished, job } = await startWorkbenchSample(
      "brand-identity",
      "品牌视觉实测",
      ["brand-mark-design", "visual-design", "visual-design"],
    );
    const proof = job.records.handoff.brand!;
    assert.equal(proof.directions.length, 2);
    assert.equal(proof.smallPx, 24);
    assert.equal(
      new Set(proof.directions.map((direction) => direction.source)).size,
      2,
    );
    const preview = finished.artifacts?.find(
      (artifact) => artifact.id === proof.artifactId,
    );
    assert.ok(
      preview?.path,
      "The brand results must link to the live comparison",
    );
    const progress = "document.querySelector('[data-workflow-progress]')";
    await untilUI("!!" + progress);
    await bridge!.evaluate(
      "if (!" +
        progress +
        ".open) " +
        progress +
        ".querySelector('summary').click()",
    );
    await untilUI("!!document.querySelector('[data-open-brand]')");
    await bridge!.evaluate(
      "document.querySelector('[data-open-brand]').click()",
    );
    await untilUI("!!document.querySelector('.preview-slot')");
    const comparison = await command({
      type: "artifact.open",
      runId: run.id,
      artifactId: preview.id,
    });
    assert.ok(comparison.resource?.kind === "web" && comparison.resource.local);
    assert.match(
      await (await fetch(comparison.resource.url)).text(),
      /data-brand-application/,
    );
    for (const direction of proof.directions)
      for (const file of [direction.source, direction.mono, direction.small]) {
        const source = await command({
          type: "resource.open",
          projectId,
          href: path.join(project, file),
        });
        assert.ok(
          source.resource?.kind === "asset" &&
            source.resource.mime === "image/svg+xml",
          "Each SVG must open in the desktop file preview",
        );
      }
    const guide = await command({
      type: "resource.open",
      projectId,
      href: path.join(project, proof.guide),
    });
    assert.ok(
      guide.resource?.kind === "markdown" || guide.resource?.kind === "text",
    );
    await stop();
    await launch();
    const restored = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.deepEqual(restored?.records.handoff.brand, proof);
    const changedFile = path.join(project, proof.directions[0].mono);
    await writeFile(
      changedFile,
      (await readFile(changedFile, "utf8")) +
        "\n<!-- Updated after verification -->\n",
    );
    await command({
      type: "workbench.checkEvidence",
      conversationId: job.conversationId,
      assignmentId: job.id,
    });
    const changed = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.equal(changed?.records.handoff.state, "stale");
    console.log(
      "Installed brand workbench verified two SVG directions, one-ink and 24 px versions, the shared comparison and guide, restart, and recheck.",
      proof.directions.map((direction) => direction.name),
    );
  } else if (args.includes("--prototype")) {
    const { run, finished, job } = await startWorkbenchSample(
      "product-interaction-design",
      "交互原型实测",
      [
        "interaction-design",
        "product-experience",
        "interface-review",
        "interaction",
        "verification",
      ],
    );
    const proof = job.records.walkthrough.prototype!;
    assert.ok(
      proof.cases.length >= 2 &&
        proof.cases.every((scenario) => scenario.result === "passed"),
    );
    assert.ok(
      proof.cases.some((scenario) =>
        scenario.steps.some(
          (step) =>
            step.action === "expect_value" &&
            !!step.expected &&
            step.expected === step.observed,
        ),
      ),
      "A recovery case must observe the retained input value",
    );
    const preview = finished.artifacts?.find(
      (artifact) => artifact.id === proof.artifactId,
    );
    assert.ok(preview?.path, "The proof must link to the actual preview");
    const progress = "document.querySelector('[data-workflow-progress]')";
    await untilUI("!!" + progress);
    await bridge!.evaluate(
      "if (!" +
        progress +
        ".open) " +
        progress +
        ".querySelector('summary').click()",
    );
    await untilUI("!!document.querySelector('[data-open-prototype]')");
    await bridge!.evaluate(
      "document.querySelector('[data-open-prototype]').click()",
    );
    await untilUI("!!document.querySelector('.preview-slot')");
    const result = await command({
      type: "artifact.open",
      runId: run.id,
      artifactId: preview.id,
    });
    assert.ok(result.resource?.kind === "web" && result.resource.local);
    assert.ok(
      (await fetch(result.resource.url)).ok,
      "Installed preview must serve the actual page",
    );
    await stop();
    await launch();
    const restored = (await current()).workbenchAssignments?.find(
      (value) => value.id === job.id,
    );
    assert.deepEqual(restored?.records.walkthrough.prototype, proof);
    const restarted = await command({
      type: "artifact.service",
      action: "start",
      runId: run.id,
      artifactId: preview.id,
    });
    assert.ok(
      restarted.resource?.kind === "web" &&
        (await fetch(restarted.resource.url)).ok,
    );
    await writeFile(
      preview.path,
      (await readFile(preview.path, "utf8")) +
        "\n<!-- Changed after the check -->\n",
    );
    await command({
      type: "workbench.checkEvidence",
      conversationId: job.conversationId,
      assignmentId: job.id,
    });
    const changed = (await current()).workbenchAssignments?.find(
      (value) => value.id === job.id,
    );
    assert.equal(changed?.records.walkthrough.state, "stale");
    console.log(
      "Installed prototype verified: live creation, two browser paths with retained input, working preview, restart, and invalidation after edits.",
      proof.cases.map((scenario) => scenario.title),
    );
  } else if (studyPlanning) {
    const { run, job } = await startWorkbenchSample(
      "study-planning",
      "统计学备考实测",
      ["requirements-clarify", "data-validation", "materials"],
      ["goals", "plan"],
      finishPrivateWorkbench,
    );
    assert.deepEqual(run.inputs[0].sampleMaterials, studySamples);
    const first = job.records.plan.study!;
    assert.equal(first.availability.days, 28);
    assert.equal(first.availability.minutes, 40);
    assert.ok(
      first.schedule.some(
        (item) =>
          item.day === 7 &&
          item.blocks.some((block) => block.questions?.includes("R02")),
      ),
    );
    const answers = new Map(
      first.questions.map((item) => [item.id, item.answer]),
    );
    for (const [id, value] of Object.entries({
      Q01: "78",
      Q02: "1/2",
      Q03: "7",
      R01: "77",
      R02: "3/8",
      R03: "6",
    })) {
      const answer = answers.get(id);
      assert.ok(answer?.kind === "computed", id);
      assert.equal(answer.value, value);
    }
    assert.equal(first.attempts.length, 0);
    const checkTime = (plan: typeof first) => {
      const exceptions = new Map(
        plan.availability.exceptions?.map((entry) => [
          entry.day,
          entry.minutes,
        ]),
      );
      assert.ok(
        plan.schedule.every(
          ({ day, blocks }) =>
            blocks.reduce((sum, block) => sum + block.minutes, 0) <=
            (exceptions.get(day) ?? plan.availability.minutes),
        ),
      );
    };
    checkTime(first);
    const firstPath = path.join(project, first.report);
    const initialHTML = await readFile(firstPath, "utf8");
    assert.match(
      initialHTML,
      /data-study-answer="R02">3 ÷ 8 = <strong>3\/8<\/strong>/u,
    );
    const capture =
      process.env.SELFME_STUDY_CAPTURE_DIR &&
      (await realpath(process.env.SELFME_STUDY_CAPTURE_DIR));
    const activeLocation =
      "document.querySelector('.preview-slot .content-web-tab:not([hidden]) .content-web-preview[data-web-state=ready] .content-web-location')";
    const openPlan = async (
      selector: string,
      title: string,
      updated: boolean,
      screenshot?: string,
    ) => {
      const progress = "document.querySelector('[data-workflow-progress]')";
      await untilUI("!!" + progress);
      await bridge!.evaluate(
        "if (!" +
          progress +
          ".open) " +
          progress +
          ".querySelector('summary').click()",
      );
      const control =
        "document.querySelector(" + JSON.stringify(selector) + ")";
      await untilUI("!!" + control);
      await bridge!.evaluate(control + ".click()");
      await untilUI(
        "!!" +
          activeLocation +
          " && document.querySelector('.preview-slot [role=tab][aria-selected=true] .preview-tab-name')?.textContent.trim() === " +
          JSON.stringify(title),
      );
      const url = await bridge!.evaluate<string>(activeLocation + ".title");
      assert.equal(new URL(url).hostname, "127.0.0.1");
      const targets: { url: string; webSocketDebuggerUrl?: string }[] = await (
        await fetch(`http://127.0.0.1:${cdpPort}/json/list`)
      ).json();
      const target = targets.find((item) => item.url === url);
      assert.ok(
        target?.webSocketDebuggerUrl,
        "The installed preview should load the actual report in a native guest",
      );
      const socket = new WebSocket(target.webSocketDebuggerUrl);
      await once(socket, "open");
      const guest = new DevTools(socket);
      try {
        assert.equal(
          await guest.evaluate(
            "document.querySelectorAll('[data-study-day]').length",
          ),
          28,
        );
        assert.equal(
          await guest.evaluate("!!document.querySelector('#replan')"),
          updated,
        );
        const revealed = await guest.evaluate(
          "document.querySelector('[data-study-answer=R02]').closest('details').open",
        );
        if (screenshot) assert.equal(revealed, false);
        if (!revealed)
          await guest.evaluate(
            "document.querySelector('[data-study-answer=R02]').closest('details').querySelector('summary').click()",
          );
        assert.equal(
          await guest.evaluate(
            "document.querySelector('[data-study-answer=R02] strong').textContent",
          ),
          "3/8",
        );
        if (capture && screenshot)
          await guest.capture(path.join(capture, screenshot));
      } finally {
        guest.close();
      }
    };
    const next = await command({
      type: "conversation.message",
      conversationId: run.conversationId!,
      text: "第七天做了走路那道 R02，我把答案写成 3/20 了。麻烦看看哪步错了，后面的复习按这次结果调整一下。",
      commandId: randomUUID(),
    });
    await finishPrivateWorkbench(next.runId!);
    const revised = (await current()).workbenchAssignments?.filter(
      (assignment) => assignment.conversationId === run.conversationId,
    );
    assert.equal(revised?.length, 1);
    assert.equal(revised![0].id, job.id);
    const record = revised![0].records.retest;
    assert.equal(
      record?.state,
      "done",
      record?.verificationError ?? "Missing verified retest",
    );
    const plan = record.study!;
    const topic = first.questions.find((item) => item.id === "R02")!.topic;
    assert.ok(
      plan.attempts.some(
        (item) =>
          item.question === "R02" &&
          item.grade === "miss" &&
          item.answer === "3/20",
      ),
    );
    assert.ok(
      plan.adjustment?.additions.some(
        (item) => item.topic === topic && item.day > 7 && item.minutes > 0,
      ),
    );
    assert.deepEqual(
      plan.schedule.filter((item) => item.day <= 7),
      first.schedule.filter((item) => item.day <= 7),
    );
    assert.equal(plan.adjustment?.previous.report, first.report);
    assert.equal(await readFile(firstPath, "utf8"), initialHTML);
    checkTime(plan);
    if (capture) {
      const records = Object.fromEntries(
        Object.entries(revised![0].records).map(([id, value]) => {
          if (!value.study) return [id, value];
          const { authorizedInputs: _paths, ...proof } = value.study;
          return [id, { ...value, study: proof }];
        }),
      );
      await writeFile(
        path.join(capture, "delivery.json"),
        JSON.stringify(records, null, 2) + "\n",
      );
      await writeFile(path.join(capture, "initial.html"), initialHTML);
      await copyFile(
        path.join(project, plan.report),
        path.join(capture, "revised.html"),
      );
    }
    await openPlan(
      "[data-open-study]",
      path.basename(plan.report),
      true,
      "native-revised.png",
    );
    await openPlan(
      "[data-open-previous-study]",
      path.basename(first.report),
      false,
      "native-initial.png",
    );
    await stop();
    await launch();
    assert.deepEqual(
      (await current()).workbenchAssignments?.find((work) => work.id === job.id)
        ?.records.retest.study,
      plan,
    );
    await writeFile(
      firstPath,
      initialHTML + "\n<!-- Updated after verification -->",
    );
    await command({
      type: "workbench.checkEvidence",
      assignmentId: job.id,
      conversationId: run.conversationId!,
    });
    const changed = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.equal(changed?.records.plan.state, "stale");
    assert.equal(changed?.records.retest.state, "stale");
    console.log(
      "Installed study planning verified source questions, 28 daily budgets, answer recomputation, retest adaptation, both previews, restart and invalidation.",
    );
  } else if (jobApplication) {
    const { run, job } = await startWorkbenchSample(
      "job-application",
      "客户成功求职准备",
      [
        "requirements-clarify",
        "office-documents",
        "materials",
        "documentation",
      ],
      undefined,
      finishPrivateWorkbench,
    );
    assert.deepEqual(run.inputs[0].sampleMaterials, jobSamples);
    const proof = job.records.delivery.jobApplication;
    assert.ok(proof);
    assert.equal(proof.role, "客户成功专员");
    assert.equal(proof.opening.source, "客户成功专员岗位说明.docx");
    assert.equal(proof.materials.length, 2);
    const resume = proof.materials.find((item) => item.kind === "resume");
    const interview = proof.materials.find((item) => item.kind === "interview");
    assert.ok(
      resume &&
        resume.sections.length === 2 &&
        interview &&
        interview.sections.length === 1,
    );
    const cited = (material: typeof resume) =>
      new Set(
        material.sections.flatMap((section) =>
          section.experience.map(
            (id) =>
              proof.experience.find((item) => item.id === id)?.passage.source,
          ),
        ),
      );
    assert.deepEqual(
      cited(resume),
      new Set(["新客户上线记录.txt", "续约准备记录.txt"]),
    );
    assert.deepEqual(cited(interview), new Set(["新客户上线记录.txt"]));
    assert.ok(
      proof.pending.some((item) =>
        /续约金额/.test(item.passage?.quote ?? item.detail),
      ),
    );
    const capture =
      process.env.SELFME_JOB_CAPTURE_DIR &&
      (await realpath(process.env.SELFME_JOB_CAPTURE_DIR));
    const previews = [
      {
        material: resume,
        required: /两个门店班组[\s\S]+协助客户经理准备续约沟通/u,
        title: "简历要点",
        snippet: "两个门店班组",
      },
      {
        material: interview,
        required: /行动[\s\S]+产品培训[\s\S]+结果[\s\S]+按约定日期上线/u,
        title: "面试案例",
        snippet: "按约定日期上线",
      },
    ];
    const progress = "document.querySelector('[data-workflow-progress]')";
    await untilUI("!!" + progress);
    await bridge!.evaluate(
      "if (!" +
        progress +
        ".open) " +
        progress +
        ".querySelector('summary').click()",
    );
    await untilUI("!!document.querySelector('[data-job-application-results]')");
    for (const { material, required, title, snippet } of previews) {
      const file = path.join(project, material.file);
      const body = await wordBody(await readFile(file));
      assert.match(body, required);
      assert.doesNotMatch(body, /续约金额|完成签署|签下合同/u);
      await bridge!.evaluate(
        `document.querySelector('[data-open-job-material=${material.kind}]').click()`,
      );
      const frame =
        "document.querySelector('.preview-slot .content-file-tab:not([hidden]) .resource-word-frame')";
      await untilUI(
        `${frame}?.srcdoc.includes(${JSON.stringify(title)}) && ${frame}.srcdoc.includes(${JSON.stringify(snippet)})`,
      );
      if (capture) {
        await copyFile(file, path.join(capture, path.basename(file)));
        await writeFile(
          path.join(capture, material.kind + ".html"),
          String(await bridge!.evaluate(frame + ".srcdoc")),
        );
      }
    }
    if (capture) {
      const { authorizedInputs: _authorizedInputs, ...shareableProof } = proof;
      const records = {
        ...job.records,
        delivery: { ...job.records.delivery, jobApplication: shareableProof },
      };
      await writeFile(
        path.join(capture, "delivery.json"),
        JSON.stringify(records, null, 2) + "\n",
      );
    }
    await stop();
    await launch();
    const restored = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.deepEqual(restored?.records.delivery.jobApplication, proof);
    const manifest = path.join(project, job.records.delivery.files[0].path);
    await writeFile(manifest, (await readFile(manifest, "utf8")) + "\n");
    await command({
      type: "workbench.checkEvidence",
      assignmentId: job.id,
      conversationId: run.conversationId!,
    });
    const changed = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.equal(changed?.records.delivery.state, "stale");
    console.log(
      "Installed job application verified two sourced résumé bullets, an interview example, editable Word previews, retained evidence and invalidation.",
    );
  } else if (apiIntegration) {
    const { run, finished, job } = await startWorkbenchSample(
      "api-integration",
      "青藤物流联调",
      ["api-integration", "test-design", "implementation", "diagnosis"],
    );
    assert.deepEqual(run.inputs[0].sampleMaterials, apiSamples);
    const record = job.records.verify;
    const proof = record.app!;
    const api = proof.api!;
    assert.equal(api.version, "1.0.0");
    assert.equal(proof.cases.length, 3);
    assert.ok(proof.cases.every((scenario) => scenario.result === "passed"));
    const received = new Map(
      api.cases.map((item) => [
        item.requests[0]?.path,
        item.requests.map((request) => request.status ?? request.result),
      ]),
    );
    assert.deepEqual(received.get("/v1/shipments/PK-240801"), [200]);
    assert.deepEqual(received.get("/v1/shipments/PK-000000"), [404]);
    assert.deepEqual(received.get("/v1/shipments/PK-240809"), [
      "cancelled",
      200,
    ]);
    const retry = proof.cases.find(
      (scenario) =>
        scenario.title ===
        api.cases.find((item) => item.requests.length === 2)!.title,
    )!;
    assert.ok(
      retry.steps.some(
        (step) =>
          step.action === "expect_value" && step.observed === "PK-240809",
      ),
    );
    assert.ok(
      retry.steps.some((step) => /超时/.test(step.observed ?? "")) &&
        retry.steps.some((step) =>
          /滨江区末端站|已签收/.test(step.observed ?? ""),
        ),
    );
    assert.equal(
      await readFile(path.join(project, api.fixture), "utf8"),
      await readFile(path.resolve(apiSamples[2].path), "utf8"),
    );
    assert.equal(
      await readFile(path.join(project, api.contract), "utf8"),
      await readFile(path.resolve(apiSamples[1].path), "utf8"),
    );
    const app = finished.artifacts?.find(
      (item) =>
        item.kind === "web" &&
        item.url &&
        ["127.0.0.1", "localhost", "[::1]"].includes(
          URL.parse(item.url)?.hostname ?? "",
        ),
    );
    assert.ok(
      app?.url,
      "The order application should remain available for the handoff",
    );
    const progress = "document.querySelector('[data-workflow-progress]')";
    await untilUI("!!" + progress);
    await bridge!.evaluate(
      "if (!" +
        progress +
        ".open) " +
        progress +
        ".querySelector('summary').click()",
    );
    await untilUI(
      "!!document.querySelector('[data-api-results]') && !!document.querySelector('[data-open-api-contract]')",
    );
    await bridge!.evaluate(
      "document.querySelector('[data-open-api-contract]').click()",
    );
    await untilUI("!!document.querySelector('.preview-slot')");
    const { resource } = await command({
      type: "artifact.open",
      runId: run.id,
      artifactId: app.id,
    });
    assert.ok(resource?.kind === "web");
    const page = await fetch(resource.url, {
      signal: AbortSignal.timeout(5000),
    });
    assert.ok(page.ok);
    const html = await page.text();
    assert.match(html, /SO-3106/);
    if (process.env.SELFME_API_CAPTURE_DIR) {
      const capture = await realpath(process.env.SELFME_API_CAPTURE_DIR);
      const paths = new Set(
        Object.values(job.records).flatMap((step) =>
          step.files.map((file) => file.path),
        ),
      );
      const files = Object.fromEntries(
        await Promise.all(
          [...paths].map(async (file) => [
            file,
            await readFile(path.join(project, file), "utf8"),
          ]),
        ),
      );
      await writeFile(
        path.join(capture, "delivery.json"),
        JSON.stringify({ records: job.records, files }, null, 2) + "\n",
        { flag: "wx" },
      );
      await writeFile(path.join(capture, "app.html"), html, { flag: "wx" });
    }
    await stop();
    await launch();
    const restored = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.deepEqual(restored?.records.verify.app, proof);
    const contract = path.join(project, api.contract);
    await writeFile(
      contract,
      (await readFile(contract, "utf8")) + "\n复验接口文档变更。\n",
    );
    await command({
      type: "workbench.checkEvidence",
      assignmentId: job.id,
      conversationId: run.conversationId!,
    });
    const changed = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.equal(changed?.records.verify.state, "stale");
    assert.equal(changed?.records.handoff.state, "stale");
    console.log(
      "Installed API integration verified 200, 404, cancellation and retry, the contract preview and retained receipts.",
    );
  } else if (appDevelopment) {
    const { run, finished, job } = await startWorkbenchSample(
      "app-development",
      "社区书角开发实测",
      ["local-delivery", "implementation", "verification"],
    );
    const record = job.records.acceptance;
    const proof = record.app!;
    assert.equal(proof.restart, "observed");
    assert.ok(proof.node && proof.browser);
    assert.equal(proof.cases.length, 2);
    assert.ok(
      proof.cases.every(
        (scenario) =>
          scenario.result === "passed" && scenario.viewport.width === 390,
      ),
    );
    assert.ok(
      proof.cases[0].steps.filter(
        (step) => step.action === "expect_text" && step.result === "passed",
      ).length >= 3,
      "Checkout, due date and return must each have an observed result",
    );
    assert.ok(
      proof.cases[1].steps.some(
        (step) => step.result === "passed" && /归还/i.test(step.observed ?? ""),
      ),
    );
    assert.ok(
      job.records.handoff.files.some((file) => file.path === proof.guide),
    );
    const app = finished.artifacts?.find(
      (item) =>
        item.kind === "web" &&
        item.url &&
        ["127.0.0.1", "localhost", "[::1]"].includes(
          URL.parse(item.url)?.hostname ?? "",
        ),
    );
    assert.ok(
      app?.url,
      "The workbench should deliver a running local application entry",
    );
    const progress = "document.querySelector('[data-workflow-progress]')";
    await untilUI("!!" + progress);
    await bridge!.evaluate(
      "if (!" +
        progress +
        ".open) " +
        progress +
        ".querySelector('summary').click()",
    );
    await untilUI(
      "!!document.querySelector('[data-app-results]') && !!document.querySelector('[data-open-app-guide]')",
    );
    await bridge!.evaluate(
      "document.querySelector('[data-open-app-guide]').click()",
    );
    await untilUI("!!document.querySelector('.preview-slot')");
    const { resource } = await command({
      type: "artifact.open",
      runId: run.id,
      artifactId: app.id,
    });
    assert.ok(
      resource?.kind === "web" &&
        (await fetch(resource.url, { signal: AbortSignal.timeout(5000) })).ok,
    );
    if (process.env.SELFME_APP_CAPTURE_DIR) {
      const output = await realpath(process.env.SELFME_APP_CAPTURE_DIR);
      const files = Object.fromEntries(
        await Promise.all(
          record.files.map(async (file) => [
            file.path,
            await readFile(path.join(project, file.path), "utf8"),
          ]),
        ),
      );
      await writeFile(
        path.join(output, "delivery.json"),
        JSON.stringify({ records: job.records, files }, null, 2) + "\n",
        { flag: "wx" },
      );
      await writeFile(
        path.join(output, "app.html"),
        await (await fetch(resource.url)).text(),
        { flag: "wx" },
      );
    }
    await stop();
    await launch();
    const restored = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.deepEqual(restored?.records.acceptance.app, proof);
    const entry = path.join(project, proof.root, proof.entry);
    await writeFile(
      entry,
      (await readFile(entry, "utf8")) + "\n// Updated after verification\n",
    );
    await command({
      type: "workbench.checkEvidence",
      assignmentId: job.id,
      conversationId: run.conversationId!,
    });
    const changed = (await current()).workbenchAssignments?.find(
      (work) => work.id === job.id,
    );
    assert.equal(changed?.records.acceptance.state, "stale");
    assert.equal(changed?.records.handoff.state, "stale");
    console.log(
      "Installed app development verified checkout, due date, return, persistence from a new process and browser session, guide preview, and invalidation after a source edit.",
    );
  } else if (args.includes("--travel")) {
    for (const [i, material] of travelSamples.entries()) {
      const attached = await command({
        type: "workbench.samplePreview",
        material,
      });
      assert.equal(attached.resource?.kind, "asset");
      assert.equal(attached.resource.format, i === 0 ? "pdf" : "image");
    }
    projectId = (
      await command({
        type: "project.create",
        name: "家庭行程实测",
        directories: [project],
        commandId: randomUUID(),
      })
    ).projectId!;
    const start = await command({
      type: "conversation.start",
      projectId,
      workbenchId: "travel-planning",
      toolId: "codex",
      commandId: randomUUID(),
      sampleMaterials: travelSamples,
      text: builtinWorkbenches.find((w) => w.id === "travel-planning")!
        .exampleTask["zh-CN"],
    });
    await finishPublicWorkflow(start.runId!);
    const job = (await current()).workbenchAssignments?.find(
      (j) => j.conversationId === start.conversationId,
    );
    assert.equal(job?.records.check?.state, "done");
    const trip = job!.records.check.trip!;
    assert.match(trip.costs.join(" "), /1,?050/);
    assert.match(trip.costs.join(" "), /360/);
    assert.match(trip.markdown, /杭州东|杭州東|Hangzhou East/i);
    assert.match(trip.markdown, /孤山|Gushan/i);
    // The museum also publishes notices through its verified account. This
    // particular notice was independently checked against the museum's site.
    const museumNotice = "https://weibo.com/2/detail/5336232411268674";
    const citedAdmission = trip.markdown.split("\n").some((line) => {
      if (
        !/(?:孤山|Gushan)/i.test(line) ||
        !/(?:最晚入场|last (?:entry|admission))\s+\d\d:\d\d/i.test(line)
      )
        return false;
      return [
        ...line.matchAll(
          /\]\((https?:\/\/[^\s)]+)\)\s*·\s*\d{4}-\d{2}-\d{2}/gi,
        ),
      ].some(([, href]) => {
        const source = new URL(href);
        return (
          /(?:^|\.)zjmuseum\.com\.cn$/i.test(source.hostname) ||
          source.origin + source.pathname === museumNotice
        );
      });
    });
    assert.ok(
      citedAdmission,
      "The Gushan visit must cite a dated museum source beside the admission time.",
    );
    await stop();
    await launch();
    const restored = (await current()).workbenchAssignments?.find(
      (j) => j.id === job!.id,
    );
    assert.deepEqual(restored?.records.check.trip, job!.records.check.trip);
    console.log(
      "Packaged itinerary verified: original PDF and ticket totals, published museum link and restart.",
    );
    const revised = await command({
      type: "conversation.message",
      conversationId: start.conversationId!,
      commandId: randomUUID(),
      text: "家人收到新的通知，第二天孤山馆区当天临时闭馆，原本参观的时间改成在旅宿休息。只改受影响的时段，核对一下费用。",
    });
    await finishPublicWorkflow(revised.runId!);
    const updated = (await current()).workbenchAssignments?.find(
      (j) => j.id === job!.id,
    );
    assert.equal(
      updated?.records.change?.state,
      "done",
      updated?.records.change?.verificationError ?? "Missing revised itinerary",
    );
    assert.ok(updated.records.change.trip?.changes.length);
    assert.match(updated.records.change.trip.costs.join(" "), /360/);
    console.log(
      "A closure revised the same packaged itinerary and kept the hotel and train balances.",
    );
  } else if (shellOnly) {
    const before = await current();
    assert.equal(before.browser?.status, "idle");
    const changed = await command({
      type: "browser.preference",
      preference: "auto",
      expectedRevision: before.browser!.configuration.revision,
    });
    assert.equal(changed.snapshot.browser?.configuration.preference, "auto");
    assert.equal(changed.snapshot.browser?.status, "idle");
    assert.deepEqual(changed.snapshot.browser?.pages, []);
    await bridge!.evaluate("document.querySelector('.rail-settings').click()");
    await untilUI(
      "!!document.querySelector('[data-settings-section=browser]')",
    );
    await bridge!.evaluate(
      "document.querySelector('[data-settings-section=browser]').click()",
    );
    await untilUI("!!document.querySelector('.browser-settings .ui-select')");
    assert.equal(
      await bridge!.evaluate(
        "document.querySelectorAll('.browser-settings .ui-setting-row').length",
      ),
      1,
    );
    assert.equal(
      await bridge!.evaluate(
        "document.querySelectorAll('.browser-check-button,.browser-connection-row,dialog[open]').length",
      ),
      0,
    );
    assert.equal(
      (await current()).browser?.status,
      "idle",
      "Opening settings launched a browser.",
    );
    await bridge!.evaluate(
      "document.querySelector('.activity-rail [data-sidebar-view=workbenches]').click()",
    );
    await untilUI(
      "!!document.querySelector('[data-workbench-id=bid-preparation]')",
    );
    await bridge!.evaluate(
      "document.querySelector('[data-workbench-id=agent-development]').click()",
    );
    await untilUI(
      "!!document.querySelector('dialog[open] [data-workbench-use=agent-development]')",
    );
    assert.deepEqual(
      await bridge!.evaluate<string[]>(
        "Array.from(document.querySelectorAll('dialog[open] [data-workbench-member]'), el => el.dataset.workbenchMember)",
      ),
      [
        "agent-runtime-design",
        "agent-behavior-evaluation",
        "test-design",
        "architecture",
        "implementation",
        "verification",
      ],
    );
    await untilUI(
      "document.querySelectorAll('dialog[open] [data-workbench-flow] li').length === 6",
    );
    await bridge!.evaluate(
      "document.querySelector('dialog[open]').dispatchEvent(new Event('cancel',{cancelable:true}))",
    );
    await untilUI("!document.querySelector('dialog[open]')");
    await bridge!.evaluate(
      "document.querySelector('[data-workbench-id=bid-preparation]').click()",
    );
    await untilUI(
      "!!document.querySelector('dialog[open] [data-workbench-use=bid-preparation]')",
    );
    const composition = await bridge!.evaluate<string[]>(
      "Array.from(document.querySelectorAll('dialog[open] [data-workbench-member]'), item => item.dataset.workbenchMember)",
    );
    assert.deepEqual(composition.sort(), [
      "bid-response-review",
      "materials",
      "office-documents",
      "verification",
    ]);
    const opened = "document.querySelector('dialog[open]')";
    await untilUI(opened + ".textContent.includes('工作指令')");
    await untilUI(
      "document.querySelectorAll('dialog[open] [data-workbench-flow] li').length === 6",
    );
    const exhibits = [
      "阅读空间运维采购文件.docx",
      "采购澄清一号.pdf",
      "投标人资料与确认报价.docx",
    ];
    await bridge!.evaluate(
      "document.querySelector('dialog[open] [data-workbench-example] summary').click()",
    );
    const introduction = await bridge!.evaluate<string>(
      "document.querySelector('.workbench-example-files').textContent",
    );
    for (const name of exhibits) assert.ok(introduction.includes(name));
    assert.equal(
      await bridge!.evaluate(
        "document.querySelectorAll('dialog[open] [data-material-preview]').length",
      ),
      0,
    );
    await bridge!.evaluate(
      "document.querySelector('[data-workbench-use=bid-preparation]').click()",
    );
    await untilUI(
      "!!document.querySelector('.composer textarea') && !!document.querySelector('[data-conversation-workbench=bid-preparation]')",
    );
    await bridge!.evaluate(
      "document.querySelector('.conversation-experts-trigger').click()",
    );
    await untilUI(
      "document.querySelectorAll('.expert-roster [data-member-workbench=bid-preparation]').length === 2",
    );
    assert.equal(
      await bridge!.evaluate(
        "document.querySelectorAll('.expert-roster [data-action=remove-expert]').length",
      ),
      0,
    );
    await bridge!.evaluate(
      "document.querySelector('.conversation-experts-trigger').click()",
    );
    await untilUI(
      "!!document.querySelector('.workbench-sample-action:not([disabled])')",
    );
    assert.equal(
      await bridge!.evaluate(
        "document.querySelectorAll('[data-composer-sample-material]').length",
      ),
      0,
    );
    await bridge!.evaluate(
      "document.querySelector('.workbench-sample-action').click()",
    );
    await untilUI(
      "document.querySelectorAll('[data-composer-sample-material]').length === 3 && document.querySelector('.composer textarea')?.value.length > 0",
    );
    assert.deepEqual(
      await bridge!.evaluate(
        "Array.from(document.querySelectorAll('[data-composer-sample-material]'), item => item.getAttribute('aria-label'))",
      ),
      exhibits,
    );
    const closePreview = async () => {
      await bridge!.evaluate(
        "document.querySelector('.preview-slot [aria-selected=true]').closest('.preview-tab').querySelector('.preview-tab-close').click()",
      );
      await untilUI(
        "!document.querySelector('.preview-slot [aria-selected=true]')",
      );
    };
    for (const name of exhibits) {
      const selector =
        "[data-composer-sample-material][aria-label='" + name + "']";
      await bridge!.evaluate(
        `document.querySelector(${JSON.stringify(selector)}).click()`,
      );
      if (name.endsWith(".docx")) {
        const excerpt =
          name === "阅读空间运维采购文件.docx"
            ? "驻馆巡检服务"
            : "确认的资源与报价";
        await untilUI(
          "document.querySelector('.preview-slot .resource-word-frame')?.srcdoc.includes(" +
            JSON.stringify(excerpt) +
            ")",
        );
      } else {
        await untilUI(
          "!!document.querySelector('.preview-slot .resource-pdf canvas')",
        );
        await untilUI(
          "document.querySelector('.preview-slot .resource-pdf .textLayer')?.textContent.includes('C02')",
        );
      }
      assert.equal(
        await bridge!.evaluate(
          "document.querySelectorAll('dialog[open]').length",
        ),
        0,
      );
      await closePreview();
    }
    // A real Chromium file selection supplies Electron's native path to the same drop handler used by the composer.
    await bridge!.evaluate(
      "(() => {const input = document.createElement('input'); input.type = 'file'; input.id = 'smoke-local-file'; input.hidden = true; document.body.append(input);})()",
    );
    const tree = await bridge!.request<{ root: { nodeId: number } }>(
      "DOM.getDocument",
    );
    const input = await bridge!.request<{ nodeId: number }>(
      "DOM.querySelector",
      { nodeId: tree.root.nodeId, selector: "#smoke-local-file" },
    );
    await bridge!.request("DOM.setFileInputFiles", {
      nodeId: input.nodeId,
      files: [path.join(project, "README.md")],
    });
    await bridge!.evaluate(`(() => {
      const input = document.querySelector('#smoke-local-file');
      const transfer = new DataTransfer();
      transfer.items.add(input.files[0]);
      document.querySelector('.composer textarea').dispatchEvent(new DragEvent('drop', {dataTransfer: transfer, bubbles: true, cancelable: true}));
      input.remove();
    })()`);
    await untilUI(
      "!!document.querySelector('[data-composer-attachment][aria-label=\"README.md\"]')",
    );
    assert.deepEqual(
      await bridge!.evaluate(
        "Array.from(document.querySelectorAll('.composer [data-composer-attachment]'), item => item.getAttribute('aria-label'))",
      ),
      [...exhibits, "README.md"],
    );
    await bridge!.evaluate(
      "document.querySelector('[data-composer-sample-material]').parentElement.querySelector('button.icon-button').click()",
    );
    await untilUI(
      "document.querySelectorAll('[data-composer-sample-material]').length === 2 && document.querySelector('.composer textarea')?.value.length > 0",
    );
    assert.deepEqual(
      await bridge!.evaluate(
        "Array.from(document.querySelectorAll('.composer [data-composer-attachment]'), item => item.getAttribute('aria-label'))",
      ),
      [...exhibits.slice(1), "README.md"],
    );
    await bridge!.evaluate(
      "document.querySelector('[data-composer-attachment][aria-label=\"README.md\"]').click()",
    );
    await untilUI(
      "document.querySelector('.preview-slot .docs-content')?.textContent.includes('本地求和检查')",
    );
    await closePreview();
    const workbenchChoice = (key: string) =>
      "document.querySelector(" +
      JSON.stringify('.composer-add-popup [data-item="' + key + '"]') +
      ")";
    const chip = "document.querySelector('[data-conversation-workbench]')";
    const clearWorkbench =
      "document.querySelector('.composer-workbench-footer [data-action=clear-workbench]')";
    const workbenchBack =
      "document.querySelector('.composer-add-crumb button[aria-label=返回]')";
    await bridge!.evaluate(chip + ".click()");
    await untilUI(clearWorkbench + "?.textContent.trim() === '不使用工作台'");
    assert.equal(await bridge!.evaluate("!!" + workbenchBack), false);
    assert.equal(
      await bridge!.evaluate(chip + ".getAttribute('aria-expanded')"),
      "true",
    );
    await bridge!.evaluate(chip + ".click()");
    await untilUI("!document.querySelector('.composer-add-popup')");
    await bridge!.evaluate(chip + ".click()");
    await untilUI("!!" + clearWorkbench);
    await bridge!.evaluate(clearWorkbench + ".click()");
    await untilUI("!document.querySelector('[data-conversation-workbench]')");
    assert.equal(
      await bridge!.evaluate(
        "document.querySelectorAll('.composer [data-composer-attachment]').length",
      ),
      3,
    );
    await bridge!.evaluate(
      "document.querySelector('.composer-add-trigger').click()",
    );
    await untilUI("!!" + workbenchChoice("nav:workbenches"));
    await bridge!.evaluate(workbenchChoice("nav:workbenches") + ".click()");
    await untilUI("!!" + workbenchChoice("item:workbenches:bid-preparation"));
    assert.equal(await bridge!.evaluate("!!" + clearWorkbench), false);
    await bridge!.evaluate(workbenchBack + ".click()");
    await untilUI("!!" + workbenchChoice("nav:workbenches"));
    await bridge!.evaluate(workbenchChoice("nav:workbenches") + ".click()");
    await untilUI("!!" + workbenchChoice("item:workbenches:bid-preparation"));
    await bridge!.evaluate(
      workbenchChoice("item:workbenches:bid-preparation") + ".click()",
    );
    await untilUI(
      "!!document.querySelector('[data-conversation-workbench=bid-preparation]')",
    );
    await bridge!.evaluate(
      "document.querySelector('.activity-rail [data-sidebar-view=workbenches]').click()",
    );
    await untilUI(
      "!!document.querySelector('[data-workbench-id=bid-preparation]')",
    );
    await bridge!.evaluate(
      "document.querySelector('[data-workbench-id=bid-preparation]').click()",
    );
    await untilUI(
      "!!document.querySelector('dialog[open] [data-workbench-use=bid-preparation]')",
    );
    await bridge!.evaluate(
      "Array.from(document.querySelectorAll('dialog[open] button')).find(button => button.textContent.trim() === '创建副本').click()",
    );
    await untilUI("!!document.querySelector('[data-workbench-instructions]')");
    const instructions = "交付前请核对演示日期。";
    await bridge!.evaluate(`(() => {
      const field = document.querySelector('[data-workbench-instructions]');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(instructions)});
      field.dispatchEvent(new Event('input', {bubbles: true}));
      document.querySelector('[data-workbench-example] summary').click();
      document.querySelector('[data-workbench-sample-material$="/采购澄清一号.pdf"] [data-material-preview]').click();
    })()`);
    await untilUI(
      "!!document.querySelector('[data-workbench-file-reader] .resource-pdf canvas')",
    );
    assert.equal(
      await bridge!.evaluate(
        "document.querySelectorAll('dialog[open]').length",
      ),
      1,
    );
    await bridge!.evaluate(
      "document.querySelector('[data-return-to-editor]').click()",
    );
    await untilUI("!document.querySelector('[data-workbench-file-reader]')");
    assert.equal(
      await bridge!.evaluate(
        "document.querySelector('[data-workbench-instructions]').value",
      ),
      instructions,
    );
    await bridge!.evaluate(
      "document.querySelector('.workbench-editor button[type=submit]').click()",
    );
    await untilUI("!document.querySelector('.workbench-editor')");
    await untilUI(
      "!!document.querySelector('dialog[open] [data-workbench-use]')",
    );
    await bridge!.evaluate(
      "document.querySelector('dialog[open]').dispatchEvent(new Event('cancel',{cancelable:true}))",
    );
    await untilUI("!document.querySelector('dialog[open]')");
    await bridge!.evaluate(
      "document.querySelector('[data-workbench-category=personal]').click()",
    );
    await untilUI(
      "!!document.querySelector('[data-workbench-id=travel-planning]')",
    );
    await bridge!.evaluate(
      "document.querySelector('[data-workbench-id=travel-planning]').click()",
    );
    await untilUI(
      "!!document.querySelector('[data-workbench-use=travel-planning]')",
    );
    await bridge!.evaluate(
      "document.querySelector('[data-workbench-use=travel-planning]').click()",
    );
    await untilUI(
      "!!document.querySelector('[data-conversation-workbench=travel-planning]') && !!document.querySelector('.workbench-sample-action:not([disabled])')",
    );
    await bridge!.evaluate(
      "document.querySelector('.workbench-sample-action').click()",
    );
    for (const material of travelSamples) {
      const selector =
        "[data-composer-sample-material][aria-label='" + material.label + "']";
      await untilUI(
        "!!document.querySelector(" + JSON.stringify(selector) + ")",
      );
      await bridge!.evaluate(
        "document.querySelector(" + JSON.stringify(selector) + ").click()",
      );
      if (material.label.endsWith(".pdf")) {
        await untilUI(
          "document.querySelector('.preview-slot .resource-pdf .textLayer')?.textContent.includes('360')",
        );
      } else {
        await untilUI(
          "document.querySelector('.preview-slot .resource-image img')?.naturalWidth > 0",
        );
      }
      await closePreview();
    }
    const draft = await current();
    assert.ok(
      draft.workbenches?.items.some(
        (item) => item.composition?.instructions["zh-CN"] === instructions,
      ),
    );
    assert.equal(draft.runs.length, before.runs.length);
    assert.equal(draft.conversations.length, before.conversations.length);
    console.log(
      JSON.stringify({
        phase: "verified",
        scope: "installed-shell",
        browserPreferenceOnly: true,
        modelTasksStarted: 0,
        productionIPC: true,
        temporarySidebar: true,
        sidebarSelectionNavigates: true,
        previewFocusRestored: true,
        travelSamplesRendered: true,
        package: path.basename(dmg),
      }),
    );
  } else if (browserTask) {
    let saves = 0;
    const savedAt: number[] = [],
      hovered = new Set<string>();
    browserFixture = createHTTPServer((request, response) => {
      if (request.url === "/save") {
        saves++;
        savedAt.push(Date.now());
        response.end(String(saves));
        return;
      }
      if (request.url?.startsWith("/hover?")) {
        hovered.add(
          new URL(request.url, "http://localhost").searchParams.get("id")!,
        );
        response.writeHead(204).end();
        return;
      }
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(
        '<!doctype html><title>Packaged browser fixture</title><h1>Notes</h1><label>Note<input></label><button>Save note</button><output>Saved: 0</output><button id="more-a">更多操作</button><button id="more-b">更多操作</button><script>document.querySelectorAll("[id^=more]").forEach(b=>b.onmouseenter=()=>fetch("/hover?id="+b.id));document.querySelector("button").onclick=async()=>document.querySelector("output").textContent="Saved: "+await(await fetch("/save",{method:"POST"})).text()</script>',
      );
    });
    browserFixture.listen(0, "127.0.0.1");
    await once(browserFixture, "listening");
    const address = browserFixture.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/`;
    const added = await command({
      type: "project.create",
      name: "Browser Check",
      commandId: randomUUID(),
      directories: [project],
    });
    projectId = added.projectId!;
    const start = await command({
      type: "conversation.start",
      projectId,
      commandId: randomUUID(),
      text: `用浏览器打开 ${url}，把鼠标依次移到两个“更多操作”按钮上，让我看到效果。然后在 Note 输入 packaged-browser-check，点击 Save note 两次，两次间隔五秒，确认 Saved: 2，并截一张图。完成后保留窗口，我要看。`,
    });
    const finished = await until(
      start.runId!,
      (run) => run.status === "completed",
    );
    assert.equal(saves, 2, "packaged browser must save exactly twice");
    assert.deepEqual([...hovered].sort(), ["more-a", "more-b"]);
    assert.ok(
      savedAt[1] - savedAt[0] >= 4800 && savedAt[1] - savedAt[0] < 7500,
      "Packaged repeat lost the five-second cadence",
    );
    const browserCalls = distinctBrowserActivities(finished.items).filter(
      (item) => {
        try {
          return /^(?:mcp__selfme__)?selfme_browser(?:\s+\(selfme(?: MCP Server)?\))?$/.test(
            String(JSON.parse(item.details).tool),
          );
        } catch {
          return false;
        }
      },
    );
    assert.ok(
      browserCalls.length >= 4,
      "installed CLI returned no host browser evidence",
    );
    assert.ok(
      browserCalls.some(
        (item) =>
          JSON.parse(item.details).arguments?.operation === "screenshot",
      ),
    );
    assert.ok(
      finished.items
        .filter((item) => item.type === "agentMessage")
        .some((item) => item.text.includes("Saved: 2")),
    );
    assert.equal(
      finished.items.filter((item) => item.type === "commandExecution").length,
      0,
    );
    assert.equal((await current()).browser?.pages.length, 1);
    assert.equal((await current()).browser?.pages[0].display, "window");
    for (const item of browserCalls) {
      const d = JSON.parse(item.details);
      if (d.source === "selfme.browser" && item.status === "completed") {
        const value = JSON.parse(d.contentItems[0].text);
        assert.equal(value.evidenceSource.id, item.id);
        if (value.snapshot) assert.equal(item.text, value.snapshot);
      }
    }
    await stop();
    await launch();
    assert.equal((await current()).browser?.status, "idle");
    assert.deepEqual((await current()).browser?.pages, []);
    console.log(
      JSON.stringify({
        phase: "verified",
        scope: "installed-browser-task",
        productionIPC: true,
        realCLI: true,
        realSaveCount: saves,
        actualHoverTargets: [...hovered],
        saveIntervalMs: savedAt[1] - savedAt[0],
        visibleWindow: true,
        browserActions: browserCalls.length,
        screenshot: true,
        taskPagesClosed: true,
        restartDoesNotConnect: true,
        userProfileTouched: false,
      }),
    );
  } else {
    projectId = await verifyOrganizationUI({
      evaluate: (expression) => bridge!.evaluate(expression),
      current,
      command,
      until,
      projectDirectory: project,
      capture: process.env.SELFME_REVIEW_DIR
        ? async (name) => {
            const directory = path.resolve(process.env.SELFME_REVIEW_DIR!);
            await mkdir(directory, { recursive: true });
            await bridge!.capture(path.join(directory, `${name}.png`));
          }
        : undefined,
    });
    const start = await command({
      type: "conversation.start",
      projectId,
      commandId: randomUUID(),
      text: `临时项目的 sum 函数算错了。请只在当前项目修复为数字相加，用 ${JSON.stringify(process.execPath)} --test 运行已有测试确认。结束时把 README.md 作为可打开的本地成果登记。不要联网搜索、安装依赖、调用电脑或发布任何东西。`,
    });
    const finished = await until(
      start.runId!,
      (run) => run.status === "completed",
    );
    const check = await execute(process.execPath, ["--test"], { cwd: project });
    assert.match(check.stdout, /pass 1/);
    assert.ok(
      finished.items.some(
        (item) => item.type === "commandExecution" && item.exitCode === 0,
      ),
    );
    const artifact = finished.artifacts?.find(
      (value) => value.kind === "file" && value.path?.endsWith("README.md"),
    );
    assert.ok(artifact, "打包后的 CLI 未交付本地说明文件。");
    const opened = await command({
      type: "artifact.open",
      runId: finished.id,
      artifactId: artifact.id,
    });
    assert.equal(opened.resource?.kind, "markdown");
    const interrupted = await command({
      type: "conversation.start",
      projectId,
      commandId: randomUUID(),
      text: "先了解这个项目可以怎样改进，只调查和解释，暂时不要修改文件或发布。",
    });
    await until(
      interrupted.runId!,
      (run) => run.status === "running" && !!run.turnId,
    );
    await stop();
    await launch();
    const restored = await current();
    const stopped = restored.runs.find((run) => run.id === interrupted.runId)!;
    assert.ok(
      ["paused", "recoverable"].includes(stopped.status),
      "已确认中断应暂停；未确认的中断应等待核对，不能重开后继续运行。",
    );
    assert.equal(stopped.prompts.length, 0);
    assert.equal(
      restored.runs.find((run) => run.id === finished.id)?.status,
      "completed",
    );
    const before = restored.runs.find(
      (run) => run.id === interrupted.runId,
    )!.itemCount;
    await sleep(1000);
    const unchanged = (await current()).runs.find(
      (run) => run.id === interrupted.runId,
    )!;
    assert.equal(
      unchanged.status,
      stopped.status,
      "重开不能在后台重新派发任务。",
    );
    assert.equal(
      unchanged.turnId,
      stopped.turnId,
      "未获得用户指令时不能启动新回合。",
    );
    assert.equal(unchanged.updatedAt, stopped.updatedAt);
    assert.equal(unchanged.itemCount, before, "重开不能自动重新执行中断任务。");
    const reopened = await command({
      type: "artifact.open",
      runId: finished.id,
      artifactId: artifact.id,
    });
    assert.equal(reopened.resource?.kind, "markdown");
    console.log(
      JSON.stringify({
        phase: "verified",
        package: path.basename(dmg),
        elapsedMs: Date.now() - startedAt,
        installationCopy: true,
        signatureIntegrity: true,
        asarDependencies: true,
        packagingClean: true,
        asarIntegrity: true,
        productionIPC: true,
        realCLI: true,
        fileFixVerified: true,
        artifactAfterRestart: true,
        activeQuitState: stopped.status,
        noAutomaticReplay: true,
      }),
    );
  }
} finally {
  await stop();
  if (browserFixture) {
    browserFixture.closeAllConnections();
    await new Promise<void>((resolve) =>
      browserFixture!.close(() => resolve()),
    );
  }
  if (mounted) await execute("hdiutil", ["detach", mount]).catch(() => {});
  await rm(temporary, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
