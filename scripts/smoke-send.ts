import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import {
  mkdtemp,
  mkdir,
  writeFile,
  chmod,
  readFile,
  rm,
  realpath,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Snapshot } from "../packages/contracts/src/contracts.ts";
import { Store } from "../packages/engine/src/store.ts";
import { DevTools } from "./ui-devtools.ts";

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
  await mkdtemp(path.join(os.tmpdir(), "selfme-send-ui-")),
);
const data = path.join(scratch, "data"),
  file = path.join(scratch, "settings.json"),
  wrapper = path.join(scratch, "codex QA"),
  entry = path.join(scratch, "owned-main.cjs");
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
  ],
};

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
async function sendEnter() {
  for (const type of ["keyDown", "keyUp"])
    await bridge!.request("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
    });
}
async function getSnapshot() {
  return evaluate<Snapshot>(
    "window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot)",
  );
}
async function pauseAll() {
  const s = await getSnapshot();
  for (const run of s.runs.filter((r) =>
    ["starting", "running", "awaiting_input", "pausing"].includes(r.status),
  ))
    await evaluate(
      `window.selfme.send(${JSON.stringify({ type: "run.pause", runId: run.id, commandId: crypto.randomUUID() })})`,
    );
  await wait(
    "window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.every(r=>!['starting','running','awaiting_input','pausing'].includes(r.status)))",
  );
}
async function click(selector: string) {
  const point = await evaluate<{ x: number; y: number }>(
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled)throw new Error('Missing control: '+${JSON.stringify(selector)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`,
  );
  await bridge!.pointerMove(point.x, point.y);
  await bridge!.pointerClick(point.x, point.y);
  await sleep(100);
}
async function input(selector: string, value: string) {
  await evaluate(
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await sleep(100);
}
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
  for (const id of [
    "CLAUDE",
    "ANTIGRAVITY",
    "GROK",
    "QWEN",
    "KIMI",
    "MINIMAX",
    "DSH",
  ])
    env[`SELFME_${id}_PATH`] = path.join(scratch, "not-installed");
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
try {
  await mkdir(data);
  await writeFile(file, JSON.stringify(options));
  await writeFile(
    wrapper,
    `#!${process.execPath}\nif(process.argv.includes('--version')){process.stdout.write('codex-cli 0.167.2-fixture\\n')}else{process.env.SELFME_SETTINGS_FIXTURE=${JSON.stringify(file)};import(${JSON.stringify(pathToFileURL(path.join(root, "tests/fixtures/app-server.mjs")).href)})}\n`,
  );
  await chmod(wrapper, 0o700);
  const store = new Store(path.join(data, "selfme.sqlite"));
  store.putPreference("tool-settings.v1", {
    mode: "manual",
    path: wrapper,
    defaults: { model: "inherit", effort: "inherit", speed: "inherit" },
  });
  store.close();
  await writeFile(
    entry,
    `const{app,BrowserWindow}=require('electron');BrowserWindow.prototype.show=function(){};app.whenReady().then(()=>app.dock?.hide());require(${JSON.stringify(productionMain)});`,
  );
  await launch();
  await wait("window.selfme.toolSettings.read('codex').status==='ready'");
  await writeFile(file, JSON.stringify({ ...options, configDelay: 1500 }));
  await input(".composer textarea", "检查发送响应");
  await click(".composer textarea");
  await evaluate(`(()=>{
    window.sendTiming={start:performance.now(),cleared:null,bubble:null};
    const record=()=>{
      if(!document.querySelector('.composer textarea')?.value && !window.sendTiming.cleared) window.sendTiming.cleared=performance.now()-window.sendTiming.start;
      if([...document.querySelectorAll('.user-message')].some(e=>e.textContent==='检查发送响应')&&!window.sendTiming.bubble)window.sendTiming.bubble=performance.now()-window.sendTiming.start;
    };
    new MutationObserver(record).observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true});
  })()`);
  for (const type of ["keyDown", "keyUp"])
    await bridge!.request("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
    });
  await wait(
    "window.sendTiming.cleared!==null && window.sendTiming.bubble!==null",
  );
  const timing = await evaluate<{ cleared: number; bubble: number }>(
    "window.sendTiming",
  );
  console.log(JSON.stringify({ timing }));
  assert.ok(
    timing.cleared < 200,
    "Composer must acknowledge Enter before native initialization",
  );
  assert.ok(
    timing.bubble < 200,
    "Pending user bubble must appear before native initialization",
  );
  checked(
    "Enter response measured independently of native permission discovery",
  );
  await capture("send-response");
  // Type the exact same text again; acknowledgement must not clear the new draft.
  await input(".composer textarea", "检查发送响应");
  await sendEnter();
  await sendEnter();
  await wait(
    "window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.length===1)",
  );
  await wait("!document.querySelector('.pending-message')");
  assert.equal(
    await evaluate("document.querySelector('.composer textarea').value"),
    "检查发送响应",
  );
  assert.equal((await getSnapshot()).runs.flatMap((r) => r.inputs).length, 1);
  assert.equal(
    await evaluate("document.querySelectorAll('.user-message').length"),
    1,
  );
  checked(
    "typing ahead is preserved, repeated Enter cannot duplicate the pending input, and native acknowledgement replaces it once",
  );
  await writeFile(file, JSON.stringify(options));
  await pauseAll();

  await click(".app-project-sidebar-new");
  await writeFile(
    file,
    JSON.stringify({
      ...options,
      configDelay: 1200,
      configError: "fixture: permission check unavailable",
    }),
  );
  await input(".composer textarea", "失败时保留原文");
  await click(".composer textarea");
  await sendEnter();
  await wait("!!document.querySelector('.pending-message')");
  await click(".app-project-sidebar-conversation");
  await wait(
    "Object.values(JSON.parse(localStorage.getItem('selfme-app-drafts'))).some(d => d.text === '失败时保留原文' && !d.submission)",
  );
  assert.equal(
    await evaluate("!!document.querySelector('.error-banner')"),
    false,
  );
  await click(".app-project-sidebar-new");
  await wait(
    "document.querySelector('.composer textarea').value==='失败时保留原文' && !document.querySelector('.pending-message') && !!document.querySelector('.error-banner')",
  );
  await click(".rail-settings");
  await wait("!!document.querySelector('.app-settings-page')");
  assert.equal(
    await evaluate("!!document.querySelector('.error-banner')"),
    false,
  );
  await click(".rail-home");
  await wait("!!document.querySelector('.error-banner')");
  await click(".app-project-sidebar-conversation");
  await wait(
    "document.querySelector('.user-message')?.textContent==='检查发送响应'",
  );
  assert.equal(
    await evaluate("!!document.querySelector('.error-banner')"),
    false,
  );
  await click(".app-project-sidebar-new");
  await wait(
    "document.querySelector('.composer textarea').value==='失败时保留原文' && !!document.querySelector('.error-banner')",
  );
  await click(".composer textarea");
  checked(
    "a delayed rejection follows its original draft across conversations and settings",
  );

  await writeFile(
    file,
    JSON.stringify({
      ...options,
      configDelay: 1200,
      configError: "fixture: permission check unavailable",
    }),
  );
  await sendEnter();
  await wait("!!document.querySelector('.pending-message')");
  await input(".composer textarea", "发送过程中继续写的新内容");
  await wait("!!document.querySelector('.pending-message-recovery')");
  assert.equal(
    await evaluate("document.querySelector('.composer textarea').value"),
    "发送过程中继续写的新内容",
  );
  await capture("send-failure");
  await writeFile(file, JSON.stringify(options));
  await click(".pending-message-recovery .text-button");
  await wait("!document.querySelector('.pending-message')");
  assert.equal(
    await evaluate("document.querySelector('.composer textarea').value"),
    "发送过程中继续写的新内容",
  );
  assert.equal(
    (await getSnapshot()).runs
      .flatMap((r) => r.inputs)
      .filter((i) => i.text === "失败时保留原文").length,
    1,
  );
  checked(
    "a failed send preserves later typing, and explicit retry reuses its original operation identity",
  );
  await pauseAll();

  await click(".app-project-sidebar-new");
  await writeFile(file, JSON.stringify({ ...options, configDelay: 4000 }));
  await input(".composer textarea", "重载后不能重复执行");
  await click(".composer textarea");
  await sendEnter();
  await wait("!!document.querySelector('.pending-message')");
  await input(".composer textarea", "重载后仍需保留的草稿");
  await bridge!.request("Page.reload");
  await wait(
    "document.querySelector('.pending-message')?.textContent.includes('发送尚未确认')",
  );
  assert.equal(
    await evaluate("document.querySelector('.composer textarea').value"),
    "重载后仍需保留的草稿",
  );
  await capture("send-reloaded");
  await click(".pending-message-recovery .text-button");
  await wait("!document.querySelector('.pending-message')");
  const reloaded = await getSnapshot();
  assert.equal(
    reloaded.runs
      .flatMap((r) => r.inputs)
      .filter((i) => i.text === "重载后不能重复执行").length,
    1,
  );
  assert.equal(
    await evaluate("document.querySelector('.composer textarea').value"),
    "重载后仍需保留的草稿",
  );
  checked(
    "reload retains uncertain input and newer draft; retry joins the same in-flight request without starting duplicate work",
  );
  await writeFile(file, JSON.stringify(options));
  await pauseAll();

  await click(".app-project-sidebar-new");
  const composer = ".composer textarea";
  const send = async (message: string) => {
    await input(composer, message);
    await click(composer);
    await sendEnter();
  };
  await send("hold 运行中发消息测试");
  await wait(
    "window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.some(t=>t.goal.includes('运行中发消息测试') && t.status==='running' && t.turnId))",
  );
  const active = (await getSnapshot()).runs.find((run) =>
    run.goal.includes("运行中发消息测试"),
  )!;
  await send("撤回这条排队消息");
  await wait(
    "document.querySelector('.running-message-receipt')?.textContent.includes('已排队')",
  );
  const beforeCancel = await getSnapshot();
  assert.equal(
    beforeCancel.runs.find((run) => run.id === active.id)?.inputs.at(-1)
      ?.runningMessageState,
    "queued",
  );
  await click('.running-message-cancel[aria-label="取消排队"]');
  await wait(
    "!!document.querySelector('.ui-toast')?.textContent.includes('取回草稿') && !document.querySelector('.running-message-receipt')",
  );
  assert.ok(
    !(await getSnapshot()).runs
      .flatMap((run) => run.inputs)
      .some((value) => value.text === "撤回这条排队消息"),
  );
  await input(composer, "已经输入的另一段内容");
  await click(".ui-toast > button");
  assert.equal(
    await evaluate("document.querySelector('.composer textarea').value"),
    "已经输入的另一段内容\n\n撤回这条排队消息",
  );
  checked(
    "cancel removes the bubble and draft recovery preserves newer typing",
  );

  await send("调整正在运行的任务");
  await wait("!!document.querySelector('.running-message-action')");
  await click(".running-message-action");
  await wait(
    "document.querySelector('.running-message-receipt')?.textContent.includes('已送达当前任务')",
  );
  assert.equal(
    (await getSnapshot()).runs
      .find((run) => run.id === active.id)
      ?.inputs.at(-1)?.runningMessageState,
    "adjustment-delivered",
  );
  checked(
    "the desktop only shows delivery after the CLI acknowledges the explicit adjustment",
  );

  const visibleDeliveryCount =
    "[...document.querySelectorAll('.running-message-receipt')].filter(e=>e.textContent.includes('已送达当前任务')).length";
  await pauseAll();
  assert.equal(await evaluate<number>(visibleDeliveryCount), 1);
  const nextGoal = "hold 恢复之后仍然排队的任务";
  await send(nextGoal);
  await wait(`!!document.querySelector('.running-message-action') &&
    window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.some(run=>
      run.id===${JSON.stringify(active.id)} && run.status==='running'
    ))`);
  await send("继续后调整当前任务");
  await wait("document.querySelectorAll('.running-message-action').length===2");
  await pauseAll();
  const pausedAdjustment = (await getSnapshot()).runs
    .find((run) => run.id === active.id)!
    .inputs.find((input) => input.text === "继续后调整当前任务")!;
  await click(
    `#message-${active.id}-input-${pausedAdjustment.id} .running-message-action`,
  );
  await wait(
    "[...document.querySelectorAll('.running-message-receipt')].some(e=>e.textContent.includes('继续后接入当前任务'))",
  );
  const resumed = await evaluate<{ ok: boolean }>(
    `window.selfme.send(${JSON.stringify({ type: "run.resume", runId: active.id, commandId: crypto.randomUUID() })})`,
  );
  assert.ok(resumed.ok);
  await wait(`${visibleDeliveryCount} === 2`);
  const continued = (await getSnapshot()).runs.find(
    (run) => run.id === active.id,
  )!;
  assert.equal(
    continued.inputs.find((value) => value.text === nextGoal)
      ?.runningMessageState,
    "queued",
  );
  assert.equal(
    continued.inputs.find((value) => value.text === "继续后调整当前任务")
      ?.runningMessageState,
    "adjustment-delivered",
  );
  checked(
    "resuming sends the explicit adjustment and keeps the independent task queued",
  );

  await send("结束这项测试任务");
  await wait("document.querySelectorAll('.running-message-action').length===2");
  const finishInput = (await getSnapshot()).runs
    .find((run) => run.id === active.id)!
    .inputs.find((input) => input.text === "结束这项测试任务")!;
  await click(
    `#message-${active.id}-input-${finishInput.id} .running-message-action`,
  );
  await wait(`window.selfme.send({type:'snapshot'}).then(r=>{
    const runs = r.value.snapshot.runs;
    return runs.some(run=>run.id===${JSON.stringify(active.id)} && run.status==='completed') &&
      runs.some(run=>run.goal===${JSON.stringify(nextGoal)} && run.status==='running');
  })`);
  const historicalAdjustment = `document.getElementById(${JSON.stringify(`message-${active.id}-input-${pausedAdjustment.id}`)})`;
  const completedReceiptCheck = `${historicalAdjustment}?.querySelector('.user-message')?.textContent === '继续后调整当前任务' && ${visibleDeliveryCount} === 0`;
  await wait(completedReceiptCheck);
  assert.equal(
    (await getSnapshot()).runs
      .find((run) => run.id === active.id)
      ?.inputs.find((input) => input.id === pausedAdjustment.id)
      ?.runningMessageState,
    "adjustment-delivered",
  );
  await bridge!.request("Page.reload");
  await wait(completedReceiptCheck);
  checked(
    "the completed task hides its receipt while the next task runs, including after reloading the conversation",
  );
  await pauseAll();
  const messages = (await readFile(file + ".jsonl", "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.ok(messages.some((m) => m.method === "config/read"));
  console.log(
    JSON.stringify({
      sendUI: true,
      packaged: process.argv.includes("--packaged"),
      timing,
      checks,
    }),
  );
} finally {
  await stop();
  await rm(scratch, { recursive: true, force: true });
}
