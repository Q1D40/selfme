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
import { findKimi } from "../packages/engine/src/kimi/executable.ts";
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
    await mkdtemp(path.join(os.tmpdir(), "selfme-kimi-ui-")),
  );
const data = path.join(scratch, "data"),
  wrapper = path.join(scratch, "Kimi Code"),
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
  const point = await evaluate<{ x: number; y: number }>(
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled)throw new Error('Missing control: '+${JSON.stringify(selector)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`,
  );
  await bridge!.pointerMove(point.x, point.y);
  await bridge!.pointerClick(point.x, point.y);
  await sleep(100);
}
async function clickText(selector: string, label: string) {
  await evaluate(
    `(()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.textContent.trim()===${JSON.stringify(label)});if(!e)throw new Error('Missing action: '+${JSON.stringify(label)});e.dataset.kimiQa='target'})()`,
  );
  await click('[data-kimi-qa="target"]');
  await evaluate(
    "document.querySelectorAll('[data-kimi-qa]').forEach(e=>delete e.dataset.kimiQa)",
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
async function openKimi() {
  await click(".rail-settings");
  await clickText("#secondary-sidebar button", "AI 工具");
  await wait("document.querySelectorAll('.developer-tool-entry').length===8");
  await click('.developer-tool-entry[aria-label^="Kimi Code，"]');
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
  delete env.SELFME_KIMI_PATH;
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
    ? (await findKimi(process.env.SELFME_KIMI_PATH)).path
    : wrapper;
  if (!nativeMetadata) {
    const fixture = pathToFileURL(
      path.join(root, "tests/fixtures/kimi-acp-protocol.mjs"),
    ).href;
    await writeFile(
      wrapper,
      `#!${process.execPath}\nif(process.argv.includes('--version')){console.log('kimi 2.6.0 (fixture)')}else if(process.argv.includes('--help')){console.log('stdio headless --model')}else{process.argv.push('--fixture-store',${JSON.stringify(path.join(scratch, "native"))});import(${JSON.stringify(fixture)})}\n`,
    );
    await chmod(wrapper, 0o700);
  }
  await writeFile(
    entry,
    `const{app,BrowserWindow,dialog}=require('electron');BrowserWindow.prototype.show=function(){};dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(selectedExecutable)}]});app.whenReady().then(()=>app.dock?.hide());require(${JSON.stringify(productionMain)});`,
  );
  await launch();
  await openKimi();
  if (!automaticDetection) {
    await clickText(".ui-segmented button", "指定路径");
    await click('[aria-label="选择可执行文件"]');
  }
  await click(".developer-tool-detect");
  await wait(
    "window.selfme.toolSettings.read('kimi').status==='ready'&&window.selfme.toolSettings.read('kimi').modelStatus==='ready'",
  );
  const metadata = await evaluate<{ version: string; models: number }>(
    "(()=>{const s=window.selfme.toolSettings.read('kimi');return{version:s.version,models:s.models.length}})()",
  );
  assert.ok(metadata.models);
  checked(
    "installed/local CLI detection, version and native catalogue reach the real renderer through IPC",
  );
  if (!nativeMetadata) {
    await click('.tool-model-settings .ui-select[aria-label^="模型，"]');
    await clickText('[role="option"]', "Kimi Fixture Pro");
    await click('.tool-model-settings .ui-select[aria-label^="思考模式，"]');
    await clickText('[role="option"]', "关闭");
    assert.equal(
      await evaluate("window.selfme.toolSettings.read('kimi').defaults.effort"),
      "off",
    );
  }
  assert.ok(
    await evaluate(
      "window.selfme.toolSettings.read('kimi').models.every(m=>!m.speeds?.length)",
    ),
  );
  await capture("kimi-settings");
  await selectAssistantTool("kimi", click, evaluate, wait);
  await wait(
    "document.querySelector('.composer-tool').textContent.includes('Kimi Code')",
  );
  checked(
    "eight adapted CLIs use the shared assistant settings and unsupported Fast remains unavailable",
  );
  if (!nativeMetadata || nativeTask) {
    await click(".composer textarea");
    await bridge!.request("Input.insertText", {
      text: nativeTask
        ? "This is an isolated application integration check. Reply with SELFME_KIMI_READY, followed by a short greeting. Do not use tools, create files, or publish anything."
        : "[QUESTION] [APPROVE] [RAW_SCOPE] [DEVELOP]",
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
    const id = (await snapshot()).runs[0].id;
    if (!nativeMetadata) {
      await wait(
        "document.querySelectorAll('.activity-question-option').length===2",
      );
      if (
        !(await evaluate("document.querySelector('.activity-question').open"))
      )
        await click(".activity-question summary");
      await click(".activity-question-option");
      await wait("!!document.querySelector('.activity-approval-scopes')");
      assert.equal(
        await evaluate(
          "document.querySelectorAll('.activity-approval-scope').length",
        ),
        2,
      );
      assert.equal(
        await evaluate(
          "document.querySelector('.activity-approval-scope input:checked').closest('label').querySelector('strong').textContent",
        ),
        "仅本次",
      );
      assert.ok(
        await evaluate(
          "![...document.querySelectorAll('.activity-approval-scope-copy')].some(e=>/always allow|allow for this|for this session/i.test(e.textContent))",
        ),
      );
      await evaluate(
        "(()=>{const e=[...document.querySelectorAll('.activity-approval-scope')].find(e=>e.querySelector('strong')?.textContent==='本会话');if(!e)throw new Error('Missing localized persistent scope');e.querySelector('input').click()})()",
      );
      await wait(
        "document.querySelector('.activity-approval-scope[data-selected=true] small')?.textContent.includes('原生规则')===true",
      );
      assert.ok(
        await evaluate("!document.querySelector('.activity-approval-rule')"),
      );
      assert.equal(
        (await snapshot()).runs.find((r) => r.id === id)!.prompts.length,
        1,
        "choosing a scope must not grant it",
      );
      await capture("kimi-approval");
      await evaluate(
        "[...document.querySelectorAll('.activity-approval-scope')].find(e=>e.querySelector('strong')?.textContent==='仅本次').querySelector('input').click()",
      );
      await click(".activity-approval-actions .ui-button--primary");
    }
    await wait(
      `window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.find(x=>x.id===${JSON.stringify(id)}).status==='completed')`,
      nativeTask ? 180000 : 20000,
    );
    const run = (await snapshot()).runs.find((r) => r.id === id)!;
    assert.equal(run.toolId, "kimi");
    if (!nativeMetadata) {
      assert.equal(
        JSON.parse(
          await readFile(path.join(scratch, "native/permission.json"), "utf8"),
        ).outcome.optionId,
        "approve_once",
        "the packaged core must submit the original native once id after scope changes",
      );
      assert.equal(run.configuration?.effective.model, "kimi-fixture-pro");
      assert.equal(run.configuration?.effective.effort, "off");
      assert.equal(run.artifacts?.length, 1);
    } else
      assert.ok(
        run.items.some(
          (i) =>
            i.type === "agentMessage" && i.text.includes("SELFME_KIMI_READY"),
        ),
      );
    await capture("kimi-delivery");
    checked(
      nativeTask
        ? "installed Kimi completes a real message from the packaged composer"
        : "questions, native permission scopes, actual file changes and artifacts complete in the shared UI",
    );
    if (!nativeMetadata) {
      const planned = await command({
        type: "conversation.message",
        conversationId: run.conversationId!,
        text: "[PLAN_BRANCHES]",
        commandId: crypto.randomUUID(),
      });
      await wait("!!document.querySelector('.activity-approval-plan h2')");
      assert.ok(
        await evaluate(
          "document.querySelector('.activity-approval').textContent.includes('先实现课程管理') && document.querySelector('.activity-approval').textContent.includes('先实现教学流程')",
        ),
      );
      assert.ok(
        await evaluate(
          "[...document.querySelectorAll('.activity-approval-actions button')].some(e=>e.textContent==='调整计划') && [...document.querySelectorAll('.activity-approval-actions button')].some(e=>e.textContent==='放弃此计划')",
        ),
      );
      await evaluate(
        "document.querySelectorAll('.activity-approval-scope input')[1].click()",
      );
      await capture("kimi-plan");
      await click(".activity-approval-actions .ui-button--primary");
      await wait(
        `window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.find(x=>x.id===${JSON.stringify(planned.runId)}).status==='completed')`,
      );
      assert.equal(
        JSON.parse(
          await readFile(path.join(scratch, "native/plan-exit.json"), "utf8"),
        ).outcome.optionId,
        "plan_opt_1",
      );
      checked(
        "native plan text, alternatives and both rejection paths stay readable and preserve the selected branch id",
      );
    }
    await stop();
    await launch();
    const restored = (await snapshot()).runs.find((r) => r.id === id)!;
    assert.equal(restored.status, "completed");
    assert.equal(restored.threadId, run.threadId);
    await openKimi();
    assert.equal(
      await evaluate("window.selfme.toolSettings.read('kimi').defaults.effort"),
      nativeMetadata ? "inherit" : "off",
    );
    checked(
      "reopening preserves configuration, the exact native session ID and completed public history",
    );
  }
  console.log(
    JSON.stringify({
      kimiDesktopUI: true,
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
  await capture("kimi-ui-failure").catch(() => {});
  console.error(errors);
  throw error;
} finally {
  await stop();
  await rm(scratch, { recursive: true, force: true });
}
