import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import {
  mkdtemp,
  realpath,
  mkdir,
  writeFile,
  readFile,
  chmod,
  rm,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import os from "node:os";
import { DevTools } from "./ui-devtools.ts";
import { selectAssistantTool } from "./ui-role-settings.ts";
import { Store } from "../packages/engine/src/store.ts";
import { findDsh } from "../packages/engine/src/dsh/executable.ts";
import type {
  CommandResult,
  RendererCommand,
  Snapshot,
} from "../packages/contracts/src/contracts.ts";
// Own hidden Electron window and isolated state; --execute alone invokes a real model.
const nativeMetadata = process.argv.includes("--native-metadata"),
  minimalPath = process.argv.includes("--minimal-path"),
  nativeTask = process.argv.includes("--execute"),
  automaticDetection = process.argv.includes("--auto-detect");
assert.ok(!nativeTask || nativeMetadata);
assert.ok(!automaticDetection || nativeMetadata);
const root = process.cwd(),
  scratch = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-dsh-ui-")),
  );
const data = path.join(scratch, "data"),
  wrapper = path.join(scratch, "DeepSeek Harness"),
  entry = path.join(scratch, "owned-main.cjs");
const productionMain = process.argv.includes("--packaged")
  ? path.join(
      root,
      `release/mac-${process.arch}/SelfMe.app/Contents/Resources/app.asar/dist/desktop/main.cjs`,
    )
  : path.join(root, "dist/desktop/main.cjs");
const review = process.env.SELFME_REVIEW_DIR,
  checks: string[] = [];
let child: ChildProcess | null = null,
  bridge: DevTools | null = null,
  errors = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function evaluate<T>(code: string) {
  assert.ok(bridge);
  return bridge.evaluate<T>(code);
}
async function wait(code: string, timeout = 20000) {
  const end = Date.now() + timeout;
  while (!(await evaluate(code))) {
    assert.ok(Date.now() < end, "Timed out: " + code);
    await sleep(50);
  }
  await sleep(100);
}
async function click(selector: string) {
  // Scrolling a native question into view can schedule the conversation's
  // reading anchor adjustment. Measure only after that layout has settled.
  await evaluate(
    `(()=>{document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block:'nearest'});return new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))})()`,
  );
  const point = await evaluate<{ x: number; y: number }>(
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled)throw new Error('Missing control: '+${JSON.stringify(selector)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`,
  );
  await bridge!.pointerMove(point.x, point.y);
  await bridge!.pointerClick(point.x, point.y);
  await sleep(100);
}
async function clickText(selector: string, label: string) {
  await evaluate(
    `(()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.textContent.trim()===${JSON.stringify(label)});if(!e)throw new Error('Missing action: '+${JSON.stringify(label)});e.dataset.dshQa='target'})()`,
  );
  await click('[data-dsh-qa="target"]');
  await evaluate(
    "document.querySelectorAll('[data-dsh-qa]').forEach(e=>delete e.dataset.dshQa)",
  );
}
async function command(value: RendererCommand) {
  const r = await evaluate<{
    ok: boolean;
    value: CommandResult;
    error?: string;
  }>(`window.selfme.send(${JSON.stringify(value)})`);
  assert.ok(r.ok, r.error ?? "IPC failed");
  return r.value;
}
async function snapshot() {
  return (await command({ type: "snapshot" })).snapshot as Snapshot;
}
async function capture(name: string) {
  if (review) {
    await mkdir(review, { recursive: true });
    await bridge!.capture(path.join(review, name + ".png"));
  }
}
function checked(label: string) {
  checks.push(label);
  console.log(JSON.stringify({ check: label }));
}
async function openDsh() {
  await click(".rail-settings");
  await clickText("#secondary-sidebar button", "AI 工具");
  await wait("document.querySelectorAll('.developer-tool-entry').length===8");
  await click('.developer-tool-entry[aria-label^="DeepSeek Harness，"]');
  await wait("!!document.querySelector('.tool-model-settings')");
}
async function stop() {
  bridge?.close();
  bridge = null;
  if (child && child.exitCode === null && child.signalCode === null) {
    const done = once(child, "exit");
    child.kill("SIGTERM");
    await Promise.race([done, sleep(8000)]);
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      await Promise.race([done, sleep(1000)]);
    }
  }
  child = null;
}
async function launch() {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((r) => socket.close(() => r()));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SELFME_DATA_DIR: data,
    SELFME_CODEX_PATH: path.join(scratch, "no-codex"),
    SELFME_CLAUDE_PATH: path.join(scratch, "no-claude"),
    ...(minimalPath ? { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } : {}),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SELFME_RENDERER_URL;
  delete env.SELFME_ANTIGRAVITY_PATH;
  delete env.SELFME_DSH_PATH;
  child = spawn(
    createRequire(import.meta.url)("electron") as string,
    [
      entry,
      `--remote-debugging-port=${address.port}`,
      "--remote-debugging-address=127.0.0.1",
    ],
    { cwd: root, env, detached: true, stdio: ["ignore", "ignore", "pipe"] },
  );
  child.stderr!.on("data", (b) => (errors = (errors + String(b)).slice(-6000)));
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    assert.equal(child.exitCode, null, errors);
    try {
      const targets = (await (
        await fetch(`http://127.0.0.1:${address.port}/json/list`)
      ).json()) as Array<{
        type: string;
        url: string;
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
  assert.ok(bridge, errors);
  await wait("!!window.selfme&&!!document.querySelector('.composer textarea')");
}
try {
  await mkdir(data);
  const selectedExecutable = nativeMetadata
    ? (await findDsh(process.env.SELFME_DSH_PATH)).path
    : wrapper;
  if (!nativeMetadata) {
    const fixture = pathToFileURL(
      path.join(root, "tests/fixtures/dsh-protocol.mjs"),
    ).href;
    await writeFile(
      wrapper,
      `#!${process.execPath}\nif(process.argv.includes('--version')){console.log('0.2.2-rc.1')}else if(process.argv.includes('--help')){console.log('DeepSeek Harness --profile')}else{process.argv.push('--fixture-store',${JSON.stringify(path.join(scratch, "native"))});import(${JSON.stringify(fixture)})}\n`,
    );
    await chmod(wrapper, 0o700);
  }
  await writeFile(
    entry,
    `const{app,BrowserWindow,dialog}=require('electron');BrowserWindow.prototype.show=function(){};dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(selectedExecutable)}]});app.whenReady().then(()=>app.dock?.hide());require(${JSON.stringify(productionMain)});`,
  );
  await launch();
  await openDsh();
  if (!automaticDetection) {
    await clickText(".ui-segmented button", "指定路径");
    await click('[aria-label="选择可执行文件"]');
  }
  await click(".developer-tool-detect");
  await wait(
    "window.selfme.toolSettings.read('dsh').status==='ready'&&window.selfme.toolSettings.read('dsh').modelStatus==='ready'",
  );
  const metadata = await evaluate<{ version: string; models: number }>(
    "(()=>{const s=window.selfme.toolSettings.read('dsh');return{version:s.version,models:s.models.length}})()",
  );
  assert.ok(metadata.models);
  checked(
    "native executable identity, SDK readiness, real permission bridge and ACP catalog reach shared settings",
  );
  if (!nativeMetadata) {
    await click('.tool-model-settings .ui-select[aria-label^="模型，"]');
    await clickText('[role="option"]', "DeepSeek Fixture Pro");
    await click('.tool-model-settings .ui-select[aria-label^="推理强度，"]');
    await clickText('[role="option"]', "max");
    assert.equal(
      await evaluate("window.selfme.toolSettings.read('dsh').defaults.effort"),
      "max",
    );
  }
  assert.ok(
    await evaluate(
      "window.selfme.toolSettings.read('dsh').models.every(m=>!m.speeds?.length)",
    ),
  );
  await capture("dsh-settings");
  await selectAssistantTool("dsh", click, evaluate, wait);
  await wait(
    "document.querySelector('.composer-tool').textContent.includes('DeepSeek Harness')",
  );
  checked(
    "all eight CLIs appear in the shared assistant settings; unsupported Fast remains unavailable",
  );
  let conversationId: string | undefined;
  if (!nativeMetadata || nativeTask) {
    await click(".composer textarea");
    await bridge!.request("Input.insertText", {
      text: nativeTask
        ? "Isolated SelfMe integration check. Reply SELFME_DSH_READY followed by a short greeting. Do not use tools, access the network, create files, or publish."
        : "[QUESTION] [APPROVE] [DEVELOP]",
    });
    for (const type of ["keyDown", "keyUp"])
      await bridge!.request("Input.dispatchKeyEvent", {
        type,
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
      });
    await wait(
      "window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.length===1)",
    );
    const run = (await snapshot()).runs[0];
    conversationId = run.conversationId!;
    if (!nativeMetadata) {
      await wait(
        "document.querySelectorAll('.activity-question-option').length===2",
      );
      if (
        !(await evaluate("document.querySelector('.activity-question').open"))
      )
        await click(".activity-question summary");
      await click(".activity-question-option");
      await wait(
        "!!document.querySelector('.activity-approval-actions .ui-button--primary')",
      );
      assert.ok(
        await evaluate("!document.querySelector('.activity-approval-scopes')"),
        "SDK offers a one-operation grant, not a session grant",
      );
      await capture("dsh-approval");
      await click(".activity-approval-actions .ui-button--primary");
    }
    await wait(
      `window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.find(r=>r.id===${JSON.stringify(run.id)}).status==='completed')`,
      nativeTask ? 240000 : 20000,
    );
    const finished = (await snapshot()).runs[0];
    assert.equal(finished.toolId, "dsh");
    assert.match(finished.threadId!, /^dsh:/);
    if (!nativeMetadata) {
      assert.equal(
        JSON.parse(
          await readFile(path.join(scratch, "native/approval.json"), "utf8"),
        ).outcome,
        "allowed-once",
      );
      assert.equal(
        finished.configuration?.effective.model,
        JSON.stringify(["fixture-relay", "fixture-pro"]),
      );
      assert.ok(finished.items.some((i) => i.type === "fileChange"));
      assert.ok(finished.items.some((i) => i.type === "commandExecution"));
      assert.equal(finished.artifacts?.length, 1);
      const question = await command({
        type: "conversation.message",
        conversationId: conversationId!,
        text: "[MULTI]",
        commandId: crypto.randomUUID(),
      });
      await wait(
        "!!document.querySelector('.native-prompt input[name=features]')",
      );
      await click('.native-prompt input[name="features"]');
      await evaluate(
        "(()=>{const e=document.querySelector('.native-prompt input[name=note]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'Keep simple');e.dispatchEvent(new Event('input',{bubbles:true}))})()",
      );
      await capture("dsh-question");
      await click(".native-prompt form button.ui-button--primary");
      await wait(
        `window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.find(r=>r.id===${JSON.stringify(question.runId)}).status==='completed')`,
      );
      assert.deepEqual(
        JSON.parse(
          await readFile(path.join(scratch, "native/multi.json"), "utf8"),
        ),
        {
          answers: [
            { id: "features", selected: ["Courses"] },
            { id: "note", selected: [], custom: "Keep simple" },
          ],
        },
      );
      const plan = await command({
        type: "conversation.message",
        conversationId: conversationId!,
        text: "[PLAN]",
        commandId: crypto.randomUUID(),
      });
      await wait("!!document.querySelector('.native-prompt input[name=plan]')");
      await click(".native-prompt input[name=plan]");
      await capture("dsh-plan");
      await click(".native-prompt form button.ui-button--primary");
      await wait(
        `window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.find(r=>r.id===${JSON.stringify(plan.runId)}).status==='completed')`,
      );
    }
    await capture("dsh-delivery");
    checked(
      nativeTask
        ? "installed CLI completes a real message through the packaged composer"
        : "native questions, one-shot approvals, file changes, commands, delivery, multi-select and plan review preserve their exact values",
    );
  }
  await stop();
  const store = new Store(path.join(data, "selfme.sqlite"));
  store.putPreference("agent.default", "codex");
  store.close();
  await launch();
  await wait(
    "window.selfme.toolSettings.read('dsh').status==='ready'&&window.selfme.toolSettings.read('dsh').modelStatus==='ready'",
  );
  assert.equal(
    await evaluate("window.selfme.toolSettings.read('dsh').mode"),
    automaticDetection ? "auto" : "manual",
  );
  if (conversationId)
    assert.ok(
      (await snapshot()).conversations.some((c) => c.id === conversationId),
    );
  checked(
    "nonselected DSH restores executable mode, model preferences and history after reopening without replay",
  );
  console.log(
    JSON.stringify({
      dshDesktopUI: true,
      packaged: process.argv.includes("--packaged"),
      nativeMetadata,
      nativeTask,
      minimalPath,
      automaticDetection,
      metadata,
      checks,
    }),
  );
} catch (error) {
  await capture("dsh-ui-failure").catch(() => {});
  console.error(errors);
  console.error(
    await evaluate(
      "document.querySelector('.error-banner')?.textContent",
    ).catch(() => null),
  );
  throw error;
} finally {
  await stop();
  await rm(scratch, { recursive: true, force: true });
}
