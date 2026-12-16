import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store, type NativeItem } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import type { RunView } from "../packages/contracts/src/contracts.ts";
import type {
  ContextBundle,
  ContextProposal,
  ContextUpdate,
  ProjectContextRead,
} from "../packages/contracts/src/project-context.ts";

interface Turn {
  id: string;
  status: string;
  items: NativeItem[];
  error?: { message: string };
}
interface Dispatch {
  threadId: string;
  turn: Turn;
  payload: {
    goal: string;
    revision: number;
    userInputs: Array<{
      id: string;
      text: string;
      kind: string;
      revision: number;
    }>;
    projectContext: ContextBundle;
  };
}
interface ToolReply {
  success: boolean;
  contentItems: Array<{ type: string; text: string }>;
}

/** Multiple independent native threads; all execution and tool requests are driven by each test. */
class ScriptedCodex extends CodexRPC {
  readonly dispatches: Dispatch[] = [];
  readonly resumed: string[] = [];
  readonly threads = new Map<string, Turn[]>();
  earlyNext = false;
  private toolReplies = new Map<
    string,
    { resolve: (value: ToolReply) => void; reject: (error: Error) => void }
  >();

  constructor() {
    super(process.execPath, []);
  }
  override async connect(): Promise<void> {}
  override async close(): Promise<void> {
    for (const pending of this.toolReplies.values())
      pending.reject(new Error("transport closed"));
    this.toolReplies.clear();
  }
  override async request<T = unknown>(
    method: string,
    raw: unknown,
    _timeout?: number,
  ): Promise<T> {
    const params = raw as Record<string, unknown>;
    let value: unknown;
    if (method === "account/read")
      value = { account: { type: "apiKey" }, requiresOpenaiAuth: false };
    else if (method === "config/read")
      value = {
        config: { sandbox_mode: "read-only", approval_policy: "never" },
      };
    else if (method === "configRequirements/read")
      value = { requirements: null };
    else if (method === "thread/unsubscribe") {
      this.threads.delete(String(params.threadId));
      value = { status: "unsubscribed" };
    } else if (method === "thread/start") {
      const id = randomUUID();
      this.threads.set(id, []);
      value = {
        thread: { id, turns: [] },
        sandbox: { type: "readOnly" },
        approvalPolicy: "never",
      };
    } else if (method === "thread/resume") {
      const id = String(params.threadId);
      assert.ok(this.threads.has(id));
      this.resumed.push(id);
      value = {
        thread: { id, turns: structuredClone(this.threads.get(id)!) },
        sandbox: { type: "readOnly" },
        approvalPolicy: "never",
      };
    } else if (method === "turn/start") {
      const threadId = String(params.threadId),
        text = (params.input as Array<{ text: string }>)[0].text,
        turn: Turn = { id: randomUUID(), status: "inProgress", items: [] };
      const dispatch: Dispatch = {
        threadId,
        turn,
        payload: JSON.parse(
          text.slice(text.indexOf("{")),
        ) as Dispatch["payload"],
      };
      this.threads.get(threadId)!.push(turn);
      this.dispatches.push(dispatch);
      if (this.earlyNext) {
        this.earlyNext = false;
        this.finish(dispatch, "completed", "在开始回执之前已经完成。");
        await new Promise<void>((resolve) => setImmediate(resolve));
      } else
        this.emit("notification", {
          method: "turn/started",
          params: { threadId, turn: structuredClone(turn) },
        });
      value = { turn: structuredClone(turn) };
    } else if (method === "turn/interrupt") {
      const dispatch = this.dispatches.find(
        (d) => d.threadId === params.threadId && d.turn.id === params.turnId,
      );
      if (dispatch && dispatch.turn.status === "inProgress")
        this.finish(dispatch, "interrupted", "执行已中断，尚未应用项目提案。");
      value = {};
    } else if (method === "turn/steer") value = {};
    else throw new Error(`Unexpected test RPC: ${method}`);
    return value as T;
  }
  override respond(id: string | number, value: unknown): void {
    const pending = this.toolReplies.get(String(id));
    assert.ok(pending, `missing tool response ${id}`);
    this.toolReplies.delete(String(id));
    pending.resolve(value as ToolReply);
  }
  override reject(id: string | number, message: string): void {
    const pending = this.toolReplies.get(String(id));
    if (!pending) return;
    this.toolReplies.delete(String(id));
    pending.reject(new Error(message));
  }
  tool(dispatch: Dispatch, name: string, args: unknown): Promise<ToolReply> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      this.toolReplies.set(id, { resolve, reject });
      this.emit("request", {
        id,
        method: "item/tool/call",
        params: {
          threadId: dispatch.threadId,
          turnId: dispatch.turn.id,
          tool: name,
          arguments: args,
        },
      });
    });
  }
  finish(
    dispatch: Dispatch,
    status = "completed",
    text = "这段讨论已结束。",
  ): void {
    assert.equal(dispatch.turn.status, "inProgress");
    dispatch.turn.status = status;
    dispatch.turn.items.push({
      id: `answer-${dispatch.turn.id}`,
      type: "agentMessage",
      text,
    });
    if (status === "failed")
      dispatch.turn.error = { message: "脚本传输模拟执行失败" };
    this.emit("notification", {
      method: "turn/completed",
      params: {
        threadId: dispatch.threadId,
        turn: structuredClone(dispatch.turn),
      },
    });
  }
  forRun(runId: string): Dispatch[] {
    return this.dispatches.filter(
      (d) => d.payload.projectContext.runId === runId,
    );
  }
}

async function setup() {
  const directory = await mkdtemp(
      path.join(os.tmpdir(), "selfme-continuity-runtime-"),
    ),
    rpc = new ScriptedCodex(),
    runtime = new Runtime(new Store(":memory:"), {
      client: rpc,
      toolInfo: { path: process.execPath, version: "scripted-multithread" },
    });
  await runtime.connect();
  const projectFolder = path.join(directory, "project");
  await mkdir(projectFolder);
  const project = await runtime.command({
    type: "project.add",
    path: projectFolder,
  });
  return {
    directory,
    rpc,
    runtime,
    projectId: project.projectId!,
    async anotherProject() {
      const folder = path.join(directory, "other");
      await mkdir(folder);
      return (
        await runtime.command({
          type: "project.add",
          path: await realpath(folder),
        })
      ).projectId!;
    },
    async close() {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
async function until<T>(read: () => T | null | undefined | false): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() - start > 3000) throw new Error("等待Runtime状态超时。");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
function current(runtime: Runtime, runId: string): RunView {
  return runtime.snapshot().runs.find((value) => value.id === runId)!;
}
async function dispatched(
  env: Awaited<ReturnType<typeof setup>>,
  runId: string,
  count = 1,
): Promise<Dispatch> {
  return until(() => {
    const turns = env.rpc.forRun(runId);
    return (
      turns.length >= count &&
      current(env.runtime, runId).turnId === turns[count - 1].turn.id &&
      turns[count - 1]
    );
  });
}
function body<T>(reply: ToolReply): T {
  assert.equal(reply.success, true, reply.contentItems[0]?.text);
  return JSON.parse(reply.contentItems[0].text) as T;
}
async function read(
  env: Awaited<ReturnType<typeof setup>>,
  dispatch: Dispatch,
) {
  return body<
    ProjectContextRead & {
      runRevision: number;
      inputs: Array<{ id: string; text: string }>;
    }
  >(
    await env.rpc.tool(dispatch, "selfme_context_read", {
      ids: null,
      offset: 0,
      limit: 40,
    }),
  );
}
function decisionUpdate(
  dispatch: Dispatch,
  query: Awaited<ReturnType<typeof read>>,
  extra: Partial<ContextUpdate> = {},
): ContextUpdate {
  const input = query.inputs[0];
  return {
    targetId: null,
    targetVersion: null,
    kind: "decision",
    scope: "project",
    topic: "离线范围",
    body: input.text,
    source: {
      runId: dispatch.payload.projectContext.runId,
      type: "input",
      id: input.id,
      quote: input.text,
    },
    ...extra,
  };
}
async function propose(
  env: Awaited<ReturnType<typeof setup>>,
  dispatch: Dispatch,
  updates: ContextUpdate[],
  decision: ContextProposal["decision"] = null,
) {
  const query = await read(env, dispatch);
  return env.rpc.tool(dispatch, "selfme_context_propose", {
    basisProjectRevision: query.revision,
    basisRunRevision: query.runRevision,
    updates,
    decision,
  });
}

test("真实Runtime链路：A提案完成后生效，B新线程承接并显式选择，回A新Run沿用线程且不重写旧items", async () => {
  const env = await setup();
  try {
    const command = {
      type: "conversation.start",
      projectId: env.projectId,
      text: "Pocket Notes首版笔记离线，笔记内容留本机。",
      commandId: randomUUID(),
    } as const;
    const a = await env.runtime.command(command),
      repeated = await env.runtime.command(command);
    assert.equal(repeated.runId, a.runId);
    assert.equal(repeated.conversationId, a.conversationId);
    await assert.rejects(
      env.runtime.command({ ...command, text: "改变原请求" }),
      /标识已用于/,
    );
    const turnA = await dispatched(env, a.runId!),
      sourceA = await read(env, turnA);
    body(await propose(env, turnA, [decisionUpdate(turnA, sourceA)]));
    assert.equal(env.runtime.store.projectContext(env.projectId).revision, 0);
    env.rpc.finish(turnA, "completed", "已保留离线笔记的项目约定。");
    await until(() => current(env.runtime, a.runId!).status === "completed");
    const oldItems = env.runtime.store.items(a.runId!, true);
    assert.equal(env.runtime.store.projectContext(env.projectId).revision, 1);
    const b = await env.runtime.command({
        type: "conversation.start",
        projectId: env.projectId,
        text: "讨论Pocket Notes的版本检查。",
        commandId: randomUUID(),
      }),
      turnB = await dispatched(env, b.runId!);
    assert.notEqual(turnB.threadId, turnA.threadId);
    assert.equal(
      turnB.payload.projectContext.snapshots[0].source.runId,
      a.runId,
    );
    assert.equal(
      env.runtime.store.contextBundle(turnB.payload.projectContext.bundleId)
        .state,
      "delivered",
    );
    const queryB = await read(env, turnB),
      policy = queryB.records[0];
    body(
      await propose(env, turnB, [], {
        title: "允许Pocket Notes只检查公开版本信息吗？",
        options: [
          {
            id: "allow",
            label: "允许版本检查",
            description: "仅版本检查联网，笔记内容不上传。",
            updates: [
              {
                targetId: policy.id,
                targetVersion: policy.version,
                kind: "decision",
                scope: "project",
                topic: "离线范围",
                body: "笔记功能离线；允许只读取公开版本信息，笔记不上传。",
              },
            ],
          },
          {
            id: "local",
            label: "只讨论",
            description: "先不更改约定。",
            updates: [],
          },
        ],
      }),
    );
    env.rpc.finish(turnB, "completed", "版本检查需要明确联网边界。");
    await until(
      () => current(env.runtime, b.runId!).status === "awaiting_input",
    );
    assert.equal(env.runtime.store.projectContext(env.projectId).revision, 1);
    const choice = env.runtime
      .snapshot()
      .projectContexts.find(
        (value) => value.conversationId === b.conversationId,
      )!.decisions[0];
    assert.equal(choice.messageId, `answer-${turnB.turn.id}`);
    const resolve = {
      type: "context.resolve",
      runId: b.runId!,
      decisionId: choice.id,
      expectedRevision: 1,
      optionId: "allow",
      commandId: randomUUID(),
    } as const;
    await env.runtime.command(resolve);
    await env.runtime.command(resolve);
    await assert.rejects(
      env.runtime.command({ ...resolve, optionId: "local" }),
      /标识已用于/,
    );
    const nextB = await dispatched(env, b.runId!, 2);
    assert.equal(env.runtime.store.input(resolve.commandId)?.kind, "answer");
    assert.equal(
      env.runtime.store.input(resolve.commandId)?.delivery,
      "delivered",
    );
    assert.equal(env.runtime.store.projectContext(env.projectId).revision, 2);
    env.rpc.finish(nextB);
    await until(() => current(env.runtime, b.runId!).status === "completed");
    const resumed = await env.runtime.command({
        type: "conversation.message",
        conversationId: a.conversationId!,
        text: "按新的版本检查约定继续。",
        commandId: randomUUID(),
      }),
      nextA = await dispatched(env, resumed.runId!);
    assert.notEqual(resumed.runId, a.runId);
    assert.equal(resumed.conversationId, a.conversationId);
    assert.equal(nextA.threadId, turnA.threadId);
    assert.ok(env.rpc.resumed.includes(turnA.threadId));
    assert.equal(nextA.payload.projectContext.snapshots[0].version, 2);
    assert.equal(
      nextA.payload.projectContext.snapshots[0].source.runId,
      b.runId,
    );
    assert.deepEqual(env.runtime.store.items(a.runId!, true), oldItems);
    assert.ok(
      env.runtime.store
        .items(resumed.runId!, true)
        .every((item) => !oldItems.some((old) => old.id === item.id)),
    );
    env.rpc.finish(nextA);
  } finally {
    await env.close();
  }
});

test("长期对话选择最新Run，原始conversation.message receipt幂等，自由文字不自动形成决定", async () => {
  const env = await setup();
  try {
    const first = await env.runtime.command({
        type: "conversation.start",
        projectId: env.projectId,
        text: "先探索笔记功能。",
        commandId: randomUUID(),
      }),
      firstTurn = await dispatched(env, first.runId!);
    env.rpc.finish(firstTurn);
    await until(
      () => current(env.runtime, first.runId!).status === "completed",
    );
    const nextCommand = {
        type: "conversation.message",
        conversationId: first.conversationId!,
        text: "也许允许检查版本，我还没想清楚。",
        commandId: randomUUID(),
      } as const,
      next = await env.runtime.command(nextCommand),
      turn = await dispatched(env, next.runId!);
    const again = await env.runtime.command(nextCommand);
    assert.equal(again.runId, next.runId);
    await assert.rejects(
      env.runtime.command({
        type: "run.message",
        runId: next.runId!,
        text: nextCommand.text,
        commandId: nextCommand.commandId,
      }),
      /标识已用于/,
    );
    const supplement = {
        type: "conversation.message",
        conversationId: first.conversationId!,
        text: "先不要把这个猜测当成决定。",
        commandId: randomUUID(),
      } as const,
      added = await env.runtime.command(supplement);
    assert.equal(added.runId, next.runId);
    assert.equal(
      env.runtime.store.runsByConversation(first.conversationId!).length,
      2,
    );
    await env.runtime.command(supplement);
    await until(
      () =>
        env.runtime.store.input(supplement.commandId)?.delivery === "delivered",
    );
    assert.equal(current(env.runtime, next.runId!).revision, 2);
    assert.equal(
      env.runtime.store.projectContext(env.projectId).records.length,
      0,
    );
    assert.equal(env.rpc.forRun(next.runId!).length, 1);
    env.rpc.finish(turn);
  } finally {
    await env.close();
  }
});

test("同项目native turn自动排队，不同项目并行，暂停和等待选择不占执行位", async () => {
  const env = await setup();
  try {
    const a = await env.runtime.command({
        type: "conversation.start",
        projectId: env.projectId,
        text: "第一段保持运行。",
        commandId: randomUUID(),
      }),
      turnA = await dispatched(env, a.runId!);
    const b = await env.runtime.command({
      type: "conversation.start",
      projectId: env.projectId,
      text: "第二段自动等候。",
      commandId: randomUUID(),
    });
    await until(
      () => current(env.runtime, b.runId!).waitingForRunId === a.runId,
    );
    assert.equal(env.rpc.forRun(b.runId!).length, 0);
    const cancelled = await env.runtime.command({
      type: "conversation.start",
      projectId: env.projectId,
      text: "这条排队任务会在执行前暂停。",
      commandId: randomUUID(),
    });
    await until(
      () => current(env.runtime, cancelled.runId!).waitingForRunId === a.runId,
    );
    await env.runtime.command({
      type: "run.pause",
      runId: cancelled.runId!,
      commandId: randomUUID(),
    });
    assert.equal(current(env.runtime, cancelled.runId!).status, "paused");
    assert.equal(current(env.runtime, cancelled.runId!).waitingForRunId, null);
    assert.equal(env.rpc.forRun(cancelled.runId!).length, 0);
    const otherProject = await env.anotherProject(),
      other = await env.runtime.command({
        type: "conversation.start",
        projectId: otherProject,
        text: "另一个项目可同时工作。",
        commandId: randomUUID(),
      }),
      parallel = await dispatched(env, other.runId!);
    assert.equal(turnA.turn.status, "inProgress");
    await env.runtime.command({
      type: "run.pause",
      runId: a.runId!,
      commandId: randomUUID(),
    });
    await until(() => current(env.runtime, a.runId!).status === "paused");
    const turnB = await dispatched(env, b.runId!);
    assert.equal(current(env.runtime, b.runId!).waitingForRunId, null);
    body(
      await propose(env, turnB, [], {
        title: "先选方向？",
        options: [
          {
            id: "one",
            label: "先讨论",
            description: "不更改项目约定。",
            updates: [],
          },
          {
            id: "two",
            label: "暂时保留",
            description: "仍不授权实际修改。",
            updates: [],
          },
        ],
      }),
    );
    env.rpc.finish(turnB);
    await until(
      () => current(env.runtime, b.runId!).status === "awaiting_input",
    );
    const next = await env.runtime.command({
        type: "conversation.start",
        projectId: env.projectId,
        text: "暂停和等待选择都不阻塞新对话。",
        commandId: randomUUID(),
      }),
      turnNext = await dispatched(env, next.runId!);
    assert.equal(parallel.turn.status, "inProgress");
    assert.equal(current(env.runtime, a.runId!).status, "paused");
    assert.equal(current(env.runtime, b.runId!).status, "awaiting_input");
    env.rpc.finish(turnNext);
    env.rpc.finish(parallel);
  } finally {
    await env.close();
  }
});

test("handoff接受后项目约定变化，回合完成时重新核对且不伪造新用户授权", async () => {
  const env = await setup();
  try {
    const b = await env.runtime.command({
      type: "conversation.start",
      projectId: env.projectId,
      text: "讨论Pocket Notes的更新边界，明确选择前不更改约定。",
      commandId: randomUUID(),
    });
    const turnB = await dispatched(env, b.runId!);
    body(
      await propose(env, turnB, [], {
        title: "是否允许版本检查联网？",
        options: [
          {
            id: "allow",
            label: "允许公开版本检查",
            description: "笔记内容仍留在本机。",
            updates: [
              {
                targetId: null,
                targetVersion: null,
                kind: "decision",
                scope: "project",
                topic: "更新边界",
                body: "允许读取公开版本信息，笔记内容不上传。",
              },
            ],
          },
          {
            id: "later",
            label: "先不更改约定",
            description: "仅保留讨论。",
            updates: [],
          },
        ],
      }),
    );
    env.rpc.finish(turnB);
    await until(
      () => current(env.runtime, b.runId!).status === "awaiting_input",
    );
    const choice = env.runtime
      .snapshot()
      .projectContexts.find((view) => view.conversationId === b.conversationId)!
      .decisions[0];

    const a = await env.runtime.command({
      type: "conversation.start",
      projectId: env.projectId,
      text: "核对更新文案，没有新授权前不实施联网功能。",
      commandId: randomUUID(),
    });
    const turnA = await dispatched(env, a.runId!);
    const originalInputs = env.runtime.store.inputs(a.runId!);
    assert.equal(turnA.payload.projectContext.revision, 0);
    body(
      await env.rpc.tool(turnA, "selfme_handoff", {
        basisRevision: 1,
        action: "finish",
        summary: "按旧的项目背景已核对完毕。",
        nextTask: null,
        question: null,
      }),
    );
    // The optional basis is captured when accepted, not recalculated at completion.
    assert.equal(
      current(env.runtime, a.runId!).handoff?.basisProjectRevision,
      0,
    );
    const resolveId = randomUUID();
    await env.runtime.command({
      type: "context.resolve",
      runId: b.runId!,
      decisionId: choice.id,
      expectedRevision: 0,
      optionId: "allow",
      commandId: resolveId,
    });
    assert.equal(env.runtime.store.projectContext(env.projectId).revision, 1);
    assert.equal(
      current(env.runtime, a.runId!).handoff?.basisProjectRevision,
      0,
    );
    env.rpc.finish(
      turnA,
      "completed",
      "旧背景下的核对结果。需要重新检查新约定。",
    );

    await until(() => current(env.runtime, a.runId!).handoff === null);
    assert.equal(current(env.runtime, a.runId!).status, "running");
    assert.equal(current(env.runtime, a.runId!).handoff, null);
    // The explicitly resumed B may own the next serialized turn before A rechecks.
    const next = await until(
      () => env.rpc.forRun(a.runId!)[1] ?? env.rpc.forRun(b.runId!)[1],
    );
    if (next.payload.projectContext.runId === b.runId) {
      env.rpc.finish(next);
      await until(() => current(env.runtime, b.runId!).status === "completed");
    }
    const recheck = await dispatched(env, a.runId!, 2);
    assert.equal(current(env.runtime, a.runId!).status, "running");
    assert.equal(current(env.runtime, a.runId!).handoff, null);
    assert.equal(recheck.threadId, turnA.threadId);
    assert.equal(recheck.payload.projectContext.revision, 1);
    assert.equal(
      recheck.payload.projectContext.snapshots[0].source.id,
      resolveId,
    );
    assert.equal(
      recheck.payload.projectContext.snapshots[0].source.runId,
      b.runId,
    );
    assert.deepEqual(env.runtime.store.inputs(a.runId!), originalInputs);
    assert.equal(current(env.runtime, a.runId!).revision, 1);
    assert.ok(
      recheck.payload.userInputs.every((input) => input.id !== resolveId),
    );
    env.rpc.finish(
      recheck,
      "completed",
      "已按新约定重新核对，未扩大用户授权。",
    );
    await until(() => current(env.runtime, a.runId!).status === "completed");
    if (env.rpc.forRun(b.runId!).length === 1) {
      const nextB = await dispatched(env, b.runId!, 2);
      env.rpc.finish(nextB);
    }
  } finally {
    await env.close();
  }
});

test("失败和暂停不发布已暂存提案，完成早于start回执仍诚实登记bundle交付", async () => {
  const env = await setup();
  try {
    const failed = await env.runtime.command({
        type: "conversation.start",
        projectId: env.projectId,
        text: "失败前提出离线范围。",
        commandId: randomUUID(),
      }),
      failedTurn = await dispatched(env, failed.runId!),
      first = await read(env, failedTurn);
    body(await propose(env, failedTurn, [decisionUpdate(failedTurn, first)]));
    env.rpc.finish(failedTurn, "failed");
    await until(() => current(env.runtime, failed.runId!).status === "failed");
    assert.equal(env.runtime.store.pendingContext(failed.runId!), null);
    assert.equal(
      env.runtime.store.projectContext(env.projectId).records.length,
      0,
    );
    const paused = await env.runtime.command({
        type: "conversation.start",
        projectId: env.projectId,
        text: "暂停前提出另一个范围。",
        commandId: randomUUID(),
      }),
      pausedTurn = await dispatched(env, paused.runId!),
      second = await read(env, pausedTurn);
    body(await propose(env, pausedTurn, [decisionUpdate(pausedTurn, second)]));
    await env.runtime.command({
      type: "run.pause",
      runId: paused.runId!,
      commandId: randomUUID(),
    });
    await until(() => current(env.runtime, paused.runId!).status === "paused");
    assert.equal(env.runtime.store.pendingContext(paused.runId!), null);
    assert.equal(env.runtime.store.projectContext(env.projectId).revision, 0);
    env.rpc.earlyNext = true;
    const early = await env.runtime.command({
      type: "conversation.start",
      projectId: env.projectId,
      text: "立即完成。",
      commandId: randomUUID(),
    });
    await until(
      () => current(env.runtime, early.runId!).status === "completed",
    );
    const dispatch = env.rpc.forRun(early.runId!)[0];
    await until(
      () =>
        env.runtime.store.contextBundle(
          dispatch.payload.projectContext.bundleId,
        ).state === "delivered",
    );
    assert.equal(
      env.runtime.store.contextBundle(dispatch.payload.projectContext.bundleId)
        .turnId,
      dispatch.turn.id,
    );
    assert.equal(
      env.runtime.store.inputs(early.runId!)[0].delivery,
      "delivered",
    );
  } finally {
    await env.close();
  }
});

test("动态来源工具和提案都拒绝跨项目引用，不返回另一个项目的原文", async () => {
  const env = await setup();
  try {
    const a = await env.runtime.command({
        type: "conversation.start",
        projectId: env.projectId,
        text: "A项目独有的原始约定。",
        commandId: randomUUID(),
      }),
      turnA = await dispatched(env, a.runId!),
      source = await read(env, turnA),
      otherProject = await env.anotherProject(),
      b = await env.runtime.command({
        type: "conversation.start",
        projectId: otherProject,
        text: "B项目自己的工作。",
        commandId: randomUUID(),
      }),
      turnB = await dispatched(env, b.runId!);
    const leaked = await env.rpc.tool(turnB, "selfme_context_source", {
      runId: a.runId,
      type: "input",
      id: source.inputs[0].id,
      offset: 0,
      limit: 12000,
    });
    assert.equal(leaked.success, false);
    assert.match(leaked.contentItems[0].text, /不属于当前项目/);
    assert.ok(!leaked.contentItems[0].text.includes(source.inputs[0].text));
    const injected = await propose(env, turnB, [decisionUpdate(turnA, source)]);
    assert.equal(injected.success, false);
    assert.equal(env.runtime.store.pendingContext(b.runId!), null);
    assert.equal(
      env.runtime.store.projectContext(otherProject).records.length,
      0,
    );
    env.rpc.finish(turnA);
    env.rpc.finish(turnB);
  } finally {
    await env.close();
  }
});
