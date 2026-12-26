import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import type { RunView } from "../packages/contracts/src/contracts.ts";
import { translateAppText } from "../packages/contracts/src/localization.ts";

const fixture = fileURLToPath(
  new URL("./fixtures/app-server.mjs", import.meta.url),
);
const client = () => new CodexRPC(process.execPath, [fixture]);
async function setup(
  goal: string,
  rpc = client(),
  prepare?: (directory: string) => Promise<void>,
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "selfme-core-"));
  const database = path.join(directory, "state.sqlite");
  const runtime = new Runtime(new Store(database), {
    client: rpc,
    toolInfo: { path: process.execPath, version: "fixture" },
  });
  await runtime.connect();
  const project = await runtime.command({
    type: "project.add",
    path: directory,
  });
  const command = {
    type: "run.start" as const,
    projectId: project.projectId!,
    text: goal,
    commandId: randomUUID(),
  };
  await prepare?.(directory);
  const started = await runtime.command(command);
  const id = started.runId!;
  return {
    runtime,
    directory,
    database,
    id,
    command,
    close: async () => {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
async function until(
  runtime: Runtime,
  id: string,
  predicate: (run: RunView) => boolean,
) {
  const start = Date.now();
  for (;;) {
    const run = runtime.snapshot().runs.find((value) => value.id === id)!;
    if (predicate(run)) return run;
    if (Date.now() - start > 4000)
      throw new Error(`等待状态超时：${run.status} ${run.error ?? ""}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("重复提交只受理一次，重用标识提交不同内容会拒绝", async () => {
  const env = await setup("ordinary");
  try {
    const duplicate = await env.runtime.command(env.command);
    assert.equal(duplicate.runId, env.id);
    assert.equal(env.runtime.snapshot().runs.length, 1);
    await assert.rejects(
      env.runtime.command({ ...env.command, text: "a different goal" }),
      /标识/,
    );
    const run = await until(
      env.runtime,
      env.id,
      (value) => value.status === "completed",
    );
    assert.equal(run.inputs.length, 1);
    assert.equal(run.inputs[0].delivery, "delivered");
  } finally {
    await env.close();
  }
});

test("native end_turn needs a public reply or an actual result in the same turn", async () => {
  for (const [item, expected] of [
    [null, "recoverable"],
    [{ type: "fileChange", status: "completed", changes: [] }, "recoverable"],
    [
      {
        type: "mcpToolCall",
        status: "completed",
        result: { content: [{ type: "text", text: "  " }] },
      },
      "recoverable",
    ],
    [
      {
        type: "mcpToolCall",
        status: "completed",
        result: { isError: true, content: [{ type: "text", text: "Failure" }] },
      },
      "recoverable",
    ],
    [
      {
        type: "mcpToolCall",
        status: "completed",
        result: { content: [{ type: "text", text: "Result" }] },
      },
      "completed",
    ],
    [
      {
        type: "mcpToolCall",
        status: "completed",
        result: {
          content: [
            { type: "content", content: { type: "text", text: "ACP result" } },
          ],
        },
      },
      "completed",
    ],
    [
      {
        type: "dynamicToolCall",
        tool: "Read",
        status: "completed",
        result: { file: { content: "Claude Read result" } },
      },
      "completed",
    ],
    [
      {
        type: "mcpToolCall",
        status: "completed",
        result: {
          content: [{ type: "text", text: "\n\t" }],
          structuredContent: {},
        },
      },
      "recoverable",
    ],
    [
      {
        type: "mcpToolCall",
        status: "completed",
        result: { content: [], structuredContent: { count: 0 } },
      },
      "completed",
    ],
    [
      { type: "mcpToolCall", status: "completed", result: { content: [] } },
      "recoverable",
    ],
    [
      { type: "commandExecution", status: "failed", exitCode: 2 },
      "recoverable",
    ],
    [
      {
        type: "fileChange",
        status: "completed",
        changes: [{ path: "result.txt", kind: { type: "add" }, diff: "+done" }],
      },
      "completed",
    ],
    [
      { type: "commandExecution", status: "completed", exitCode: 0 },
      "completed",
    ],
  ] as const) {
    const rpc = client();
    const env = await setup("hold", rpc);
    try {
      const run = await until(env.runtime, env.id, (r) => !!r.turnId);
      env.runtime.store.putItem(
        env.id,
        "older",
        {
          id: "older-result",
          type: "fileChange",
          status: "completed",
          changes: [{ path: "previous.md" }],
        },
        true,
      );
      if (item)
        rpc.emit("notification", {
          method: "item/completed",
          params: {
            threadId: run.threadId,
            turnId: run.turnId,
            item: { ...item, id: "activity" },
          },
        });
      rpc.emit("notification", {
        method: "turn/completed",
        params: {
          threadId: run.threadId,
          turn: { id: run.turnId, status: "completed", items: [] },
        },
      });
      const ended = await until(env.runtime, env.id, (r) =>
        ["completed", "recoverable", "failed"].includes(r.status),
      );
      assert.equal(ended.status, expected, JSON.stringify(item));
      if (expected === "recoverable")
        assert.match(ended.error!, /未返回可用答复/);
    } finally {
      await env.close();
    }
  }
});
test("a native turn that ends with only tool protocol text leaves its activity available for recovery", async () => {
  const rpc = client();
  const env = await setup("hold", rpc);
  try {
    const run = await until(env.runtime, env.id, (r) => !!r.turnId);
    const binding = { threadId: run.threadId, turnId: run.turnId };
    const complete = (item: object) =>
      rpc.emit("notification", {
        method: "item/completed",
        params: { ...binding, item },
      });
    complete({
      id: "scope-checked",
      type: "mcpToolCall",
      server: "tencent-docs",
      tool: "manage.recent_online_file",
      status: "completed",
    });
    complete({
      id: "progress",
      type: "agentMessage",
      text: "正在核对文件范围。",
      phase: "commentary",
    });
    complete({
      id: "invalid-reply",
      type: "agentMessage",
      phase: "final_answer",
      text: "Try the next query.</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>",
    });
    rpc.emit("notification", {
      method: "turn/completed",
      params: {
        threadId: run.threadId,
        turn: { id: run.turnId, status: "completed", items: [] },
      },
    });
    const stopped = await until(
      env.runtime,
      env.id,
      (r) => r.status === "recoverable",
    );
    assert.equal(stopped.error, "本机 AI 工具结束了本轮，未返回可用答复。");
    assert.equal(
      stopped.items.find((item) => item.id === "scope-checked")?.status,
      "completed",
    );
    assert.equal(
      stopped.items.find((item) => item.id === "invalid-reply")?.text,
      "",
    );
  } finally {
    await env.close();
  }
});

test("a native task summary cannot finish work; resume still presents the real result", async () => {
  const env = await setup(
    "resume-private-reply artifacts",
    client(),
    async (directory) => {
      await mkdir(path.join(directory, "web"));
      await writeFile(path.join(directory, "README.md"), "Field Notes\n");
      await writeFile(
        path.join(directory, "web", "index.html"),
        "<h1>Field Notes</h1>",
      );
      await writeFile(
        path.join(directory, "web", "app.js"),
        "const note = 'Field Notes';",
      );
    },
  );
  try {
    const paused = await until(
      env.runtime,
      env.id,
      (run) => run.status === "recoverable",
    );
    assert.equal(paused.error, "本机 AI 工具结束了本轮，未返回可用答复。");
    assert.equal(paused.summary, "");
    assert.equal(
      paused.items.find((item) => item.id === "resume-internal-summary")?.text,
      "",
    );
    assert.equal(
      paused.items.find((item) => item.id === "resume-check")?.status,
      "completed",
    );
    assert.equal(paused.artifacts?.length ?? 0, 0);
    assert.equal(
      env.runtime.snapshot().conversationCompletions?.[paused.conversationId!],
      undefined,
    );

    await env.runtime.command({
      type: "run.resume",
      runId: env.id,
      commandId: randomUUID(),
    });
    const delivered = await until(
      env.runtime,
      env.id,
      (run) => run.status === "completed",
    );
    assert.notEqual(delivered.turnId, paused.turnId);
    assert.equal(delivered.threadId, paused.threadId);
    assert.equal(delivered.error, null);
    assert.ok(delivered.artifacts?.some((item) => item.kind === "preview"));
    assert.ok(delivered.items.some((item) => item.id === "resume-check"));
    assert.equal(
      delivered.items
        .find((item) => item.id === "artifact-message")
        ?.text.startsWith("成果已准备好。"),
      true,
    );
  } finally {
    await env.close();
  }
});

test("同项目的新对话可开始独立任务，缺少公开答复的旧记录只在原对话等待接续", async () => {
  const env = await setup("ordinary");
  try {
    await until(env.runtime, env.id, (r) => r.status === "completed");
    const original = env.runtime.store.run(env.id);
    // Older installations persisted a native turn's internal-only summary as completed.
    env.runtime.store.putRun({
      ...original,
      handoff: null,
      summary: "<thinking>internal</thinking>",
    });
    const legacy = env.runtime.store.run(env.id);
    assert.equal(legacy.status, "recoverable");
    for (const failure of [
      legacy.error,
      "新的工具会话仍未返回可用答复。可补充下一步要求，或切换工具接续。",
    ]) {
      if (failure !== legacy.error)
        env.runtime.store.putRun({ ...legacy, error: failure });
      const next = await env.runtime.command({
        ...env.command,
        commandId: randomUUID(),
      });
      const completed = await until(
        env.runtime,
        next.runId!,
        (r) => r.status === "completed",
      );
      assert.notEqual(completed.conversationId, legacy.conversationId);
      assert.equal(env.runtime.store.run(legacy.id).turnId, legacy.turnId);
      assert.equal(env.runtime.store.run(legacy.id).status, "recoverable");
    }
  } finally {
    await env.close();
  }
});

test("CLI 提议继续后，外层自动接续完整工作", async () => {
  const env = await setup("continue");
  try {
    const run = await until(
      env.runtime,
      env.id,
      (value) => value.status === "completed",
    );
    assert.equal(run.continuationCount, 1);
    assert.equal(
      run.items.filter((item) => item.type === "commandExecution").length,
      2,
    );
  } finally {
    await env.close();
  }
});

test("完成通知先于请求回应时，不丢接续也不重复发起", async () => {
  const env = await setup("continue early-completion");
  try {
    const run = await until(
      env.runtime,
      env.id,
      (value) => value.status === "completed",
    );
    assert.equal(run.continuationCount, 1);
    assert.equal(
      run.items.filter((item) => item.type === "commandExecution").length,
      2,
    );
    assert.equal(run.inputs[0].delivery, "delivered");
  } finally {
    await env.close();
  }
});

test("重要取舍持久保存，回答后续接，旧答案不能再次应用", async () => {
  const env = await setup("choice");
  try {
    const waiting = await until(
      env.runtime,
      env.id,
      (value) => value.status === "awaiting_input",
    );
    assert.equal(waiting.question?.options.length, 2);
    const oldQuestion = waiting.question!;
    await env.runtime.command({
      type: "run.answer",
      runId: env.id,
      questionId: oldQuestion.id,
      revision: oldQuestion.revision,
      text: "保留两份",
      commandId: randomUUID(),
    });
    const finished = await until(
      env.runtime,
      env.id,
      (value) => value.status === "completed",
    );
    assert.equal(finished.revision, 2);
    assert.equal(finished.inputs.at(-1)?.kind, "answer");
    await assert.rejects(
      env.runtime.command({
        type: "run.answer",
        runId: env.id,
        questionId: oldQuestion.id,
        revision: oldQuestion.revision,
        text: "不同回答",
        commandId: randomUUID(),
      }),
      /选择已变化/,
    );
  } finally {
    await env.close();
  }
});

test("从输入框回答时，回执仍对应原始输入命令，可安全重试", async () => {
  const env = await setup("choice");
  try {
    await until(
      env.runtime,
      env.id,
      (value) => value.status === "awaiting_input",
    );
    const command = {
      type: "run.message" as const,
      runId: env.id,
      text: "保留两份",
      commandId: randomUUID(),
    };
    await env.runtime.command(command);
    await env.runtime.command(command);
    await until(env.runtime, env.id, (value) => value.status === "completed");
    assert.equal(env.runtime.snapshot().runs[0].inputs.length, 2);
  } finally {
    await env.close();
  }
});

test("暂停等待 CLI 实际中断；暂停时补充只入队", async () => {
  const env = await setup("hold");
  try {
    await until(
      env.runtime,
      env.id,
      (value) => value.status === "running" && !!value.turnId,
    );
    await env.runtime.command({
      type: "run.pause",
      runId: env.id,
      commandId: randomUUID(),
    });
    await until(env.runtime, env.id, (value) => value.status === "paused");
    await env.runtime.command({
      type: "run.message",
      runId: env.id,
      text: "先处理保存",
      commandId: randomUUID(),
    });
    const paused = env.runtime.snapshot().runs[0];
    assert.equal(paused.status, "paused");
    assert.equal(paused.inputs.at(-1)?.delivery, "queued");
  } finally {
    await env.close();
  }
});

test("原生请求不会自动批准；回答后才返回给 CLI", async () => {
  const env = await setup("approval");
  try {
    const pending = await until(
      env.runtime,
      env.id,
      (value) => value.prompts.length === 1,
    );
    assert.equal(pending.status, "running");
    assert.equal(
      pending.items.some((item) => item.command === "node --test"),
      false,
    );
    const promptId = pending.prompts[0].id;
    await env.runtime.command({
      type: "prompt.answer",
      runId: env.id,
      promptId,
      decision: "accept",
      commandId: randomUUID(),
    });
    await until(env.runtime, env.id, (value) => value.status === "completed");
    await assert.rejects(
      env.runtime.command({
        type: "prompt.answer",
        runId: env.id,
        promptId,
        decision: "accept",
        commandId: randomUUID(),
      }),
      /失效/,
    );
  } finally {
    await env.close();
  }
});

test("授权等待期间变更方向，会取消旧请求并重新判断", async () => {
  const env = await setup("approval");
  try {
    const pending = await until(
      env.runtime,
      env.id,
      (value) => value.prompts.length === 1,
    );
    const promptId = pending.prompts[0].id;
    await env.runtime.command({
      type: "run.message",
      runId: env.id,
      text: "这轮先只看文件，暂不执行之前的命令",
      commandId: randomUUID(),
    });
    const run = await until(
      env.runtime,
      env.id,
      (value) => value.status === "completed",
    );
    assert.equal(run.revision, 2);
    assert.equal(run.prompts.length, 0);
    await assert.rejects(
      env.runtime.command({
        type: "prompt.answer",
        runId: env.id,
        promptId,
        decision: "accept",
        commandId: randomUUID(),
      }),
      /失效/,
    );
  } finally {
    await env.close();
  }
});

test("重新打开保留状态，但不会自动启动新的 CLI 工作", async () => {
  const env = await setup("hold");
  await until(
    env.runtime,
    env.id,
    (value) => value.status === "running" && !!value.turnId,
  );
  await env.runtime.close();
  const reopened = new Runtime(new Store(env.database));
  try {
    const run = reopened.snapshot().runs[0];
    assert.ok(["paused", "recoverable"].includes(run.status));
    assert.equal(run.inputs[0].text, "hold");
    assert.ok(run.threadId);
    assert.equal(reopened.snapshot().tool.status, "connecting");
  } finally {
    await reopened.close();
    await rm(env.directory, { recursive: true, force: true });
  }
});

test("数据变更与事件共同提交，失败后共同回滚", () => {
  const store = new Store(":memory:");
  try {
    assert.throws(
      () =>
        store.transaction(() => {
          store.putProject({
            id: randomUUID(),
            path: "/sample",
            name: "Sample",
            createdAt: new Date().toISOString(),
          });
          store.event(null, "example", {});
          throw new Error("injected failure");
        }),
      /injected/,
    );
    assert.equal(store.projects().length, 0);
    assert.equal(store.sequence(), 0);
  } finally {
    store.close();
  }
});

test("执行已受理但回应丢失时，停止自有连接并等待核对，不发起第二份工作", async () => {
  class ShortTimeoutClient extends CodexRPC {
    override request<T = unknown>(
      method: string,
      params: unknown,
      timeoutMs?: number,
    ): Promise<T> {
      return super.request(
        method,
        params,
        method === "turn/start" ? 90 : timeoutMs,
      );
    }
  }
  const rpc = new ShortTimeoutClient(process.execPath, [fixture]);
  const env = await setup("lost-ack", rpc);
  try {
    const run = await until(
      env.runtime,
      env.id,
      (value) => value.status === "recoverable",
    );
    assert.match(run.error ?? "", /未及时回应/);
    assert.equal(
      run.items.filter((item) => item.type === "commandExecution").length,
      1,
    );
    const title = "核对" + "研".repeat(36) + "🧭更多内容";
    const shortTitle = "核对" + "研".repeat(36) + "🧭…";
    await env.runtime.command({
      type: "conversation.rename",
      commandId: randomUUID(),
      conversationId: run.conversationId!,
      title,
    });
    await assert.rejects(
      env.runtime.command({ ...env.command, commandId: randomUUID() }),
      (error: Error) => {
        assert.equal(
          error.message,
          `请先回到对话「${shortTitle}」，核对上一项任务的执行结果，再开始新任务。`,
        );
        assert.equal(
          translateAppText(error.message, "en"),
          `Open the conversation “${shortTitle}” and check the earlier task’s outcome before starting a new task.`,
        );
        return true;
      },
    );
    await env.runtime.command({
      type: "conversation.archive",
      commandId: randomUUID(),
      conversationId: run.conversationId!,
      archived: true,
    });
    await assert.rejects(
      env.runtime.command({ ...env.command, commandId: randomUUID() }),
      {
        message: `对话「${shortTitle}」中有一项任务待核对。请先从「已归档」恢复该对话，查看任务进展。`,
      },
    );
    assert.equal(env.runtime.snapshot().runs.length, 1);
    assert.equal(env.runtime.store.run(run.id).status, "recoverable");
    await env.runtime.command({
      type: "conversation.delete",
      commandId: randomUUID(),
      conversationId: run.conversationId!,
    });
    const next = await env.runtime.command({
      ...env.command,
      text: "ordinary",
      commandId: randomUUID(),
    });
    await until(
      env.runtime,
      next.runId!,
      (value) => value.status === "completed",
    );
    assert.equal(env.runtime.store.run(run.id).status, "recoverable");
  } finally {
    await env.close();
  }
});

test("连接初始化期间退出会等请求收尾，重复退出也不访问已关闭数据库", async () => {
  class SlowConnectClient extends CodexRPC {
    override async connect(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 30));
      await super.connect();
    }
  }
  const runtime = new Runtime(new Store(":memory:"), {
    client: new SlowConnectClient(process.execPath, [fixture]),
    toolInfo: { path: process.execPath, version: "fixture" },
  });
  const connection = runtime.connect();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const shutdown = runtime.close();
  await Promise.allSettled([connection, shutdown]);
  await runtime.close();
  await assert.rejects(runtime.command({ type: "snapshot" }), /退出/);
});

test("长 Unicode 输出保留原文，快照明确标记截取并能读取完整内容", async () => {
  const env = await setup("ordinary");
  try {
    await until(env.runtime, env.id, (value) => value.status === "completed");
    const output = "🧭".repeat(70000);
    env.runtime.store.putItem(env.id, "turn-output", {
      id: "large-output",
      type: "commandExecution",
      status: "inProgress",
      aggregatedOutput: output,
    });
    const preview = env.runtime
      .snapshot()
      .runs[0].items.find((item) => item.id === "large-output")!;
    assert.equal(preview.truncated, true);
    assert.equal(Array.from(preview.text).length, 65536);
    const full = await env.runtime.command({
      type: "item.read",
      runId: env.id,
      itemId: "large-output",
    });
    assert.equal(full.item?.text, output);
    assert.equal(full.item?.truncated, false);
    env.runtime.store.appendText(
      env.id,
      "turn-output",
      "large-output",
      "commandExecution",
      "新进展",
    );
    assert.equal(
      env.runtime.store.item(env.id, "large-output").totalLength,
      70003,
    );
  } finally {
    await env.close();
  }
});

test("无法处理的原生通知会关闭自有执行连接，不能只改界面状态后继续运行", async () => {
  const rpc = client();
  const env = await setup("invalid-event", rpc);
  try {
    await until(env.runtime, env.id, (run) => run.status === "recoverable");
    assert.equal(env.runtime.snapshot().tool.status, "unavailable");
    await assert.rejects(
      rpc.request("account/read", { refreshToken: false }),
      /尚未连接/,
    );
  } finally {
    await env.close();
  }
});

test("浏览器原生请求必须有有效回答，错误选项不送入工具", async () => {
  const env = await setup("browser");
  try {
    const pending = await until(
      env.runtime,
      env.id,
      (run) => run.prompts.length === 1,
    );
    const prompt = pending.prompts[0];
    assert.equal(prompt.title, "界面操作需要你确认");
    await assert.rejects(
      env.runtime.command({
        type: "prompt.answer",
        runId: env.id,
        promptId: prompt.id,
        commandId: randomUUID(),
        decision: "accept",
        content: { access: "all" },
      }),
      /不符合/,
    );
    assert.equal(env.runtime.snapshot().runs[0].prompts.length, 1);
    await env.runtime.command({
      type: "prompt.answer",
      runId: env.id,
      promptId: prompt.id,
      commandId: randomUUID(),
      decision: "accept",
      content: { access: "once" },
    });
    await until(env.runtime, env.id, (run) => run.status === "completed");
  } finally {
    await env.close();
  }
});

test("成果登记与查看不重放任务，应用重开后显式启动本机预览", async () => {
  const env = await setup("artifacts", client(), async (directory) => {
    await writeFile(path.join(directory, "README.md"), "# 项目说明\n");
    await mkdir(path.join(directory, "web"));
    await writeFile(
      path.join(directory, "web", "index.html"),
      "<!doctype html><h1>local artifact</h1>",
    );
  });
  let reopened: Runtime | undefined;
  try {
    const run = await until(
      env.runtime,
      env.id,
      (value) => value.status === "completed",
    );
    assert.equal(run.artifacts?.length, 3);
    assert.equal(run.access?.sandbox, "workspace-write");
    const preview = run.artifacts!.find((item) => item.kind === "preview")!;
    const first = await env.runtime.command({
      type: "artifact.open",
      runId: run.id,
      artifactId: preview.id,
    });
    assert.equal(first.resource?.kind, "web");
    if (first.resource?.kind !== "web") throw new Error("missing preview");
    assert.match(
      await (await fetch(first.resource.url)).text(),
      /local artifact/,
    );
    const original = env.runtime
      .snapshot()
      .runs.find((value) => value.id === run.id)!;
    const stopped = await env.runtime.command({
      type: "artifact.service",
      runId: run.id,
      artifactId: preview.id,
      action: "stop",
    });
    assert.equal(stopped.resource?.kind, "web");
    assert.equal(
      stopped.resource?.kind === "web" && stopped.resource.service?.state,
      "stopped",
    );
    const viewing = await env.runtime.command({
      type: "artifact.open",
      runId: run.id,
      artifactId: preview.id,
    });
    assert.equal(
      viewing.resource?.kind === "web" && viewing.resource.service?.state,
      "stopped",
    );
    await assert.rejects(fetch(first.resource.url));
    assert.equal(
      env.runtime.snapshot().runs.find((value) => value.id === run.id)!.status,
      "completed",
    );
    assert.equal(
      env.runtime.snapshot().runs.find((value) => value.id === run.id)!
        .itemCount,
      original.itemCount,
    );
    await env.runtime.command({
      type: "artifact.service",
      runId: run.id,
      artifactId: preview.id,
      action: "start",
    });
    await env.runtime.close();
    reopened = new Runtime(new Store(env.database));
    const before = reopened.snapshot().runs[0].updatedAt;
    const oldLink = await reopened.command({
      type: "resource.open",
      projectId: run.projectId,
      href: first.resource.url,
    });
    assert.equal(oldLink.resource?.kind, "web");
    if (oldLink.resource?.kind !== "web")
      throw new Error("missing restored historical URL");
    assert.equal(oldLink.resource.service?.state, "stopped");
    await assert.rejects(fetch(oldLink.resource.url));
    assert.equal(reopened.snapshot().runs[0].updatedAt, before);
    const recovered = await reopened.command({
      type: "artifact.service",
      runId: run.id,
      artifactId: preview.id,
      action: "start",
    });
    assert.equal(recovered.resource?.kind, "web");
    const restored = await reopened.command({
      type: "artifact.open",
      runId: run.id,
      artifactId: preview.id,
    });
    if (restored.resource?.kind !== "web")
      throw new Error("missing restored preview");
    assert.equal((await fetch(restored.resource.url)).status, 200);
    const readme = await reopened.command({
      type: "resource.open",
      projectId: run.projectId,
      href: run.artifacts!.find((item) => item.kind === "file")!.path!,
    });
    assert.equal(readme.resource?.kind, "markdown");
  } finally {
    await reopened?.close();
    await env.close();
  }
});

test("连续发起不同工作时，原生事件和授权请求不会串入已结束的工作", async () => {
  const env = await setup("ordinary");
  try {
    const previous = await until(
      env.runtime,
      env.id,
      (run) => run.status === "completed",
    );
    const started = await env.runtime.command({
      type: "run.start",
      projectId: previous.projectId,
      text: "approval",
      commandId: randomUUID(),
    });
    const next = await until(
      env.runtime,
      started.runId!,
      (run) => run.prompts.length === 1,
    );
    assert.notEqual(previous.threadId, next.threadId);
    assert.equal(
      env.runtime.snapshot().runs.find((run) => run.id === previous.id)?.prompts
        .length,
      0,
    );
    const prompt = next.prompts[0];
    const once = prompt.choices?.find((choice) => choice.kind === "once");
    assert.ok(once);
    await assert.rejects(
      env.runtime.command({
        type: "prompt.answer",
        runId: next.id,
        promptId: prompt.id,
        commandId: randomUUID(),
        decisionKey: "unknown",
      }),
      /支持的操作/,
    );
    await env.runtime.command({
      type: "prompt.answer",
      runId: next.id,
      promptId: prompt.id,
      commandId: randomUUID(),
      decisionKey: once.key,
    });
    await until(env.runtime, next.id, (run) => run.status === "completed");
    assert.equal(
      env.runtime.snapshot().runs.find((run) => run.id === previous.id)
        ?.updatedAt,
      previous.updatedAt,
    );
  } finally {
    await env.close();
  }
});

test("turn级文件观察补齐shell产物，同时保留原生变化的唯一来源", async () => {
  const env = await setup("execution-workflow-ui");
  try {
    const waiting = await until(
        env.runtime,
        env.id,
        (run) => run.prompts.length > 0,
      ),
      prompt = waiting.prompts[0];
    const once = prompt.choices?.find((choice) => choice.kind === "once");
    assert.ok(once);
    await env.runtime.command({
      type: "prompt.answer",
      runId: env.id,
      promptId: prompt.id,
      commandId: randomUUID(),
      decision: "accept",
      decisionKey: once.key,
    });
    const completed = await until(
      env.runtime,
      env.id,
      (run) => run.status === "completed",
    );
    const items = env.runtime.store.items(env.id, true),
      observed = items.filter((item) =>
        item.id.startsWith("selfme-observed-files:"),
      );
    assert.equal(observed.length, 1);
    const evidence = JSON.parse(observed[0].details);
    assert.equal(evidence.source, "selfme.fileObservation");
    assert.equal(evidence.observation.source, "filesystem-comparison");
    assert.equal(observed[0].turnId, completed.turnId);
    assert.equal(evidence.changes.length, 1);
    assert.equal(
      evidence.changes[0].path,
      path.join(await realpath(env.directory), "web/index.html"),
    );
    assert.equal(evidence.changes[0].operation, "create");
    assert.match(evidence.changes[0].content, /<h1>Field Notes<\/h1>/);
    assert.equal(
      evidence.changes.some((entry: { path: string }) =>
        entry.path.endsWith("src/export.ts"),
      ),
      false,
    );
    assert.equal(
      items.filter((item) => item.id === "workflow-files").length,
      1,
    );
    assert.equal(
      completed.artifacts?.find((artifact) => artifact.kind === "preview")
        ?.sourceItemId,
      "workflow-present",
    );
  } finally {
    await env.close();
  }
});

test("归档历史保留只读成果，恢复项目后才能管理静态预览且不重跑开发", async () => {
  const env = await setup("artifacts", client(), async (directory) => {
    await writeFile(path.join(directory, "README.md"), "# archived result\n");
    await mkdir(path.join(directory, "web"));
    await writeFile(
      path.join(directory, "web/index.html"),
      "<!doctype html><h1>archived preview</h1>",
    );
  });
  let reopened: Runtime | undefined;
  try {
    const run = await until(
        env.runtime,
        env.id,
        (value) => value.status === "completed",
      ),
      artifact = run.artifacts!.find((value) => value.kind === "preview")!;
    await env.runtime.command({
      type: "project.archive",
      projectId: run.projectId,
      archived: true,
      commandId: randomUUID(),
    });
    await env.runtime.close();
    reopened = new Runtime(new Store(env.database));
    const before = reopened
      .snapshot()
      .runs.find((value) => value.id === run.id)!;
    const view = await reopened.command({
      type: "artifact.open",
      runId: run.id,
      artifactId: artifact.id,
    });
    assert.equal(
      view.resource?.kind === "web" && view.resource.service?.state,
      "stopped",
    );
    for (const action of ["start", "stop"] as const)
      await assert.rejects(
        reopened.command({
          type: "artifact.service",
          runId: run.id,
          artifactId: artifact.id,
          action,
        }),
        /归档/,
      );
    await reopened.command({
      type: "project.archive",
      projectId: run.projectId,
      archived: false,
      commandId: randomUUID(),
    });
    const restored = await reopened.command({
      type: "artifact.service",
      runId: run.id,
      artifactId: artifact.id,
      action: "start",
    });
    assert.equal(restored.resource?.kind, "web");
    if (restored.resource?.kind !== "web")
      throw Error("Missing archived preview");
    assert.equal(restored.resource.service?.state, "running");
    assert.match(
      await (await fetch(restored.resource.url)).text(),
      /archived preview/,
    );
    const after = reopened
      .snapshot()
      .runs.find((value) => value.id === run.id)!;
    assert.equal(after.status, "completed");
    assert.equal(after.updatedAt, before.updatedAt);
    assert.equal(after.itemCount, before.itemCount);
    assert.equal(after.continuationCount, before.continuationCount);
    const document = run.artifacts!.find((value) => value.kind === "file")!;
    await assert.rejects(
      reopened.command({
        type: "artifact.service",
        runId: run.id,
        artifactId: document.id,
        action: "start",
      }),
      /没有可管理/,
    );
  } finally {
    await reopened?.close();
    await env.close();
  }
});

test("退出重开不自动观察或执行，明确接续先保留已落盘文件变化且不重复原生证据", async () => {
  const env = await setup("hold", client(), async (directory) => {
    await writeFile(
      path.join(directory, "source.ts"),
      "private baseline before\n",
    );
    await writeFile(path.join(directory, "native.ts"), "before\n");
    await writeFile(path.join(directory, "failed-native.ts"), "before\n");
  });
  let reopened: Runtime | undefined;
  try {
    const running = await until(
      env.runtime,
      env.id,
      (run) => run.status === "running" && !!run.turnId,
    );
    const oldTurnId = running.turnId!;
    assert.equal(
      JSON.stringify(env.runtime.snapshot()).includes(
        "private baseline before",
      ),
      false,
      "Private baselines do not enter a UI snapshot.",
    );
    await writeFile(
      path.join(env.directory, "source.ts"),
      "after interruption\n",
    );
    await writeFile(
      path.join(env.directory, "new.ts"),
      "export const saved = true;\n",
    );
    await writeFile(path.join(env.directory, "native.ts"), "after\n");
    await writeFile(path.join(env.directory, "failed-native.ts"), "after\n");
    env.runtime.store.putItem(
      env.id,
      oldTurnId,
      {
        id: "failed-native-before-shutdown",
        type: "fileChange",
        status: "failed",
        changes: [
          {
            path: "failed-native.ts",
            kind: { type: "update" },
            diff: "@@ -1 +1 @@\n-before\n+after\n",
          },
        ],
      },
      true,
    );
    env.runtime.store.putItem(
      env.id,
      oldTurnId,
      {
        id: "native-before-shutdown",
        type: "fileChange",
        status: "completed",
        changes: [
          {
            path: "native.ts",
            kind: { type: "update" },
            diff: "@@ -1 +1 @@\n-before\n+after\n",
          },
        ],
      },
      true,
    );
    const checkpoint = env.runtime.store.fileObservationCheckpoint(env.id) as {
      id: string;
      turnId: string;
    };
    assert.equal(checkpoint.turnId, oldTurnId);
    await env.runtime.close();
    reopened = new Runtime(new Store(env.database), {
      client: client(),
      toolInfo: { path: process.execPath, version: "fixture" },
    });
    assert.equal(
      reopened.store
        .items(env.id, true)
        .some((item) => item.id.startsWith("selfme-recovered-files:")),
      false,
    );
    assert.equal(reopened.snapshot().runs[0].status, "recoverable");
    await reopened.command({
      type: "run.resume",
      runId: env.id,
      commandId: randomUUID(),
    });
    await until(reopened, env.id, (run) =>
      run.items.some(
        (item) => item.id === "selfme-recovered-files:" + checkpoint.id,
      ),
    );
    const records = reopened.store.items(env.id, true),
      recovered = records.find(
        (item) => item.id === "selfme-recovered-files:" + checkpoint.id,
      )!;
    assert.equal(recovered.turnId, oldTurnId);
    const evidence = JSON.parse(recovered.details);
    assert.equal(evidence.source, "selfme.fileObservation");
    assert.equal(evidence.observation.recovered, true);
    assert.equal(evidence.observation.checkpointId, checkpoint.id);
    assert.equal(evidence.changes.length, 3);
    assert.equal(
      evidence.changes.some((change: { path: string }) =>
        change.path.endsWith("failed-native.ts"),
      ),
      true,
    );
    assert.equal(
      evidence.changes.some(
        (change: { path: string }) =>
          path.basename(change.path) === "native.ts",
      ),
      false,
    );
    assert.equal(
      evidence.changes.find((change: { path: string }) =>
        change.path.endsWith("new.ts"),
      ).content,
      "export const saved = true;\n",
    );
    assert.match(
      evidence.changes.find((change: { path: string }) =>
        change.path.endsWith("source.ts"),
      ).diff,
      /-private baseline before/,
    );
    assert.equal(
      records.find((item) => item.type === "commandExecution")?.type,
      "commandExecution",
    );
    assert.equal(records.filter((item) => item.id === recovered.id).length, 1);
    await until(
      reopened,
      env.id,
      (run) =>
        run.status === "running" &&
        !!run.turnId &&
        (reopened!.store.fileObservationCheckpoint(env.id) as { id?: string })
          ?.id !== checkpoint.id,
    );
    await reopened.command({
      type: "run.pause",
      runId: env.id,
      commandId: randomUUID(),
    });
    await until(reopened, env.id, (run) => run.status === "paused");
    assert.equal(
      reopened.store
        .items(env.id, true)
        .filter((item) => item.id === recovered.id).length,
      1,
    );
  } finally {
    await reopened?.close();
    await env.close();
  }
});

test("未完成或失败的原生fileChange不遮挡独立文件观察，只有完成证据去重", async () => {
  const states = ["failed", "declined", "inProgress", "completed"] as const;
  const env = await setup("hold", client(), async (directory) => {
    for (const state of states)
      await writeFile(path.join(directory, state + ".ts"), "before\n");
  });
  try {
    const run = await until(
      env.runtime,
      env.id,
      (value) => value.status === "running" && !!value.turnId,
    );
    for (const status of states) {
      await writeFile(path.join(env.directory, status + ".ts"), "after\n");
      env.runtime.store.putItem(
        env.id,
        run.turnId!,
        {
          id: "native-" + status,
          type: "fileChange",
          status,
          changes: [
            {
              path: status + ".ts",
              kind: { type: "update" },
              diff: "@@ -1 +1 @@\n-before\n+after\n",
            },
          ],
        },
        status !== "inProgress",
      );
    }
    await env.runtime.command({
      type: "run.pause",
      runId: env.id,
      commandId: randomUUID(),
    });
    await until(env.runtime, env.id, (value) => value.status === "paused");
    const observed = env.runtime.store
      .items(env.id, true)
      .find((item) => item.id.startsWith("selfme-observed-files:"))!;
    assert.ok(observed);
    const details = JSON.parse(observed.details);
    assert.deepEqual(
      details.changes
        .map((change: { path: string }) => path.basename(change.path))
        .sort(),
      ["declined.ts", "failed.ts", "inProgress.ts"].sort(),
    );
    for (const status of states)
      assert.equal(
        env.runtime.store.item(env.id, "native-" + status).status,
        status,
      );
  } finally {
    await env.close();
  }
});

test("接续时过期范围的checkpoint不用于推断当前文件变化", async () => {
  const env = await setup("hold");
  let reopened: Runtime | undefined;
  try {
    await until(
      env.runtime,
      env.id,
      (run) => run.status === "running" && !!run.turnId,
    );
    const saved = env.runtime.store.fileObservationCheckpoint(env.id) as {
      id: string;
      executionEpoch: number;
    };
    await env.runtime.close();
    const store = new Store(env.database);
    store.putFileObservationCheckpoint(env.id, {
      ...saved,
      executionEpoch: saved.executionEpoch + 1,
    });
    await writeFile(
      path.join(env.directory, "outside-checkpoint.ts"),
      "new content\n",
    );
    reopened = new Runtime(store, {
      client: client(),
      toolInfo: { path: process.execPath, version: "fixture" },
    });
    await reopened.command({
      type: "run.resume",
      runId: env.id,
      commandId: randomUUID(),
    });
    await until(
      reopened,
      env.id,
      (run) =>
        run.status === "running" &&
        !!run.turnId &&
        (reopened!.store.fileObservationCheckpoint(env.id) as { id?: string })
          ?.id !== saved.id,
    );
    assert.equal(
      reopened.store
        .items(env.id, true)
        .some((item) => item.id === "selfme-recovered-files:" + saved.id),
      false,
    );
    await reopened.command({
      type: "run.pause",
      runId: env.id,
      commandId: randomUUID(),
    });
    await until(reopened, env.id, (run) => run.status === "paused");
  } finally {
    await reopened?.close();
    await env.close();
  }
});

test("历史执行epoch变更后只能查看成果，不能启停其服务", async () => {
  const env = await setup("artifacts", client(), async (directory) => {
    await writeFile(path.join(directory, "README.md"), "# result\n");
    await mkdir(path.join(directory, "web"));
    await writeFile(
      path.join(directory, "web/index.html"),
      "<!doctype html><h1>result</h1>",
    );
  });
  try {
    const run = await until(
        env.runtime,
        env.id,
        (run) => run.status === "completed",
      ),
      artifact = run.artifacts!.find((item) => item.kind === "preview")!;
    const conversation = env.runtime.store.conversation(
      run.conversationId ?? run.id,
    );
    env.runtime.store.putConversation({
      ...conversation,
      executionEpoch: (conversation.executionEpoch ?? 0) + 1,
    });
    const before = env.runtime.snapshot().runs[0];
    assert.equal(
      (
        await env.runtime.command({
          type: "artifact.open",
          runId: env.id,
          artifactId: artifact.id,
        })
      ).resource?.kind,
      "web",
    );
    for (const action of ["start", "stop"] as const)
      await assert.rejects(
        env.runtime.command({
          type: "artifact.service",
          runId: env.id,
          artifactId: artifact.id,
          action,
        }),
        /原来的项目|只能查阅/,
      );
    assert.equal(env.runtime.snapshot().runs[0].updatedAt, before.updatedAt);
  } finally {
    await env.close();
  }
});
