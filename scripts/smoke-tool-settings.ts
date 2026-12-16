import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  chmod,
  rm,
  realpath,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  CommandResult,
  RendererCommand,
} from "../packages/contracts/src/contracts.ts";
import { DevTools } from "./ui-devtools.ts";
import { openAssistantTools, selectAssistantTool } from "./ui-role-settings.ts";

/** Real renderer/preload/core and executable discovery, with an isolated local CLI fixture. */
const root = fileURLToPath(new URL("../", import.meta.url));
const productionMain = process.argv.includes("--packaged")
  ? path.join(
      process.env.SELFME_PACKAGE_ROOT ??
        path.join(
          root,
          `release/mac-${process.arch}/SelfMe.app/Contents/Resources/app.asar`,
        ),
      "dist/desktop/main.cjs",
    )
  : path.join(root, "dist/desktop/main.cjs");
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-settings-ui-")),
);
const checkTerminal =
  process.argv.includes("--terminal") && process.platform === "darwin";
const data = path.join(scratch, "data"),
  file = path.join(scratch, "settings.json"),
  wrapper = path.join(
    scratch,
    checkTerminal ? "SelfMe QA's codex" : "codex QA",
  ),
  signIn = path.join(scratch, "native-sign-in"),
  entry = path.join(scratch, "owned-main.cjs"),
  pids = path.join(scratch, "pids");
const review = process.env.SELFME_REVIEW_DIR;
const options = {
  delay: 150,
  failList: false,
  config: {
    model: "fixture-model-a",
    model_provider: "fixture-provider",
    model_reasoning_effort: "high",
    service_tier: "default",
  },
  models: [
    {
      model: "fixture-model-a",
      displayName: "Model A",
      supportedReasoningEfforts: [
        { reasoningEffort: "low" },
        { reasoningEffort: "high" },
      ],
      serviceTiers: [{ id: "priority", name: "Fast" }],
    },
    {
      model: "fixture-model-b",
      displayName: "Model B",
      supportedReasoningEfforts: [{ reasoningEffort: "low" }],
      serviceTiers: [{ id: "priority", name: "Fast" }],
    },
    { model: "fixture-model-c", displayName: "Model C", supportsSpeed: false },
    {
      model: "fixture-toggle",
      displayName: "Model Toggle",
      supportedReasoningEfforts: [
        { reasoningEffort: "off", displayName: "关闭" },
        { reasoningEffort: "on", displayName: "开启" },
      ],
      supportsSpeed: false,
    },
  ],
};
let launches = 0;
let child: ChildProcess | null = null,
  bridge: DevTools | null = null,
  stderr = "";
const checks: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const evaluate = <T>(code: string) => {
  assert.ok(bridge);
  return bridge.evaluate<T>(code);
};
async function wait(code: string) {
  const end = Date.now() + 15000;
  while (!(await evaluate(code))) {
    assert.ok(Date.now() < end, "Timed out: " + code);
    await sleep(30);
  }
  await sleep(100);
}
async function click(selector: string) {
  const point = await evaluate<{ x: number; y: number }>(
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled)throw new Error('Missing control: '+${JSON.stringify(selector)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`,
  );
  await bridge!.pointerMove(point.x, point.y);
  await bridge!.pointerClick(point.x, point.y);
  await sleep(100);
}
async function clickText(selector: string, text: string) {
  await evaluate(
    `(()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>(e.querySelector('[data-option-label]')??e).textContent.trim()===${JSON.stringify(text)});if(!e)throw new Error('Missing action: '+${JSON.stringify(text)});e.dataset.qaAction='target';})()`,
  );
  await click('[data-qa-action="target"]');
  await evaluate(
    `document.querySelectorAll('[data-qa-action]').forEach(e=>delete e.dataset.qaAction)`,
  );
}
async function input(selector: string, value: string) {
  await evaluate(
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await sleep(100);
}
async function submitComposer() {
  await evaluate("document.querySelector('.composer textarea').focus()");
  await bridge!.request("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
  });
  await bridge!.request("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
  });
}
async function command(c: RendererCommand): Promise<CommandResult> {
  const r = await evaluate<{
    ok: boolean;
    value: CommandResult;
    error?: string;
  }>(`window.selfme.send(${JSON.stringify(c)})`);
  assert.ok(r.ok, r.error ?? "IPC command failed");
  return r.value;
}
const snapshot = async () => (await command({ type: "snapshot" })).snapshot;
const settings = () =>
  evaluate<{
    defaults: { model: string; effort: string; speed: string };
    mode: string;
    status: string;
  }>("window.selfme.toolSettings.read('codex')");
const checked = (label: string) => {
  checks.push(label);
  console.log(JSON.stringify({ check: label }));
};
async function capture(name: string) {
  if (review) {
    await mkdir(review, { recursive: true });
    await bridge!.capture(path.join(review, name + ".png"));
  }
}
async function launch() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const a = server.address();
  assert.ok(a && typeof a !== "string");
  await new Promise<void>((r) => server.close(() => r()));
  const env: NodeJS.ProcessEnv = { ...process.env, SELFME_DATA_DIR: data };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SELFME_CODEX_PATH;
  delete env.SELFME_RENDERER_URL;
  if (launches++ === 0)
    env.SELFME_CODEX_PATH = path.join(scratch, "not-installed");
  child = spawn(
    createRequire(import.meta.url)("electron") as string,
    [
      entry,
      `--remote-debugging-port=${a.port}`,
      "--remote-debugging-address=127.0.0.1",
    ],
    { cwd: root, env, detached: true, stdio: ["ignore", "ignore", "pipe"] },
  );
  child.stderr!.on(
    "data",
    (b) => (stderr = (stderr + String(b)).slice(-12000)),
  );
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    assert.equal(child.exitCode, null, stderr);
    try {
      const targets = (await (
        await fetch(`http://127.0.0.1:${a.port}/json/list`)
      ).json()) as Array<{
        url: string;
        type: string;
        webSocketDebuggerUrl: string;
      }>;
      const target = targets.find(
        (t) => t.type === "page" && t.url.startsWith("file:"),
      );
      if (target) {
        const ws = new WebSocket(target.webSocketDebuggerUrl);
        await once(ws, "open");
        bridge = new DevTools(ws);
        break;
      }
    } catch {}
    await sleep(50);
  }
  assert.ok(bridge, stderr);
  await wait("!!window.selfme&&!!document.querySelector('.composer textarea')");
}
async function stop() {
  bridge?.close();
  bridge = null;
  if (child && child.exitCode === null && child.signalCode === null) {
    const ended = once(child, "exit");
    child.kill("SIGTERM");
    await Promise.race([ended, sleep(12000)]);
    if (child.exitCode === null && child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      await Promise.race([ended, sleep(2000)]);
    }
  }
  child = null;
}
async function openSettings() {
  await click(".rail-settings");
  await clickText("#secondary-sidebar button", "AI 工具");
  await wait("document.querySelectorAll('.developer-tool-entry').length===8");
  await click('.developer-tool-entry[aria-label^="Codex，"]');
  await wait("!!document.querySelector('.tool-model-settings')");
}
async function choose(field: string, value: string) {
  await click(`.tool-model-settings .ui-select[aria-label^="${field}，"]`);
  await clickText('[role="option"]', value);
}
try {
  await mkdir(data);
  await writeFile(file, JSON.stringify(options));
  await writeFile(
    wrapper,
    `#!${process.execPath}\n` +
      `process.env.SELFME_TEST_CODEX_AUTH=${JSON.stringify(signIn)};\nif(process.argv.length===2){require('node:fs').writeFileSync(${JSON.stringify(signIn)},'configured');process.exit(0)}\n` +
      `if(process.argv.includes('--version')){process.stdout.write('codex-cli 0.167.2-fixture\\n')}else{process.env.SELFME_SETTINGS_FIXTURE=${JSON.stringify(file)};require('node:fs').appendFileSync(${JSON.stringify(pids)},process.pid+'\\n');import(${JSON.stringify(pathToFileURL(path.join(root, "tests/fixtures/app-server.mjs")).href)})}\n`,
  );
  await chmod(wrapper, 0o700);
  await writeFile(
    entry,
    `const{app,BrowserWindow,dialog}=require('electron');BrowserWindow.prototype.show=function(){};dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(wrapper)}]});app.whenReady().then(()=>app.dock?.hide());require(${JSON.stringify(productionMain)});`,
  );
  // No override: restore the saved executable on the second launch, not an environment shortcut.
  // The first launch deliberately has no CLI, so bootstrap through real manual detection below.
  await launch();
  await wait("window.selfme.toolSettings.read('codex').status==='missing'");
  const firstMessage = "approval";
  const draft = () =>
    evaluate<string>("document.querySelector('.composer textarea').value");
  await input(".composer textarea", firstMessage);
  await submitComposer();
  await wait("document.body.innerText.includes('未找到指定位置的 Codex')");
  assert.equal((await snapshot()).conversations.length, 0);
  assert.equal((await snapshot()).runs.length, 0);
  assert.equal(await draft(), firstMessage);
  checked(
    "a missing tool leaves the first message intact without creating an empty conversation",
  );
  await openSettings();
  await clickText(".ui-segmented button", "指定路径");
  await click('[aria-label="选择可执行文件"]');
  assert.equal(
    await evaluate("document.querySelector('.developer-tool-path').value"),
    wrapper,
  );
  await click(".developer-tool-detect");
  {
    await wait(
      "window.selfme.toolSettings.read('codex').needsSetup===true",
    ).catch(async (error) => {
      console.error(
        await evaluate(
          "({view:window.selfme.toolSettings.read('codex'), form:document.querySelector('.developer-tool-form')?.innerText})",
        ),
      );
      throw error;
    });
    const terminalState = await evaluate<{
      primary: boolean;
      enabled: boolean;
      label: string;
    }>(`(() => {
      const button = document.querySelector('.developer-tool-terminal button');
      const config = window.selfme.toolSettings.read('codex');
      return {
        terminalService: typeof window.selfme.toolSettings.openTerminal,
        primary: button?.classList.contains('ui-button--primary') ?? false,
        enabled: !!button && !button.disabled,
        label: document.querySelector('.developer-tool-header .ui-badge')?.textContent,
        button: button?.outerHTML ?? null,
        form: document.querySelector('.developer-tool-form')?.innerText,
        config: {status:config.status, path:config.path, version:config.version, mode:config.mode, needsSetup:config.needsSetup},
      };
    })()`);
    assert.ok(
      terminalState.primary &&
        terminalState.enabled &&
        terminalState.label === "已安装，待配置",
      JSON.stringify(terminalState),
    );
    await capture("settings-terminal-setup-needed");
    if (checkTerminal) {
      await click(".developer-tool-terminal button");
      const deadline = Date.now() + 15000;
      while (
        (await readFile(signIn, "utf8").catch(() => "")) !== "configured"
      ) {
        assert.ok(
          Date.now() < deadline,
          await evaluate(
            "document.querySelector('.developer-tool-form [role=alert]')?.textContent ?? 'Terminal did not start the exact executable'",
          ),
        );
        await sleep(150);
      }
    } else {
      // Supply the fixture's login locally. No user profile or terminal is opened.
      await writeFile(signIn, "configured");
    }
    await click(".developer-tool-detect");
    checked(
      checkTerminal
        ? "setup-needed state opens the exact manual executable in macOS Terminal, then rechecks it"
        : "an installed tool without an account offers setup before a local sign-in and recheck",
    );
  }
  await wait(
    "window.selfme.toolSettings.read('codex').status==='ready'&&window.selfme.toolSettings.read('codex').modelStatus==='ready'",
  );
  if (process.platform === "darwin") {
    assert.equal(
      await evaluate(
        "document.querySelector('.developer-tool-terminal button')?.textContent",
      ),
      "在终端打开",
    );
    assert.equal(
      await evaluate(
        "document.querySelector('.developer-tool-terminal button')?.classList.contains('ui-button--ghost')",
      ),
      true,
    );
  }
  assert.equal((await settings()).mode, "manual");
  checked("native executable picker, version detection and saved manual path");
  await click('.activity-rail .rail-item[aria-label="SelfMe"]');
  await wait("!!document.querySelector('.composer textarea')");
  assert.equal(await draft(), firstMessage);
  await submitComposer();
  await wait("!!document.querySelector('.activity-approval-actions')");
  await clickText(".activity-approval-actions button", "不允许");
  await wait("!document.querySelector('.activity-approval-actions')");
  await wait(
    "window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.some(x=>x.status==='completed'))",
  );
  const first = await snapshot();
  assert.equal(first.runs.length, 1);
  assert.equal(first.conversations.length, 1);
  const decisions = (await readFile(file + ".jsonl", "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((r) => r.method === "fixture/approvalDecision");
  assert.deepEqual(
    decisions.map((r) => r.params.decision),
    ["decline"],
  );
  assert.equal(await draft(), "");
  checked(
    "retrying the unchanged draft starts one task and delivers one refusal to the CLI",
  );
  await openSettings();
  await choose("模型", "Model B");
  await choose("推理强度", "Low");
  await choose("速度", "Fast");
  assert.deepEqual((await settings()).defaults, {
    model: "fixture-model-b",
    effort: "low",
    speed: "priority",
  });
  checked(
    "native catalogue controls save exact model, effort and Fast service-tier IDs",
  );
  await choose("模型", "Model A");
  assert.equal((await settings()).defaults.effort, "low");
  assert.equal((await settings()).defaults.speed, "priority");
  await choose("模型", "Model C");
  assert.deepEqual((await settings()).defaults, {
    model: "fixture-model-c",
    effort: "inherit",
    speed: "inherit",
  });
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.tool-model-settings .ui-select').length",
    ),
    1,
  );
  assert.ok(
    await evaluate(
      "document.querySelector('.tool-model-settings [role=status]').textContent.includes('速度')",
    ),
  );
  await capture("settings-model-only");
  await choose("模型", "Model Toggle");
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.tool-model-settings .ui-select').length",
    ),
    2,
  );
  await choose("思考模式", "关闭");
  assert.equal((await settings()).defaults.effort, "off");
  await capture("settings-thinking-toggle");
  await choose("模型", "Model B");
  assert.equal((await settings()).defaults.effort, "inherit");
  await choose("推理强度", "Low");
  await choose("速度", "Fast");
  await click('.tool-model-settings .ui-select[aria-label^="速度，"]');
  await capture("settings-fast-menu");
  await clickText('[role="option"]', "Fast");
  checked(
    "model changes preserve compatible choices, reset incompatible choices once, and hide absent controls or show native thinking toggles",
  );
  const catalog = options.models;
  options.models = [];
  await writeFile(file, JSON.stringify(options));
  await click('[aria-label="刷新模型列表"]');
  await wait("window.selfme.toolSettings.read('codex').modelStatus==='ready'");
  assert.equal((await settings()).defaults.speed, "priority");
  await click('.tool-model-settings .ui-select[aria-label^="模型，"]');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('[role="option"]'), (option) => ({
      label: option.querySelector('[data-option-label]').textContent,
      selected: option.getAttribute('aria-selected') === 'true',
      disabled: option.disabled,
    }))`),
    [
      { label: "跟随 CLI · fixture-model-a", selected: false, disabled: false },
      { label: "fixture-model-b · 未列出", selected: true, disabled: true },
    ],
  );
  await click('.tool-model-settings .ui-select[aria-label^="模型，"]');
  await click('.tool-model-settings .ui-select[aria-label^="推理强度，"]');
  assert.ok(
    await evaluate("!!document.querySelector('[role=option][disabled]')"),
  );
  await clickText('[role="option"]', "跟随 CLI");
  assert.equal((await settings()).defaults.speed, "inherit");
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.tool-model-settings .ui-select').length",
    ),
    1,
  );
  options.models = catalog;
  await writeFile(file, JSON.stringify(options));
  await click('[aria-label="刷新模型列表"]');
  await wait("window.selfme.toolSettings.read('codex').modelStatus==='ready'");
  await choose("推理强度", "Low");
  await choose("速度", "Fast");
  checked(
    "catalog changes preserve old intent, expose unavailable saved choices and allow recovery to native inheritance",
  );
  await capture("settings-dark");
  await input(".developer-tool-path", path.join(scratch, "missing"));
  await click(".developer-tool-detect");
  await wait(
    "document.querySelector('.developer-tool-fields .ui-error')?.textContent.includes('未找到')",
  );
  assert.equal((await snapshot()).tool.status, "ready");
  assert.equal((await settings()).mode, "manual");
  await input(".developer-tool-path", wrapper);
  await click(".developer-tool-detect");
  await wait("!document.querySelector('.developer-tool-fields .ui-error')");
  checked(
    "invalid candidates show an error and preserve the usable executable",
  );
  await click('.tool-model-settings .ui-select[aria-label^="模型，"]');
  assert.deepEqual(
    await evaluate(
      `Array.from(document.querySelectorAll('[role="option"] [data-option-label]'), (label) => label.textContent)`,
    ),
    ["跟随 CLI · Model A", "Model A", "Model B", "Model C", "Model Toggle"],
  );
  await capture("settings-native-models");
  await clickText('[role="option"]', "Model B");
  const unlisted = await evaluate<{ ok: boolean; error?: string }>(
    `window.selfme.toolSettings.saveDefaults('codex', {model:'relay/unlisted-model', effort:'inherit', speed:'inherit'})`,
  );
  assert.equal(unlisted.ok, false);
  assert.match(unlisted.error ?? "", /不在 CLI 的模型列表/);
  assert.equal((await settings()).defaults.model, "fixture-model-b");
  options.failList = true;
  await writeFile(file, JSON.stringify(options));
  await click('[aria-label="刷新模型列表"]');
  await wait("!!document.querySelector('.tool-model-settings .ui-error')");
  assert.equal((await settings()).status, "ready");
  assert.equal((await settings()).defaults.model, "fixture-model-b");
  options.failList = false;
  await writeFile(file, JSON.stringify(options));
  await click('[aria-label="刷新模型列表"]');
  await wait("!document.querySelector('.tool-model-settings .ui-error')");
  checked(
    "only native models and inheritance can be selected, and refresh errors preserve the usable tool and its preference",
  );
  await choose("模型", "Model B");
  await choose("推理强度", "Low");
  await choose("速度", "Fast");
  await evaluate(
    "window.selfme.setTheme('light');document.documentElement.dataset.theme='light'",
  );
  await capture("settings-light");
  await stop();
  await launch();
  await wait(
    "window.selfme.toolSettings.read('codex').status==='ready'&&window.selfme.toolSettings.read('codex').modelStatus==='ready'",
  );
  assert.deepEqual((await settings()).defaults, {
    model: "fixture-model-b",
    effort: "low",
    speed: "priority",
  });
  checked(
    "app restart restores the executable and model preferences from its own database",
  );
  await click(".app-project-sidebar-new");
  assert.equal(
    await evaluate("!!document.querySelector('.activity-approval-actions')"),
    false,
  );
  await input(".composer textarea", "ordinary");
  await submitComposer();
  await wait(
    `window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.some(x=>x.id!==${JSON.stringify(first.runs[0].id)}&&x.status==='completed'))`,
  );
  const run = (await snapshot()).runs.find(
    (r) => r.id !== first.runs[0].id && r.status === "completed",
  )!;
  assert.equal(run.configuration!.effective.model, "fixture-model-b");
  assert.equal(run.configuration!.effective.speed, "priority");
  await click(".composer-tool");
  assert.ok(
    await evaluate(
      "document.querySelector('.composer-tool-configuration[title]')?.textContent.includes('Model B')",
    ),
  );
  await click(".composer-tool");
  const requests = (await readFile(file + ".jsonl", "utf8"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const turn = requests.filter((r) => r.method === "turn/start").at(-1);
  assert.equal(turn.params.model, "fixture-model-b");
  assert.equal(turn.params.effort, "low");
  assert.equal(turn.params.serviceTier, "priority");
  checked(
    "a real IPC task reaches the local CLI with selected settings and displays the returned run configuration",
  );
  await openSettings();
  await choose("模型", "跟随 CLI · Model A");
  assert.equal((await settings()).defaults.effort, "low");
  assert.equal((await settings()).defaults.speed, "priority");
  await choose("推理强度", "跟随 CLI");
  await choose("速度", "跟随 CLI");
  await click('.activity-rail .rail-item[aria-label="SelfMe"]');
  const next = await command({
    type: "conversation.message",
    conversationId: run.conversationId!,
    text: "ordinary",
    commandId: crypto.randomUUID(),
  });
  await wait(
    `window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.find(x=>x.id===${JSON.stringify(next.runId)})?.status==='completed')`,
  );
  const resumed = (await snapshot()).runs.find((r) => r.id === next.runId)!;
  assert.equal(resumed.threadId, run.threadId);
  assert.equal(resumed.configuration!.effective.model, "fixture-model-a");
  assert.equal(resumed.configuration!.effective.effort, "high");
  assert.equal(resumed.configuration!.effective.speed, "default");
  checked(
    "switching back to follow CLI resets an existing conversation to its actual project defaults",
  );
  if (process.argv.includes("--claude-native")) {
    await openAssistantTools(click);
    assert.equal(
      await evaluate(
        "document.querySelector('.app-settings-popup [data-option-value=claude]').disabled",
      ),
      true,
    );
    await capture("assistant-tool-unconfigured");
    await click('[data-settings-section="tools"]');
    await click('.developer-tool-entry[aria-label^="Claude Code，"]');
    await click(".developer-tool-detect");
    await wait(
      "window.selfme.toolSettings.read('claude').status==='ready'&&window.selfme.toolSettings.read('claude').modelStatus==='ready'",
    );
    assert.ok(
      await evaluate(
        "window.selfme.toolSettings.read('claude').models.some(m=>m.source==='catalog')",
      ),
    );
    await evaluate(
      "window.selfme.setTheme('dark');document.documentElement.dataset.theme='dark'",
    );
    await capture("claude-settings-dark");
    await evaluate(
      "window.selfme.setTheme('light');document.documentElement.dataset.theme='light'",
    );
    await capture("claude-settings-light");
    await selectAssistantTool("claude", click, evaluate, wait);
    const conversation = (await snapshot()).conversations.find(
      (c) => c.id === run.conversationId,
    )!;
    assert.equal(conversation.toolId, "codex");
    assert.equal(conversation.threadId, run.threadId);
    await stop();
    await launch();
    await wait(
      "window.selfme.toolSettings.read('claude').status==='ready'&&window.selfme.toolSettings.read('codex').status==='ready'",
    );
    assert.equal((await snapshot()).selectedTool, "claude");
    assert.equal(
      (await snapshot()).conversations.find((c) => c.id === run.conversationId)!
        .threadId,
      run.threadId,
    );
    checked(
      "installed Claude Code SDK loads inside the real core, native models render in the shared settings, the assistant binding survives restart and historical native sessions still belong to their original work",
    );
  }
  assert.ok(
    requests.every(
      (r) => !["config/value/write", "config/batchWrite"].includes(r.method),
    ),
  );
  console.log(
    JSON.stringify({
      settingsUI: true,
      checks,
      realIPC: true,
      isolatedData: true,
      modelTasks: 0,
    }),
  );
} catch (e) {
  await capture("settings-failure").catch(() => {});
  console.error(stderr);
  throw e;
} finally {
  await stop();
  for (const pid of new Set(
    (await readFile(pids, "utf8").catch(() => ""))
      .split("\n")
      .map(Number)
      .filter((p) => Number.isSafeInteger(p) && p > 0),
  )) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
  await rm(scratch, { recursive: true, force: true });
}
