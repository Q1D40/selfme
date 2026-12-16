import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
  realpath,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import type {
  Artifact,
  RunView,
  WorkItem,
} from "../packages/contracts/src/contracts.ts";
import { activityFileIndex } from "../apps/studio/src/conversation-activity-model.ts";

// Uses actual Codex in owned directories only. Does not launch or automate a UI.
const execute = promisify(execFile);
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-continuation-core-")),
);
const project = path.join(scratch, "teacher-desk");
const database = path.join(scratch, "data", "selfme.sqlite");
const review = process.env.SELFME_REVIEW_DIR
  ? path.resolve(process.env.SELFME_REVIEW_DIR)
  : null;
const startedAt = Date.now();
const focused = process.env.SELFME_SMOKE_FOCUSED === "1";
const totalDeadline = startedAt + (focused ? 6 : 12) * 60_000;
const runtime = new Runtime(new Store(database), {
  threadOptions: { sandbox: "workspace-write", approvalPolicy: "on-request" },
});
let restored: Runtime | undefined;
const checks: string[] = [];
const log = (phase: string, value: Record<string, unknown> = {}) =>
  console.log(
    JSON.stringify({ phase, elapsedMs: Date.now() - startedAt, ...value }),
  );
async function capture(name: string, value: unknown) {
  if (review)
    await writeFile(
      path.join(review, name + ".json"),
      JSON.stringify(value, null, 2),
    );
}
function checked(message: string) {
  checks.push(message);
  log("check", { message });
}
async function settled(id: string, phase: string): Promise<RunView> {
  const deadline = Math.min(Date.now() + 6 * 60_000, totalDeadline);
  let previous = "";
  while (Date.now() < deadline) {
    const run = runtime.snapshot().runs.find((value) => value.id === id)!;
    const key = JSON.stringify([run.status, run.itemCount, run.activity.label]);
    if (key !== previous) {
      log("progress", {
        stage: phase,
        runId: id,
        status: run.status,
        items: run.itemCount,
        activity: run.activity.label,
      });
      previous = key;
    }
    if (run.prompts.length)
      throw new Error(
        "Unexpected approval; not auto-authorized: " +
          run.prompts.map((prompt) => prompt.title).join("; "),
      );
    if (run.status === "completed") return run;
    if (
      ["failed", "paused", "recoverable", "awaiting_input"].includes(run.status)
    )
      throw new Error(`${phase}: ${run.status}: ${run.error || run.summary}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    phase + " exceeded its 6 minute work limit or overall 12 minute limit",
  );
}
async function inventory(
  root: string,
  prefix = "",
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(path.join(root, prefix), {
    withFileTypes: true,
  })) {
    if ([".git", "node_modules"].includes(entry.name)) continue;
    const rel = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) Object.assign(result, await inventory(root, rel));
    else if (entry.isFile())
      result[rel] = createHash("sha256")
        .update(await readFile(path.join(root, rel)))
        .digest("hex");
  }
  return result;
}
const receipts = (items: Artifact[] | undefined) =>
  items?.map(({ previewService: _, ...item }) => item);
const basePrompt = focused
  ? `这是预置的无依赖教学系统核心，当前验证只检查连续工作与文件变化，不需要重新开发或美化。请运行已有 node --test，阅读 README.md 然后追加一行“已核对课程到评阅的基础流程”。不修改其他文件、不新增功能或额外测试，不联网、不安装、不发布、不启动常驻服务、不操作浏览器。随后用 selfme_present 登记当前目录的静态预览与 README.md，并 selfme_handoff finish。请立即完成小任务，不延伸。`
  : `这是隔离验证项目，开发一个无依赖的本地教师工作台，只修改当前目录。不要联网、安装依赖、发布、启动常驻服务或操作浏览器。不必提问，按以下明确需求完成并独立验证。使用原生 HTML/CSS/ES modules，页面 index.html，前端 src/app.mjs，状态逻辑 src/model.mjs，纯内存加 localStorage。实现课程、学员、作业、提交和评阅，中文界面，刷新可恢复。必须导出以下无歧义 API 供独立验收（这些函数都修改传入 state）：createState() 返回包含 courses/students/assignments/submissions 四个数组的对象；addCourse(state,{id,title})；addStudent(state,{id,name})；addAssignment(state,{id,courseId,title})；submitAssignment(state,{id,assignmentId,studentId,answer})；reviewSubmission(state,{id,score,feedback})，其中 id 是提交记录ID。score 用 0到100。测试放到 tests/ 下使用 node --test。README 给出不依赖安装的本地运行说明。完成后 selfme_present 登记当前目录的静态预览和 README.md；确认测试通过后 selfme_handoff finish。不要只给计划。`;
const followupPrompt = `在当前教师工作台上继续实现：新增 src/export.mjs，exportSnapshot(state) 返回可JSON.parse的完整状态字符串；新增 src/summary.mjs，summarize(state) 返回 {courses,students,assignments,submissions,reviewed} 五个数字；新增 src/validation.mjs，validateState(state) 返回错误字符串数组，合法状态返回空数组，缺少课程引用的作业返回至少一条错误。新增 CHANGELOG.md 作为附加变更说明。修改 src/model.mjs 将这三项能力接到现有模型边界（保留上一轮API），修改 src/app.mjs 和 index.html 加入JSON导出、统计和校验反馈，修改 README.md 记录新增功能。补充或运行 node --test。这里必须真实新增和修改这些文件，不只写MD；Markdown是附加说明，不能替代实际变更。其他规则沿用：纯本地无依赖，不联网不安装不发布，不启动常驻服务，不操作浏览器。完成后 selfme_present 登记更新后的静态预览、README.md、CHANGELOG.md；检查通过后 selfme_handoff finish。`;
try {
  await mkdir(project, { recursive: true });
  if (review) await mkdir(review, { recursive: true });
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
    ),
  );
  if (focused) {
    await mkdir(path.join(project, "src"));
    await mkdir(path.join(project, "tests"));
    await writeFile(
      path.join(project, "src/model.mjs"),
      `export function createState(){return {courses:[],students:[],assignments:[],submissions:[]};}
export function addCourse(s,v){s.courses.push({...v});}
export function addStudent(s,v){s.students.push({...v});}
export function addAssignment(s,v){if(!s.courses.some(c=>c.id===v.courseId))throw Error('missing course');s.assignments.push({...v});}
export function submitAssignment(s,v){if(!s.assignments.some(a=>a.id===v.assignmentId)||!s.students.some(a=>a.id===v.studentId))throw Error('missing reference');s.submissions.push({...v});}
export function reviewSubmission(s,v){const x=s.submissions.find(x=>x.id===v.id);if(!x)throw Error('missing submission');if(v.score<0||v.score>100)throw Error('invalid score');Object.assign(x,{score:v.score,feedback:v.feedback});}
`,
    );
    await writeFile(
      path.join(project, "src/app.mjs"),
      `import {createState,addCourse,addStudent,addAssignment,submitAssignment,reviewSubmission} from './model.mjs';
const state=JSON.parse(localStorage.getItem('teacher-desk')||'null')||createState();
const save=()=>localStorage.setItem('teacher-desk',JSON.stringify(state));
document.querySelector('#status').textContent='课程 '+state.courses.length+' · 学员 '+state.students.length+' · 作业 '+state.assignments.length;
document.querySelector('#demo').onclick=()=>{const id=String(Date.now());addCourse(state,{id,title:'课程'});addStudent(state,{id,name:'学员'});addAssignment(state,{id,courseId:id,title:'作业'});submitAssignment(state,{id,assignmentId:id,studentId:id,answer:'答案'});reviewSubmission(state,{id,score:90,feedback:'通过'});save();location.reload();};
`,
    );
    await writeFile(
      path.join(project, "index.html"),
      '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Teacher Desk</title><h1>教师工作台</h1><p id="status"></p><button id="demo">生成教学样例</button><script type="module" src="src/app.mjs"></script></html>\n',
    );
    await writeFile(
      path.join(project, "README.md"),
      "# Teacher Desk\n\n预置的本地教学流程验证项目，使用已有静态预览访问 index.html。无依赖，不需要安装。运行 node --test。\n",
    );
    await writeFile(
      path.join(project, "tests/model.test.mjs"),
      `import {test} from 'node:test';import assert from 'node:assert/strict';import * as m from '../src/model.mjs';
test('course to review',()=>{const s=m.createState();m.addCourse(s,{id:'c',title:'数学'});m.addStudent(s,{id:'s',name:'学员'});m.addAssignment(s,{id:'a',courseId:'c',title:'作业'});m.submitAssignment(s,{id:'w',assignmentId:'a',studentId:'s',answer:'42'});m.reviewSubmission(s,{id:'w',score:95,feedback:'通过'});assert.equal(s.submissions[0].score,95);});
test('reject missing course',()=>assert.throws(()=>m.addAssignment(m.createState(),{id:'a',courseId:'missing',title:'作业'})));
`,
    );
  }
  await runtime.connect();
  const cli = runtime.snapshot().tool;
  assert.equal(cli.status, "ready");
  log("connected", { cli: cli.name, version: cli.version, project, review });
  const added = await runtime.command({ type: "project.add", path: project });
  const firstStart = await runtime.command({
    type: "conversation.start",
    projectId: added.projectId!,
    text: basePrompt,
    commandId: randomUUID(),
  });
  log("started", {
    stage: "initial",
    runId: firstStart.runId,
    conversationId: firstStart.conversationId,
  });
  const first = await settled(firstStart.runId!, "initial");
  const firstItems = runtime.store.items(first.id, true);
  await capture("first-run", { ...first, items: firstItems });
  const firstReceipts = receipts(first.artifacts);
  const independentTest = path.join(scratch, "independent.mjs");
  await writeFile(
    independentTest,
    `import assert from 'node:assert/strict';\nconst m=await import(${JSON.stringify(pathToFileURL(path.join(project, "src/model.mjs")).href)});\nconst s=m.createState();\nm.addCourse(s,{id:'c-independent',title:'语文'});\nm.addStudent(s,{id:'s-independent',name:'小李'});\nm.addAssignment(s,{id:'a-independent',courseId:'c-independent',title:'阅读'});\nm.submitAssignment(s,{id:'w-independent',assignmentId:'a-independent',studentId:'s-independent',answer:'独立提交'});\nm.reviewSubmission(s,{id:'w-independent',score:91,feedback:'独立评阅'});\nassert.equal(s.courses.length,1);assert.equal(s.students.length,1);assert.equal(s.assignments.length,1);assert.equal(s.submissions.length,1);\nassert.equal(s.submissions[0].score,91);assert.equal(s.submissions[0].feedback,'独立评阅');\nconsole.log('independent-course-to-review-pass');\n`,
  );
  await execute(process.execPath, ["--test"], {
    cwd: project,
    timeout: 30_000,
  });
  const firstCheck = await execute(process.execPath, [independentTest], {
    cwd: project,
    timeout: 15_000,
  });
  assert.match(firstCheck.stdout, /independent-course-to-review-pass/);
  checked("首轮课程到评阅实际API经独立执行验证，项目测试通过");
  const baseline = await inventory(project);
  const followup = await runtime.command({
    type: "conversation.message",
    conversationId: first.conversationId!,
    text: followupPrompt,
    commandId: randomUUID(),
  });
  assert.notEqual(followup.runId, first.id);
  log("started", {
    stage: "followup",
    runId: followup.runId,
    conversationId: first.conversationId,
  });
  const second = await settled(followup.runId!, "followup");
  const secondItems = runtime.store.items(second.id, true);
  await capture("second-run", { ...second, items: secondItems });
  assert.equal(second.conversationId, first.conversationId);
  assert.equal(second.threadId, first.threadId);
  assert.deepEqual(
    receipts(
      runtime.snapshot().runs.find((run) => run.id === first.id)?.artifacts,
    ),
    firstReceipts,
  );
  checked("同对话复用原生会话并创建独立Run，前轮成果原始收据保持不变");
  const now = await inventory(project);
  const changed = Object.keys({ ...baseline, ...now }).filter(
    (rel) => baseline[rel] !== now[rel],
  );
  const expected = [
    "src/export.mjs",
    "src/summary.mjs",
    "src/validation.mjs",
    "CHANGELOG.md",
    "src/model.mjs",
    "src/app.mjs",
    "index.html",
    "README.md",
  ];
  for (const rel of expected)
    assert.ok(changed.includes(rel), "缺少实际新增/修改: " + rel);
  const observed = activityFileIndex(secondItems).map(({ file }) =>
    path
      .relative(project, path.resolve(project, file.path))
      .split(path.sep)
      .join("/"),
  );
  for (const rel of expected)
    assert.ok(observed.includes(rel), "完整工作记录漏掉实际变更: " + rel);
  checked("第二轮要求的8个新增/修改均真实落盘，整次工作结构化文件清单完整覆盖");
  await writeFile(
    independentTest,
    `import assert from 'node:assert/strict';\nconst root=${JSON.stringify(pathToFileURL(project + path.sep).href)};\nconst m=await import(root+'src/model.mjs');const e=await import(root+'src/export.mjs');const summary=await import(root+'src/summary.mjs');const v=await import(root+'src/validation.mjs');\nconst s=m.createState();m.addCourse(s,{id:'c-check',title:'数学'});m.addStudent(s,{id:'s-check',name:'小周'});m.addAssignment(s,{id:'a-check',courseId:'c-check',title:'习题'});m.submitAssignment(s,{id:'w-check',assignmentId:'a-check',studentId:'s-check',answer:'42'});m.reviewSubmission(s,{id:'w-check',score:88,feedback:'继续练习'});\nassert.deepEqual(JSON.parse(e.exportSnapshot(s)),s);assert.deepEqual(summary.summarize(s),{courses:1,students:1,assignments:1,submissions:1,reviewed:1});assert.deepEqual(v.validateState(s),[]);assert.ok(v.validateState({...s,assignments:[{id:'bad',courseId:'missing',title:'无效'}]}).length>0);console.log('independent-followup-pass');\n`,
  );
  const tests = await execute(process.execPath, ["--test"], {
    cwd: project,
    timeout: 30_000,
  });
  const secondCheck = await execute(process.execPath, [independentTest], {
    cwd: project,
    timeout: 15_000,
  });
  assert.match(secondCheck.stdout, /independent-followup-pass/);
  checked("导出、统计、非法引用校验及原有核心API独立验收通过");
  const preview = second.artifacts?.find(
    (artifact) => artifact.kind === "preview",
  );
  const changelog = second.artifacts?.find(
    (artifact) =>
      artifact.kind === "file" && artifact.path?.endsWith("CHANGELOG.md"),
  );
  assert.ok(preview);
  assert.ok(changelog);
  const opened = await runtime.command({
    type: "artifact.open",
    runId: second.id,
    artifactId: preview.id,
  });
  assert.equal(opened.resource?.kind, "web");
  if (opened.resource?.kind !== "web") throw Error("preview missing");
  assert.ok((await fetch(opened.resource.url)).ok);
  const markdown = await runtime.command({
    type: "artifact.open",
    runId: second.id,
    artifactId: changelog.id,
  });
  assert.equal(markdown.resource?.kind, "markdown");
  checked("预览真实可访问，Markdown作为独立附加产物可读取");
  const turns = (items: WorkItem[]) => [
    ...new Set(items.map((item) => item.turnId)),
  ];
  const result = {
    scratch,
    dataDirectory: path.dirname(database),
    project,
    elapsedMs: Date.now() - startedAt,
    cli: { name: cli.name, version: cli.version },
    checks,
    first: {
      id: first.id,
      turns: turns(firstItems),
      items: firstItems.length,
      artifacts: receipts(first.artifacts),
    },
    second: {
      id: second.id,
      turns: turns(secondItems),
      items: secondItems.length,
      artifacts: receipts(second.artifacts),
    },
    changed,
    observed,
    projectTests: tests.stdout,
  };
  await runtime.close();
  restored = new Runtime(new Store(database));
  assert.equal(restored.snapshot().runs.length, 2);
  for (const run of restored.snapshot().runs) {
    assert.equal(run.status, "completed");
    for (const artifact of run.artifacts ?? [])
      if (artifact.kind === "preview")
        assert.equal(artifact.previewService?.state, "stopped");
  }
  checked("SQLite重开保留两轮工作，静态服务不自动重启");
  await capture("result", { ...result, checks });
  log("verified", { ...result, projectTests: undefined, checks });
} catch (error) {
  await capture("failure", {
    error: error instanceof Error ? error.stack : String(error),
    snapshot: runtime.snapshot(),
  });
  throw error;
} finally {
  await restored?.close();
  await runtime.close();
  if (!review) await rm(scratch, { recursive: true, force: true });
  log(review ? "retained-for-review" : "cleaned", { scratch, review });
}
