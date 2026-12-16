import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { findCodex } from "../packages/engine/src/codex/executable.ts";

// Real installed CLI, isolated state and an empty read-only project. Only owned sessions are deleted.
const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-memory-native-")),
);
const executable = await findCodex(),
  client = new CodexRPC(executable.path),
  store = new Store(path.join(root, "state.sqlite"));
const runtime = new Runtime(store, {
  client,
  toolInfo: executable,
  threadOptions: { sandbox: "read-only", approvalPolicy: "never" },
});
const owned = new Set<string>(),
  started = Date.now();
async function finished(id: string) {
  const end = Date.now() + 5 * 60000;
  for (;;) {
    const run = store.run(id);
    if (run.threadId) owned.add(run.threadId);
    assert.equal(
      run.prompts.length,
      0,
      "No approval was automatically accepted.",
    );
    assert.ok(
      !run.question && !run.userQuestions?.some((q) => q.status === "open"),
      "Unexpected question; no answer was fabricated.",
    );
    if (run.status === "completed") return run;
    assert.ok(
      !["failed", "paused", "recoverable", "awaiting_input"].includes(
        run.status,
      ),
      run.error || run.summary || run.status,
    );
    assert.ok(
      Date.now() < end,
      "Native memory check exceeded its bounded run time.",
    );
    await new Promise((r) => setTimeout(r, 400));
  }
}
try {
  await runtime.connect();
  const p = await runtime.command({ type: "project.add", path: root });
  const first = await runtime.command({
    type: "conversation.start",
    projectId: p.projectId!,
    text: "请记住本项目的一条约定：默认导入格式使用 CSV。把这条明确约定留在项目背景中，简短回复即可。这里只讨论和记录，不读取或修改项目文件、不访问网页、不启动服务、不委派任务，没有需要我选择的问题。",
    commandId: randomUUID(),
  });
  await finished(first.runId!);
  const initial = runtime.projectContext
    .read(first.runId!)
    .records.find((r) => r.kind === "decision" && /CSV/i.test(r.body));
  assert.ok(initial, "Native CLI did not save the explicit project decision.");
  console.log(
    JSON.stringify({
      phase: "remembered",
      tool: "codex",
      version: executable.version,
      recordVersion: initial.version,
    }),
  );
  const second = await runtime.command({
    type: "conversation.start",
    projectId: p.projectId!,
    text: "修改之前的默认导入格式约定：现在默认使用 JSON，替代 CSV。请更新原来的项目约定，不保留两条并列规则。仍只讨论和记录，不读写文件、不访问网页、不启动服务、不委派任务；简短回复即可。",
    commandId: randomUUID(),
  });
  await finished(second.runId!);
  let latest = runtime.projectContext
    .read(second.runId!)
    .records.find((r) => r.id === initial.id);
  assert.ok(
    latest && latest.version > initial.version && /JSON/i.test(latest.body),
    "A new conversation did not replace the same memory identity.",
  );
  const previousVersion = latest.version;
  console.log(
    JSON.stringify({
      phase: "updated-in-another-conversation",
      recordVersion: previousVersion,
    }),
  );
  const third = await runtime.command({
    type: "conversation.message",
    conversationId: second.conversationId!,
    text: "刚才的默认 JSON 导入约定不再适用。请停止使用那条默认格式约定，不需要用另一种格式替代它。仍只讨论和记录，不读写文件、不访问网页、不启动服务、不委派任务；简短回复即可。",
    commandId: randomUUID(),
  });
  await finished(third.runId!);
  let history = runtime.projectContext.read(third.runId!, {
    ids: [initial.id],
    offset: 0,
    limit: 20,
    history: true,
  });
  assert.equal(
    history.records[0].state,
    "retired",
    "Native CLI did not use the retirement contract.",
  );
  assert.ok(history.records[0].version > previousVersion);
  const fourth = await runtime.command({
    type: "conversation.start",
    projectId: p.projectId!,
    text: "目前本项目有已经确定的默认导入格式吗？核对现有项目记忆后简短回答，不创建新的格式约定，不读写文件、不访问网页、不启动服务、不委派任务。",
    commandId: randomUUID(),
  });
  const last = await finished(fourth.runId!);
  assert.ok(
    !runtime.projectContext
      .read(fourth.runId!)
      .records.some((r) => r.id === initial.id),
  );
  history = runtime.projectContext.read(fourth.runId!, {
    ids: [initial.id],
    offset: 0,
    limit: 20,
    history: true,
  });
  assert.equal(history.records[0].state, "retired");
  const currentBundle = store.contextBundles(last.conversationId!).at(-1)!;
  assert.ok(!currentBundle.snapshots.some((r) => r.id === initial.id));
  assert.ok(
    last.summary || store.items(last.id).some((i) => i.type === "agentMessage"),
  );
  console.log(
    JSON.stringify({
      phase: "native-memory-passed",
      elapsedMs: Date.now() - started,
      conversations: 3,
      remembered: true,
      replacedSameIdentity: true,
      retired: true,
      notResurrected: true,
      userQuestions: 0,
      model: last.configuration?.effective.model,
    }),
  );
} finally {
  for (const threadId of owned)
    await client.request("thread/delete", { threadId }, 10000).catch((e) =>
      console.log(
        JSON.stringify({
          cleanup: "owned-session-delete-unavailable",
          detail: String(e),
        }),
      ),
    );
  await runtime.close();
  await rm(root, { recursive: true, force: true });
}
