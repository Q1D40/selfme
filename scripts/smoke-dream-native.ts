import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  realpath,
  readFile,
  writeFile,
  rm,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { findCodex } from "../packages/engine/src/codex/executable.ts";
import { isAgentToolId } from "../packages/contracts/src/ui-services.ts";
import {
  memoryBoundary,
  memorySource,
} from "../packages/engine/src/project-memory.ts";
import type { ProjectContextRecord } from "../packages/contracts/src/project-context.ts";
import type { Run } from "../packages/contracts/src/contracts.ts";

// Full foreground checks remain available for the existing tool-assisted path.
// Other tools use one real inference against a local test observation and two identical memories.
const requestedTool =
  process.argv.find((arg) => arg.startsWith("--tool="))?.slice(7) ??
  (process.argv.includes("--claude") ? "claude" : "codex");
assert.ok(
  isAgentToolId(requestedTool),
  "Choose an installed SelfMe tool with --tool=<id>.",
);
const tool = requestedTool;
const foregroundChecks =
  (tool === "codex" || tool === "claude") &&
  !process.argv.includes("--fixture-evidence");
const info = tool === "codex" ? await findCodex() : undefined;
const scratch = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-dream-native-")),
  ),
  cwd = path.join(scratch, "project");
await mkdir(cwd);
const filename = path.join(cwd, "csv.test.mjs"),
  content = `import test from 'node:test';import assert from 'node:assert/strict';\nconst headers=s=>s.replace(/^\\uFEFF/,'').split(/\\r?\\n/)[0].split(',');\ntest('CSV UTF8 BOM headers',()=>assert.deepEqual(headers('\\uFEFFname,email\\r\\nAda,ada@example.test'),['name','email']));\ntest('CSV plain headers',()=>assert.deepEqual(headers('name,email\\nAda,ada@example.test'),['name','email']));\n`;
await writeFile(filename, content);
const client = info ? new CodexRPC(info.path) : undefined,
  store = new Store(path.join(scratch, "data/selfme.sqlite"));
store.putPreference("agent.default", tool);
const runtime = new Runtime(store, {
  ...(client ? { client, toolInfo: info } : {}),
  workspaceRoot: path.join(scratch, "workspaces"),
  threadOptions: { sandbox: "read-only", approvalPolicy: "never" },
  dreamTimeoutMs: 180000,
});
const owned = new Set<string>(),
  started = Date.now();
async function finished(id: string) {
  const deadline = Date.now() + 180000;
  for (;;) {
    const run = store.run(id);
    if (run.threadId) owned.add(run.threadId);
    assert.ok(
      !run.prompts.length &&
        !run.question &&
        !run.userQuestions?.some((q) => q.status === "open"),
      "No question or approval is automatically answered.",
    );
    if (run.status === "completed") return run;
    assert.ok(
      !["failed", "recoverable", "paused", "awaiting_input"].includes(
        run.status,
      ),
      run.error || run.summary || run.status,
    );
    assert.ok(Date.now() < deadline, "Foreground check timed out.");
    await new Promise((r) => setTimeout(r, 350));
  }
}
async function addFixtureRun(projectId: string): Promise<Run> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--test", filename],
    { cwd, timeout: 10_000 },
  );
  const createdAt = new Date().toISOString();
  const run: Run = {
    id: randomUUID(),
    projectId,
    toolId: tool,
    cwd,
    goal: "隔离测试夹具中的 CSV 列名核对",
    summary: "核对测试样例已完成。",
    revision: 1,
    status: "completed",
    threadId: null,
    turnId: null,
    createdAt,
    updatedAt: createdAt,
    continuationCount: 0,
    emptyContinuations: 0,
    error: null,
    prompts: [],
    question: null,
    handoff: null,
  };
  store.putRun(run);
  store.putItem(
    run.id,
    "fixture-observation",
    {
      id: "fixture-csv-test-result",
      type: "commandExecution",
      status: "completed",
      text: stdout,
      exitCode: 0,
    },
    true,
  );
  return store.run(run.id);
}
try {
  await runtime.connect(tool);
  const p = await runtime.command({ type: "project.add", path: cwd });
  const first = foregroundChecks
    ? await runtime.command({
        type: "conversation.start",
        projectId: p.projectId!,
        toolId: tool,
        text:
          tool === "claude"
            ? "只读取 csv.test.mjs，简短说明文件中的测试定义核对哪些输入。不执行任何命令，不修改文件、不联网、不发布、不委派任务、不创建新需求，也不需要我选择。"
            : "只读核对 csv.test.mjs：读取代码并运行 node --test csv.test.mjs，简短说明实际结果和适用范围。不修改文件、不联网、不发布、不委派任务、不创建新需求，也不需要我选择。",
        commandId: randomUUID(),
      })
    : null;
  const run = first
    ? await finished(first.runId!)
    : await addFixtureRun(p.projectId!);
  const item = store.items(run.id, true).find(
    (i) =>
      i.status === "completed" &&
      (foregroundChecks && tool === "claude"
        ? i.type === "dynamicToolCall" && JSON.parse(i.details).tool === "Read"
        : i.type === "commandExecution" && /(?:test|pass|BOM)/i.test(i.text)) &&
      memorySource(store, {
        runId: run.id,
        type: "item",
        id: i.id,
        quote: i.text.slice(0, 100),
      }),
  );
  assert.ok(item, "A real completed native observation is required.");
  const source = {
      runId: run.id,
      type: "item" as const,
      id: item.id,
      quote: item.text.slice(0, 180),
    },
    state = store.projectContext(run.projectId);
  const record: ProjectContextRecord = {
    id: randomUUID(),
    version: 1,
    revision: state.revision + 1,
    projectId: run.projectId,
    conversationId: null,
    kind: "experience",
    state: "active",
    scope: "project",
    topic: "CSV 列名处理",
    body: "本机小型 CSV 的列名识别需要兼容 UTF8 BOM 与常见换行。",
    applicability:
      "只适用于当前 csv.test.mjs 的小型文本输入测试；不代表大文件、完整 CSV 解析或产品验收。",
    basedOn: [],
    source,
    sourceHash: memorySource(store, source)!.hash,
    sourceBoundary: memoryBoundary(store),
    supersedes: null,
    createdAt: new Date().toISOString(),
  };
  state.records.push(record, { ...record, id: randomUUID() });
  state.revision++;
  store.putProjectContext(state);
  const conversations = runtime.snapshot().conversations.length,
    inputCount = store.inputs(run.id).length;
  await runtime.command({
    type: "memory.dream.control",
    action: "start",
    projectId: run.projectId,
    jobId: null,
    commandId: randomUUID(),
  });
  const deadline = Date.now() + 190000;
  while (runtime.memoryDream.current()) {
    assert.ok(Date.now() < deadline, "Dream did not settle.");
    await new Promise((r) => setTimeout(r, 350));
  }
  const result = runtime.memoryDream.view().history[0];
  assert.equal(result.status, "completed", result.reason);
  assert.ok(
    result.effects.some((e) => e.action === "merged"),
    "The native CLI did not consolidate the seeded, identical legacy memories.",
  );
  assert.equal(runtime.snapshot().conversations.length, conversations);
  assert.equal(store.inputs(run.id).length, inputCount);
  assert.equal(
    runtime.projectContext
      .read(run.id)
      .records.filter((r) => r.topic === record.topic && r.state !== "retired")
      .length,
    1,
  );
  assert.equal(await readFile(filename, "utf8"), content);
  // The background tool restrictions must not leak into an existing foreground session.
  console.log(
    JSON.stringify({
      phase: "background-completed",
      tool,
      effects: result.effects.map((e) => e.action),
    }),
  );
  if (first) {
    const marker = randomUUID();
    if (tool === "claude")
      await writeFile(
        path.join(cwd, "followup.txt"),
        `Owned smoke fixture: ${marker}\n`,
      );
    const next = await runtime.command({
      type: "conversation.message",
      conversationId: first.conversationId!,
      text:
        tool === "claude"
          ? "请用原生 Read 工具读取刚新增的 followup.txt，原样告诉我其中的编号。只读取文件，不运行任何命令、不修改、不联网、不委派。"
          : "再运行一次 node --test csv.test.mjs，确认当前结果。只读执行，不修改文件、不联网、不委派。",
      commandId: randomUUID(),
    });
    const resumed = await finished(next.runId!);
    assert.equal(resumed.threadId, run.threadId);
    assert.ok(
      store
        .items(resumed.id, true)
        .some(
          (i) =>
            i.status === "completed" &&
            (tool === "claude"
              ? i.type === "dynamicToolCall" &&
                JSON.parse(i.details).tool === "Read"
              : i.type === "commandExecution"),
        ),
      "The foreground native tool remains available after dreaming.",
    );
    if (tool === "claude")
      assert.ok(
        store
          .items(resumed.id, true)
          .some((i) => i.type === "agentMessage" && i.text.includes(marker)),
        "The reply contains the newly observed file, not an old memory.",
      );
    console.log(
      JSON.stringify({
        nativeDream: true,
        tool,
        version: runtime.snapshot().tools?.[tool]?.version,
        model: resumed.configuration?.effective.model,
        elapsedMs: Date.now() - started,
        effects: result.effects.map((e) => e.action),
        ordinaryConversations: conversations,
        backgroundUserInputs: 0,
        projectFilesUnchanged: true,
        foregroundToolsPreserved: true,
      }),
    );
  } else {
    console.log(
      JSON.stringify({
        nativeDream: true,
        tool,
        version: runtime.snapshot().tools?.[tool]?.version,
        elapsedMs: Date.now() - started,
        effects: result.effects.map((effect) => effect.action),
        fixtureEvidence: true,
        ordinaryConversations: conversations,
        backgroundUserInputs: 0,
        projectFilesUnchanged: true,
      }),
    );
  }
} finally {
  if (client)
    for (const threadId of owned)
      await client
        .request("thread/delete", { threadId }, 10000)
        .catch(() => {});
  await runtime.close();
  if (tool === "claude") {
    const sdk = await import("@anthropic-ai/claude-agent-sdk/core");
    for (const threadId of owned)
      await sdk
        .deleteSession(threadId.replace(/^claude:/, ""), { dir: cwd })
        .catch(() => {});
  }
  await rm(scratch, { recursive: true, force: true });
}
