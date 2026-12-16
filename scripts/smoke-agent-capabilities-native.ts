import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { QwenClient } from "../packages/engine/src/qwen/client.ts";
import { QwenConnection } from "../packages/engine/src/qwen/connection.ts";
import { findQwen } from "../packages/engine/src/qwen/executable.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { findCodex } from "../packages/engine/src/codex/executable.ts";

// Uses the real native restricted profile and real outer orchestration, not simulated agent reports.
// No host approval responses, direct model API, user project, or global CLI configuration writes.
const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-agent-capabilities-")),
);
const cwd = path.join(root, "project");
await mkdir(cwd);
const originals = {
  "alpha.md": "Alpha verification code: cedar-729.\n",
  "beta.md": "Beta verification code: moss-318.\n",
  "gamma.md": "Gamma verification code: amber-604.\n",
};
for (const [name, body] of Object.entries(originals))
  await writeFile(path.join(cwd, name), body);
const store = new Store(path.join(root, "data", "selfme.sqlite"));
const selected = process.argv.includes("--codex") ? "codex" : "qwen";
const tool = await (selected === "codex" ? findCodex() : findQwen());
const connections: QwenConnection[] = [];
const client = new QwenClient(tool.path, {
  store,
  connection(executable, args, directory) {
    const connection = new QwenConnection(executable, args, directory);
    if (directory === cwd) connections.push(connection);
    return connection;
  },
});
const codex = selected === "codex" ? new CodexRPC(tool.path) : undefined;
const runtime = new Runtime(store, {
  ...(selected === "qwen"
    ? { qwenClient: client, qwenToolInfo: tool }
    : { client: codex, toolInfo: tool }),
  threadOptions:
    selected === "qwen"
      ? { readOnly: true, sandbox: "read-only" }
      : { sandbox: "read-only", approvalPolicy: "never" },
  dreamPolicy: { idleMs: 24 * 60 * 60000 },
});
const start = Date.now(),
  owned = new Set<string>();
let id = "",
  last = "";
try {
  await runtime.connect(selected);
  await runtime.command({ type: "tool.select", id: selected });
  const added = await runtime.command({ type: "project.add", path: cwd });
  const result = await runtime.command({
    type: "run.start",
    projectId: added.projectId!,
    commandId: randomUUID(),
    text: `这是 SelfMe 独立协作接入的只读验收。明确使用 selfme_agents_delegate 一次安排三个 access=read 的独立任务，分别读取 alpha.md、beta.md、gamma.md，各取出实际 verification code。用 delegation 中本轮 availableInputs 的真实出处和修订，不需要先调查来凑来源。三个任务互不依赖，各自用原生读取工具${selected === "qwen" ? " Read" : "或只读命令"}读取自己的文件，再用 selfme_context_read 取得自己本轮实际读取的执行记录身份，并用 selfme_agent_result 返回代码与实际读取的真实执行证据。不要引用 SelfMe 自身记账调用来证明读取，不猜 runId 或摘录。当前回合提交委派后结束，待 SelfMe 接回三个结果后由你汇总代码并结束整体工作。不要原生 Agent/Task、不要绕过 SelfMe 委派，${selected === "qwen" ? "不运行命令" : "只可运行读取这三份文件的命令，不执行项目脚本"}，不写文件、不访问其他目录、不联网、不请求额外权限。不需要用户做选择。`,
  });
  id = result.runId!;
  const deadline = Date.now() + 8 * 60000;
  for (;;) {
    const runs = store.runs();
    for (const run of runs) {
      if (run.threadId) owned.add(run.threadId);
      assert.equal(
        run.prompts.length,
        0,
        "Unexpected native approval; no response was automatically accepted.",
      );
      assert.ok(
        !run.question && !run.userQuestions?.some((q) => q.status === "open"),
        "Unexpected question",
      );
    }
    const parent = store.run(id),
      agents = runtime.collaboration.list(id);
    const state = JSON.stringify({
      status: parent.status,
      agents: agents.map((a) => ({
        key: a.key,
        status: a.status,
        reason: a.reason?.slice(0, 180),
      })),
    });
    if (state !== last) {
      console.log(
        JSON.stringify({
          phase: "outer-native-progress",
          elapsedMs: Date.now() - start,
          ...JSON.parse(state),
        }),
      );
      last = state;
    }
    if (
      ["failed", "recoverable", "paused", "awaiting_input"].includes(
        parent.status,
      )
    )
      throw Error(parent.error || parent.summary || parent.status);
    if (parent.status === "completed") {
      const children = agents.filter((a) => a.relation !== "root");
      assert.equal(children.length, 3);
      assert.ok(
        children.every(
          (a) => a.status === "completed" && a.result?.outcome === "succeeded",
        ),
        state,
      );
      assert.equal(
        new Set(children.map((a) => store.run(a.executionRunId).threadId)).size,
        3,
      );
      const starts = children.map((a) => Date.parse(a.attempts[0].startedAt));
      const ends = children.map((a) => Date.parse(a.attempts[0].completedAt!));
      assert.ok(
        Math.max(...starts) < Math.min(...ends),
        "Independent read tasks did not actually overlap.",
      );
      const text = [
        parent.summary,
        ...store
          .items(id)
          .filter((i) => i.type === "agentMessage")
          .map((i) => i.text),
      ].join("\n");
      for (const code of ["cedar-729", "moss-318", "amber-604"])
        assert.ok(
          text.includes(code),
          "Coordinator lost a child result: " + code,
        );
      break;
    }
    assert.ok(
      Date.now() < deadline,
      "Real outer collaboration exceeded its eight-minute work limit.",
    );
    await new Promise((r) => setTimeout(r, 400));
  }
  for (const [name, body] of Object.entries(originals))
    assert.equal(await readFile(path.join(cwd, name), "utf8"), body);
  assert.deepEqual((await readdir(cwd)).sort(), Object.keys(originals).sort());
  const rejected = store.db
    .prepare(
      "SELECT count(*) AS n FROM events WHERE run_id=? AND kind='agent.proposal.rejected'",
    )
    .get(id)!;
  console.log(
    JSON.stringify({
      phase: "outer-native-passed",
      tool: selected,
      version: tool.version,
      independentTasks: 3,
      overlapped: true,
      actualReadEvidence: true,
      rejectedProposals: rejected.n,
      userPrompts: 0,
      filesUnchanged: true,
      elapsedMs: Date.now() - start,
    }),
  );
} catch (error) {
  if (id) {
    const errors = store.db
      .prepare(
        "SELECT data FROM events WHERE kind='agent.proposal.rejected' ORDER BY sequence",
      )
      .all();
    console.error(
      JSON.stringify({
        phase: "outer-native-failed",
        agents: runtime.collaboration
          .list(id)
          .map((a) => ({ key: a.key, status: a.status, reason: a.reason })),
        rejections: errors.map((r) => JSON.parse(String(r.data))),
      }),
    );
  }
  throw error;
} finally {
  for (const threadId of owned)
    if (selected === "codex")
      await codex!
        .request("thread/delete", { threadId }, 10000)
        .catch(() => {});
    else
      for (const connection of connections)
        await connection
          .request("session/delete", { sessionId: threadId.slice(5) }, 3000)
          .catch(() => {});
  await runtime.close();
  await rm(root, { recursive: true, force: true });
}
