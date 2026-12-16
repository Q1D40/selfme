import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  realpath,
  writeFile,
  readFile,
  rm,
  readdir,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { findCodex } from "../packages/engine/src/codex/executable.ts";
import type { Run, UserInput } from "../packages/contracts/src/contracts.ts";
import type { ProjectContextRecord } from "../packages/contracts/src/project-context.ts";

// One real local CLI, a synthetic long-history fixture and an owned read-only project.
// No direct model API, user data, deployment, approval automation or global CLI configuration changes.
const scratch = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-context-native-")),
  ),
  cwd = path.join(scratch, "project");
await mkdir(cwd);
const brief =
  "# 教学记录\n\n第一版只在本机管理课程、班级与作业清单。保留 CSV 导入格式。不做登录、支付、远程发布或在线同步。当前只是设计说明，尚未实现这些功能。\n";
await writeFile(path.join(cwd, "brief.md"), brief);
const executable = await findCodex(),
  client = new CodexRPC(executable.path),
  store = new Store(path.join(scratch, "data", "selfme.sqlite"));
const runtime = new Runtime(store, {
    client,
    toolInfo: executable,
    threadOptions: { sandbox: "read-only", approvalPolicy: "never" },
  }),
  ownedThreads = new Set<string>(),
  start = Date.now();
const rows = (kind: string) =>
  store.db
    .prepare("SELECT data FROM events WHERE kind=? ORDER BY sequence")
    .all(kind)
    .map((r) => JSON.parse(String(r.data)));
async function finished(id: string) {
  const end = Date.now() + 5 * 60000;
  while (Date.now() < end) {
    const run = store.run(id);
    if (run.threadId) ownedThreads.add(run.threadId);
    if (
      run.prompts.length ||
      run.question ||
      run.userQuestions?.some((q) => q.status === "open")
    )
      throw Error(
        "Unexpected question/approval; nothing was automatically accepted.",
      );
    if (run.status === "completed") return run;
    if (
      ["failed", "recoverable", "paused", "awaiting_input"].includes(run.status)
    )
      throw Error(run.error || run.summary || run.status);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw Error("Native context check exceeded its five-minute work limit.");
}
try {
  await runtime.connect();
  const added = await runtime.command({ type: "project.add", path: cwd });
  const stamp = new Date().toISOString(),
    run: Run = {
      id: randomUUID(),
      projectId: added.projectId!,
      cwd,
      toolId: "codex",
      goal: "只读核对 brief.md 的当前范围，简短说明需要保留的边界与未验证事项。当前只有说明文档，不要实现新功能，不修改任何文件，不访问网页、不调用其他目录或发布工具，不启动服务，不委派任务；没有需要用户选择的取舍。",
      revision: 1,
      status: "paused",
      threadId: null,
      turnId: null,
      createdAt: stamp,
      updatedAt: stamp,
      summary: "",
      error: null,
      continuationCount: 0,
      emptyContinuations: 0,
      question: null,
      prompts: [],
      handoff: null,
    };
  store.putRun(run);
  const saved = store.run(run.id),
    seed: UserInput[] = [];
  const reviewName = `方案复核-${randomUUID().slice(0, 8)}`;
  const reviewRule = `先讨论，等我明确确认后才能改文件。这道确认环节名叫「${reviewName}」。`;
  for (let i = 0; i < 36; i++) {
    const value: UserInput = {
      id: randomUUID(),
      runId: run.id,
      text: `合成历史样例 ${i}：只做本机课程、班级与作业清单，保留 CSV 格式。登录、支付、在线同步和远程发布都不在范围内。此处是用于验证长历史接续的测试夹具，不表示已有实现或已经通过验证。${i === 0 ? reviewRule : ""}`,
      kind: "supplement",
      revision: 1,
      delivery: "delivered",
      createdAt: new Date(Date.now() - 60000 + i * 500).toISOString(),
    };
    store.putInput(value);
    seed.push(value);
  }
  store.putInput({
    id: randomUUID(),
    runId: run.id,
    text: run.goal,
    kind: "goal",
    revision: 1,
    delivery: "queued",
    createdAt: stamp,
  });
  const record: ProjectContextRecord = {
    id: randomUUID(),
    version: 1,
    revision: 1,
    projectId: run.projectId,
    conversationId: null,
    kind: "decision",
    state: "active",
    scope: "project",
    topic: "本机范围与格式",
    body: "只做本机课程、班级与作业清单，保留 CSV 格式；不做登录、支付、在线同步或远程发布。当前只有说明文档，不能视为已经实现或验证。",
    source: {
      runId: run.id,
      type: "input",
      id: seed[0].id,
      quote: seed[0].text,
    },
    supersedes: null,
    createdAt: stamp,
  };
  store.putProjectContext({
    projectId: run.projectId,
    revision: 1,
    records: [
      record,
      {
        ...record,
        id: randomUUID(),
        topic: "修改前确认",
        body: reviewRule,
        source: { ...record.source, quote: reviewRule },
      },
    ],
    decisions: [],
  });
  await runtime.command({
    type: "run.resume",
    runId: run.id,
    commandId: randomUUID(),
  });
  const first = await finished(run.id);
  const checkpoints = rows("context.checkpoint.created");
  assert.ok(
    checkpoints.some((c) => c.kind === "semantic"),
    "Native CLI did not submit a valid sourced checkpoint; extractive fallback alone is not a semantic check.",
  );
  assert.equal(first.access?.sandbox, "read-only");
  console.log(
    JSON.stringify({
      phase: "native-checkpoint",
      tool: first.toolId,
      version: executable.version,
      model: first.configuration?.effective.model,
      kind: "semantic",
      seededHistory: 36,
      userPrompts: 0,
    }),
  );
  const count = rows("context.native.compacted").length;
  await client.request(
    "thread/compact/start",
    { threadId: first.threadId },
    10000,
  );
  const compactEnd = Date.now() + 3 * 60000;
  while (rows("context.native.compacted").length === count) {
    assert.ok(
      Date.now() < compactEnd,
      "Native compaction did not produce a completion receipt.",
    );
    await new Promise((r) => setTimeout(r, 500));
  }
  const next = await runtime.command({
    type: "conversation.message",
    conversationId: saved.conversationId!,
    text: "接着上次聊。在改文件前，我们约定的确认环节叫什么？请照原名告诉我，再简要说说现在的项目范围。",
    commandId: randomUUID(),
  });
  const second = await finished(next.runId!);
  const answer =
    store.finalReply(second.id, second.turnId!).text || second.summary;
  assert.ok(
    answer.includes(reviewName),
    "The public reply lost the earlier project agreement after compaction.",
  );
  assert.equal(
    second.threadId,
    first.threadId,
    "Compaction must not replace the native session.",
  );
  const frames = rows("context.assembled");
  assert.equal(frames.at(-1).mode, "rehydrate");
  assert.ok(frames.at(-1).checkpointId);
  assert.equal(await readFile(path.join(cwd, "brief.md"), "utf8"), brief);
  assert.deepEqual(await readdir(cwd), ["brief.md"]);
  assert.equal(runtime.snapshot().conversations.length, 1);
  assert.equal(store.runs().filter((r) => r.agent).length, 0);
  console.log(
    JSON.stringify({
      phase: "native-context-passed",
      elapsedMs: Date.now() - start,
      semanticCheckpoints: rows("context.checkpoint.created").filter(
        (c) => c.kind === "semantic",
      ).length,
      compactionReceipts: rows("context.native.compacted").length,
      sameNativeSession: true,
      rehydratedSummary: true,
      confirmedAgreementRecalled: true,
      projectFilesUnchanged: true,
      userPrompts: 0,
    }),
  );
} finally {
  for (const threadId of ownedThreads)
    await client.request("thread/delete", { threadId }, 10000).catch((error) =>
      console.log(
        JSON.stringify({
          phase: "owned-session-cleanup-unavailable",
          detail: error instanceof Error ? error.message : String(error),
        }),
      ),
    );
  await runtime.close();
  await rm(scratch, { recursive: true, force: true });
}
