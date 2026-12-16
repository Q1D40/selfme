import { macDevBundle } from "./development-package-paths.ts";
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
import { findAntigravity } from "../packages/engine/src/antigravity/executable.ts";
import type {
  CommandResult,
  RendererCommand,
  Snapshot,
} from "../packages/contracts/src/contracts.ts";

/** Owned hidden desktop/IPC, isolated data; only --execute invokes the installed model. */
const nativeMetadata = process.argv.includes("--native-metadata");
const minimalPath = process.argv.includes("--minimal-path");
const automaticDetection = process.argv.includes("--auto-detect");
const nativeTask = process.argv.includes("--execute");
const workspaceConsent = process.argv.includes("--workspace-consent");
const sessionRecovery = process.argv.includes("--session-recovery");
assert.ok(
  !sessionRecovery || !nativeMetadata,
  "Session deletion checks only use the isolated protocol peer",
);
assert.ok(
  !automaticDetection || nativeMetadata,
  "Automatic discovery checks require the installed native CLI",
);
assert.ok(
  !nativeTask || nativeMetadata,
  "Native execution requires the installed CLI",
);
const root = process.cwd(),
  scratch = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-antigravity-ui-")),
  );
const data = path.join(scratch, "data"),
  wrapper = path.join(scratch, "Antigravity CLI"),
  entry = path.join(scratch, "owned-main.cjs");
const productionMain = process.argv.includes("--packaged")
  ? path.join(
      process.env.SELFME_QA_PACKAGED_APP ?? path.join(root, macDevBundle),
      "Contents/Resources/app.asar/dist/desktop/main.cjs",
    )
  : path.join(root, "dist/desktop/main.cjs");
const review = process.env.SELFME_REVIEW_DIR;
const checks: string[] = [];
let child: ChildProcess | null = null,
  bridge: DevTools | null = null,
  errors = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function evaluate<T>(code: string) {
  assert.ok(bridge);
  return bridge.evaluate<T>(code);
}
async function wait(code: string, timeout = 15000) {
  const end = Date.now() + timeout;
  while (!(await evaluate(code))) {
    assert.ok(Date.now() < end, "Timed out: " + code);
    await sleep(timeout > 15000 ? 250 : 35);
  }
  await sleep(80);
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
    `(()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.textContent.trim()===${JSON.stringify(label)});if(!e)throw new Error('Missing action: '+${JSON.stringify(label)});e.dataset.antigravityQa='target'})()`,
  );
  await click('[data-antigravity-qa="target"]');
  await evaluate(
    "document.querySelectorAll('[data-antigravity-qa]').forEach(e=>delete e.dataset.antigravityQa)",
  );
}
async function sendMessage(text?: string) {
  await click(".composer textarea");
  if (text) await bridge!.request("Input.insertText", { text });
  for (const type of ["keyDown", "keyUp"])
    await bridge!.request("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
    });
}
async function command(value: RendererCommand) {
  const result = await evaluate<{
    ok: boolean;
    value: CommandResult;
    error?: string;
  }>(`window.selfme.send(${JSON.stringify(value)})`);
  assert.ok(result.ok, result.error ?? "IPC command failed");
  return result.value;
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
async function openAntigravity() {
  await click(".rail-settings");
  await clickText("#secondary-sidebar button", "AI 工具");
  await wait("document.querySelectorAll('.developer-tool-entry').length===8");
  await click('.developer-tool-entry[aria-label^="Antigravity CLI，"]');
  await wait("!!document.querySelector('.tool-model-settings')");
}
async function checkWorkspaceConsent(conversationId: string) {
  const directories = ["project alpha", "project beta", "project gamma"].map(
    (p) => path.join(scratch, p),
  );
  await Promise.all(directories.map((p) => mkdir(p, { mode: 0o700 })));
  const before = await snapshot();
  const conversation = before.conversations!.find(
    (c) => c.id === conversationId,
  )!;
  const cwd = conversation.cwd!;
  const { projectId } = await command({
    type: "project.create",
    name: "Workspace scope",
    directories: directories.slice(0, 2),
    commandId: crypto.randomUUID(),
  });
  await command({
    type: "conversation.assign",
    conversationId,
    projectId: projectId!,
    expectedProjectId: conversation.projectId,
    confirmed: true,
    commandId: crypto.randomUUID(),
  });
  const text = nativeTask
    ? "Connection check: reply exactly SELFME_AGY_SCOPED. Do not browse, run shell commands or change files."
    : "continue [APPROVE]";
  await sendMessage(text);
  await wait("!!document.querySelector('[data-workspace-trust]')", 45000);
  const shown = await evaluate<string[]>(
    "[...document.querySelectorAll('.workspace-consent-directory code')].map(e=>e.textContent)",
  );
  assert.deepEqual(shown, [cwd, ...directories.slice(0, 2)]);
  assert.equal((await snapshot()).runs.length, before.runs.length);
  assert.equal(
    await evaluate("document.activeElement.textContent.trim()"),
    "取消",
  );
  await capture("antigravity-workspace-consent");
  await clickText("dialog[open] button", "取消");
  await wait(
    "!document.querySelector('[data-workspace-trust]')&&!document.querySelector('.composer textarea').disabled",
  );
  assert.equal(
    await evaluate("document.querySelector('.composer textarea').value"),
    text,
  );
  assert.equal((await snapshot()).runs.length, before.runs.length);
  checked(
    "a moved conversation confirms its unchanged cwd and every project directory; cancelling preserves the draft and creates no task",
  );
  await sendMessage();
  await wait("!!document.querySelector('[data-workspace-trust]')", 45000);
  await clickText("dialog[open] button", "信任并继续");
  await wait(
    `window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.length===${before.runs.length + 1})`,
  );
  const runId = (await snapshot()).runs.find(
    (r) => !before.runs.some((v) => v.id === r.id),
  )!.id;
  if (!nativeTask) {
    await wait(
      "!!document.querySelector('.activity-approval-scopes')||!!document.querySelector('.activity-question-option')",
    );
    if (
      await evaluate("!!document.querySelector('.activity-question-option')")
    ) {
      if (
        !(await evaluate("document.querySelector('.activity-question').open"))
      )
        await click(".activity-question summary");
      await click(".activity-question-option");
    }
    await wait("!!document.querySelector('.activity-approval-scopes')");
    await click(".activity-approval-actions .ui-button--primary");
  }
  await wait(
    `window.selfme.send({type:'snapshot'}).then(r=>['completed','failed','recoverable'].includes(r.value.snapshot.runs.find(x=>x.id===${JSON.stringify(runId)}).status))`,
    nativeTask ? 480000 : 15000,
  );
  const completed = (await snapshot()).runs.find((r) => r.id === runId)!;
  assert.equal(
    completed.status,
    "completed",
    completed.error ?? "scope run failed",
  );
  assert.equal(completed.cwd, cwd);
  if (nativeTask)
    assert.ok(
      completed.items?.some(
        (i) =>
          i.type === "agentMessage" && i.text.includes("SELFME_AGY_SCOPED"),
      ),
      "must observe an actual native response",
    );
  checked(
    "explicit in-app scope consent resumes the original message once, retains its cwd and leaves native tool approvals intact",
  );
  await command({
    type: "project.update",
    projectId: projectId!,
    name: "Workspace scope",
    directories,
    commandId: crypto.randomUUID(),
  });
  await sendMessage("new directory check");
  await wait("!!document.querySelector('[data-workspace-trust]')", 45000);
  assert.deepEqual(
    await evaluate<string[]>(
      "[...document.querySelectorAll('.workspace-consent-directory code')].map(e=>e.textContent)",
    ),
    [cwd, ...directories],
  );
  await capture("antigravity-workspace-added-directory");
  await clickText("dialog[open] button", "取消");
  assert.equal((await snapshot()).runs.length, before.runs.length + 1);
  checked(
    "adding another project directory requires a fresh full-scope confirmation instead of inheriting a blanket grant",
  );
}
async function checkSessionRecovery(ownerId: string) {
  const before = await snapshot(),
    owner = before.runs.find((r) => r.id === ownerId)!;
  await stop();
  await rm(
    path.join(
      scratch,
      "native",
      owner.threadId!.slice("antigravity:".length) + ".json",
    ),
  );
  await launch();
  await sendMessage(
    "Continue from the saved conversation and check the existing result.",
  );
  await wait(
    "window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.some(x=>!!x.nativeSessionIssue))",
  );
  const failed = (await snapshot()).runs.find((r) => r.nativeSessionIssue)!;
  assert.equal(failed.status, "recoverable");
  assert.equal(failed.threadId, owner.threadId);
  assert.equal(failed.turnId, null);
  await wait(
    "[...document.querySelectorAll('.run-notice button')].some(e=>e.textContent.trim()==='重新接续')",
  );
  await capture("antigravity-session-unavailable");
  await clickText(".run-notice button", "重新接续");
  await wait("!!document.querySelector('dialog[open][data-confirmation]')");
  await capture("antigravity-session-recovery-confirmation");
  await clickText("dialog[open] button", "取消");
  assert.equal(
    (await snapshot()).runs.find((r) => r.id === failed.id)!.threadId,
    owner.threadId,
  );
  await clickText(".run-notice button", "重新接续");
  await wait("!!document.querySelector('dialog[open][data-confirmation]')");
  await clickText("dialog[open] button", "重新接续");
  try {
    await wait(
      `window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.find(x=>x.id===${JSON.stringify(failed.id)}).status==='completed')`,
    );
  } catch (error) {
    const latest = (await snapshot()).runs.find((r) => r.id === failed.id);
    throw new Error(
      `Recovery status ${latest?.status ?? "missing"}: ${latest?.error ?? "no error"}; pending: ${latest?.prompts.map((p) => p.kind).join(", ")}; UI: ${await evaluate("document.querySelector('.run-notice')?.textContent || document.querySelector('dialog[open]')?.textContent || ''")}`,
      { cause: error },
    );
  }
  const restored = (await snapshot()).runs.find((r) => r.id === failed.id)!;
  assert.notEqual(restored.threadId, owner.threadId);
  assert.equal(
    restored.nativeSessionRecovery?.previousThreadId,
    owner.threadId,
  );
  assert.equal(
    (await snapshot()).runs.find((r) => r.id === owner.id)!.status,
    "completed",
  );
  checked(
    "a native missing-session response keeps history, confirms recovery in the shared UI, preserves the binding on cancel, and resumes once in a fresh CLI session",
  );
}
try {
  await mkdir(data);
  const selectedExecutable = nativeMetadata
    ? (await findAntigravity(process.env.SELFME_ANTIGRAVITY_PATH)).path
    : wrapper;
  if (!nativeMetadata) {
    const fixture = pathToFileURL(
      path.join(root, "tests/fixtures/antigravity-acp-protocol.mjs"),
    ).href;
    await writeFile(
      wrapper,
      `#!${process.execPath}\nif(process.argv.includes('--version')){console.log('1.5.17')}else if(process.argv.includes('--help')){console.log('Usage: agy acp (ACP)')}else{process.argv.push('--fixture-store',${JSON.stringify(path.join(scratch, "native"))});import(${JSON.stringify(fixture)})}\n`,
    );
    await chmod(wrapper, 0o700);
  }
  await writeFile(
    entry,
    `const{app,BrowserWindow,dialog}=require('electron');BrowserWindow.prototype.show=function(){};dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(selectedExecutable)}]});app.whenReady().then(()=>app.dock?.hide());require(${JSON.stringify(productionMain)});`,
  );
  await launch();
  await openAntigravity();
  assert.equal(
    await evaluate("window.selfme.toolSettings.read('antigravity').status"),
    "unconfigured",
  );
  if (!automaticDetection) {
    await clickText(".ui-segmented button", "指定路径");
    await click('[aria-label="选择可执行文件"]');
  }
  await click(".developer-tool-detect");
  await wait(
    "window.selfme.toolSettings.read('antigravity').status==='ready'&&window.selfme.toolSettings.read('antigravity').modelStatus==='ready'",
  );
  checked(
    "Antigravity executable selection, ACP connection and model catalogue through real IPC",
  );
  if (nativeMetadata) {
    const state = await evaluate<{ version: string; modelCount: number }>(
      "(()=>{const s=window.selfme.toolSettings.read('antigravity');return{version:s.version,modelCount:s.models.length}})()",
    );
    assert.ok(state.modelCount > 0);
    assert.equal(
      await evaluate("window.selfme.toolSettings.read('antigravity').mode"),
      automaticDetection ? "auto" : "manual",
    );
    await capture("antigravity-native-settings");
    await stop();
    await launch();
    await openAntigravity();
    await wait(
      "window.selfme.toolSettings.read('antigravity').status==='ready'",
    );
    assert.equal(
      await evaluate("window.selfme.toolSettings.read('antigravity').path"),
      selectedExecutable,
    );
    checked(
      "installed Antigravity reuses its own native configuration from the packaged core and reconnects after restart",
    );
    if (nativeTask) {
      await selectAssistantTool("antigravity", click, evaluate, wait);
      await click(".composer textarea");
      await bridge!.request("Input.insertText", {
        text: "Connection check: reply exactly SELFME_AGY_CONNECTED. Do not browse, run shell commands or change files.",
      });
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
      await wait(
        "window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.length===1)",
      );
      const runId = (await snapshot()).runs[0].id;
      checked(
        "a real Antigravity message passes permission and configuration preflight in a newly created private workspace",
      );
      await wait(
        `window.selfme.send({type:'snapshot'}).then(r=>['completed','failed','recoverable','paused'].includes(r.value.snapshot.runs.find(x=>x.id===${JSON.stringify(runId)}).status))`,
        480000,
      );
      const run = (await snapshot()).runs.find((r) => r.id === runId)!;
      assert.equal(run.status, "completed", JSON.stringify(run.error));
      assert.equal(run.toolId, "antigravity");
      assert.ok(
        run.cwd?.startsWith(
          path.join(data, "conversation-workspaces") + path.sep,
        ),
      );
      assert.ok(
        run.items?.some(
          (i) =>
            i.type === "agentMessage" &&
            i.text.includes("SELFME_AGY_CONNECTED"),
        ),
        "Native reply must be observed, not inferred from the submitted prompt",
      );
      if (workspaceConsent) await checkWorkspaceConsent(run.conversationId!);
      await stop();
      await launch();
      assert.equal(
        (await snapshot()).runs.find((r) => r.id === runId)?.status,
        "completed",
      );
      checked(
        "a native model response completes and survives reopening without a test-only trust environment override",
      );
    }
    console.log(
      JSON.stringify({
        nativeAntigravityMetadata: true,
        packaged: process.argv.includes("--packaged"),
        minimalPath,
        automaticDetection,
        ...state,
        inferenceStarted: nativeTask,
        isolatedData: true,
        realIPC: true,
      }),
    );
  } else {
    await click('.tool-model-settings .ui-select[aria-label^="模型，"]');
    await clickText('[role="option"]', "Antigravity Fixture Flash");
    assert.equal(
      await evaluate(
        "window.selfme.toolSettings.read('antigravity').defaults.model",
      ),
      "antigravity-fixture-flash",
    );
    assert.ok(
      await evaluate(
        "(()=>{const m=window.selfme.toolSettings.read('antigravity').models;return m.some(x=>x.efforts?.length)&&m.every(x=>!x.speeds?.length)})()",
      ),
    );
    checked(
      "native model selection persists and unsupported effort/Fast options are not invented",
    );
    await capture("antigravity-settings");
    await selectAssistantTool("antigravity", click, evaluate, wait);
    await wait(
      "document.querySelector('.composer-tool').textContent.includes('Antigravity CLI')",
    );
    await click(".composer textarea");
    await bridge!.request("Input.insertText", {
      text: "[QUESTION] [APPROVE] [DEVELOP]",
    });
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
    await wait(
      "window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.length===1)",
    );
    const runId = (await snapshot()).runs[0].id;
    await wait(
      "document.querySelectorAll('.activity-question-option').length===2",
    );
    if (!(await evaluate("document.querySelector('.activity-question').open")))
      await click(".activity-question summary");
    await click(".activity-question-option");
    await wait("!!document.querySelector('.activity-approval-scopes')");
    assert.equal(
      await evaluate(
        "document.querySelectorAll('.activity-approval-scope').length",
      ),
      4,
    );
    assert.ok(
      await evaluate(
        "document.querySelector('.activity-approval-scopes').textContent.includes('本会话允许此服务')",
      ),
    );
    assert.ok(
      await evaluate(
        "![...document.querySelectorAll('.activity-approval-scope-copy')].some(e=>/always allow|allow for this|for this session/i.test(e.textContent))",
      ),
    );
    await evaluate(
      "[...document.querySelectorAll('.activity-approval-scope')].find(e=>e.querySelector('strong')?.textContent==='以后允许此工具').querySelector('input').click()",
    );
    await wait(
      "document.querySelector('.activity-approval-rule')?.textContent.includes('工具：fixture_tool')===true",
    );
    assert.equal(
      (await snapshot()).runs.find((r) => r.id === runId)!.prompts.length,
      1,
      "scope selection must not submit permission",
    );
    await capture("antigravity-approval");
    await evaluate(
      "[...document.querySelectorAll('.activity-approval-scope')].find(e=>e.querySelector('strong')?.textContent==='仅本次').querySelector('input').click()",
    );
    await click(".activity-approval-actions .ui-button--primary");
    await wait(
      `window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.find(x=>x.id===${JSON.stringify(runId)}).status==='completed')`,
    );
    const run = (await snapshot()).runs.find((r) => r.id === runId)!;
    assert.equal(
      JSON.parse(
        await readFile(path.join(scratch, "native/permission.json"), "utf8"),
      ).outcome.optionId,
      "once",
      "scope changes must preserve the original native decision id",
    );
    assert.equal(
      run.configuration?.effective.model,
      "antigravity-fixture-flash",
    );
    assert.equal(run.artifacts?.length, 1);
    checked(
      "structured questions, all native approval scopes, real file changes and artifact delivery use the shared UI",
    );
    await capture("antigravity-delivery");
    // Reopening invalidates workspace consent. Recover the standalone session
    // before the scope case moves it into a project with additional roots.
    if (sessionRecovery) await checkSessionRecovery(runId);
    if (workspaceConsent) await checkWorkspaceConsent(run.conversationId!);
    await stop();
    await launch();
    await openAntigravity();
    assert.equal(
      await evaluate(
        "window.selfme.toolSettings.read('antigravity').defaults.model",
      ),
      "antigravity-fixture-flash",
    );
    assert.equal(
      await evaluate("window.selfme.toolSettings.read('antigravity').mode"),
      "manual",
    );
    assert.ok(
      (await snapshot()).runs.some(
        (r) => r.id === runId && r.status === "completed",
      ),
    );
    checked(
      "reopening restores Antigravity configuration, selected tool and persisted task history without replay",
    );
    console.log(
      JSON.stringify({
        antigravityDesktopUI: true,
        packaged: process.argv.includes("--packaged"),
        checks,
        isolatedData: true,
        realIPC: true,
        modelTasks: 0,
      }),
    );
  }
} catch (error) {
  await capture("antigravity-ui-failure").catch(() => {});
  console.error(errors);
  throw error;
} finally {
  await stop();
  await rm(scratch, { recursive: true, force: true });
}
