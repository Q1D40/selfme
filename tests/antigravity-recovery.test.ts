import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Store } from "../packages/engine/src/store.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { AntigravityClient } from "../packages/engine/src/antigravity/client.ts";
import { AntigravityConnection } from "../packages/engine/src/antigravity/connection.ts";
import { AntigravityRequestError } from "../packages/engine/src/antigravity/errors.ts";
import { NativeSessionUnavailable } from "../packages/engine/src/native-session.ts";
import type { Conversation, Run } from "../packages/contracts/src/contracts.ts";

const fixture = path.resolve("tests/fixtures/antigravity-acp-protocol.mjs");
async function until(fn: () => unknown) {
  const end = Date.now() + 7000;
  while (!fn()) {
    assert.ok(Date.now() < end, "Timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("upgrading a Gemini conversation preserves public work and starts Antigravity without the retired native bindings", async () => {
  const f = await setup();
  let store = new Store(f.database);
  let runtime: Runtime | undefined;
  const stamp = new Date().toISOString();
  const projectId = randomUUID();
  const conversationId = randomUUID();
  const runId = randomUUID();
  const legacyId = "gemini:" + randomUUID();
  try {
    store.putProject({
      id: projectId,
      name: "Notes",
      path: f.cwd,
      directories: [f.cwd],
      createdAt: stamp,
    });
    store.putConversation({
      id: conversationId,
      projectId,
      scopeId: projectId,
      cwd: f.cwd,
      title: "Saved discussion",
      threadId: legacyId,
      toolId: "gemini",
      createdAt: stamp,
      updatedAt: stamp,
      nativeSessions: { gemini: legacyId, claude: "claude:kept" },
    } as unknown as Conversation);
    store.putRun({
      id: runId,
      projectId,
      conversationId,
      cwd: f.cwd,
      toolId: "gemini",
      threadId: legacyId,
      turnId: "old-turn",
      goal: "Keep a record of the original goal",
      revision: 1,
      status: "running",
      summary: "Previously saved result",
      error: null,
      continuationCount: 0,
      emptyContinuations: 0,
      question: null,
      prompts: [],
      handoff: null,
      createdAt: stamp,
      updatedAt: stamp,
    } as unknown as Run);
    store.putItem(
      runId,
      "old-turn",
      {
        id: "old-reply",
        type: "agentMessage",
        text: "Original public reply",
        status: "completed",
      },
      true,
    );
    store.putPreference("agent.default", "gemini");
    store.db.exec("PRAGMA user_version=4");
    store.close();
    store = new Store(f.database);
    const conversation = store.conversation(conversationId);
    assert.equal(conversation.toolId, "antigravity");
    assert.equal(conversation.threadId, null);
    assert.deepEqual(conversation.nativeSessions, { claude: "claude:kept" });
    assert.equal(store.run(runId).retiredTool, "Gemini CLI");
    assert.equal(store.run(runId).status, "failed");
    assert.equal(store.items(runId)[0].text, "Original public reply");
    assert.equal(store.preference("agent.default"), "antigravity");
    runtime = new Runtime(store, {
      workspaceRoot: f.managed,
      antigravityClient: f.make(store),
      antigravityToolInfo: { path: process.execPath, version: "1.5.17" },
    });
    await assert.rejects(
      runtime.command({ type: "run.resume", runId, commandId: randomUUID() }),
      /CLI 已停用/,
    );
    const next = await runtime.command({
      type: "conversation.message",
      conversationId,
      text: "Continue with the replacement adapter",
      commandId: randomUUID(),
    });
    await until(() => store.run(next.runId!).status === "completed");
    assert.match(store.run(next.runId!).threadId!, /^antigravity:/);
    assert.equal(
      store.conversation(conversationId).nativeSessions?.claude,
      "claude:kept",
    );
  } finally {
    if (runtime) await runtime.close();
    else store.close();
    await rm(f.root, { recursive: true, force: true });
  }
});
async function setup() {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-antigravity-recovery-")),
  );
  const managed = path.join(root, "workspaces"),
    cwd = path.join(managed, randomUUID()),
    database = path.join(root, "state.sqlite");
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const launches: string[] = [];
  const make = (store: Store) =>
    new AntigravityClient(process.execPath, {
      store,
      managedWorkspaceRoot: managed,
      connection: (exe, args, dir) => {
        launches.push(dir);
        return new AntigravityConnection(
          exe,
          [fixture, ...args, "--fixture-store", path.join(root, "native")],
          dir,
        );
      },
    });
  return {
    root,
    managed,
    cwd,
    database,
    launches,
    make,
    nativeFile: (id: string) =>
      path.join(root, "native", id.slice("antigravity:".length) + ".json"),
  };
}

test("native internal errors preserve their useful detail and method without copying requests or credentials", () => {
  const id = randomUUID();
  const native = new AntigravityRequestError("session/load", {
    code: -32603,
    message: "Internal error",
    data: {
      details: `Invalid session identifier "${id}".`,
      request: { headers: { Authorization: "private-header" } },
    },
  });
  assert.equal(native.code, -32603);
  assert.equal(native.isMissingSession(id), true);
  assert.equal(native.isMissingSession(randomUUID()), false);
  assert.match(native.message, /Invalid session identifier/);
  assert.ok(!JSON.stringify(native).includes("private-header"));
  assert.equal(
    new AntigravityRequestError("session/prompt", {
      code: -32603,
      message: "Internal error",
      data: { details: native.detail },
    }).isMissingSession(id),
    false,
  );
  const auth = new AntigravityRequestError("session/prompt", {
    message: "Internal error",
    data: {
      error: {
        message:
          "Request failed: Authorization: Bearer abcdef123456 API_KEY=sk-sensitive123456 https://user:password@example.test/v1?key=private-token",
      },
      headers: { Secret: "do-not-copy" },
    },
  });
  for (const secret of [
    "abcdef123456",
    "sk-sensitive123456",
    "password@",
    "private-token",
    "do-not-copy",
  ])
    assert.ok(
      !auth.message.includes(secret) && !JSON.stringify(auth).includes(secret),
    );
  assert.match(auth.message, /Request failed/);
});

test("an idle compatible Antigravity session resumes in its existing process even if disk history is unavailable", async () => {
  const f = await setup(),
    store = new Store(f.database),
    client = f.make(store);
  let restored: AntigravityClient | undefined;
  try {
    await client.connect();
    const params = {
      cwd: f.cwd,
      model: "antigravity-fixture-flash",
      config: { "sandbox_workspace_write.writable_roots": [f.cwd] },
    };
    const start = await client.request<{ thread: { id: string } }>(
      "thread/start",
      params,
    );
    await rm(f.nativeFile(start.thread.id));
    const count = f.launches.length;
    const resumed = await client.request<{
      thread: { id: string };
      nativeMode: string;
    }>("thread/resume", {
      ...params,
      threadId: start.thread.id,
      nativePermissionMode: "plan",
    });
    assert.equal(resumed.thread.id, start.thread.id);
    assert.equal(resumed.nativeMode, "plan");
    assert.equal(f.launches.length, count);
    let completed = false;
    client.on("notification", (n) => {
      if (n.method === "turn/completed") completed = true;
    });
    await client.request("turn/start", {
      threadId: start.thread.id,
      input: [{ type: "text", text: "continue without replacing the process" }],
    });
    await until(() => completed);
    await client.close();
    restored = f.make(store);
    await restored.connect();
    assert.equal(
      (
        await restored.request<{ thread: { id: string } }>("thread/resume", {
          ...params,
          threadId: start.thread.id,
        })
      ).thread.id,
      start.thread.id,
    );
  } finally {
    await client.close();
    await restored?.close();
    store.close();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("startup tool or directory changes still reload Antigravity instead of retaining stale native capabilities", async () => {
  const f = await setup(),
    store = new Store(f.database),
    client = f.make(store);
  try {
    await client.connect();
    const start = await client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd: f.cwd },
    );
    const count = f.launches.length;
    await client.request("thread/resume", {
      cwd: f.cwd,
      threadId: start.thread.id,
      dynamicTools: [
        {
          name: "new_tool",
          description: "new tool",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    assert.equal(f.launches.length, count + 1);
    await client.close();
    await rm(f.nativeFile(start.thread.id));
    const next = f.make(store);
    try {
      await next.connect();
      await assert.rejects(
        next.request("thread/resume", {
          cwd: f.cwd,
          threadId: start.thread.id,
        }),
        (error: unknown) =>
          error instanceof NativeSessionUnavailable &&
          error.threadId === start.thread.id,
      );
    } finally {
      await next.close();
    }
  } finally {
    await client.close();
    store.close();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("missing native history pauses before inference; explicit recovery preserves public history and other CLI bindings across restart", async () => {
  const f = await setup();
  let store = new Store(f.database),
    client = f.make(store);
  const makeRuntime = () =>
    new Runtime(store, {
      antigravityClient: client,
      antigravityToolInfo: { path: process.execPath, version: "1.5.17" },
      workspaceRoot: f.managed,
    });
  let runtime = makeRuntime();
  try {
    await runtime.command({ type: "tool.select", id: "antigravity" });
    const first = await runtime.command({
      type: "conversation.start",
      text: "Remember the original project intention",
      commandId: randomUUID(),
    });
    await until(() => store.run(first.runId!).status === "completed");
    const id = store.run(first.runId!).threadId!;
    const c = store.conversation(first.conversationId!);
    store.putConversation({
      ...c,
      nativeSessions: {
        ...c.nativeSessions,
        claude: "claude:preserved-other-cli",
      },
    });
    await client.close();
    await rm(f.nativeFile(id));
    await client.connect();
    const second = await runtime.command({
      type: "conversation.message",
      conversationId: c.id,
      text: "Continue the original intention",
      commandId: randomUUID(),
    });
    await until(() => store.run(second.runId!).status === "recoverable");
    let run = store.run(second.runId!);
    assert.equal(run.nativeSessionIssue?.threadId, id);
    assert.match(run.error!, /本机已找不到/);
    assert.equal(run.turnId, null);
    assert.equal(store.inputs(run.id).at(-1)?.delivery, "queued");
    assert.equal(store.run(first.runId!).status, "completed");
    await assert.rejects(
      runtime.command({
        type: "run.resume",
        runId: run.id,
        commandId: randomUUID(),
      }),
      /先确认重新接续/,
    );
    await assert.rejects(
      runtime.command({
        type: "run.session.recover",
        runId: run.id,
        threadId: "antigravity:wrong-session",
        commandId: randomUUID(),
      }),
      /状态已变化/,
    );
    const recover = {
      type: "run.session.recover" as const,
      runId: run.id,
      threadId: id,
      commandId: randomUUID(),
    };
    await runtime.command(recover);
    await runtime.command(recover);
    assert.equal(store.run(run.id).status, "paused");
    assert.equal(store.run(run.id).nativeSessionRecovery?.previousThreadId, id);
    assert.equal(store.run(run.id).threadId, null);
    assert.equal(
      store.conversation(c.id).nativeSessions?.claude,
      "claude:preserved-other-cli",
    );
    assert.equal(
      store.conversation(c.id).nativeSessions?.antigravity,
      undefined,
    );
    assert.equal(store.conversation(c.id).cwd, c.cwd);
    await runtime.close();
    store = new Store(f.database);
    client = f.make(store);
    runtime = makeRuntime();
    await runtime.command({
      type: "run.resume",
      runId: run.id,
      commandId: randomUUID(),
    });
    await until(() => store.run(run.id).status === "completed");
    run = store.run(run.id);
    assert.notEqual(run.threadId, id);
    const native = JSON.parse(
      await readFile(f.nativeFile(run.threadId!), "utf8"),
    );
    assert.equal(native.promptCount, 1);
    assert.equal(native.mode, "default");
    assert.match(native.lastPrompt, /Remember the original project intention/);
    assert.match(native.lastPrompt, /旧 CLI 的内部上下文和会话内许可没有迁移/);
    assert.match(native.lastPrompt, /避免重复已发生的动作/);
    assert.equal(store.run(first.runId!).threadId, id);
    assert.equal(store.conversation(c.id).threadId, run.threadId);
    assert.equal(store.inputs(run.id).at(-1)?.delivery, "delivered");
    const next = await runtime.command({
      type: "conversation.message",
      conversationId: c.id,
      text: "[QUESTION]",
      commandId: randomUUID(),
    });
    await until(() => store.run(next.runId!).prompts.length > 0);
    assert.equal(store.run(run.id).prompts.length, 0);
    assert.equal(store.run(next.runId!).threadId, run.threadId);
    await runtime.command({
      type: "prompt.answer",
      runId: next.runId!,
      promptId: store.run(next.runId!).prompts[0].id,
      answers: { scope: ["课程"] },
      commandId: randomUUID(),
    });
    await until(() => store.run(next.runId!).status === "completed");
    await assert.rejects(
      runtime.command({ ...recover, commandId: randomUUID() }),
      /状态已变化/,
    );
  } finally {
    await runtime.close();
    await rm(f.root, { recursive: true, force: true });
  }
});
