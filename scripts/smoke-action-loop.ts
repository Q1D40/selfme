import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  realpath,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

// Real local Codex, owned disposable project, local-only delivery. No browser,
// deployment, package installation, account changes, or credential inspection.
const execute = promisify(execFile);
const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-action-smoke-")),
);
const project = path.join(root, "field-notes");
const runtime = new Runtime(
  new Store(path.join(root, "data", "state.sqlite")),
  {
    threadOptions: { sandbox: "workspace-write", approvalPolicy: "on-request" },
  },
);
const started = Date.now();
const log = (phase: string, details = {}) =>
  console.log(
    JSON.stringify({ phase, elapsedMs: Date.now() - started, ...details }),
  );
try {
  await mkdir(project);
  await writeFile(
    path.join(project, "search.mjs"),
    `export function search(notes, query) {
  return notes.filter(note => note.text.toLowerCase().includes(query.toLowerCase()));
}
`,
  );
  await writeFile(
    path.join(project, "search.test.mjs"),
    `import {test} from 'node:test'; import assert from 'node:assert/strict'; import {search} from './search.mjs';
test('local search preserves order, case, empty and missing query',()=>{const n=[{text:'Note A'},{text:'中文笔记'},{text:'NOTE B'}];assert.deepEqual(search(n,'note'),[n[0],n[2]]);assert.deepEqual(search(n,''),n);assert.deepEqual(search(n,'missing'),[]);});
test('same collection avoids repeated normalization',()=>{let reads=0;const notes=Array.from({length:3000},(_,i)=>({text:{toLowerCase(){reads++;return 'note '+i;}}}));search(notes,'1');search(notes,'2');assert.equal(reads,notes.length);});
test('a new collection and edited text produce current results',()=>{const n=[{text:'Alpha'}];search(n,'alpha');n[0].text='Beta';assert.deepEqual(search(n,'beta'),n);const next=[{text:'Gamma'}];assert.deepEqual(search(next,'gamma'),next);});
`,
  );
  await writeFile(
    path.join(project, "README.md"),
    "# Field Notes\n\n笔记与搜索在本地完成，不上传正文、不引入网络服务。无依赖。验证：node --test search.test.mjs。\n",
  );
  await runtime.connect();
  const p = await runtime.command({ type: "project.add", path: project });
  const prompt = `这是 SelfMe 外层循环的隔离验证项目。先只读调查 README.md、search.mjs、search.test.mjs，然后用 selfme_action_propose 提出 key=local-search-index 的完整实施任务，写清目标与核对方法，关联本次用户输入及真实调查证据，basis 取当前输入与 projectContext。提出后结束当前回合，不能在提出委派的回合提前修改文件。后续若输入有 outerAssignment，按其阶段完成实际实施或独立检查，并用 selfme_action_result 报告真实结果。
用户授权的唯一修改范围是当前目录的 search.mjs：保持本地搜索的大小写、结果顺序和空查询语义；同一集合反复搜索避免重复 normalize，笔记 text 发生变化或替换集合时仍返回当前结果。不能修改已有测试，也不要新增功能。execute 阶段实施，verify 阶段实际运行 node --test search.test.mjs 并核对实现；必须报告真实工具证据，不仅总结。核对通过后 selfme_handoff finish。无需提问或浏览器，不联网、不安装依赖、不启动服务、不发布、不操作其他目录，不调用 Sites 托管。不要扩大任务。`;
  const accepted = await runtime.command({
    type: "run.start",
    projectId: p.projectId!,
    text: prompt,
    commandId: randomUUID(),
  });
  const id = accepted.runId!;
  const testBefore = await readFile(
    path.join(project, "search.test.mjs"),
    "utf8",
  );
  let previous = "";
  while (Date.now() - started < 8 * 60_000) {
    const run = runtime.store.run(id),
      actions = runtime.actionLoop.list(id);
    const progress = JSON.stringify({
      status: run.status,
      actions: actions.map((a) => ({
        id: a.id,
        status: a.status,
        phases: a.dispatches.map((d) => d.phase),
      })),
      items: runtime.store.items(id).length,
    });
    if (progress !== previous) {
      log("progress", JSON.parse(progress));
      previous = progress;
    }
    if (run.prompts.length || run.question)
      throw Error(
        "Unexpected human approval or choice in the isolated local task; no automatic approval was issued.",
      );
    if (
      ["failed", "paused", "recoverable", "awaiting_input"].includes(run.status)
    )
      throw Error(run.error || run.summary || run.status);
    if (run.status === "completed") {
      assert.equal(actions.length, 1);
      assert.equal(actions[0].status, "verified");
      assert.deepEqual(
        actions[0].dispatches.map((d) => d.phase),
        ["execute", "verify"],
      );
      assert.ok(
        actions[0].dispatches.every(
          (d) => d.report?.sources.length && d.status === "completed",
        ),
      );
      assert.equal(
        await readFile(path.join(project, "search.test.mjs"), "utf8"),
        testBefore,
      );
      const tested = await execute(
        process.execPath,
        ["--test", "search.test.mjs"],
        { cwd: project, timeout: 30000 },
      );
      assert.match(tested.stdout, /pass 3/);
      log("passed", {
        actions: actions.length,
        phases: ["execute", "verify"],
        independentTests: 3,
        userApprovals: 0,
        changedFile: "search.mjs",
      });
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (runtime.store.run(id).status !== "completed")
    throw Error("Real CLI smoke exceeded its eight minute limit.");
} finally {
  await runtime.close();
  await rm(root, { recursive: true, force: true });
}
