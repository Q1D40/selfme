import assert from "node:assert/strict";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { createServer } from "node:net";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import type {
  CommandResult,
  CoreCommand,
  PendingPrompt,
  Reply,
  RunView,
  Snapshot,
  WorkItem,
} from "../packages/contracts/src/contracts.ts";
import { DevTools } from "./ui-devtools.ts";

/** Real production renderer/preload/core and the installed Codex, in an owned project. */
const execute = promisify(execFile);
const appRoot = fileURLToPath(new URL("../", import.meta.url));
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-education-ui-")),
);
const data = path.join(scratch, "data"),
  project = path.join(scratch, "teacher-desk"),
  entry = path.join(scratch, "owned-main.cjs");
const review = process.env.SELFME_REVIEW_DIR
  ? path.resolve(process.env.SELFME_REVIEW_DIR)
  : null;
const startedAt = Date.now(),
  deadline = startedAt + 12 * 60_000;
const checks: string[] = [],
  approvals: Array<{ kind: string; scope: string }> = [];
let child: ChildProcess | null = null,
  bridge: DevTools | null = null,
  debugPort = 0,
  stderr = "",
  runId = "",
  conversationId = "";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (phase: string, value: Record<string, unknown> = {}) =>
  console.log(
    JSON.stringify({ phase, elapsedMs: Date.now() - startedAt, ...value }),
  );
function checked(message: string) {
  checks.push(message);
  log("check", { message });
}

async function evaluate<T>(expression: string): Promise<T> {
  assert.ok(bridge);
  return bridge.evaluate<T>(expression);
}
async function command(value: CoreCommand): Promise<CommandResult> {
  const reply = await evaluate<Reply<CommandResult>>(
    `window.selfme.send(${JSON.stringify(value)})`,
  );
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}
const current = async (): Promise<Snapshot> =>
  (await command({ type: "snapshot" })).snapshot;
async function waitFor(expression: string, message: string, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await evaluate<boolean>(expression)) return;
    await sleep(70);
  }
  throw new Error(message);
}
async function paint() {
  await evaluate(
    "new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))",
  );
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
  await bridge.pointerMove(point.x, point.y);
  await bridge.pointerClick(point.x, point.y);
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

async function capture(name: string) {
  if (review && bridge) await bridge.capture(path.join(review, name + ".png"));
}

async function seed() {
  await mkdir(path.join(project, "src"), { recursive: true });
  await writeFile(
    path.join(project, "package.json"),
    JSON.stringify(
      {
        name: "teacher-desk",
        private: true,
        type: "module",
        scripts: { test: "node --test" },
      },
      null,
      2,
    ) + "\n",
  );
  await writeFile(
    path.join(project, "index.html"),
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Teacher Desk</title><h1>教师工作台</h1><p>课程、学员和作业功能尚未实现。</p></html>\n',
  );
  await writeFile(
    path.join(project, "README.md"),
    "# Teacher Desk\n\n第一版为单机教师日常教学工具，尚未实现课程、学员、作业及评阅。无外部依赖。\n",
  );
}

async function launch() {
  await stat(path.join(appRoot, "dist/desktop/main.cjs"));
  await stat(path.join(appRoot, "dist/renderer/index.html"));
  if (review) await mkdir(review, { recursive: true });
  await writeFile(
    entry,
    `const {app,BrowserWindow}=require('electron');BrowserWindow.prototype.show=function(){};app.whenReady().then(()=>app.dock?.hide());require(${JSON.stringify(path.join(appRoot, "dist/desktop/main.cjs"))});\n`,
  );
  const portServer = createServer();
  portServer.listen(0, "127.0.0.1");
  await once(portServer, "listening");
  const address = portServer.address();
  assert.ok(address && typeof address !== "string");
  debugPort = address.port;
  await new Promise<void>((resolve) => portServer.close(() => resolve()));
  const electron = path.join(
    appRoot,
    "node_modules/electron/dist",
    process.platform === "darwin"
      ? "Electron.app/Contents/MacOS/Electron"
      : process.platform === "win32"
        ? "electron.exe"
        : "electron",
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SELFME_DATA_DIR: data,
    SELFME_WINDOW_TITLE: "SelfMe · 隔离真实教学任务检查",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SELFME_RENDERER_URL;
  child = spawn(
    electron,
    [
      entry,
      `--remote-debugging-port=${debugPort}`,
      "--remote-debugging-address=127.0.0.1",
    ],
    { cwd: appRoot, env, detached: true, stdio: ["ignore", "ignore", "pipe"] },
  );
  child.stderr?.on(
    "data",
    (chunk) => (stderr = (stderr + String(chunk)).slice(-18000)),
  );
  const startupDeadline = Date.now() + 30000;
  while (Date.now() < startupDeadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error("Owned production application exited: " + stderr);
    try {
      const targets = (await (
        await fetch(`http://127.0.0.1:${debugPort}/json/list`)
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
      /* The owned local endpoint is starting. */
    }
    await sleep(100);
  }
  assert.ok(bridge, "The owned production window did not start. " + stderr);
  await waitFor(
    "!!window.selfme&&!!document.querySelector('.composer textarea')",
    "Production renderer did not mount.",
  );
  await waitFor(
    "window.selfme.send({type:'snapshot'}).then(r=>r.ok&&r.value.snapshot.tool.status==='ready')",
    "Installed Codex did not connect.",
    30000,
  );
  const snapshot = await current();
  assert.ok(
    !snapshot.tool.version?.includes("fixture"),
    "A real task must not use the protocol fixture.",
  );
  log("production-started", {
    fileProtocol: true,
    realCLI: true,
    isolatedData: true,
    version: snapshot.tool.version,
  });
}

async function stop() {
  bridge?.close();
  bridge = null;
  const owned = child;
  child = null;
  if (!owned || owned.exitCode !== null || owned.signalCode !== null) return;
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

function allowedOnce(prompt: PendingPrompt): string | null {
  const once = prompt.choices?.find((choice) => choice.kind === "once");
  if (!once) return null;
  if (prompt.kind === "file" && prompt.detail.trim() === project)
    return once.key;
  if (
    prompt.kind === "command" &&
    prompt.cwd === project &&
    !prompt.scope &&
    /^node --test(?: tests\/[A-Za-z0-9_.\/-]+)?$/.test(
      prompt.command?.trim() ?? "",
    )
  )
    return once.key;
  return null;
}
async function completed(): Promise<RunView> {
  const answered = new Set<string>();
  let previous = "";
  while (Date.now() < deadline) {
    const run = (await current()).runs.find((value) => value.id === runId);
    assert.ok(run, "The task disappeared from production state.");
    const signature = [
      run.status,
      run.itemCount,
      run.activity.label,
      run.items.at(-1)?.id,
      run.items.at(-1)?.status,
    ].join(":");
    if (previous !== signature) {
      previous = signature;
      log("progress", {
        status: run.status,
        activity: run.activity.label,
        items: run.itemCount,
        latest: run.items
          .filter((i) => i.type === "agentMessage")
          .at(-1)
          ?.text.slice(-240),
      });
    }
    for (const prompt of run.prompts) {
      if (answered.has(prompt.id)) continue;
      const choice = allowedOnce(prompt);
      if (!choice)
        throw new Error(
          "Unrecognized request; no permission or product decision was assumed: " +
            JSON.stringify(prompt),
        );
      await command({
        type: "prompt.answer",
        runId,
        promptId: prompt.id,
        decisionKey: choice,
        commandId: randomUUID(),
      });
      answered.add(prompt.id);
      approvals.push({ kind: prompt.kind, scope: "once" });
      log("approved", { kind: prompt.kind, scope: "once" });
    }
    if (run.status === "completed") return run;
    if (["failed", "paused", "recoverable"].includes(run.status))
      throw new Error(`${run.status}: ${run.error ?? run.summary}`);
    if (run.status === "awaiting_input" && !run.prompts.length)
      throw new Error(
        "The fully specified task requested an unexpected product decision: " +
          run.summary,
      );
    await sleep(400);
  }
  throw new Error("The real education task exceeded its twelve-minute budget.");
}

async function verifyModel() {
  const output = await execute(process.execPath, ["--test"], {
    cwd: project,
    timeout: 30000,
    maxBuffer: 2_000_000,
  });
  const verification = `import assert from 'node:assert/strict';import{createInitialState,addCourse,addStudent,addAssignment,submitAssignment,reviewSubmission}from'./src/domain.js';let s=createInitialState();assert.ok(Array.isArray(s.courses)&&Array.isArray(s.students)&&Array.isArray(s.assignments)&&Array.isArray(s.submissions));s=addCourse(s,{title:'语文入门'});const c=s.courses.at(-1);assert.ok(c.id);s=addStudent(s,{name:'小明',courseId:c.id});const student=s.students.at(-1);s=addAssignment(s,{title:'阅读练习',courseId:c.id});const a=s.assignments.at(-1);s=submitAssignment(s,{assignmentId:a.id,studentId:student.id,text:'独立检查提交'});const submission=s.submissions.at(-1);s=reviewSubmission(s,{submissionId:submission.id,score:88,feedback:'继续保持'});assert.equal(s.submissions.at(-1).score,88);assert.equal(s.submissions.at(-1).feedback,'继续保持');assert.throws(()=>reviewSubmission(s,{submissionId:submission.id,score:101,feedback:'bad'}));console.log(JSON.stringify({course:c.title,student:student.name,assignment:a.title,score:s.submissions.at(-1).score,invalidScoreRejected:true}));`;
  const behavior = await execute(
    process.execPath,
    ["--input-type=module", "-e", verification],
    { cwd: project, timeout: 10000, maxBuffer: 200000 },
  );
  checked(
    "independent Node tests and course→student→assignment→submission→review behavior",
  );
  return {
    tests: output.stdout.slice(-1800),
    behavior: JSON.parse(behavior.stdout.trim()),
  };
}

async function fullItems(): Promise<WorkItem[]> {
  return (await command({ type: "run.items", runId })).items ?? [];
}
async function verifyEvidence(run: RunView) {
  const items = await fullItems();
  assert.ok(run.threadId);
  assert.ok(
    items.some(
      (item) => item.type === "commandExecution" && item.exitCode === 0,
    ),
  );
  const observed = items
    .filter((item) => item.type === "fileChange")
    .map((item) => ({
      item,
      raw: JSON.parse(item.details || "{}") as Record<string, unknown>,
    }));
  const shellCreated = observed
    .flatMap(({ raw }) =>
      raw.source === "selfme.fileObservation" && Array.isArray(raw.changes)
        ? (raw.changes as Array<{
            path: string;
            operation?: string;
            content?: string;
          }>)
        : [],
    )
    .find(
      (change) =>
        path.resolve(project, change.path) ===
        path.join(project, "src/domain.js"),
    );
  assert.ok(
    shellCreated,
    "Shell-created domain module has no separate observed file record.",
  );
  assert.equal(shellCreated.operation, "create");
  assert.match(shellCreated.content ?? "", /addCourse/);
  const writer = items.find(
    (item) =>
      item.type === "commandExecution" && /domain\.js/.test(item.command ?? ""),
  );
  assert.ok(writer, "The requested actual shell file creation is missing.");
  const writerRaw = JSON.parse(writer.details || "{}");
  assert.notEqual(
    writerRaw.type,
    "fileChange",
    "A shell command was rewritten into native fileChange evidence.",
  );
  checked(
    "real native commands stay commands and shell-created source has independent observed content",
  );
  return items;
}

async function inspectDelivery(run: RunView) {
  await waitFor(
    "!!document.querySelector('.activity-delivery-files')",
    "The real completed reply has no inline change list.",
  );
  const tabs = await evaluate<number>(
    "document.querySelectorAll('.preview-tab-close').length",
  );
  await click(".activity-delivery-files > summary");
  assert.equal(
    await evaluate<number>(
      "document.querySelectorAll('.preview-tab-close').length",
    ),
    tabs,
  );
  await waitFor(
    "!!document.querySelector('.activity-delivery-files .activity-file')",
    "No files appeared in the inline change list.",
  );
  await capture("education-inline-delivery");
  const created = await evaluate<string | null>(
    "[...document.querySelectorAll('.activity-delivery-files button.activity-file')].find(e=>e.getAttribute('aria-label')?.includes('文件内容'))?.getAttribute('aria-label')??null",
  );
  assert.ok(
    created,
    "The independent created-file source is not readable in the final inline list.",
  );
  await click(
    `.activity-delivery-files [aria-label=${JSON.stringify(created)}]`,
  );
  await waitFor(
    "!!document.querySelector('.code-preview[data-code-preview=file]')",
    "The real source file did not open as full code.",
  );
  assert.ok(
    await evaluate<boolean>(
      "!!document.querySelector('.code-preview .hljs-keyword')",
    ),
  );
  const modified = await evaluate<string | null>(
    "[...document.querySelectorAll('.activity-delivery-files button.activity-file')].find(e=>e.getAttribute('aria-label')?.includes('只读差异'))?.getAttribute('aria-label')??null",
  );
  assert.ok(modified, "No modified file is available for diff reading.");
  await click(
    `.activity-delivery-files [aria-label=${JSON.stringify(modified)}]`,
  );
  await waitFor(
    "!!document.querySelector('.code-preview[data-code-preview=diff]')",
    "The real changed file did not open its diff.",
  );
  while (
    await evaluate<boolean>("!!document.querySelector('.preview-tab-close')")
  )
    await click(".preview-tab-close");
  checked(
    "production final reply exposes inline changes and real source/diff without a list-preview tab",
  );
  await clickText(".activity-delivery", "打开应用");
  await waitFor(
    "document.querySelector('.content-web-preview')?.dataset.webState==='ready'",
    "The generated teaching application did not become ready inside SelfMe.",
  );
  const preview = run.artifacts?.find(
    (artifact) => artifact.kind === "preview",
  );
  assert.ok(preview);
  return preview;
}

async function guestFor(url: string): Promise<DevTools> {
  const targets = (await (
    await fetch(`http://127.0.0.1:${debugPort}/json/list`)
  ).json()) as Array<{
    type: string;
    url: string;
    webSocketDebuggerUrl: string;
  }>;
  const target = targets.find(
    (value) => value.type === "page" && value.url.startsWith(url),
  );
  assert.ok(
    target,
    "The native embedded webpage is not attached to the owned endpoint.",
  );
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open");
  return new DevTools(socket);
}
async function verifyGuest(url: string) {
  const guest = await guestFor(url);
  try {
    assert.equal(await guest.evaluate("typeof window.selfme"), "undefined");
    await guest.evaluate(
      `(()=>{const fill=(id,value)=>{const e=document.getElementById(id);if(!e)throw Error('Missing UI field '+id);e.value=value;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));};const press=id=>{const e=document.getElementById(id);if(!e)throw Error('Missing UI action '+id);e.click();};fill('course-title','验收课程');press('course-add');fill('student-name','验收学员');press('student-add');fill('assignment-title','验收作业');press('assignment-add');const choose=id=>{const e=document.getElementById(id);if(!e)throw Error('Missing UI choice '+id);const option=[...e.options].find(o=>o.value);if(!option)throw Error('Empty UI choice '+id);fill(id,option.value);};choose('submission-student');choose('submission-assignment');fill('submission-text','我的课堂作业');press('submission-add');choose('review-submission');fill('review-score','88');fill('review-feedback','评阅已完成');press('review-save');})()`,
    );
    const state = await guest.evaluate<{
      courses: Array<{ title: string }>;
      students: Array<{ name: string }>;
      assignments: Array<{ title: string }>;
      submissions: Array<{ score?: number; feedback?: string }>;
    }>("JSON.parse(localStorage.getItem('teacher-desk-v1'))");
    assert.ok(state.courses.some((c) => c.title === "验收课程"));
    assert.ok(state.students.some((s) => s.name === "验收学员"));
    assert.ok(state.assignments.some((a) => a.title === "验收作业"));
    assert.ok(
      state.submissions.some(
        (s) => s.score === 88 && s.feedback === "评阅已完成",
      ),
    );
    assert.ok(
      await guest.evaluate<boolean>(
        "document.body.innerText.includes('评阅已完成')",
      ),
    );
    await guest.request("Page.reload");
    const end = Date.now() + 10000;
    while (Date.now() < end) {
      try {
        if (
          await guest.evaluate<boolean>(
            "document.body?.innerText.includes('评阅已完成')",
          )
        )
          break;
      } catch {
        /* The old document's execution context is replaced on reload. */
      }
      await sleep(80);
    }
    assert.ok(
      await guest.evaluate<boolean>(
        "document.body.innerText.includes('评阅已完成')",
      ),
    );
    if (review)
      await guest.capture(
        path.join(review, "education-generated-application.png"),
      );
    checked(
      "isolated embedded webpage supports real course/student/assignment/submission/review actions and refresh persistence",
    );
  } finally {
    guest.close();
  }
}

async function exercise() {
  await seed();
  await launch();
  const added = await command({
    type: "project.create",
    name: "Teacher Desk",
    directories: [project],
    commandId: randomUUID(),
  });
  assert.ok(added.projectId);
  await click('[aria-label="在Teacher Desk中新建对话"]');
  const request = `实现当前 Teacher Desk 单机教师日常教学系统，直接完成已明确的第一版，不需要产品选择。课程、学员、作业、提交、评阅要串通；教师通过网页添加课程、在当前课程添加学员和作业、记录学员提交、为提交打0到100分并填写反馈。使用原生HTML/CSS/JS、无依赖、不联网、不安装包、不启动开发服务、不部署。修改已有index.html和README，新增styles.css、src/app.js、src/domain.js和tests/domain.test.js。至少使用一次shell heredoc或node:fs.writeFile方式实际创建src/domain.js，再读回检查；其他文件用合适工具。domain.js导出createInitialState()返回{courses:[],students:[],assignments:[],submissions:[]}，以及addCourse(state,{title})、addStudent(state,{name,courseId})、addAssignment(state,{title,courseId})、submitAssignment(state,{assignmentId,studentId,text})、reviewSubmission(state,{submissionId,score,feedback})；各操作返回完整状态、生成非空id、维护关联，分数越界抛错。界面使用localStorage键teacher-desk-v1持久化状态；默认空数据，初次使用引导清晰。为实际验收保留以下控件id：course-title/course-add、student-name/student-add、assignment-title/assignment-add；提交表单下拉submission-student/submission-assignment，输入submission-text与按钮submission-add；评阅下拉review-submission、输入review-score/review-feedback与按钮review-save。当前课程切换可以自主设计，添加课程后自动选中它。动态文本不要innerHTML拼接。测试覆盖领域链路与无效分数，运行node --test。最后用selfme_present将index.html登记为preview、README.md登记为file，给予可直接打开的交付。浏览器交互由独立验收负责，不自行打开浏览器、不调用Computer Use/Playwright，不在项目外创建工具缓存。只在当前隔离目录实现和验证，不修改外部项目、不创建远端资源、不使用任何远程托管或发布服务、不登录外部站点。`;
  await evaluate(
    `(()=>{const e=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(request)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await click(".send-button");
  await waitFor(
    "window.selfme.send({type:'snapshot'}).then(r=>r.ok&&r.value.snapshot.runs.length>0)",
    "The real UI did not create an execution.",
  );
  const initial = (await current()).runs.find(
    (value) => value.projectId === added.projectId,
  );
  assert.ok(initial);
  runId = initial.id;
  conversationId = initial.conversationId ?? initial.id;
  log("started", { runId, project });
  const run = await completed();
  assert.equal(run.status, "completed");
  const files = await verifyEvidence(run),
    independent = await verifyModel();
  const preview = await inspectDelivery(run);
  const live = (await current()).runs
    .find((value) => value.id === runId)!
    .artifacts!.find((value) => value.id === preview.id)!.previewService;
  assert.ok(live);
  assert.equal(live.state, "running");
  await verifyGuest(live.url);
  const stable = JSON.stringify({
    turn: run.turnId,
    inputs: run.inputs,
    items: files.map((item) => item.id),
  });
  await click(".activity-delivery .activity-service-details > summary");
  await clickText(".activity-delivery .activity-service-details", "停止服务");
  await waitFor(
    "document.querySelector('.content-web-preview')?.dataset.webState==='stopped'",
    "Stopping the real service did not update the open page.",
  );
  await clickText(".activity-delivery", "启动并打开");
  await waitFor(
    "document.querySelector('.content-web-preview')?.dataset.webState==='ready'",
    "The real stopped service did not start and open.",
  );
  const after = (await current()).runs.find((value) => value.id === runId)!;
  assert.equal(
    JSON.stringify({
      turn: after.turnId,
      inputs: after.inputs,
      items: (await fullItems()).map((item) => item.id),
    }),
    stable,
  );
  checked(
    "real delivery service stop/start-and-open leaves completed execution and input history unchanged",
  );
  await capture("education-final-delivery");
  await stop();
  await launch();
  const restored = (await current()).runs.find((value) => value.id === runId);
  assert.ok(restored);
  assert.equal(restored.status, "completed");
  assert.equal(
    restored.artifacts?.find((value) => value.id === preview.id)?.previewService
      ?.state,
    "stopped",
  );
  await click(`[data-conversation-id=${JSON.stringify(conversationId)}]`);
  await clickText(".activity-delivery", "启动并打开");
  await waitFor(
    "document.querySelector('.content-web-preview')?.dataset.webState==='ready'",
    "A reopened application did not explicitly recover its retained preview.",
  );
  const reopened = (await current()).runs.find((value) => value.id === runId)!;
  assert.equal(
    JSON.stringify({
      turn: reopened.turnId,
      inputs: reopened.inputs,
      items: (await fullItems()).map((item) => item.id),
    }),
    stable,
  );
  checked(
    "production reopen keeps completed task and delivery, does not auto-start service, and explicit recovery does not rerun CLI",
  );
  const report = {
    passed: true,
    realCLI: true,
    productionUI: true,
    checks,
    approvals,
    runId,
    threadId: run.threadId,
    nativeItemCount: files.length,
    independent,
    elapsedMs: Date.now() - startedAt,
  };
  if (review)
    await writeFile(
      path.join(review, "education-ui-report.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
  log("verified", report);
}

let timeout: NodeJS.Timeout | undefined;
try {
  await Promise.race([
    exercise(),
    new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(
        () =>
          reject(
            new Error(
              "Full education UI verification exceeded fourteen minutes including independent checks.",
            ),
          ),
        14 * 60_000,
      );
    }),
  ]);
} catch (error) {
  await capture("education-ui-failure").catch(() => undefined);
  if (review)
    await writeFile(
      path.join(review, "education-ui-error.log"),
      String(error) + "\n" + stderr,
    );
  throw error;
} finally {
  clearTimeout(timeout);
  await stop();
  await rm(scratch, { recursive: true, force: true });
  log("cleanup", {
    ownedApplicationClosed: true,
    temporaryProjectRemoved: true,
  });
}
