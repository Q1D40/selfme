import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Store } from "../packages/engine/src/store.ts";
import { DevTools } from "./ui-devtools.ts";

// Separate Electron and data roots. File dialogs resolve only to this test's files.
const repo = fileURLToPath(new URL("../", import.meta.url));
const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-data-smoke-")),
);
const source = path.join(root, "Old Device");
const destination = path.join(root, "New Device");
const archive = path.join(root, "Migration sample.selfme-backup");
const originalLocation = path.join(root, "Missing previous folder");
const replacement = path.join(root, "Relocated project");
const attachmentName = "附件 演示.txt";
const oldAttachment = path.join(source, "attachments", attachmentName);
const newAttachment = path.join(destination, "attachments", attachmentName);
const main = path.join(
  process.env.SELFME_PACKAGE_ROOT ?? repo,
  "dist/desktop/main.cjs",
);
const appFile = path.join(root, "owned-entry.cjs");
const codex = path.join(root, "codex-fixture");
const now = new Date().toISOString();
const project = randomUUID(),
  conversation = randomUUID();
const draftKey = `conversation:${conversation}`;
let child: ChildProcess | null = null;
let devtools: DevTools | null = null;
let logs = "";

function phase(message: string) {
  console.log(message);
}
const evaluate = <T>(code: string) => devtools!.evaluate<T>(code);
async function wait(code: string) {
  const limit = Date.now() + 18000;
  while (Date.now() < limit) {
    if (await evaluate<boolean>(code).catch(() => false)) return;
    await sleep(45);
  }
  assert.fail(
    `No UI state for ${code}\n${await evaluate("document.body.innerText").catch(() => "")}`,
  );
}
async function click(label: string) {
  const selector = JSON.stringify(label);
  await wait(
    `[...document.querySelectorAll('button,summary')].some(e=>e.textContent.trim()===${selector} && !e.disabled && e.getClientRects().length)`,
  );
  const { x, y } = await evaluate<{ x: number; y: number }>(`(()=>{
    const node=[...document.querySelectorAll('button,summary')].find(e=>e.textContent.trim()===${selector} && !e.disabled && e.getClientRects().length);
    node.scrollIntoView({block:'nearest'});
    const bounds=node.getBoundingClientRect();
    return {x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2};
  })()`);
  await devtools!.pointerClick(x, y);
}

async function launch(data: string) {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const a = server.address();
  assert.ok(a && typeof a !== "string");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SELFME_DATA_DIR: data,
    SELFME_CODEX_PATH: codex,
  };
  delete env.SELFME_RENDERER_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(
    createRequire(import.meta.url)("electron") as string,
    [appFile, `--remote-debugging-port=${a.port}`],
    {
      env,
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  child.stderr?.on("data", (bytes) => {
    logs = (logs + String(bytes)).slice(-16000);
  });
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    try {
      const targets = (await (
        await fetch(`http://127.0.0.1:${a.port}/json/list`)
      ).json()) as Array<{
        type: string;
        url: string;
        webSocketDebuggerUrl: string;
      }>;
      const page = targets.find(
        (target) => target.type === "page" && target.url.startsWith("file:"),
      );
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await once(ws, "open");
        devtools = new DevTools(ws);
        break;
      }
    } catch {
      /* The isolated browser may still be starting. */
    }
    await sleep(45);
  }
  assert.ok(devtools, logs);
  await wait("!!document.querySelector('.rail-settings')");
}

async function stop() {
  devtools?.close();
  devtools = null;
  if (child && child.exitCode === null && child.signalCode === null) {
    const ended = once(child, "exit");
    child.kill("SIGTERM");
    await Promise.race([ended, sleep(4000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await ended;
    }
  }
  child = null;
}

async function settings() {
  await evaluate("document.querySelector('.rail-settings').click()");
  await wait("!!document.querySelector('.backup-settings')");
}

async function snapshot() {
  return evaluate<{
    projects: Array<{ name: string; path: string }>;
    conversations: Array<{ title: string; cwd: string }>;
  }>("window.selfme.send({type:'snapshot'}).then(reply=>reply.value.snapshot)");
}

try {
  await mkdir(path.dirname(oldAttachment), { recursive: true });
  await mkdir(replacement);
  await writeFile(oldAttachment, "Attachment restored from SelfMe.");
  const fixture = new URL("../tests/fixtures/app-server.mjs", import.meta.url)
    .href;
  await writeFile(
    codex,
    `#!${process.execPath}\nif(process.argv.includes('--version'))console.log('codex-cli 0.167.2-fixture');else import(${JSON.stringify(fixture)});\n`,
    { mode: 0o700 },
  );
  const old = new Store(path.join(source, "selfme.sqlite"));
  old.putProject({
    id: project,
    name: "搬家样例",
    path: originalLocation,
    directories: [originalLocation],
    createdAt: now,
  });
  old.putConversation({
    id: conversation,
    projectId: project,
    title: "随备份保留的对话",
    cwd: originalLocation,
    threadId: null,
    createdAt: now,
    updatedAt: now,
  });
  old.db
    .prepare("INSERT INTO attachment_grants(path,target,kind) VALUES(?,?,?)")
    .run(oldAttachment, oldAttachment, "file");
  old.close();
  const local = new Store(path.join(destination, "selfme.sqlite"));
  local.putProject({
    id: randomUUID(),
    name: "当前机器的项目",
    path: replacement,
    createdAt: now,
  });
  local.close();
  await writeFile(
    appFile,
    `const { app, BrowserWindow, dialog } = require('electron');
BrowserWindow.prototype.show=function(){};
dialog.showSaveDialog=async()=>({canceled:false,filePath:${JSON.stringify(archive)}});
dialog.showOpenDialog=async (_window,options)=>({canceled:false,filePaths:[options.properties.includes('openDirectory')?${JSON.stringify(replacement)}:${JSON.stringify(archive)}]});
app.whenReady().then(()=>app.dock?.hide());require(${JSON.stringify(main)});`,
  );

  await launch(source);
  await evaluate(
    `localStorage.setItem('selfme-app-drafts',JSON.stringify({${JSON.stringify(draftKey)}:{text:'随备份带走的草稿',attachments:[${JSON.stringify(oldAttachment)}]}}));document.body.dataset.backupSmoke='loaded';location.reload();`,
  );
  await wait(
    "!!document.querySelector('.rail-settings')&&!document.body.dataset.backupSmoke",
  );
  await settings();
  await click("导出备份");
  await wait(
    "document.querySelector('.backup-settings')?.textContent.includes('已导出')",
  );
  assert.ok((await stat(archive)).size > 0);
  await stop();
  phase("通过真实设置按钮导出，读取备份文件");

  await launch(destination);
  await evaluate(
    "localStorage.setItem('selfme-app-drafts',JSON.stringify({'draft:old':{text:'恢复前草稿'}}));",
  );
  await settings();
  await click("从备份恢复");
  await wait(
    "document.querySelector('.backup-review-dialog[open]')?.textContent.includes('当前数据将保存在这台设备上')",
  );
  assert.deepEqual(
    await evaluate(
      "[...document.querySelectorAll('.backup-contents dd')].map(e=>e.textContent)",
    ),
    ["1", "1", "1"],
  );
  if (process.env.SELFME_REVIEW_DIR)
    await devtools!.capture(
      path.join(process.env.SELFME_REVIEW_DIR, "backup-restore-dialog.png"),
    );
  await click("恢复备份");
  await wait(
    `localStorage.getItem('selfme-app-drafts')?.includes('随备份带走的草稿')&&!!document.querySelector('.backup-settings .backup-recovery-row')`,
  );
  assert.ok(
    (await snapshot()).conversations.some(
      (entry) => entry.title === "随备份保留的对话",
    ),
  );
  assert.equal(
    await readFile(newAttachment, "utf8"),
    "Attachment restored from SelfMe.",
  );
  assert.equal(
    await evaluate(
      `JSON.parse(localStorage.getItem('selfme-app-drafts'))[${JSON.stringify(draftKey)}].attachments[0]`,
    ),
    newAttachment,
  );
  phase("恢复预览、已有数据保护、草稿及附件路径迁移通过");

  await click("1 个目录需要定位");
  await click("定位文件夹");
  await wait(
    `window.selfme.send({type:'snapshot'}).then(({value})=>value?.snapshot.conversations.some(c=>c.cwd===${JSON.stringify(replacement)}))`,
  );
  await wait(
    "!!document.querySelector('.backup-settings .backup-recovery-row') && !document.querySelector('.backup-settings .backup-directory-disclosure')",
  );
  phase("恢复后定位原目录，旧对话工作位置随之更新");

  await wait("window.selfme.toolSettings.read('codex').status==='ready'");
  const attachment = await evaluate<{
    ok: boolean;
    value?: { resource?: { content?: string } };
  }>(
    `window.selfme.send(${JSON.stringify({ type: "attachment.preview", path: newAttachment })})`,
  );
  assert.equal(
    attachment.value?.resource?.content,
    "Attachment restored from SelfMe.",
  );
  const message = await evaluate<{
    ok: boolean;
    error?: string;
    value?: { runId?: string };
  }>(
    `window.selfme.send(${JSON.stringify({ type: "conversation.message", conversationId: conversation, text: "Continue from the recovered workspace", commandId: randomUUID() })})`,
  );
  assert.ok(
    message.ok && message.value?.runId,
    message.error ?? "The recovered conversation did not start a task",
  );
  await wait(
    `window.selfme.send({type:'snapshot'}).then(({value})=>value?.snapshot.runs.some(r=>r.id===${JSON.stringify(message.value!.runId)}&&r.status==='completed'))`,
  );
  phase("恢复的附件可以打开，旧对话可以在重新关联的目录发送并完成新任务");

  await click("恢复上一份数据");
  await wait("!!document.querySelector('dialog[role=alertdialog][open]')");
  await evaluate(
    "[...document.querySelectorAll('dialog[role=alertdialog] button')].find(e=>e.textContent.trim()==='恢复上一份数据').click()",
  );
  await wait(
    "window.selfme.send({type:'snapshot'}).then(({value})=>value?.snapshot.projects.some(p=>p.name==='当前机器的项目'))",
  );
  assert.equal((await snapshot()).conversations.length, 0);
  phase("上一份数据从本机恢复点切换回来");
} catch (error) {
  console.error(logs);
  throw error;
} finally {
  await stop();
  await rm(root, { recursive: true, force: true });
}
