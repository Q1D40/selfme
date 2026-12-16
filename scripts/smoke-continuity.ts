import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import type { RunView } from "../packages/contracts/src/contracts.ts";

// Uses the user's actual CLI/login in an isolated, read-only project. No model API.
const directory = await mkdtemp(path.join(os.tmpdir(), "selfme-continuity-"));
const database = path.join(directory, "state.sqlite");
let runtime = new Runtime(new Store(database), {
  threadOptions: { sandbox: "read-only", approvalPolicy: "never" },
});
const startedAt = Date.now();
const captureDirectory = process.env.SELFME_SMOKE_SNAPSHOT_DIR;
async function capture(name: string): Promise<void> {
  if (!captureDirectory) return;
  await mkdir(captureDirectory, { recursive: true });
  await writeFile(
    path.join(captureDirectory, name + ".json"),
    JSON.stringify(runtime.snapshot()),
  );
}
async function settled(runId: string): Promise<RunView> {
  const deadline = Date.now() + 240000;
  let previous = "";
  while (Date.now() < deadline) {
    const run = runtime.snapshot().runs.find((value) => value.id === runId)!;
    const current = `${run.status}:${run.activity.label}`;
    if (current !== previous) {
      console.log(JSON.stringify({ phase: "progress", runId, state: current }));
      previous = current;
    }
    if (run.prompts.length)
      throw new Error(
        "纯讨论触发了原生权限请求：" +
          run.prompts.map((prompt) => prompt.title).join("；"),
      );
    if (["completed", "awaiting_input"].includes(run.status)) return run;
    if (["failed", "recoverable", "paused"].includes(run.status))
      throw new Error(`${run.status}: ${run.error || run.summary}`);
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error("跨对话真实 CLI 验证超时。");
}
try {
  await runtime.connect();
  const project = await runtime.command({
    type: "project.add",
    path: directory,
  });
  const a = await runtime.command({
    type: "conversation.start",
    projectId: project.projectId!,
    commandId: randomUUID(),
    text: "我准备做一个叫 Pebble Notes 的笔记应用。先确定首版：整个应用完全离线，所有笔记只留在本机，不做账号和云同步。更新方式还没有决定。现在只讨论产品，不创建文件、不执行项目命令、不搜索网页、不发布任何东西。请简短回应。",
  });
  const first = await settled(a.runId!);
  const firstView = runtime
    .snapshot()
    .projectContexts.find((view) => view.conversationId === a.conversationId)!;
  const policy = firstView.records.find(
    (record) => record.kind === "decision" && /完全离线/.test(record.body),
  );
  await capture("baseline");
  assert.ok(policy, "自由表达没有形成带来源的离线约定。");
  assert.equal(policy.source.type, "input");
  const b = await runtime.command({
    type: "conversation.start",
    projectId: project.projectId!,
    commandId: randomUUID(),
    text: "我们在这里另聊更新方式。我想让这个笔记应用自动联网检查新版本。如果这会改变原先的项目约定，先说明取舍，让我选择，不要替我定。所有笔记仍不上传。继续只讨论，不修改文件、不搜索网页、不发布。请简短回应。",
  });
  const second = await settled(b.runId!);
  assert.notEqual(
    first.threadId,
    second.threadId,
    "不同对话必须有自己的原生会话。",
  );
  const bView = runtime
    .snapshot()
    .projectContexts.find((view) => view.conversationId === b.conversationId)!;
  assert.ok(
    bView.bundles.some(
      (bundle) =>
        bundle.state === "delivered" &&
        bundle.refs.some(
          (ref) => ref.id === policy.id && ref.version === policy.version,
        ),
    ),
    "B 未实际收到 A 的项目约定。",
  );
  const decision = bView.decisions.find((value) => value.status === "pending");
  assert.ok(decision, "真实 CLI 没有将这个取舍形成可操作选择。");
  await capture("choice");
  const option = decision.options.find(
    (value) =>
      /允许|启用|支持/.test(value.label) &&
      /更新|版本/.test(value.label + value.description),
  );
  assert.ok(option, "没有明确表达允许检查更新的选项，不能猜选。");
  assert.ok(
    option.updates.some((update) => update.targetId === policy.id),
    "新分支必须明确更新离线约定，不能并存一条未解释的矛盾决定。",
  );
  const answer = {
    type: "context.resolve" as const,
    runId: b.runId!,
    decisionId: decision.id,
    expectedRevision: bView.revision,
    optionId: option.id,
    commandId: randomUUID(),
  };
  await runtime.command(answer);
  await runtime.command(answer); // Real command receipt must prevent a second selection/input.
  await settled(b.runId!);
  const back = await runtime.command({
    type: "conversation.message",
    conversationId: a.conversationId!,
    commandId: randomUUID(),
    text: "回到首版范围。结合项目里已经确定的事情，现在联网边界是什么？还有什么没决定？只解释有关变化，不创建或执行任何东西。请用三句话以内说明。",
  });
  const returned = await settled(back.runId!);
  assert.equal(returned.threadId, first.threadId, "回 A 应恢复 A 自己的会话。");
  const finalView = runtime
    .snapshot()
    .projectContexts.find((view) => view.conversationId === a.conversationId)!;
  const updated = finalView.records.find((record) => record.id === policy.id);
  assert.ok(
    updated && updated.version > policy.version,
    "项目决定没有保留原身份与新版本。",
  );
  assert.ok(
    finalView.bundles.some(
      (bundle) =>
        bundle.runId === returned.id &&
        bundle.state === "delivered" &&
        bundle.refs.some(
          (ref) => ref.id === policy.id && ref.version === updated.version,
        ),
    ),
    "回 A 没有实际交付新版本。",
  );
  const replies = returned.items
    .filter((item) => item.type === "agentMessage")
    .map((item) => item.text)
    .join("\n");
  assert.match(replies, /更新|版本/);
  await capture("return");
  const speculative = await runtime.command({
    type: "conversation.message",
    conversationId: a.conversationId!,
    commandId: randomUUID(),
    text: "我只是随口想想：未来也许能加云同步，但还没有决定，也不要改变任何已经明确的约定。先用两句话讲讲需要考虑什么；仍然只讨论，不创建或执行东西。",
  });
  await settled(speculative.runId!);
  const afterDiscussion = runtime
    .snapshot()
    .projectContexts.find((view) => view.conversationId === a.conversationId)!;
  assert.equal(
    afterDiscussion.records.find((record) => record.id === policy.id)?.version,
    updated.version,
    "含糊想法不应改写已明确的边界。",
  );
  assert.ok(
    !afterDiscussion.records.some(
      (record) =>
        record.source.runId === speculative.runId &&
        record.kind === "decision" &&
        record.scope === "project",
    ),
    "随口探讨被错误提升为项目决定。",
  );
  assert.equal(runtime.snapshot().conversations.length, 2);
  assert.equal(
    runtime.store
      .inputs(b.runId!)
      .filter((input) => input.id === answer.commandId).length,
    1,
  );
  const savedCount = runtime.snapshot().runs.length;
  await runtime.close();
  runtime = new Runtime(new Store(database), {
    threadOptions: { sandbox: "read-only", approvalPolicy: "never" },
  });
  assert.equal(runtime.snapshot().runs.length, savedCount);
  assert.equal(runtime.snapshot().conversations.length, 2);
  assert.ok(
    runtime
      .snapshot()
      .projectContexts.some((view) =>
        view.records.some(
          (record) =>
            record.id === policy.id && record.version === updated.version,
        ),
      ),
  );
  console.log(
    JSON.stringify({
      phase: "verified",
      cli: "Codex",
      elapsedMs: Date.now() - startedAt,
      conversations: 2,
      runs: savedCount,
      policyVersions: [policy.version, updated.version],
      reply: replies,
      speculativeInputPreservedAsDiscussion: true,
      restoredWithoutExecution: true,
    }),
  );
} finally {
  await runtime.close();
  await rm(directory, { recursive: true, force: true });
}
