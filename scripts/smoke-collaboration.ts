import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  realpath,
  writeFile,
  readFile,
  rm,
} from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

// Real selected local CLI, independent disposable sessions and a single allowed file.
// No network/deployment, dependency installation, native configuration or credential reads.
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-collaboration-native-")),
);
const cwd = path.join(scratch, "notes"),
  started = Date.now(),
  execute = promisify(execFile);
const runtime = new Runtime(
  new Store(path.join(scratch, "data", "selfme.sqlite")),
  {
    threadOptions: { sandbox: "workspace-write", approvalPolicy: "on-request" },
  },
);
try {
  await mkdir(cwd);
  await writeFile(
    path.join(cwd, "query.mjs"),
    "export const normalize = value => String(value ?? '').trim();\n",
  );
  const tests =
    "import {test} from 'node:test'; import assert from 'node:assert/strict'; import {normalize} from './query.mjs';\ntest('latin case',()=>assert.equal(normalize('  HELLO '),'hello'));\ntest('Chinese',()=>assert.equal(normalize(' 中文 '),'中文'));\ntest('empty input',()=>assert.equal(normalize(null),''));\n";
  await writeFile(path.join(cwd, "query.test.mjs"), tests);
  await writeFile(
    path.join(cwd, "README.md"),
    "# Local notes search\nNormalize empty, Chinese and Latin queries before local search. Test: node --test query.test.mjs.\n",
  );
  await runtime.connect();
  const project = await runtime.command({ type: "project.add", path: cwd });
  const accepted = await runtime.command({
    type: "run.start",
    projectId: project.projectId!,
    commandId: randomUUID(),
    text:
      "这是 SelfMe 自己多智能体协作机制的真实隔离验证。只能修改当前目录的 query.mjs：让 normalize 对拉丁字母大小写不敏感，保留去除两端空格、中文和空输入语义。测试、README 与其他文件不能修改。\n" +
      "请实际使用 selfme_agents_delegate 组织4项完整任务：inspect-code 只读核对 query.mjs；inspect-tests 只读核对已有测试与使用说明（两项独立并行）；implement 依赖前两项结果，唯一授权写入 query.mjs；verify 依赖 implement，在独立只读会话实际运行 node --test query.test.mjs 并核对实现。每个任务写明 task、verification、access、dependsOn 和已经交付的用户输入出处。委派工具返回后结束当前回合，不要自行替代受托者完成实施。\n" +
      "受托任务的 collaboration.parentAgentId 非空，使用自己的完整原生工具；完成后用 selfme_agent_result 按验收要求提交结果和当前回合真实工具证据，再正常结束。不要重新提出同一协作组。总控在受托任务接回后核对结果，使用 selfme_handoff finish 交付。若未发送建议因版本变化而 stale，可用同一 key 和 replacesAgentId 按当前版本重审。\n" +
      "不联网、不安装依赖、不调用浏览器或部署平台、不启动服务、不发布、不操作其他目录、不查看凭证或本机配置。不要提出其他功能，不需要人选择或审批，不用自有顺序 action 循环替代此次协作验证。",
  });
  const id = accepted.runId!;
  let previous = "";
  while (Date.now() - started < 10 * 60000) {
    const root = runtime.store.run(id),
      agents = runtime.collaboration.list(id),
      active = runtime.store.runs().filter((r) => r.agent?.rootRunId === id);
    const progress = JSON.stringify({
      phase: "native-progress",
      elapsedMs: Date.now() - started,
      status: root.status,
      agents: agents.map((a) => ({
        key: a.key,
        status: a.status,
        attempts: a.attempts.length,
      })),
    });
    if (progress.replace(/"elapsedMs":\d+,/, "") !== previous) {
      previous = progress.replace(/"elapsedMs":\d+,/, "");
      console.log(progress);
    }
    if ([root, ...active].some((r) => r.prompts.length || r.question))
      throw Error(
        "Unexpected request; no permission or user choice was automatically supplied.",
      );
    if (
      ["paused", "recoverable", "failed", "awaiting_input"].includes(
        root.status,
      )
    )
      throw Error(root.error || root.summary || root.status);
    if (root.status === "completed") {
      const tasks = agents.filter((a) => a.relation !== "root");
      assert.equal(tasks.length, 4);
      assert.ok(
        tasks.every((a) => a.status === "completed"),
        JSON.stringify(
          tasks.map((a) => ({
            key: a.key,
            status: a.status,
            reason: a.reason,
          })),
        ),
      );
      assert.equal(
        new Set(tasks.map((a) => runtime.store.run(a.executionRunId).threadId))
          .size,
        4,
      );
      assert.ok(tasks.every((a) => !!a.result?.evidence.length));
      for (const task of tasks) {
        const result = task.result!;
        const assessment = result.assessments?.find(
          (a) => a.agentId === task.id,
        );
        assert.equal(assessment?.verdict, "met");
        assert.ok(assessment?.evidenceIds.length);
        assert.ok(
          assessment.evidenceIds.every((id) =>
            result.evidence.some((e) => e.type === "item" && e.id === id),
          ),
        );
      }
      assert.equal(
        await readFile(path.join(cwd, "query.test.mjs"), "utf8"),
        tests,
      );
      const tested = await execute(
        process.execPath,
        ["--test", "query.test.mjs"],
        { cwd, timeout: 15000 },
      );
      assert.match(tested.stdout, /pass 3/);
      console.log(
        JSON.stringify({
          phase: "native-passed",
          elapsedMs: Date.now() - started,
          selectedCLI: root.toolId,
          cliVersion: runtime.snapshot().tool.version,
          model: root.configuration?.effective.model,
          independentAgents: 4,
          independentTests: 3,
          userPrompts: 0,
          modifiedFile: "query.mjs",
        }),
      );
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (runtime.store.runs().some((r) => r.status === "running"))
    throw Error("Native collaboration exceeded its ten minute limit.");
} finally {
  await runtime.close();
  await rm(scratch, { recursive: true, force: true });
}
