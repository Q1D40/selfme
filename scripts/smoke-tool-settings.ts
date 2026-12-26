import { macDevArchive } from "./development-package-paths.ts";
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
import {
  chooseRoleSetting,
  type RoleSetting,
  openAssistantTools,
  selectAssistantTool,
} from "./ui-role-settings.ts";

/** Real renderer/preload/core and executable discovery, with an isolated local CLI fixture. */
const root = fileURLToPath(new URL("../", import.meta.url));
const productionMain = process.argv.includes("--packaged")
  ? path.join(
      process.env.SELFME_PACKAGE_ROOT ?? path.join(root, macDevArchive),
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
    service_tier: "fast",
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
    effective: { model: string; effort: string; speed: string };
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
  await openCodex();
}
const assistantTrigger = '[data-role-config="assistant"]';
const configure = (field: RoleSetting, value: string) =>
  chooseRoleSetting(field, value, click, wait);
async function openCodex() {
  await click('.developer-tool-entry[aria-label^="Codex，"]');
  await wait("!!document.querySelector('.developer-tool-form')");
}
async function editAssistant() {
  await click(".developer-tool-back");
  await click(assistantTrigger);
  await wait(
    "!!document.querySelector('.role-config-panel [data-field=model]')",
  );
}
async function returnToCatalog() {
  await click(assistantTrigger);
  await openCodex();
  await wait("!!document.querySelector('.tool-model-catalog')");
}
async function refreshCatalog() {
  await writeFile(file, JSON.stringify(options));
  await click('[aria-label="刷新模型列表"]');
  await wait(
    "window.selfme.toolSettings.read('codex').modelStatus==='ready'&&!!document.querySelector('.tool-model-catalog .ui-icon-button:enabled')",
  );
}
async function assistantOptions() {
  const { model, tuning } = (await snapshot()).agentRoles!.assistant;
  return { model, ...tuning };
}
async function verifyChoice(
  field: Exclude<RoleSetting, "tool">,
  display: string,
  checkedId = "inherit",
) {
  const row = `.role-config-panel [data-field="${field}"]`;
  assert.equal(
    await evaluate(
      `document.querySelector('${row} .role-config-value')?.textContent.trim()`,
    ),
    display,
    field,
  );
  await click(row);
  assert.deepEqual(
    await evaluate(
      "Array.from(document.querySelectorAll('.role-config-options [aria-checked=true]'),el=>el.dataset.optionValue)",
    ),
    [checkedId],
    field,
  );
  if (checkedId === "inherit")
    assert.equal(
      await evaluate(
        "document.querySelector('.role-config-options [data-option-value=inherit]')?.textContent.trim()",
      ),
      `自动 · ${display}`,
    );
  await click(row);
}

async function verifyDefaultChanges() {
  const catalog = options.models;
  const initial = options.config;
  const refreshed = {
    ...initial,
    model: "fixture-model-b",
    model_reasoning_effort: "low",
    service_tier: "priority",
  };
  // Native settings and the CLI catalog can use opposite names for Fast.
  // Re-detection must observe a new default even at the same executable path.
  assert.equal((await settings()).effective.speed, "priority");
  await editAssistant();
  await verifyChoice("speed", "Fast");
  await returnToCatalog();
  options.config = refreshed;
  options.models = catalog.map((m) =>
    m.model === refreshed.model && m.serviceTiers
      ? { ...m, serviceTiers: [{ id: "fast", name: "Fast" }] }
      : m,
  );
  await writeFile(file, JSON.stringify(options));
  await click(".developer-tool-detect");
  await wait(
    "window.selfme.toolSettings.read('codex').effective?.speed==='fast'&&window.selfme.toolSettings.read('codex').modelStatus==='ready'&&!!document.querySelector('.developer-tool-detect:enabled')",
  );
  await editAssistant();
  await verifyChoice("model", "Model B");
  await verifyChoice("effort", "Low");
  await verifyChoice("speed", "Fast");
  assert.deepEqual(await assistantOptions(), { model: undefined });
  await configure("speed", "fast");
  await returnToCatalog();

  options.config = initial;
  options.models = catalog;
  await refreshCatalog();
  await editAssistant();
  await verifyChoice("model", "Model A");
  await verifyChoice("effort", "High");
  await verifyChoice("speed", "Fast", "priority");
  assert.deepEqual(await assistantOptions(), {
    model: undefined,
    speed: "fast",
  });
  await configure("effort", "low");
  const saved = { model: undefined, effort: "low", speed: "priority" };
  assert.deepEqual(await assistantOptions(), saved);
  await returnToCatalog();
  checked(
    "re-detection and refresh independently update native defaults, and Fast aliases follow the current catalog without changing stored choices",
  );

  // A still-listed model now offers different choices. Keep the old intent
  // until a deliberate edit, but show only the effective checked option.
  options.config = { ...initial, service_tier: "default" };
  options.models = catalog.map((m) =>
    m.model === initial.model && m.serviceTiers
      ? {
          ...m,
          supportedReasoningEfforts: [{ reasoningEffort: "high" }],
          serviceTiers: [{ id: "economy", name: "Economy" }],
        }
      : m,
  );
  await refreshCatalog();
  await editAssistant();
  await verifyChoice("effort", "High");
  await verifyChoice("speed", "标准");
  assert.deepEqual(await assistantOptions(), saved);
  await configure("speed", "economy");
  assert.deepEqual(await assistantOptions(), {
    model: undefined,
    speed: "economy",
  });
  await verifyChoice("speed", "Economy", "economy");
  await click(".role-config-head button");
  await wait(
    "!!document.querySelector('[data-role-config=assistant][data-inherited=true]')&&!document.querySelector('.role-config-head button')",
  );
  assert.deepEqual(await assistantOptions(), { model: undefined });
  await verifyChoice("speed", "标准");
  await returnToCatalog();
  options.models = catalog;
  await refreshCatalog();
  checked(
    "incompatible stored parameters fall back to checked automatic values, permit editing, and reset to the native selection",
  );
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
  assert.equal(first.runs[0].configuration?.requested.speed, "inherit");
  assert.equal(first.runs[0].configuration?.effective.speed, "priority");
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
  await verifyDefaultChanges();
  const native = (await settings()).effective;
  assert.equal("defaults" in (await settings()), false);
  await click(".tool-model-disclosure");
  assert.deepEqual(
    await evaluate(
      "Array.from(document.querySelectorAll('.tool-model-catalog ul:not([hidden]) li'),item=>item.textContent)",
    ),
    ["Model A", "Model B", "Model C", "Model Toggle"],
  );
  assert.equal(
    await evaluate(
      "!!document.querySelector('.tool-model-catalog .ui-select,.tool-model-catalog [data-field]')",
    ),
    false,
  );
  await capture("settings-native-models");
  await click(".tool-model-disclosure");
  await wait("!!document.querySelector('.tool-model-catalog ul[hidden]')");
  await editAssistant();
  await wait(
    "!!document.querySelector('[data-role-config=assistant][data-inherited=true]')&&!document.querySelector('.role-config-head button')",
  );
  await click(".role-config-panel [data-field=model]");
  assert.deepEqual(
    await evaluate(
      "Array.from(document.querySelectorAll('.role-config-options [data-option-value]'),o=>[o.dataset.optionValue, o.getAttribute('aria-checked'), o.textContent.trim()])",
    ),
    [
      ["inherit", "true", "自动 · Model A"],
      ["fixture-model-a", "false", "Model A"],
      ["fixture-model-b", "false", "Model B"],
      ["fixture-model-c", "false", "Model C"],
      ["fixture-toggle", "false", "Model Toggle"],
    ],
  );
  await click(".role-config-panel [data-field=model]");
  const selected = {
    model: "fixture-model-b",
    effort: "low",
    speed: "priority",
  };
  async function selectOptions() {
    await configure("model", selected.model);
    await configure("effort", selected.effort);
    await configure("speed", selected.speed);
    assert.deepEqual(await assistantOptions(), selected);
    assert.deepEqual((await settings()).effective, native);
  }
  await selectOptions();
  checked(
    "the CLI list is read-only and SelfMe independently saves model, effort and Fast service-tier IDs",
  );
  await configure("model", "fixture-model-a");
  assert.deepEqual(await assistantOptions(), {
    ...selected,
    model: "fixture-model-a",
  });
  await configure("model", "fixture-model-c");
  assert.deepEqual(await assistantOptions(), { model: "fixture-model-c" });
  const fields = () =>
    evaluate(
      "Array.from(document.querySelectorAll('.role-config-panel [data-field]'),e=>e.dataset.field)",
    );
  assert.deepEqual(await fields(), ["tool", "model"]);
  await capture("settings-model-only");
  await configure("model", "fixture-toggle");
  assert.deepEqual(await fields(), ["tool", "model", "effort"]);
  await configure("effort", "off");
  assert.deepEqual(await assistantOptions(), {
    model: "fixture-toggle",
    effort: "off",
  });
  await capture("settings-thinking-toggle");
  await configure("model", selected.model);
  assert.deepEqual(await assistantOptions(), { model: selected.model });
  await configure("effort", selected.effort);
  await configure("speed", selected.speed);
  await click(".role-config-panel [data-field=speed]");
  await wait(
    "!!document.querySelector('.role-config-options [data-option-value=priority][aria-checked=true]')",
  );
  await capture("settings-fast-menu");
  await click(".role-config-options [data-option-value=priority]");
  checked(
    "model changes preserve compatible choices, reset incompatible choices, and hide absent controls or show native thinking toggles",
  );
  await returnToCatalog();
  const catalog = options.models;
  options.models = catalog.map((model) =>
    model.model === selected.model && model.serviceTiers
      ? { ...model, serviceTiers: [] }
      : model,
  );
  await refreshCatalog();
  await editAssistant();
  assert.deepEqual(await assistantOptions(), selected);
  assert.deepEqual(await fields(), ["tool", "model", "effort"]);
  await configure("effort", "inherit");
  assert.deepEqual(await assistantOptions(), { model: selected.model });
  await returnToCatalog();
  options.models = catalog;
  await refreshCatalog();
  await editAssistant();
  await selectOptions();
  await returnToCatalog();
  checked(
    "editing a remaining field discards hidden incompatible options only after an explicit edit",
  );
  options.models = catalog.filter((m) => m.model !== selected.model);
  await refreshCatalog();
  await editAssistant();
  await click(".role-config-panel [data-field=model]");
  await wait(
    "document.querySelector('.role-config-options [data-option-value=fixture-model-b][aria-checked=true]:disabled')?.textContent.includes('未列出')",
  );
  assert.deepEqual(await assistantOptions(), selected);
  await click(".role-config-panel [data-field=model]");
  await returnToCatalog();
  options.models = [];
  await refreshCatalog();
  await wait("!!document.querySelector('.tool-model-disclosure:disabled')");
  assert.deepEqual(await assistantOptions(), selected);
  await editAssistant();
  await wait(
    "document.querySelector('.role-config-panel [data-field=model]:disabled')?.textContent.includes('未列出') && document.querySelector('.role-config-notice')?.textContent.includes('刷新')",
  );
  await click(".role-config-head button");
  await wait(
    "!!document.querySelector('[data-role-config=assistant][data-inherited=true]')",
  );
  assert.deepEqual(await assistantOptions(), { model: undefined });
  await returnToCatalog();
  options.models = catalog;
  await refreshCatalog();
  await editAssistant();
  await selectOptions();
  await returnToCatalog();
  checked(
    "catalog changes preserve intent, expose unavailable choices and allow resetting to native values even when the catalog is empty",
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
  await wait(
    "!document.querySelector('.developer-tool-fields .ui-error')&&!!document.querySelector('.developer-tool-detect:enabled')&&!!document.querySelector('.tool-model-catalog .ui-icon-button:enabled')",
  );
  checked(
    "invalid candidates show an error and preserve the usable executable",
  );
  const roles = (await snapshot()).agentRoles!;
  const unlisted = await evaluate<{ ok: boolean; error?: string }>(
    `window.selfme.send(${JSON.stringify({ type: "role.save", expectedRevision: roles.revision, role: { ...roles.assistant, tool: "codex", model: "relay/unlisted-model" } })})`,
  );
  assert.equal(unlisted.ok, false);
  assert.match(unlisted.error ?? "", /不在 CLI 的模型列表/);
  assert.deepEqual((await snapshot()).agentRoles, roles);
  options.failList = true;
  await writeFile(file, JSON.stringify(options));
  await click('[aria-label="刷新模型列表"]');
  await wait("!!document.querySelector('.tool-model-settings .ui-error')");
  assert.equal((await settings()).status, "ready");
  assert.deepEqual(await assistantOptions(), selected);
  options.failList = false;
  await refreshCatalog();
  await wait("!document.querySelector('.tool-model-settings .ui-error')");
  checked(
    "only native models and inheritance can be selected, and refresh errors preserve the usable tool and its preference",
  );
  await editAssistant();
  await wait(
    "document.querySelector('.role-config-panel [data-field=model]')?.textContent.includes('Model B')",
  );
  await evaluate(
    "window.selfme.setTheme('light');document.documentElement.dataset.theme='light'",
  );
  await capture("settings-light");
  await stop();
  await launch();
  await wait(
    "window.selfme.toolSettings.read('codex').status==='ready'&&window.selfme.toolSettings.read('codex').modelStatus==='ready'",
  );
  assert.deepEqual(await assistantOptions(), selected);
  assert.deepEqual((await settings()).effective, native);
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
  await wait(
    `[...document.querySelectorAll('.message-author .expert-tool-identity')].some(el=>["本轮配置","Model B","Low","Fast"].every(text=>el.dataset.tooltip?.includes(text)))`,
  );
  const requests = (await readFile(file + ".jsonl", "utf8"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const turns = requests.filter((r) => r.method === "turn/start");
  assert.equal(turns[0].params.serviceTier, "priority");
  const turn = turns.at(-1);
  assert.equal(turn.params.model, "fixture-model-b");
  assert.equal(turn.params.effort, "low");
  assert.equal(turn.params.serviceTier, "priority");
  checked(
    "a real IPC task reaches the local CLI with selected settings and displays the returned run configuration",
  );
  await openSettings();
  await editAssistant();
  await configure("model", "inherit");
  assert.deepEqual(await assistantOptions(), { ...selected, model: undefined });
  await configure("effort", "inherit");
  await configure("speed", "inherit");
  await wait(
    "!!document.querySelector('[data-role-config=assistant][data-inherited=true]')",
  );
  assert.deepEqual(await assistantOptions(), { model: undefined });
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
  const chatTrigger = '[data-role-config="chat"]';
  await click(chatTrigger);
  await configure("model", "fixture-model-a");
  await configure("effort", "low");
  await configure("speed", "priority");
  const pinned = await snapshot();
  assert.deepEqual(
    pinned.conversations.find((c) => c.id === run.conversationId)
      ?.tuningOverride,
    { effort: "low", speed: "priority" },
  );
  assert.deepEqual(await assistantOptions(), { model: undefined });
  assert.deepEqual((await settings()).effective, native);
  await click(chatTrigger);
  await input(".composer textarea", "ordinary scoped options");
  await submitComposer();
  await wait(
    `window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.some(x=>x.goal==='ordinary scoped options' && x.status==='completed'))`,
  );
  const scoped = (await snapshot()).runs.find(
    (x) => x.goal === "ordinary scoped options",
  )!;
  assert.equal(scoped.threadId, resumed.threadId);
  assert.equal(scoped.configuration?.effective.effort, "low");
  assert.equal(scoped.configuration?.effective.speed, "priority");
  const latestTurn = (await readFile(file + ".jsonl", "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .findLast((r) => r.method === "turn/start");
  assert.equal(latestTurn.params.effort, "low");
  assert.equal(latestTurn.params.serviceTier, "priority");
  await click(chatTrigger);
  await configure("model", "fixture-toggle");
  await wait(
    "document.querySelector('.role-config-panel [data-field=effort]')?.textContent.includes('思考模式')&&!document.querySelector('.role-config-panel [data-field=speed]')",
  );
  await configure("effort", "off");
  assert.deepEqual(
    (await snapshot()).conversations.find((c) => c.id === run.conversationId)
      ?.tuningOverride,
    { effort: "off" },
  );
  await click(".role-config-head button");
  await wait(
    "!!document.querySelector('[data-role-config=chat][data-inherited=true]')&&!document.querySelector('.role-config-head button')",
  );
  await click(chatTrigger);
  const reset = (await snapshot()).conversations.find(
    (c) => c.id === run.conversationId,
  )!;
  assert.equal(reset.tuningOverride, undefined);
  assert.equal(reset.toolOverride, undefined);
  assert.equal(reset.modelOverride, undefined);
  checked(
    "role controls set the next native turn, filter unsupported parameters and reset without touching the CLI defaults",
  );
  if (process.argv.includes("--claude-native")) {
    await openAssistantTools(click);
    assert.equal(
      await evaluate(
        "document.querySelector('.role-config-options [data-option-value=claude]').disabled",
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
