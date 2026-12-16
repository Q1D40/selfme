import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import type {
  PendingPrompt,
  RunView,
} from "../packages/contracts/src/contracts.ts";

/** Real Codex/core verification; browser interaction belongs to smoke:activity. */
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-delivery-")),
);
const project = path.join(scratch, "field-notes"),
  database = path.join(scratch, "state", "selfme.sqlite");
const startedAt = Date.now(),
  deadline = startedAt + 8 * 60_000;
let runtime: Runtime | null = null;
let measuredRunId = "";
const checks: string[] = [];
const log = (phase: string, details: Record<string, unknown> = {}) =>
  console.log(
    JSON.stringify({ phase, elapsedMs: Date.now() - startedAt, ...details }),
  );
function checked(message: string) {
  checks.push(message);
  log("check", { message });
}
async function seed() {
  await mkdir(path.join(project, "src"), { recursive: true });
  await mkdir(path.join(project, "tests"));
  const files: Record<string, string> = {
    "package.json":
      JSON.stringify(
        {
          name: "field-notes",
          private: true,
          type: "module",
          scripts: { test: "node --test" },
        },
        null,
        2,
      ) + "\n",
    "index.html":
      '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Field Notes</title><link rel="stylesheet" href="styles.css"></head><body><main><header><p>LOCAL NOTEBOOK</p><h1>Field Notes</h1><span>留下想法，找回线索。</span></header><label for="search">搜索笔记</label><input id="search" type="search" placeholder="搜索标题或正文"><p id="empty" hidden>没有找到相关笔记</p><section id="notes" aria-live="polite"></section><form id="new-note"><label for="title">标题</label><input id="title" required><label for="body">正文</label><textarea id="body" required></textarea><button type="submit">添加笔记</button></form><button id="export" disabled>导出备份</button><p id="status" role="status"></p></main><script type="module" src="src/app.js"></script></body></html>\n',
    "styles.css":
      "*{box-sizing:border-box}body{margin:0;background:#f5f6f3;color:#23312a;font:15px/1.7 system-ui}main{max-width:760px;margin:0 auto;padding:48px 24px}header{margin-bottom:32px}header p{font-size:11px;letter-spacing:.14em;color:#66786d}h1{font-size:36px;letter-spacing:-.04em;margin:0}label{display:block;margin-top:14px;color:#53665a;font-size:12px}input,textarea,button{font:inherit;border:1px solid #d9e1d9;border-radius:10px;padding:10px 12px}input,textarea{width:100%;background:#fff;color:inherit}textarea{min-height:100px;resize:vertical}button{margin-top:14px;background:#304c3c;color:white;cursor:pointer}button:disabled{opacity:.45}#notes{display:grid;gap:12px;margin:24px 0}article{padding:18px;background:#fff;border:1px solid #e0e6df;border-radius:14px}article h2{margin:0;font-size:18px}article p{white-space:pre-wrap;margin:8px 0 0}#status,#empty{color:#64776b;font-size:13px}@media(max-width:520px){main{padding:28px 18px}h1{font-size:30px}}\n",
    "src/search.js":
      "export function matches(note, query) {\n  return note.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());\n}\n",
    "src/storage.js":
      'export const STORAGE_KEY = "field-notes-v1";\nexport function loadNotes(storage) {\n  try { const value = JSON.parse(storage.getItem(STORAGE_KEY) || "null"); if (Array.isArray(value)) return value; } catch {}\n  return [{ id: "seed-1", title: "下一次迭代", body: "把一闪而过的灵感留下来。" }, { id: "seed-2", title: "阅读清单", body: "整理关于设计与长期项目的参考资料。" }];\n}\nexport function saveNotes(storage, notes) { storage.setItem(STORAGE_KEY, JSON.stringify(notes)); }\n',
    "src/app.js":
      'import { matches } from "./search.js";\nimport { loadNotes, saveNotes } from "./storage.js";\nconst notes = loadNotes(localStorage);\nconst search = document.querySelector("#search"), list = document.querySelector("#notes"), empty = document.querySelector("#empty");\nfunction render() {\n const shown = notes.filter(note => matches(note, search.value)); list.replaceChildren(); empty.hidden = shown.length > 0;\n for (const note of shown) { const article = document.createElement("article"), heading = document.createElement("h2"), body = document.createElement("p"); heading.textContent = note.title; body.textContent = note.body; article.append(heading, body); list.append(article); }\n}\nsearch.addEventListener("input", render);\ndocument.querySelector("#new-note").addEventListener("submit", event => { event.preventDefault(); const title = document.querySelector("#title"), body = document.querySelector("#body"); notes.unshift({ id: crypto.randomUUID(), title: title.value.trim(), body: body.value.trim() }); saveNotes(localStorage, notes); event.target.reset(); render(); document.querySelector("#status").textContent = "已保存到本机。"; });\nrender();\n',
    "tests/search.test.js":
      'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { matches } from "../src/search.js";\ntest("title search", () => { assert.equal(matches({ title: "Reading", body: "a note" }, "read"), true); });\n',
    "README.md":
      "# Field Notes\n\n离线笔记样例，无依赖。运行 `node --test` 检查。搜索目前只覆盖标题；备份导出尚未完成。\n",
  };
  for (const [name, content] of Object.entries(files))
    await writeFile(path.join(project, name), content);
}

function approvalWithinScope(prompt: PendingPrompt): string | null {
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
async function settled(id: string): Promise<RunView> {
  assert.ok(runtime);
  let previous = "";
  const answered = new Set<string>();
  while (Date.now() < deadline) {
    const run: RunView | undefined = runtime
      .snapshot()
      .runs.find((candidate) => candidate.id === id);
    assert.ok(run, "The real task disappeared from persistent state.");
    const signature = [
      run.status,
      run.activity.label,
      run.itemCount,
      run.items.at(-1)?.id,
      run.items.at(-1)?.status,
    ].join(":");
    if (signature !== previous) {
      previous = signature;
      log("progress", {
        status: run.status,
        activity: run.activity.label,
        items: run.itemCount,
        latest: run.items
          .filter((item) => item.type === "agentMessage")
          .at(-1)
          ?.text.slice(-180),
      });
    }
    for (const prompt of run.prompts) {
      if (answered.has(prompt.id)) continue;
      const key = approvalWithinScope(prompt);
      if (!key)
        throw new Error(
          "Unrecognized approval or question; no permission was widened: " +
            JSON.stringify({
              kind: prompt.kind,
              summary: prompt.summary,
              command: prompt.command,
              cwd: prompt.cwd,
              scope: prompt.scope,
            }),
        );
      await runtime.command({
        type: "prompt.answer",
        runId: id,
        promptId: prompt.id,
        commandId: randomUUID(),
        decisionKey: key,
      });
      answered.add(prompt.id);
      log("permission", { scope: "once", kind: prompt.kind });
    }
    if (run.status === "completed") return run;
    if (["failed", "paused", "recoverable"].includes(run.status))
      throw new Error(`${run.status}: ${run.error ?? run.summary}`);
    if (run.status === "awaiting_input" && !run.prompts.length)
      throw new Error(
        "The fully specified delivery task unexpectedly requires a product decision: " +
          run.summary,
      );
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    "Real execution exceeded its eight-minute budget; two minutes are reserved for independent checks and cleanup.",
  );
}

try {
  await seed();
  runtime = new Runtime(new Store(database));
  await runtime.connect();
  const added = await runtime.command({ type: "project.add", path: project });
  const started = await runtime.command({
    type: "run.start",
    projectId: added.projectId,
    commandId: randomUUID(),
    text: "完善当前 Field Notes 离线笔记项目。请先看已有实现，再完成：1）src/search.js 的 matches(note, query) 同时搜索标题和正文，忽略大小写及查询首尾空白，空查询恢复全部笔记。2）新建 src/export.js，导出 exportNotes(notes)，返回 JSON 文本，顶层为 {version:1, notes}，保持输入不变；至少用一次 shell heredoc 或 node:fs.writeFile 的方式实际新建这个模块，并读回核对内容。3）把导出接到现有网页按钮，下载可解析的JSON备份；保留并检查新增笔记、空结果提示、本机localStorage保存与刷新恢复、响应式布局，不使用HTML拼接处理笔记内容。4）补充并运行 node:test，更新README说明运行与使用方法。5）最后用 selfme_present 把 index.html 登记为 preview、README.md 登记为 file，给出可打开的交付入口。所有要求已明确，直接实施与检查。本次验收只运行实现、Node测试和代码核对；浏览器交互由独立界面验收负责，不打开浏览器、不使用Playwright或Computer Use，不写项目外工具缓存。仅在当前项目本机交付，不联网、不安装依赖、不部署、不创建远端资源。不要另开常驻开发服务器；静态页面由 SelfMe 的本机预览服务承载。",
  });
  assert.ok(started.runId);
  measuredRunId = started.runId;
  log("started", { runId: started.runId, project });
  const run = await settled(started.runId);
  assert.ok(run.threadId, "The task has no real native thread.");
  const allItems = runtime.store.items(run.id, true);
  assert.ok(
    allItems.some(
      (item) => item.type === "commandExecution" && item.exitCode === 0,
    ),
    "No actual successful native command was saved.",
  );
  checked("native thread and successful command records");
  const output = execFileSync(process.execPath, ["--test"], {
    cwd: project,
    encoding: "utf8",
    timeout: 30_000,
  });
  checked("independent node:test execution");
  const behavior = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from 'node:assert/strict';
    import { matches } from './src/search.js';
    import { exportNotes } from './src/export.js';
    const notes = [{id:'a',title:'Reading',body:'A fleeting IDEA'}, {id:'b',title:'Walking',body:'Quiet streets'}];
    assert.equal(matches(notes[0], ' idea '), true);
    assert.equal(matches(notes[0], 'READ'), true);
    assert.equal(matches(notes[1], 'idea'), false);
    assert.equal(matches(notes[0], ''), true);
    const before = JSON.stringify(notes), raw = exportNotes(notes);
    assert.equal(typeof raw, 'string');
    assert.deepEqual(JSON.parse(raw), {version:1,notes});
    assert.equal(JSON.stringify(notes), before);
    console.log(JSON.stringify({search:'title/body/empty/case',backup:'valid JSON',inputUnchanged:true}));
  `,
    ],
    { cwd: project, encoding: "utf8", timeout: 10_000 },
  );
  checked("independent search/export behavior and unchanged input");
  const observations = allItems
    .filter(
      (item) =>
        item.type === "fileChange" &&
        JSON.parse(item.details || "{}").source === "selfme.fileObservation",
    )
    .map((item) => ({
      item,
      raw: JSON.parse(item.details) as {
        source: string;
        changes: {
          path: string;
          operation?: string;
          content?: string;
          diff?: string;
        }[];
        observation: { source: string };
      },
    }));
  const observedExport = observations
    .flatMap((value) =>
      value.raw.changes.map((change) => ({
        change,
        observation: value.raw.observation,
      })),
    )
    .find(
      (value) =>
        path.resolve(value.change.path) ===
        path.join(project, "src", "export.js"),
    );
  assert.ok(
    observedExport,
    "The shell-created module has no separate filesystem observation; do not infer it from command text.",
  );
  assert.equal(observedExport.observation.source, "filesystem-comparison");
  assert.equal(observedExport.change.operation, "create");
  assert.equal(typeof observedExport.change.content, "string");
  assert.match(observedExport.change.content!, /exportNotes/);
  const currentExport = await readFile(
    path.join(project, "src", "export.js"),
    "utf8",
  );
  // A later turn may legitimately refine the module; its retained creation snapshot
  // must not be overwritten with that later disk content.
  const snapshotMatchesFinal = observedExport.change.content === currentExport;
  checked(
    "shell-created file has independently observed source and a retained full snapshot",
  );
  const preview = run.artifacts?.find(
      (artifact) => artifact.kind === "preview",
    ),
    readme = run.artifacts?.find(
      (artifact) =>
        artifact.kind === "file" &&
        path.basename(artifact.path ?? "") === "README.md",
    );
  assert.ok(preview, "Missing registered HTML delivery.");
  assert.ok(readme, "Missing registered README delivery.");
  const opened = await runtime.command({
    type: "artifact.open",
    runId: run.id,
    artifactId: preview.id,
  });
  assert.equal(opened.resource?.kind, "web");
  if (opened.resource?.kind !== "web")
    throw new Error("HTML resource is not a web preview.");
  assert.equal(opened.resource.service?.state, "running");
  assert.ok(
    (await fetch(opened.resource.url, { signal: AbortSignal.timeout(5000) }))
      .ok,
  );
  const document = await runtime.command({
    type: "artifact.open",
    runId: run.id,
    artifactId: readme.id,
  });
  assert.ok(
    document.resource?.kind === "markdown" ||
      document.resource?.kind === "text",
  );
  checked("registered README and live local HTML delivery");
  const runCount = runtime.snapshot().runs.length,
    inputs = runtime.store.inputs(run.id).length;
  await runtime.command({
    type: "artifact.service",
    runId: run.id,
    artifactId: preview.id,
    action: "stop",
  });
  const stopped = await runtime.command({
    type: "artifact.open",
    runId: run.id,
    artifactId: preview.id,
  });
  assert.equal(
    stopped.resource?.kind === "web" && stopped.resource.service?.state,
    "stopped",
  );
  assert.equal(runtime.snapshot().runs.length, runCount);
  assert.equal(runtime.store.inputs(run.id).length, inputs);
  const resumed = await runtime.command({
    type: "artifact.service",
    runId: run.id,
    artifactId: preview.id,
    action: "start",
  });
  assert.ok(
    resumed.resource?.kind === "web" &&
      (await fetch(resumed.resource.url, { signal: AbortSignal.timeout(5000) }))
        .ok,
  );
  checked(
    "explicit service stop/start preserves the completed development and its input count",
  );
  await runtime.close();
  runtime = new Runtime(new Store(database));
  const restored = runtime.snapshot().runs.find((value) => value.id === run.id);
  assert.equal(restored?.status, "completed");
  assert.equal(runtime.snapshot().runs.length, runCount);
  const cold = await runtime.command({
    type: "artifact.open",
    runId: run.id,
    artifactId: preview.id,
  });
  assert.equal(
    cold.resource?.kind === "web" && cold.resource.service?.state,
    "stopped",
  );
  const restarted = await runtime.command({
    type: "artifact.service",
    runId: run.id,
    artifactId: preview.id,
    action: "start",
  });
  assert.ok(
    restarted.resource?.kind === "web" &&
      (
        await fetch(restarted.resource.url, {
          signal: AbortSignal.timeout(5000),
        })
      ).ok,
  );
  assert.equal(runtime.store.inputs(run.id).length, inputs);
  checked(
    "SQLite reopen restores the delivery in stopped state and only an explicit action starts its service",
  );
  log("verified", {
    runId: run.id,
    threadId: run.threadId,
    checks,
    filesObserved: observations.flatMap((value) => value.raw.changes).length,
    creationSnapshotMatchesFinal: snapshotMatchesFinal,
    observations: observations.map(({ raw }) => ({
      source: raw.source,
      scope: raw.observation,
      changes: raw.changes.map((change) => ({
        path: path.relative(project, change.path),
        operation: change.operation,
      })),
    })),
    tests: output.trim().slice(-1200),
    behavior: JSON.parse(behavior.trim()),
    uiVerified: false,
  });
} finally {
  try {
    if (runtime && measuredRunId) {
      const rows = runtime.store.db
        .prepare(
          "SELECT data FROM events WHERE run_id=? AND kind='cli.thread/tokenUsage/updated' ORDER BY sequence DESC",
        )
        .all(measuredRunId) as { data: string }[];
      const usage = rows
        .map((row) => JSON.parse(row.data))
        .find(
          (value) =>
            value.threadId ===
            runtime!.snapshot().runs.find((run) => run.id === measuredRunId)
              ?.threadId,
        );
      log("usage", {
        runId: measuredRunId,
        tokenUsage: usage?.tokenUsage ?? null,
      });
    }
  } catch (error) {
    log("usage-unavailable", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  try {
    await runtime?.close();
  } finally {
    await rm(scratch, { recursive: true, force: true });
    log("cleanup", { temporaryProjectRemoved: true });
  }
}
