import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import type {
  CommandResult,
  CoreCommand,
  RunView,
  Snapshot,
} from "../packages/contracts/src/contracts.ts";
import { DevTools } from "./ui-devtools.ts";

/** Production renderer/preload/main/core, with a deterministic local CLI process. */
const appRoot = fileURLToPath(new URL("../", import.meta.url));
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-activity-ui-")),
);
const review = process.env.SELFME_REVIEW_DIR
  ? path.resolve(process.env.SELFME_REVIEW_DIR)
  : null;
const data = path.join(scratch, "data");
const attachment = path.join(scratch, "draft-only.txt");
const fixture = path.join(scratch, "selfme-codex");
const fixturePids = path.join(scratch, "fixture-pids.txt");
const entry = path.join(scratch, "owned-main.cjs");
const startedAt = Date.now();
const checks: string[] = [];
let child: ChildProcess | null = null;
let bridge: DevTools | null = null;
let debugPort = 0;
let stderr = "";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

async function evaluate<T>(expression: string): Promise<T> {
  assert.ok(bridge, "Owned activity QA window has not connected.");
  return bridge.evaluate<T>(expression);
}

async function command(value: CoreCommand): Promise<CommandResult> {
  const reply = await evaluate<{
    ok: boolean;
    value?: CommandResult;
    error?: string;
  }>(`window.selfme.send(${JSON.stringify(value)})`);
  assert.equal(
    reply.ok,
    true,
    reply.error ?? "Activity fixture command was rejected.",
  );
  assert.ok(reply.value);
  return reply.value;
}

async function current(): Promise<Snapshot> {
  return (await command({ type: "snapshot" })).snapshot;
}

async function waitFor(expression: string, message: string, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate<boolean>(expression)) return;
    await sleep(40);
  }
  throw new Error(message + ": " + expression);
}

async function paint() {
  await evaluate(
    "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))",
  );
}

async function check(expression: string, message: string) {
  assert.equal(await evaluate<boolean>(expression), true, message);
}

async function pointerClick(expression: string, message: string) {
  assert.ok(bridge);
  await waitFor(
    `(()=>{const e=${expression};return !!e&&!e.disabled&&!!e.getClientRects().length})()`,
    message,
  );
  await evaluate(
    `(${expression}).scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})`,
  );
  await paint();
  const point = await evaluate<{ x: number; y: number }>(
    `(()=>{const e=${expression};if(!e||e.disabled)throw Error('Control changed before pointer click');const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
  );
  // Reading anchors may deliberately preserve the prior record while content
  // expands. If scrollIntoView was anchored back, use an actual wheel gesture
  // before clicking instead of sending a click through the composer overlay.
  let hit = point;
  for (let attempt = 0; attempt < 5; attempt++) {
    const target = await evaluate<{
      x: number;
      y: number;
      visible: boolean;
      wheelX: number;
      wheelY: number;
      deltaY: number;
    }>(
      `(()=>{const e=${expression},r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;let scroller=e.parentElement;while(scroller&&!(scroller.scrollHeight>scroller.clientHeight+1&&/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)))scroller=scroller.parentElement;const s=scroller?.getBoundingClientRect()||{x:0,y:0,width:innerWidth,height:innerHeight};return {x,y,visible:e.contains(document.elementFromPoint(x,y)),wheelX:s.x+s.width/2,wheelY:s.y+s.height/2,deltaY:y-(s.y+s.height/2)}})()`,
    );
    hit = target;
    if (target.visible) break;
    await bridge.pointerMove(target.wheelX, target.wheelY);
    await bridge.request("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: target.wheelX,
      y: target.wheelY,
      deltaX: 0,
      deltaY: target.deltaY,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await paint();
    assert.ok(attempt < 4, "Pointer target remains occluded: " + message);
  }
  await bridge.pointerMove(hit.x, hit.y);
  await bridge.pointerClick(hit.x, hit.y);
  await paint();
}
async function click(selector: string) {
  await pointerClick(
    `document.querySelector(${JSON.stringify(selector)})`,
    "Unavailable control: " + selector,
  );
}
async function clickText(scope: string, label: string) {
  await pointerClick(
    `[...document.querySelectorAll(${JSON.stringify(scope + " button")})].find(e=>e.textContent.trim()===${JSON.stringify(label)}&&!!e.getClientRects().length)`,
    "Unavailable action: " + label,
  );
}

async function input(value: string) {
  await evaluate(
    `(()=>{const e=document.querySelector('.composer textarea');if(!e||e.disabled)throw new Error('Composer unavailable');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await paint();
}

async function verifyTypingPosition(savedDraft: string) {
  assert.ok(bridge);
  await input("");
  await click(".conversation-jump");
  await evaluate(
    "document.querySelector('.composer textarea').focus({preventScroll:true})",
  );
  const position = () =>
    evaluate<{ anchor: number; height: number; text: string; gap: number }>(
      "(()=>{const pane=document.querySelector('.conversation-scroll'),input=document.querySelector('.composer textarea');return {anchor:document.querySelector('.assistant-message').getBoundingClientRect().top,height:input.offsetHeight,text:input.value,gap:pane.scrollHeight-pane.clientHeight-pane.scrollTop}})()",
    );
  const before = await position();
  let maximumHeight = before.height;
  const phrase =
    "我正在补充教育系统的使用想法，希望老师能够轻松查看学生自己的成绩变化，输入内容时已经读到的回复应该保持原位。";
  for (const character of phrase.repeat(4)) {
    await bridge.request("Input.insertText", { text: character });
    await paint();
    const now = await position();
    maximumHeight = Math.max(maximumHeight, now.height);
    assert.ok(
      Math.abs(now.anchor - before.anchor) <= 1,
      `Typing shifted the visible history by ${now.anchor - before.anchor}px at ${now.text.length} characters.`,
    );
  }
  assert.ok(
    maximumHeight > before.height,
    "The native typing regression must exercise actual wrapping and composer growth.",
  );
  await bridge.request("Input.insertText", { text: "\n再补充一行".repeat(12) });
  await paint();
  assert.equal((await position()).height, 140);
  assert.ok(Math.abs((await position()).anchor - before.anchor) <= 1);
  await bridge.request("Input.insertText", { text: "\n达到上限后继续输入" });
  await paint();
  assert.ok(Math.abs((await position()).anchor - before.anchor) <= 1);
  async function latest() {
    await evaluate(
      "(()=>{const pane=document.querySelector('.conversation-scroll');pane.tabIndex=-1;pane.focus({preventScroll:true});})()",
    );
    for (const type of ["keyDown", "keyUp"])
      await bridge!.request("Input.dispatchKeyEvent", {
        type,
        key: "End",
        code: "End",
        windowsVirtualKeyCode: 35,
      });
    await paint();
    assert.ok((await position()).gap <= 3);
  }
  await latest();
  await evaluate(
    "document.querySelector('.composer textarea').focus({preventScroll:true})",
  );
  const beforeDeletion = await position();
  // Native deletion exercises shrink, including the browser's scroll clamp.
  await evaluate("document.querySelector('.composer textarea').select()");
  await bridge.request("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Backspace",
    code: "Backspace",
    windowsVirtualKeyCode: 8,
  });
  await bridge.request("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Backspace",
    code: "Backspace",
    windowsVirtualKeyCode: 8,
  });
  await paint();
  assert.equal((await position()).text, "");
  assert.ok(Math.abs((await position()).anchor - beforeDeletion.anchor) <= 1);
  // A user-requested return to latest must still clear any retained tail space.
  await latest();
  await input(savedDraft);
  checks.push(
    "native Chinese typing, natural wrapping, height cap, deletion and explicit latest preserve expected reading positions",
  );
}

async function capture(name: string) {
  if (review && bridge) await bridge.capture(path.join(review, name + ".png"));
}

async function startCase(marker: string) {
  await click(".app-project-sidebar-new");
  await input(
    marker + " 请为教育系统确认使用场景，并继续完成不依赖回答的基础检查。",
  );
  await click(".send-button");
  await waitFor(
    "!!document.querySelector('.activity-question')",
    "The explicit protocol question is missing.",
  );
  const snapshot = await current();
  const run = snapshot.runs.find((value) => value.goal.includes(marker));
  assert.ok(run, "The fixture run was not persisted.");
  return run;
}

async function untilRun(
  id: string,
  predicate: (run: RunView) => boolean,
  message: string,
) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const run = (await current()).runs.find((value) => value.id === id);
    if (run && predicate(run)) return run;
    await sleep(50);
  }
  throw new Error(message);
}

async function stop() {
  bridge?.close();
  bridge = null;
  const owned = child;
  child = null;
  if (owned && owned.exitCode === null && owned.signalCode === null) {
    const exited = once(owned, "exit");
    owned.kill("SIGTERM");
    let timer: NodeJS.Timeout | undefined;
    try {
      const graceful = await Promise.race([
        exited.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 15000);
        }),
      ]);
      clearTimeout(timer);
      if (!graceful && owned.pid) {
        try {
          process.kill(-owned.pid, "SIGKILL");
        } catch {
          /* Already gone. */
        }
        await Promise.race([exited, sleep(3000)]);
      }
    } finally {
      clearTimeout(timer);
    }
  }
  // The CLI transport creates its own process group. Clean only exact PIDs
  // written by this script's wrapper if graceful shutdown did not reach it.
  const pids = await readFile(fixturePids, "utf8").catch(() => "");
  for (const pid of new Set(
    pids
      .split("\n")
      .map(Number)
      .filter((value) => Number.isSafeInteger(value) && value > 0),
  )) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* The fixture has exited. */
    }
  }
}

async function launch() {
  await stat(path.join(appRoot, "dist/desktop/main.cjs"));
  await stat(path.join(appRoot, "dist/renderer/index.html"));
  await mkdir(data, { recursive: true });
  if (review) await mkdir(review, { recursive: true });
  await writeFile(
    attachment,
    "This file belongs to the unsent draft, not to the selected answer.\n",
  );
  await writeFile(
    fixture,
    `#!${process.execPath}\nif(process.argv.includes('--version')){process.stdout.write('codex-cli 0.166.0-fixture\\n');}else{require('node:fs').appendFileSync(${JSON.stringify(fixturePids)},process.pid+'\\n');import(${JSON.stringify(pathToFileURL(path.join(appRoot, "tests/fixtures/app-server.mjs")).href)});}\n`,
  );
  await chmod(fixture, 0o700);
  const electron = path.join(
    appRoot,
    "node_modules/electron/dist",
    process.platform === "darwin"
      ? "Electron.app/Contents/MacOS/Electron"
      : process.platform === "win32"
        ? "electron.exe"
        : "electron",
  );
  // Suppress only owned-window visibility and native picker UI. All commands
  // still use the unmodified production main, preload, CoreHost and core.
  await writeFile(
    entry,
    `const {app,BrowserWindow,dialog}=require('electron');BrowserWindow.prototype.show=function(){};dialog.showOpenDialog=async(_window,options)=>({canceled:false,filePaths:options?.properties?.includes('openFile')?[${JSON.stringify(attachment)}]:[]});app.whenReady().then(()=>app.dock?.hide());require(${JSON.stringify(path.join(appRoot, "dist/desktop/main.cjs"))});\n`,
  );
  const port = await freePort();
  debugPort = port;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SELFME_DATA_DIR: data,
    SELFME_CODEX_PATH: fixture,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SELFME_RENDERER_URL;
  child = spawn(
    electron,
    [
      entry,
      `--remote-debugging-port=${port}`,
      "--remote-debugging-address=127.0.0.1",
    ],
    { cwd: appRoot, env, detached: true, stdio: ["ignore", "ignore", "pipe"] },
  );
  child.stderr?.on("data", (chunk) => {
    stderr = (stderr + String(chunk)).slice(-12000);
  });
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error("Owned activity QA process exited: " + stderr);
    try {
      const targets = (await (
        await fetch(`http://127.0.0.1:${port}/json/list`)
      ).json()) as Array<{
        type: string;
        url: string;
        webSocketDebuggerUrl: string;
      }>;
      const target = targets.find(
        (value) => value.type === "page" && value.url.startsWith("file:"),
      );
      if (target) {
        const socket = new WebSocket(target.webSocketDebuggerUrl);
        await once(socket, "open");
        bridge = new DevTools(socket);
        break;
      }
    } catch {
      /* The owned endpoint is starting. */
    }
    await sleep(80);
  }
  assert.ok(bridge, "Activity QA window did not start. " + stderr);
  await waitFor(
    "!!window.selfme&&!!document.querySelector('.composer textarea')",
    "Production preload or renderer did not mount.",
  );
  const ready = await current();
  if (ready.tool.status !== "ready") {
    await waitFor(
      "window.selfme.send({type:'snapshot'}).then(r=>r.ok&&r.value.snapshot.tool.status==='ready')",
      "The fixture CLI did not connect.",
    );
  }
  assert.equal(
    (await current()).tool.path,
    await realpath(fixture),
    "The test must never use the user's real CLI.",
  );
}

async function exercise() {
  await launch();
  const first = await startCase("async-message-ui");
  await check(
    "document.querySelector('.activity-question').dataset.mode==='async'&&!document.querySelector('.activity-question').open",
    "An asynchronous question must begin collapsed.",
  );
  await check(
    "!!document.querySelector('.conversation-running-indicator')&&!/等待你的回答|等待 Codex/.test(document.querySelector('.activity-live-status')?.textContent||'')",
    "An asynchronous question must not pretend the running CLI is blocked.",
  );
  await check(
    "(()=>{const mark=document.querySelector('.app-project-sidebar-conversation > .conversation-running-indicator');return !!mark&&mark.parentElement.firstElementChild===mark&&!document.querySelector('.app-project-sidebar-running')&&mark.offsetWidth===17})()",
    "The running mark must replace the sidebar conversation icon without a trailing green dot.",
  );
  await click(".activity-question > summary");
  const draft = "这份草稿还没有发送，选项回答不应该带上它。";
  await input(draft);
  await click(".composer-add-trigger");
  await click('[data-item="action:files"]');
  await waitFor(
    "!!document.querySelector('.composer-attachment')",
    "The real picker IPC did not preserve the selected attachment.",
  );
  await capture("activity-async-question");
  await evaluate(
    "(()=>{const b=[...document.querySelectorAll('.activity-question-option')].find(b=>b.textContent.includes('在线学习'));if(!b)throw new Error('Missing option');b.click();b.click();})()",
  );
  const answered = await untilRun(
    first.id,
    (run) =>
      !!run.userQuestions?.some((question) => question.status === "sent"),
    "The single click did not send the answer.",
  );
  const answers = answered.inputs.filter((value) => value.kind === "answer");
  assert.equal(answers.length, 1, "Double clicking must not submit twice.");
  assert.equal(answers[0].text, "在线学习");
  assert.ok(
    !answers[0].text.includes(draft) && !answers[0].text.includes(attachment),
  );
  await check(
    `document.querySelector('.composer textarea').value===${JSON.stringify(draft)}&&document.querySelector('.composer-attachment').textContent.includes('draft-only.txt')`,
    "A direct option must preserve the text and attachment draft.",
  );
  await untilRun(
    first.id,
    (run) => run.status === "completed",
    "The asynchronous run did not complete.",
  );
  await waitFor(
    "!document.querySelector('.conversation-running-indicator')",
    "The running mark remained after completion.",
  );
  checks.push(
    "single-click answer, duplicate protection, draft and attachment preservation, completion state",
  );
  await click(".conversation-activity > summary");
  await waitFor(
    "[...document.querySelectorAll('.activity-action-label')].some(e=>e.textContent==='核对项目配置')",
    "The source summary did not render.",
  );
  await check(
    "(()=>{const rows=[...document.querySelectorAll('.activity-row')];const tool=rows.find(r=>r.querySelector('.activity-action-label')?.textContent==='查看搜索页面'),known=rows.find(r=>r.querySelector('.activity-action-label')?.textContent==='核对项目配置'),fallback=rows.find(r=>r.querySelector('.activity-action-label')?.textContent==='执行记录');return tool?.querySelector('use')?.getAttribute('href')==='#i-wrench'&&known?.querySelector('use')?.getAttribute('href')==='#i-list'&&fallback?.querySelector('use')?.getAttribute('href')==='#i-list'&&!fallback.querySelector('.activity-raw-details').open&&!fallback.querySelector('.activity-raw-details pre')})()",
    "Tool and record fallback icons or raw disclosure drifted from the workbench.",
  );
  await check(
    "(()=>{const ids=[...document.querySelectorAll('[id]')].map(e=>e.id);return new Set(ids).size===ids.length})()",
    "Execution grouping created duplicate DOM IDs.",
  );
  await click(".activity-output-details > summary");
  await check(
    "document.querySelector('.activity-output')?.textContent.includes('2 checks passed')",
    "Command output did not open on demand.",
  );
  await click(".activity-file");
  await waitFor(
    "!!document.querySelector('.code-preview[data-code-preview=diff]')",
    "The file change did not open a read-only diff.",
  );
  await check(
    "!!document.querySelector('.code-preview-line[data-kind=addition]')&&!!document.querySelector('.code-preview .hljs-keyword')&&!document.querySelector('.code-preview [contenteditable]')",
    "The diff must render safe, read-only changed lines.",
  );
  await capture("activity-records-and-diff");
  await click(".preview-tab-close");
  await waitFor(
    "document.querySelector('.preview-slot')?.hidden===true&&!document.querySelector('.preview-tab-close')",
    "Closing the last diff tab did not close the preview.",
  );
  checks.push(
    "folded operations, generic-tool identity, summary and no-summary fallback, lazy raw data, diff preview",
  );

  await verifyTypingPosition(draft);

  // Force manual reading above a tall operation group, then grow/shrink only
  // the composer. Track a real visible row's screen position, not scrollTop.
  await evaluate(
    "(()=>{const s=document.querySelector('.conversation-scroll');s.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true}));s.scrollTop=Math.min(120,s.scrollHeight-s.clientHeight);s.dispatchEvent(new Event('scroll'));})()",
  );
  await paint();
  await check(
    "document.querySelector('.conversation-scroll').scrollTop>0",
    "The resize check needs a real scrolled history.",
  );
  const anchorBefore = await evaluate<number>(
    "document.querySelector('.activity-row').getBoundingClientRect().top",
  );
  await input(
    Array.from(
      { length: 18 },
      (_, index) => `第${index + 1}行：正在输入的草稿，不应推动上方阅读内容。`,
    ).join("\n"),
  );
  await input(draft);
  await paint();
  const anchorAfter = await evaluate<number>(
    "document.querySelector('.activity-row').getBoundingClientRect().top",
  );
  assert.ok(
    Math.abs(anchorAfter - anchorBefore) <= 2,
    `Composer resizing moved the reading anchor by ${anchorAfter - anchorBefore}px.`,
  );
  checks.push("composer growth and shrink preserve the manual reading anchor");

  const second = await startCase("async-request-ui");
  await click(".activity-question > summary");
  await click(".activity-question > summary");
  await input("这是普通补充，不是对使用场景的回答。");
  await click(".send-button");
  const supplement = await untilRun(
    second.id,
    (run) => run.inputs.some((value) => value.kind === "supplement"),
    "A collapsed question captured an ordinary supplement.",
  );
  assert.equal(
    supplement.userQuestions?.filter((question) => question.status === "open")
      .length,
    1,
  );
  assert.equal(
    supplement.inputs.filter((value) => value.kind === "answer").length,
    0,
  );
  await click(".activity-question > summary");
  await click(".activity-question-option");
  await untilRun(
    second.id,
    (run) => run.status === "completed",
    "The native asynchronous request did not finish.",
  );
  checks.push(
    "native asynchronous question, ordinary supplement after collapse, later answer",
  );

  const third = await startCase("blocking-input-ui");
  await check(
    "document.querySelector('.activity-question').dataset.mode==='blocking'&&document.querySelector('.activity-question').open",
    "A blocking request must present its question directly.",
  );
  await check(
    "!document.querySelector('.conversation-running-indicator')&&/等待/.test(document.querySelector('.activity-live-status')?.textContent||'')",
    "A real blocking request must not show running progress.",
  );
  await click(".activity-question-option");
  await untilRun(
    third.id,
    (run) => run.status === "completed",
    "The blocking request did not continue after its direct answer.",
  );
  checks.push("native blocking question and direct continuation");

  assert.ok(third.conversationId);
  await command({
    type: "conversation.archive",
    conversationId: third.conversationId,
    archived: true,
    commandId: randomUUID(),
  });
  await waitFor(
    "document.querySelector('.composer textarea')?.disabled===true",
    "Archived conversations must be read-only.",
  );
  await check(
    "!document.querySelector('.activity-question')&&document.querySelector('.send-button').disabled",
    "Archived history must not expose active answer/send controls.",
  );
  await capture("activity-archived-readonly");
  checks.push("archived conversation remains read-only");
  await exerciseWorkflow();
}

async function exerciseWorkflow() {
  async function traceFollow(phase: string) {
    const metrics = await evaluate(
      "(()=>{const p=document.querySelector('.conversation-scroll');return {gap:p.scrollHeight-p.clientHeight-p.scrollTop,top:p.scrollTop,height:p.scrollHeight,viewport:p.clientHeight,approval:!!document.querySelector('.activity-approval'),delivery:!!document.querySelector('.activity-delivery')}})()",
    );
    console.log(JSON.stringify({ phase, metrics }));
  }
  await click(".app-project-sidebar-new");
  const longRequest =
    "execution-workflow-ui 补齐笔记导出并保留本地可交互页面。\n" +
    Array.from(
      { length: 18 },
      (_, index) =>
        `${index + 1}、这段较长的教学系统需求用于检查真实阅读位置：课程、学员、作业、提交和评阅应按清楚的关系组织，新增内容时应继续显示最新进展，用户没有主动上翻就不能停留在已经发送的需求开头。`,
    ).join("\n");
  await input(longRequest);
  await click(".send-button");
  await waitFor(
    "!!document.querySelector('.activity-approval')",
    "The production approval card did not use the workbench layout.",
  );
  const pending = (await current()).runs.find((run) =>
    run.goal.includes("execution-workflow-ui"),
  );
  assert.ok(pending);
  assert.equal(pending.prompts.length, 1);
  const promptId = pending.prompts[0].id;
  await traceFollow("long-prompt-approval-ready");
  await check(
    "(()=>{const card=document.querySelector('.activity-approval'),texts=[...card.querySelectorAll('button')].map(b=>b.textContent.trim());return texts.includes('允许')&&texts.includes('不允许')})()",
    "Approval actions must be short and separate from scope.",
  );
  await check(
    "(()=>{const field=document.querySelector('.activity-approval-scopes');return !!field&&!!field.getClientRects().length&&!field.closest('details')&&field.querySelectorAll('input[type=radio]').length>=2})()",
    "Offered approval scopes must be directly visible without a disclosure step.",
  );
  await evaluate(
    "(()=>{const label=[...document.querySelectorAll('.activity-approval label')].find(e=>e.querySelector('strong')?.textContent==='记住此命令规则');if(!label)throw new Error('Missing native persistent scope');label.querySelector('input').click();})()",
  );
  await paint();
  await traceFollow("long-prompt-persistent-rule-visible");
  const selectionOnly = (await current()).runs.find(
    (run) => run.id === pending.id,
  )!;
  assert.equal(
    selectionOnly.prompts[0]?.id,
    promptId,
    "Selecting a scope must not resolve the native request.",
  );
  assert.equal(
    selectionOnly.items.some((item) => item.id === "workflow-files"),
    false,
    "File work began without approval.",
  );
  await check(
    "document.querySelector('.activity-approval-rule')?.textContent.includes('node')===true",
    "Persistent scope must expose its actual command rule.",
  );
  await evaluate(
    "document.querySelector('.activity-approval').scrollIntoView({block:'nearest'})",
  );
  await paint();
  await capture("activity-approval-native-scope");
  await evaluate(
    "(()=>{const label=[...document.querySelectorAll('.activity-approval label')].find(e=>e.querySelector('strong')?.textContent==='仅本次');if(!label)throw new Error('Missing once scope');label.querySelector('input').click();})()",
  );
  await paint();
  await traceFollow("long-prompt-persistent-rule-hidden");
  await clickText(".activity-approval", "允许");
  await traceFollow("long-prompt-approval-submitted");
  const completed = await untilRun(
    pending.id,
    (run) => run.status === "completed",
    "The full execution fixture did not finish.",
  );
  await waitFor(
    "!!document.querySelector('.activity-delivery')&&!document.querySelector('.conversation-running-indicator')",
    "The final delivery has not committed to the production renderer.",
  );
  await paint();
  assert.ok(bridge);
  await bridge.pointerMove(350, 20);
  await evaluate(
    "Promise.all(document.getAnimations().filter(a=>a.effect&&Number.isFinite(a.effect.getComputedTiming().endTime)).map(a=>a.finished.catch(()=>{})))",
  );
  await paint();
  const deliveryStyle = await evaluate<{
    background: string;
    selected: string;
    padding: string;
    radius: string;
    controlRadius: string;
  }>(
    "(()=>{const button=document.querySelector('.activity-delivery-primary');if(!button)throw Error('Missing primary delivery action');const probe=document.createElement('div');probe.style.cssText='position:fixed;left:-9999px;top:0;pointer-events:none;background:var(--color-selected);border-radius:var(--radius-control)';document.body.append(probe);const actual=getComputedStyle(button),expected=getComputedStyle(probe),result={background:actual.backgroundColor,selected:expected.backgroundColor,padding:actual.padding,radius:actual.borderRadius,controlRadius:expected.borderRadius};probe.remove();return result})()",
  );
  console.log(
    JSON.stringify({
      phase: "delivery-primary-computed-style",
      ...deliveryStyle,
    }),
  );
  assert.equal(
    deliveryStyle.background,
    deliveryStyle.selected,
    "The primary delivery action lost its canonical selected background.",
  );
  assert.equal(
    deliveryStyle.padding,
    "6px 10px",
    "A later base style overrode the canonical primary action padding.",
  );
  assert.equal(
    deliveryStyle.radius,
    deliveryStyle.controlRadius,
    "The primary delivery action lost its canonical control radius.",
  );
  checks.push(
    "the primary delivery action retains canonical background, padding and radius after application shell styles",
  );
  const followPosition = await evaluate<{
    gap: number;
    top: number;
    height: number;
    viewport: number;
    deliveryTop: number | null;
    userHeight: number;
  }>(
    "(()=>{const p=document.querySelector('.conversation-scroll'),d=document.querySelector('.activity-delivery'),u=document.querySelector('.user-message');return {gap:p.scrollHeight-p.clientHeight-p.scrollTop,top:p.scrollTop,height:p.scrollHeight,viewport:p.clientHeight,deliveryTop:d?d.getBoundingClientRect().top-p.getBoundingClientRect().top:null,userHeight:u?.getBoundingClientRect().height??0}})()",
  );
  console.log(
    JSON.stringify({
      phase: "long-prompt-follow-before-disclosure",
      ...followPosition,
    }),
  );
  await capture("activity-long-prompt-follow-before-disclosure");
  assert.ok(
    followPosition.userHeight > followPosition.viewport,
    "The regression needs a user request taller than the conversation viewport.",
  );
  assert.ok(
    followPosition.gap <= 3,
    `A long sent request stopped automatic following before any history disclosure: ${JSON.stringify(followPosition)}`,
  );
  assert.ok(
    followPosition.deliveryTop !== null &&
      followPosition.deliveryTop < followPosition.viewport,
    "The final delivery should be in view before any history disclosure is opened.",
  );
  checks.push(
    "a user request taller than the viewport follows streamed execution through the visible final delivery before manual reading",
  );
  assert.equal(completed.prompts.length, 0);
  assert.ok(
    completed.artifacts?.some(
      (artifact) =>
        artifact.kind === "preview" &&
        artifact.sourceItemId === "workflow-present",
    ),
    "The real native tool request did not retain its artifact source.",
  );
  checks.push(
    "native approval scopes do not submit, once confirmation advances the actual protocol",
  );
  await waitFor(
    "!!document.querySelector('[aria-label=\"查看 src/export.ts 的文件内容\"]')&&!document.querySelector('.conversation-running-indicator')",
    "The completed snapshot did not reach the execution UI.",
  );
  await evaluate(
    "document.querySelectorAll('.conversation-activity > summary').forEach(e=>{if(!e.parentElement.open)e.click()})",
  );
  assert.equal(
    completed.items.find((item) => item.id === "workflow-unfinished-native")
      ?.status,
    "inProgress",
    "The missing native completion was overwritten.",
  );
  await check(
    "(()=>{const row=document.querySelector('[data-activity-action=workflow-unfinished-native]');return !!row&&row.textContent.includes('状态待确认')&&!row.querySelector('.activity-action-spinner')})()",
    "A finished run must keep the native evidence without an endless historical spinner.",
  );
  await waitFor(
    "!!document.querySelector('.activity-command-details')",
    "The long command was not folded into execution details.",
  );
  await check(
    "!document.querySelector('.activity-command-details').open&&!document.querySelector('.activity-command-details pre')",
    "A long script must not be rendered in the default DOM.",
  );
  await click(".activity-command-details > summary");
  await check(
    "document.querySelector('.activity-command-details pre')?.textContent.includes('longScriptEvidence')===true",
    "Expanded execution details lost the actual command.",
  );
  await check(
    "document.querySelectorAll('.activity-progress-event').length===2",
    "Observed TAP checks did not produce individual progress rows.",
  );
  await check(
    "(()=>{const internal=document.querySelector('.activity-project-records [data-activity-action=workflow-present]'),external=document.querySelector('[data-activity-action=workflow-browser]');return !!internal&&!!external&&!external.closest('.activity-project-records')&&external.querySelector('use')?.getAttribute('href')==='#i-wrench'})()",
    "Only successful internal records may fold; the external browser tool must remain a visible wrench activity.",
  );
  await check(
    "(()=>{const row=[...document.querySelectorAll('[data-activity-action=workflow-files] .activity-file')].find(e=>e.textContent.includes('future.txt'));return !!row&&row.tagName!=='BUTTON'&&!row.querySelector('.activity-file-counts')})()",
    "Unknown file-change syntax must not create fake statistics or a false diff-preview action.",
  );
  await click('[aria-label="查看 src/export.ts 的文件内容"]');
  await waitFor(
    "!!document.querySelector('.code-preview[data-code-preview=file]')",
    "The added file did not open as full source.",
  );
  await check(
    "document.querySelector('.code-preview-operation')?.textContent==='新建'&&document.querySelectorAll('.code-preview-number').length>=3&&!!document.querySelector('.code-preview .hljs-keyword')&&!document.querySelector('.code-preview [contenteditable],.code-preview textarea')",
    "New source must be numbered, syntax-highlighted and read-only.",
  );
  await check(
    "!document.querySelector('.preview-document-title')||document.querySelector('.preview-document-title').hidden===true",
    "Source reading must not inherit a duplicate document heading.",
  );
  await capture("activity-new-file-code");
  await click('[aria-label="查看 src/lesson.ts 的只读差异"]');
  await waitFor(
    "!!document.querySelector('.code-preview[data-code-preview=diff]')",
    "The modified file did not open as a diff.",
  );
  await check(
    "!!document.querySelector('.code-preview-line[data-kind=addition] .hljs-keyword')&&!!document.querySelector('.code-preview-line[data-kind=deletion] .hljs-keyword')&&!!document.querySelector('.code-preview-old-number')&&!!document.querySelector('.code-preview-new-number')",
    "Diff syntax and old/new line numbers are missing.",
  );
  await capture("activity-full-workflow-diff");
  while (
    await evaluate<boolean>("!!document.querySelector('.preview-tab-close')")
  )
    await click(".preview-tab-close");
  checks.push(
    "long script lazy details, actual output progress, native full-body addition, unknown diff boundary, visible external tool and folded successful internal records",
  );

  await waitFor(
    "!!document.querySelector('.activity-delivery-files')&&!!document.querySelector('.activity-delivery')",
    "The final reply has no inline delivery/change list.",
  );
  await check(
    "[...document.querySelectorAll('.activity-delivery .activity-action-result')].some(e=>e.textContent.trim()==='执行已结束 · 暂无独立核验')",
    "Native completion and a registered preview must not imply independently verified delivery.",
  );
  const tabsBeforeList = await evaluate<number>(
    "document.querySelectorAll('.preview-tab-close').length",
  );
  await click(".activity-delivery-files > summary");
  await check(
    `document.querySelector('.activity-delivery-files').open&&document.querySelectorAll('.preview-tab-close').length===${tabsBeforeList}&&!document.querySelector('.activity-file-index')`,
    "Expanding final changes must stay in the conversation and not create a preview list tab.",
  );
  await check(
    "![...document.querySelectorAll('.activity-delivery button')].some(e=>e.textContent.trim()==='查看源文件')",
    "The duplicate partial-source list entry must not reappear in the delivery.",
  );
  await click(
    '.activity-delivery-files [aria-label="查看 src/export.ts 的文件内容"]',
  );
  await waitFor(
    "!!document.querySelector('.code-preview[data-code-preview=file]')",
    "A file in the inline list did not open its full source.",
  );
  await click(
    '.activity-delivery-files [aria-label="查看 src/lesson.ts 的只读差异"]',
  );
  await waitFor(
    "!!document.querySelector('.code-preview[data-code-preview=diff]')",
    "A modified file in the inline list did not open its diff.",
  );
  while (
    await evaluate<boolean>("!!document.querySelector('.preview-tab-close')")
  )
    await click(".preview-tab-close");
  checks.push(
    "final inline change list creates no list-preview tab and routes files to full source or exact diff",
  );

  const service = completed.artifacts!.find(
    (artifact) => artifact.kind === "preview",
  )!;
  const preserved = JSON.stringify({
    turnId: completed.turnId,
    inputs: completed.inputs,
    ids: completed.items.map((item) => item.id),
  });
  await click(".activity-delivery .activity-service-details > summary");
  await check(
    "(()=>{const b=[...document.querySelectorAll('.activity-service-details button')].find(b=>b.textContent==='停止服务');return b?.querySelector('use')?.getAttribute('href')==='#i-square'})()",
    "Running service must offer square stop control.",
  );
  await clickText(".activity-delivery .activity-service-details", "停止服务");
  await untilRun(
    completed.id,
    (run) =>
      run.artifacts?.find((artifact) => artifact.id === service.id)
        ?.previewService?.state === "stopped",
    "Service did not stop through production IPC.",
  );
  await check(
    "(()=>{const b=[...document.querySelectorAll('.activity-service-details button')].find(b=>b.textContent==='启动服务');return b?.querySelector('use')?.getAttribute('href')==='#i-play'})()",
    "Stopped service must offer play start control.",
  );
  await clickText(".activity-delivery", "启动并打开");
  const restarted = await untilRun(
    completed.id,
    (run) =>
      run.artifacts?.find((artifact) => artifact.id === service.id)
        ?.previewService?.state === "running",
    "Service did not start through production IPC.",
  );
  assert.equal(restarted.status, "completed");
  assert.equal(
    JSON.stringify({
      turnId: restarted.turnId,
      inputs: restarted.inputs,
      ids: restarted.items.map((item) => item.id),
    }),
    preserved,
    "Service controls re-ran completed development.",
  );
  await waitFor(
    "document.querySelector('.content-web-preview')?.dataset.webState==='ready'",
    "The actual local web page was not ready in the embedded preview.",
  );
  const targets = (await (
    await fetch(`http://127.0.0.1:${debugPort}/json/list`)
  ).json()) as Array<{
    type: string;
    url: string;
    webSocketDebuggerUrl: string;
  }>;
  const web = targets.find(
    (target) =>
      target.type === "page" &&
      target.url.startsWith(
        restarted.artifacts!.find((artifact) => artifact.id === service.id)!
          .previewService!.url,
      ),
  );
  assert.ok(
    web,
    "The isolated native webpage was not attached to the test's debugging endpoint.",
  );
  const socket = new WebSocket(web.webSocketDebuggerUrl);
  await once(socket, "open");
  const guest = new DevTools(socket);
  try {
    assert.equal(
      await guest.evaluate("typeof window.selfme"),
      "undefined",
      "A webpage received the privileged application bridge.",
    );
    await guest.evaluate(
      "document.getElementById('draft').value='试玩笔记';document.getElementById('add').click()",
    );
    assert.equal(
      await guest.evaluate("document.getElementById('count').textContent"),
      "1 条笔记",
    );
    await click('.preview-actions [aria-label="收起预览"]');
    await click('[aria-label="展开预览"]');
    await waitFor(
      "document.querySelector('.content-web-preview')?.dataset.webState==='ready'",
      "Reopening the preview lost the page.",
    );
    assert.equal(
      await guest.evaluate("document.getElementById('draft').value"),
      "试玩笔记",
    );
    assert.equal(
      await guest.evaluate("document.getElementById('count').textContent"),
      "1 条笔记",
    );
    if (review)
      await guest.capture(path.join(review, "activity-owned-web-content.png"));
  } finally {
    guest.close();
  }
  await capture("activity-owned-web-preview");
  await clickText(".activity-delivery .activity-service-details", "停止服务");
  await waitFor(
    "document.querySelector('.content-web-preview')?.dataset.webState==='stopped'",
    "Stopping an open preview did not reveal its recoverable state.",
  );
  await capture("activity-owned-web-stopped");
  await clickText(".content-web-preview", "重新加载");
  await waitFor(
    "document.querySelector('.content-web-preview')?.dataset.webState==='ready'",
    "The stopped page did not explicitly recover through the preview action.",
  );
  await check(
    "document.querySelectorAll('.preview-tab-close').length===1",
    "Service recovery duplicated the existing webpage tab.",
  );
  const recovered = (await current()).runs.find(
    (run) => run.id === completed.id,
  )!;
  assert.equal(recovered.status, "completed");
  assert.equal(
    JSON.stringify({
      turnId: recovered.turnId,
      inputs: recovered.inputs,
      ids: recovered.items.map((item) => item.id),
    }),
    preserved,
    "Preview recovery replayed finished development.",
  );
  checks.push(
    "owned service stop/start and stopped-page recovery do not replay development; isolated interactive webpage retains its state",
  );

  const firstText = "hold 查看已有记录。";
  const secondText = "hold 单独核对导出记录。";
  const first = await command({
    type: "conversation.start",
    toolId: "codex",
    text: firstText,
    commandId: randomUUID(),
  });
  const firstRunId = first.runId!;
  const conversationId = first.conversationId!;
  await untilRun(
    firstRunId,
    (run) => run.items.length > 0,
    "Initial inspection did not start.",
  );
  await click(`[data-conversation-id="${conversationId}"]`);
  await command({
    type: "run.pause",
    runId: firstRunId,
    commandId: randomUUID(),
  });
  await untilRun(
    firstRunId,
    (run) => run.status === "paused",
    "Initial inspection did not pause.",
  );
  await command({
    type: "run.end",
    runId: firstRunId,
    commandId: randomUUID(),
  });
  const second = await command({
    type: "conversation.message",
    conversationId,
    text: secondText,
    commandId: randomUUID(),
  });
  await untilRun(
    second.runId!,
    (run) => run.items.length > 0,
    "Second inspection did not start.",
  );
  await waitFor(
    'document.querySelectorAll(".conversation-activity-message").length===2',
    "The two inspections should show independent activity groups.",
  );
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll(".conversation-scroll .user-message,.conversation-scroll .conversation-activity-message")].map((element) =>
      element.matches(".user-message")
        ? element.textContent.trim()
        : [
            element.dataset.status,
            !!element.querySelector(".activity-summary-spinner"),
            element.querySelector(".activity-summary-label")?.textContent.trim()
          ]
    )`,
    ),
    [
      firstText,
      ["ended", false, "查看 1 项操作"],
      secondText,
      ["running", true, "运行命令"],
    ],
  );
  const runningSummary =
    ".conversation-scroll .conversation-activity-message[data-status=running] > .conversation-activity > summary";
  await click(runningSummary);
  await waitFor(
    `document.querySelector(${JSON.stringify(runningSummary + " .activity-summary-label")})?.textContent.trim()==="执行中 · 1 项操作"`,
    "The expanded running summary must include its operation count.",
  );
  checks.push(
    "ending one inspection keeps its activity beneath its own input while the next inspection runs",
  );
  await command({
    type: "run.pause",
    runId: second.runId!,
    commandId: randomUUID(),
  });
  await untilRun(
    second.runId!,
    (run) => run.status === "paused",
    "Second inspection did not pause.",
  );

  const feedbackTask = await command({
    type: "conversation.start",
    toolId: "codex",
    text: "work-feedback-order-ui 继续核对记事本",
    commandId: randomUUID(),
  });
  const feedbackRunId = feedbackTask.runId!;
  await click(`[data-conversation-id="${feedbackTask.conversationId}"]`);
  const turns: string[] = [];
  for (let step = 1; step <= 3; step++) {
    const work = await untilRun(
      feedbackRunId,
      (run) =>
        !!run.turnId &&
        run.items.some(
          (item) =>
            item.id === "feedback-action-" + step &&
            item.status === "completed",
        ),
      "Feedback inspection did not record its action.",
    );
    turns.push(work.turnId!);
    if (step === 3) break;
    await command({
      type: "run.pause",
      runId: feedbackRunId,
      commandId: randomUUID(),
    });
    await untilRun(
      feedbackRunId,
      (run) => run.status === "paused",
      "Feedback inspection did not pause.",
    );
    await command({
      type: "run.resume",
      runId: feedbackRunId,
      commandId: randomUUID(),
    });
  }
  await waitFor(
    'document.querySelectorAll(".conversation-scroll .conversation-activity-message").length===3 && !!document.querySelector(".conversation-scroll .activity-working")',
    "The resumed work must show three operation groups and a single live marker.",
  );
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll(".conversation-scroll .conversation-activity-message,.conversation-scroll .activity-working")].map(element =>
      element.dataset.activityId?.split("/")[1] ?? element.textContent.trim())`,
    ),
    [...turns, "正在继续工作"],
  );
  const summaries =
    ".conversation-scroll .conversation-activity-message > .conversation-activity > summary";
  const titles = `[...document.querySelectorAll(${JSON.stringify(summaries)})]
    .map(summary=>summary.querySelector(".activity-summary-label").textContent.trim())`;
  assert.deepEqual(await evaluate(titles), [
    "查看 1 项操作",
    "查看 1 项操作",
    "查看 1 项操作",
  ]);
  await click(runningSummary);
  await waitFor(
    `document.querySelector(${JSON.stringify(runningSummary)})?.parentElement.open &&
      (${titles}).at(-1)==="查看 1 项操作"`,
    "Expanding between actions must retain the operation count.",
  );
  await command({
    type: "run.pause",
    runId: feedbackRunId,
    commandId: randomUUID(),
  });
  await waitFor(
    `!document.querySelector(".conversation-scroll .activity-working") &&
      (${titles}).at(-1)==="已暂停 · 1 项操作"`,
    "Paused work retained its live marker.",
  );
  checks.push(
    "the current action shows a spinner and label, the interval and paused groups show counts, and the live marker follows the current turn",
  );
}

let timeout: NodeJS.Timeout | undefined;
try {
  await Promise.race([
    exercise(),
    new Promise<never>((_, reject) => {
      timeout = setTimeout(
        () =>
          reject(
            new Error("Activity UI smoke exceeded its 120-second budget."),
          ),
        120000,
      );
    }),
  ]);
  const report = {
    passed: true,
    checks,
    elapsedMs: Date.now() - startedAt,
    realCLI: false,
  };
  if (review)
    await writeFile(
      path.join(review, "activity-ui-report.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await capture("activity-ui-failure").catch(() => undefined);
  if (review)
    await writeFile(
      path.join(review, "activity-ui-error.log"),
      String(error) + "\n" + stderr,
    );
  throw error;
} finally {
  clearTimeout(timeout);
  await stop();
  await rm(scratch, { recursive: true, force: true });
}
