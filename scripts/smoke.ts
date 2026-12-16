import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { Store } from "../packages/engine/src/store.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";

const directory = path.resolve(".review", `smoke-${Date.now()}`);
const project = path.join(directory, "sample-project");
await mkdir(project, { recursive: true });
await writeFile(
  path.join(project, "package.json"),
  JSON.stringify({
    name: "selfme-smoke",
    private: true,
    type: "module",
    scripts: { test: "node --test" },
  }),
);
await writeFile(
  path.join(project, "sum.js"),
  "export function sum(a, b) { return a - b; }\n",
);
await writeFile(
  path.join(project, "sum.test.js"),
  "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from './sum.js';\ntest('数字相加', () => { assert.equal(sum(2, 3), 5); assert.equal(sum(-2, 3), 1); });\n",
);
await writeFile(
  path.join(project, "README.md"),
  "# 求和样例\n\n运行 `node --test` 核对数字相加。静态预览位于 web/index.html。\n",
);
await mkdir(path.join(project, "web"));
await writeFile(
  path.join(project, "web", "index.html"),
  "<!doctype html><meta charset=utf-8><title>求和样例</title><h1>求和样例</h1><p>这是一份项目内的静态预览。</p>",
);
const database = path.join(directory, "selfme.sqlite");
const runtime = new Runtime(new Store(database));
let finalRunId = "";
try {
  await runtime.connect();
  const added = await runtime.command({ type: "project.add", path: project });
  const started = await runtime.command({
    type: "run.start",
    projectId: added.projectId,
    commandId: randomUUID(),
    text: "这个临时项目的 sum 函数算错了。请修复为两个数字相加，运行已有的 node --test 确认结果。结束前把运行说明 README.md 和现有的 web/index.html 作为能打开的成果交付。只修改当前项目，不联网，不安装依赖。",
  });
  finalRunId = started.runId!;
  console.log(JSON.stringify({ phase: "started", runId: finalRunId, project }));
  let last = "";
  await new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(() => {
      clearInterval(timer);
      reject(new Error("真实 CLI 验证超时。"));
    }, 300000);
    const timer = setInterval(() => {
      const run = runtime
        .snapshot()
        .runs.find((value) => value.id === finalRunId)!;
      const note =
        run.items.filter((item) => item.type === "agentMessage").at(-1)?.text ??
        "";
      if (run.prompts.length) {
        clearInterval(timer);
        clearTimeout(deadline);
        reject(
          new Error(
            "普通项目内修复意外触发了授权：" +
              run.prompts.map((p) => p.summary ?? p.title).join("；"),
          ),
        );
        return;
      }
      if (note !== last) {
        last = note;
        console.log(
          JSON.stringify({ phase: run.status, message: note.slice(-350) }),
        );
      }
      if (run.status === "completed") {
        clearInterval(timer);
        clearTimeout(deadline);
        resolve();
      } else if (
        ["failed", "paused", "recoverable", "awaiting_input"].includes(
          run.status,
        )
      ) {
        clearInterval(timer);
        clearTimeout(deadline);
        reject(new Error(`${run.status}: ${run.error ?? run.summary}`));
      }
    }, 500);
  });
  const output = execFileSync(process.execPath, ["--test"], {
    cwd: project,
    encoding: "utf8",
  });
  const run = runtime.snapshot().runs.find((value) => value.id === finalRunId)!;
  const source = await readFile(path.join(project, "sum.js"), "utf8");
  const preview = run.artifacts?.find((item) => item.kind === "preview");
  if (!preview) throw new Error("缺少可恢复的本地预览入口。");
  const opened = await runtime.command({
    type: "artifact.open",
    runId: run.id,
    artifactId: preview.id,
  });
  if (opened.resource?.kind !== "web" || !(await fetch(opened.resource.url)).ok)
    throw new Error("本地预览不可访问。");
  if (
    !run.threadId ||
    !run.items.some(
      (item) => item.type === "commandExecution" && item.exitCode === 0,
    )
  )
    throw new Error("缺少真实会话或成功的命令执行记录。");
  console.log(
    JSON.stringify({
      phase: "verified",
      runId: run.id,
      status: run.status,
      summary: run.summary,
      source,
      checks: output.trim(),
      itemCount: run.itemCount,
      access: run.access,
      artifacts: run.artifacts?.map((item) => ({
        kind: item.kind,
        title: item.title,
      })),
    }),
  );
  await writeFile(
    path.join(directory, "result.json"),
    JSON.stringify(
      {
        runId: run.id,
        threadId: run.threadId,
        summary: run.summary,
        source,
        checks: output,
      },
      null,
      2,
    ),
  );
} finally {
  await runtime.close();
}

const restored = new Runtime(new Store(database));
const saved = restored.snapshot().runs.find((value) => value.id === finalRunId);
if (!saved || saved.status !== "completed" || !saved.items.length)
  throw new Error("重开后未能恢复完成记录。");
const restoredPreview = saved.artifacts?.find(
  (item) => item.kind === "preview",
);
if (!restoredPreview) throw new Error("重开后丢失本地预览入口。");
const restoredResource = await restored.command({
  type: "artifact.open",
  runId: saved.id,
  artifactId: restoredPreview.id,
});
if (
  restoredResource.resource?.kind !== "web" ||
  restoredResource.resource.service?.state !== "stopped"
)
  throw new Error("重开后查看预览应保留已停止状态。");
const restartedResource = await restored.command({
  type: "artifact.service",
  runId: saved.id,
  artifactId: restoredPreview.id,
  action: "start",
});
if (
  restartedResource.resource?.kind !== "web" ||
  !(await fetch(restartedResource.resource.url)).ok
)
  throw new Error("无法显式启动已保存的本地预览。");
console.log(
  JSON.stringify({
    phase: "restored",
    status: saved.status,
    inputs: saved.inputs.length,
    items: saved.itemCount,
  }),
);
await restored.close();
