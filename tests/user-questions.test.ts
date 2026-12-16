import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store, type NativeItem } from "../packages/engine/src/store.ts";
import {
  CodexRPC,
  UncertainCodexRequest,
} from "../packages/engine/src/codex/rpc.ts";
import { messageQuestions } from "../packages/contracts/src/user-questions.ts";

type Dispatch = {
  threadId: string;
  turn: { id: string; status: string; items: NativeItem[] };
  payload: Record<string, unknown>;
};
class QuestionCodex extends CodexRPC {
  dispatches: Dispatch[] = [];
  steers: Array<Record<string, unknown>> = [];
  responses = new Map<string, unknown>();
  private policies = new Map<
    string,
    {
      sandbox: Record<string, unknown>;
      approvalPolicy: unknown;
      approvalsReviewer: string;
    }
  >();
  steerError: Error | null = null;
  steerWait: Promise<void> | null = null;
  constructor() {
    super(process.execPath, []);
  }
  override async connect() {}
  override async close() {}
  override async request<T>(method: string, raw: unknown): Promise<T> {
    const params = raw as Record<string, unknown>;
    let value: unknown = {};
    if (method === "account/read")
      value = { account: {}, requiresOpenaiAuth: false };
    else if (method === "config/read") value = { config: {} };
    else if (method === "configRequirements/read")
      value = { requirements: null };
    else if (method === "thread/unsubscribe") {
      this.policies.delete(String(params.threadId));
      value = { status: "unsubscribed" };
    } else if (method === "thread/start" || method === "thread/resume") {
      const id = String(params.threadId ?? randomUUID()),
        previous = this.policies.get(id);
      const config = (params.config ?? {}) as Record<string, unknown>;
      const sandbox =
        params.sandbox === "danger-full-access"
          ? { type: "dangerFullAccess" }
          : params.sandbox === "read-only"
            ? { type: "readOnly", networkAccess: false }
            : params.sandbox === "workspace-write" || !previous
              ? {
                  type: "workspaceWrite",
                  networkAccess:
                    config["sandbox_workspace_write.network_access"] === true,
                  writableRoots:
                    config["sandbox_workspace_write.writable_roots"] ?? [],
                  excludeTmpdirEnvVar: false,
                  excludeSlashTmp: false,
                }
              : previous.sandbox;
      const policy = {
        sandbox,
        approvalPolicy:
          params.approvalPolicy ?? previous?.approvalPolicy ?? "on-request",
        approvalsReviewer: String(
          params.approvalsReviewer ?? previous?.approvalsReviewer ?? "user",
        ),
      };
      this.policies.set(id, policy);
      value = { thread: { id, turns: [] }, ...structuredClone(policy) };
    } else if (method === "turn/start") {
      const text = (params.input as Array<{ text: string }>)[0].text;
      const dispatch: Dispatch = {
        threadId: String(params.threadId),
        turn: { id: randomUUID(), status: "inProgress", items: [] },
        payload: JSON.parse(text.slice(text.indexOf("{"))),
      };
      this.dispatches.push(dispatch);
      this.emit("notification", {
        method: "turn/started",
        params: {
          threadId: dispatch.threadId,
          turn: structuredClone(dispatch.turn),
        },
      });
      value = { turn: dispatch.turn };
    } else if (method === "turn/steer") {
      this.steers.push(params);
      await this.steerWait;
      if (this.steerError) throw this.steerError;
      value = { turnId: params.expectedTurnId };
    } else if (method === "turn/interrupt") {
      const d = this.dispatches.find(
        (entry) => entry.turn.id === params.turnId,
      );
      if (d) this.finish(d, "interrupted");
    } else throw new Error(`Unexpected test method ${method}`);
    return value as T;
  }
  override respond(id: string | number, value: unknown) {
    this.responses.set(String(id), value);
  }
  override reject(id: string | number, message: string) {
    this.responses.set(String(id), { error: message });
  }
  item(d: Dispatch, item: NativeItem) {
    d.turn.items.push(item);
    this.emit("notification", {
      method: "item/completed",
      params: { threadId: d.threadId, turnId: d.turn.id, item },
    });
  }
  ask(
    d: Dispatch,
    blocking: boolean,
    titles = ["第一版面向谁？"],
    secret = false,
  ) {
    const id = randomUUID();
    this.emit("request", {
      id,
      method: "item/tool/requestUserInput",
      params: {
        threadId: d.threadId,
        turnId: d.turn.id,
        itemId: "question-tool",
        isBlocking: blocking,
        autoResolutionMs: null,
        questions: titles.map((question, index) => ({
          id: `q-${index}`,
          header: "使用场景",
          question,
          isSecret: secret && index === 0,
          isOther: true,
          options: [
            { label: "学校教学", description: "教师与班级" },
            { label: "在线学习", description: "个人学习" },
          ],
        })),
      },
    });
    return id;
  }
  finish(d: Dispatch, status = "completed") {
    d.turn.status = status;
    this.emit("notification", {
      method: "turn/completed",
      params: { threadId: d.threadId, turn: structuredClone(d.turn) },
    });
  }
}
async function until<T>(read: () => T | undefined): Promise<T> {
  const deadline = Date.now() + 3000;
  for (;;) {
    const result = read();
    if (result) return result;
    if (Date.now() > deadline)
      throw new Error("Timed out waiting for test state");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
async function setup() {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "selfme-user-questions-"),
  );
  const rpc = new QuestionCodex();
  const runtime = new Runtime(new Store(path.join(directory, "state.sqlite")), {
    client: rpc,
    toolInfo: { path: process.execPath, version: "questions-test" },
  });
  await runtime.connect();
  const project = await runtime.command({
    type: "project.add",
    path: directory,
  });
  const result = await runtime.command({
    type: "conversation.start",
    projectId: project.projectId,
    text: "开发教学系统",
    commandId: randomUUID(),
  });
  const id = result.runId!;
  await until(() => rpc.dispatches[0]);
  return {
    directory,
    runtime,
    rpc,
    id,
    run: () => runtime.snapshot().runs.find((run) => run.id === id)!,
    close: async () => {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
function addMessageQuestion(
  env: Awaited<ReturnType<typeof setup>>,
  title = "第一版面向谁？",
) {
  env.rpc.item(env.rpc.dispatches[0], {
    id: "question-message",
    type: "agentMessage",
    text: "我先继续处理通用部分。",
    questions: [{ title, options: ["学校教学", "在线学习"] }],
  });
  return env.run().userQuestions![0];
}

test("只从原生结构化字段建立异步问题，重复完成事件和正文选项不重复生成", async () => {
  const env = await setup();
  try {
    const q = addMessageQuestion(env);
    addMessageQuestion(env);
    env.rpc.item(env.rpc.dispatches[0], {
      id: "prose",
      type: "agentMessage",
      text: "是否继续？\n1. 是\n2. 否",
    });
    assert.equal(env.run().userQuestions?.length, 1);
    assert.equal(env.run().userQuestions?.[0].id, q.id);
    assert.equal(env.run().status, "running");
    assert.doesNotMatch(env.run().activity.label, /等待你|等待 Codex/);
    assert.deepEqual(
      messageQuestions([{ title: "可直接补充", options: null }]),
      [{ title: "可直接补充", options: [] }],
    );
  } finally {
    await env.close();
  }
});

test("异步选项点击形成独立回答并立即 steer，回执幂等且送达不冒充采纳", async () => {
  const env = await setup();
  try {
    const q = addMessageQuestion(env);
    const command = {
      type: "user-question.answer",
      runId: env.id,
      questionId: q.id,
      text: "学校教学",
      commandId: randomUUID(),
    };
    await Promise.all([
      env.runtime.command(command),
      env.runtime.command(command),
    ]);
    await until(
      () => env.run().userQuestions?.[0].answer?.delivery === "delivered",
    );
    assert.equal(env.rpc.steers.length, 1);
    assert.equal(env.run().inputs.length, 2);
    assert.equal(env.run().inputs.at(-1)?.text, "学校教学");
    assert.equal(env.run().inputs.at(-1)?.kind, "answer");
    assert.equal(env.run().userQuestions?.[0].status, "sent");
    addMessageQuestion(env);
    assert.equal(env.run().userQuestions?.length, 1);
    assert.equal(env.run().userQuestions?.[0].status, "sent");
    assert.match(JSON.stringify(env.rpc.steers[0]), /第一版面向谁/);
    assert.equal(env.run().status, "running");
    await assert.rejects(
      env.runtime.command({
        ...command,
        commandId: randomUUID(),
        text: "在线学习",
      }),
      /已回答/,
    );
    await assert.rejects(
      env.runtime.command({ ...command, text: "在线学习" }),
      /标识/,
    );
  } finally {
    await env.close();
  }
});

test("原生非阻塞请求保持后台工作，单题优先用原生响应而不重复 steer", async () => {
  const env = await setup();
  try {
    const nativeId = env.rpc.ask(env.rpc.dispatches[0], false);
    const q = env.run().userQuestions![0];
    assert.equal(env.run().prompts[0].blocking, false);
    assert.doesNotMatch(env.run().activity.label, /等待你/);
    await env.runtime.command({
      type: "user-question.answer",
      runId: env.id,
      questionId: q.id,
      text: "学校教学",
      commandId: randomUUID(),
    });
    assert.deepEqual(env.rpc.responses.get(nativeId), {
      answers: { "q-0": { answers: ["学校教学"] } },
    });
    assert.equal(env.rpc.steers.length, 0);
    assert.equal(env.run().prompts.length, 0);
    assert.equal(env.run().userQuestions?.[0].answer?.delivery, "delivered");
  } finally {
    await env.close();
  }
});

test("多题原生请求分别保存回答，齐备后一次提交；未齐备不冒充已送达", async () => {
  const env = await setup();
  try {
    const nativeId = env.rpc.ask(env.rpc.dispatches[0], false, [
      "第一版面向谁？",
      "第二阶段面向谁？",
    ]);
    const questions = env.run().userQuestions!;
    const answer = (index: number) =>
      env.runtime.command({
        type: "user-question.answer",
        runId: env.id,
        questionId: questions[index].id,
        text: "学校教学",
        commandId: randomUUID(),
      });
    await answer(0);
    assert.equal(env.run().userQuestions?.[0].answer?.delivery, "queued");
    assert.equal(env.rpc.responses.has(nativeId), false);
    await answer(1);
    assert.equal(
      env.run().userQuestions?.every((q) => q.answer?.delivery === "delivered"),
      true,
    );
    assert.deepEqual(env.rpc.responses.get(nativeId), {
      answers: {
        "q-0": { answers: ["学校教学"] },
        "q-1": { answers: ["学校教学"] },
      },
    });
  } finally {
    await env.close();
  }
});

test("原生异步请求被提前清理后仍保留问题，已收部分答案通过 steer 送达", async () => {
  const env = await setup();
  try {
    const d = env.rpc.dispatches[0];
    const nativeId = env.rpc.ask(d, false, [
      "第一版面向谁？",
      "第二阶段面向谁？",
    ]);
    await env.runtime.command({
      type: "user-question.answer",
      runId: env.id,
      questionId: env.run().userQuestions![0].id,
      text: "学校教学",
      commandId: randomUUID(),
    });
    env.rpc.emit("notification", {
      method: "serverRequest/resolved",
      params: { threadId: d.threadId, requestId: nativeId },
    });
    await until(
      () => env.run().userQuestions?.[0].answer?.delivery === "delivered",
    );
    assert.equal(env.rpc.steers.length, 1);
    assert.equal(env.run().userQuestions?.[1].status, "open");
    assert.equal(env.run().prompts.length, 0);
  } finally {
    await env.close();
  }
});

test("阻塞原生问题仍等待真实回答，不改造成异步或自动选择", async () => {
  const env = await setup();
  try {
    const nativeId = env.rpc.ask(env.rpc.dispatches[0], true);
    assert.equal(env.run().userQuestions?.[0].mode, "blocking");
    assert.equal(env.run().userQuestions?.[0].source, "request");
    assert.equal(env.run().prompts[0].blocking, true);
    assert.equal(env.run().activity.label, "等待你的回答");
    assert.equal(env.rpc.responses.has(nativeId), false);
    await env.runtime.command({
      type: "user-question.answer",
      runId: env.id,
      questionId: env.run().userQuestions![0].id,
      text: "学校教学",
      commandId: randomUUID(),
    });
    assert.deepEqual(env.rpc.responses.get(nativeId), {
      answers: { "q-0": { answers: ["学校教学"] } },
    });
    assert.equal(env.run().userQuestions?.[0].status, "sent");
    assert.equal(env.run().userQuestions?.[0].answer?.delivery, "delivered");
    assert.equal(
      env.run().inputs.at(-1)?.questionId,
      env.run().userQuestions?.[0].id,
    );
  } finally {
    await env.close();
  }
});

test("已结束轮次的问题可回答，答案在同一对话新轮接续，不重跑旧轮", async () => {
  const env = await setup();
  try {
    const q = addMessageQuestion(env);
    env.rpc.finish(env.rpc.dispatches[0]);
    await until(() => env.run().status === "completed");
    assert.equal(env.run().status, "completed");
    const result = await env.runtime.command({
      type: "user-question.answer",
      runId: env.id,
      questionId: q.id,
      text: "学校教学",
      commandId: randomUUID(),
    });
    assert.notEqual(result.runId, env.id);
    const next = await until(() => env.rpc.dispatches[1]);
    assert.equal(env.run().status, "completed");
    assert.equal(
      result.snapshot.runs.find((run) => run.id === result.runId)
        ?.conversationId,
      env.run().conversationId,
    );
    assert.equal(env.run().userQuestions?.[0].answer?.runId, result.runId);
    assert.match(JSON.stringify(next.payload.userQuestions), /第一版面向谁/);
    assert.match(JSON.stringify(next.payload.userQuestions), /学校教学/);
    assert.equal(
      env.runtime.snapshot().runs.find((run) => run.id === result.runId)
        ?.inputs[0].kind,
      "answer",
    );
  } finally {
    await env.close();
  }
});

test("暂停期间回答只入队；显式继续后才恢复，并携带回答对应的问题", async () => {
  const env = await setup();
  try {
    const q = addMessageQuestion(env);
    await env.runtime.command({
      type: "run.pause",
      runId: env.id,
      commandId: randomUUID(),
    });
    await until(() => env.run().status === "paused");
    assert.equal(env.run().status, "paused");
    await env.runtime.command({
      type: "user-question.answer",
      runId: env.id,
      questionId: q.id,
      text: "在线学习",
      commandId: randomUUID(),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(env.rpc.dispatches.length, 1);
    assert.equal(env.run().userQuestions?.[0].answer?.delivery, "queued");
    await env.runtime.command({
      type: "run.resume",
      runId: env.id,
      commandId: randomUUID(),
    });
    const next = await until(() => env.rpc.dispatches[1]);
    assert.match(JSON.stringify(next.payload.userQuestions), /在线学习/);
    assert.equal(env.run().userQuestions?.[0].answer?.delivery, "delivered");
  } finally {
    await env.close();
  }
});

test("异步回答未知送达时保留队列并转可恢复，重试同回执不重复执行", async () => {
  const env = await setup();
  try {
    const q = addMessageQuestion(env);
    env.rpc.steerError = new UncertainCodexRequest(
      "lost steering acknowledgement",
    );
    const command = {
      type: "user-question.answer",
      runId: env.id,
      questionId: q.id,
      text: "学校教学",
      commandId: randomUUID(),
    };
    await env.runtime.command(command);
    await until(() => env.run().status === "recoverable");
    await env.runtime.command(command);
    assert.equal(env.rpc.steers.length, 1);
    assert.equal(env.run().userQuestions?.[0].answer?.delivery, "queued");
    assert.equal(env.run().inputs.length, 2);
  } finally {
    await env.close();
  }
});

test("活动完成保留原生生命周期时间，未知活动的状态仍由真实事件提供", async () => {
  const env = await setup();
  try {
    const d = env.rpc.dispatches[0];
    env.runtime.store.putItem(env.id, d.turn.id, {
      id: "future",
      type: "futureActivity",
      status: "inProgress",
      startedAtMs: 1000,
      summary: "核对项目配置",
    });
    env.runtime.store.putItem(
      env.id,
      d.turn.id,
      {
        id: "future",
        type: "futureActivity",
        status: "failed",
        completedAtMs: 1800,
      },
      true,
    );
    const item = env.runtime.store.item(env.id, "future");
    assert.equal(item.status, "failed");
    assert.equal(JSON.parse(item.details).startedAtMs, 1000);
    assert.equal(JSON.parse(item.details).completedAtMs, 1800);
    assert.equal(JSON.parse(item.details).summary, "核对项目配置");
  } finally {
    await env.close();
  }
});

test("完成通知先于 steering 回执时等待确认，不把已送答案重复派到新回合", async () => {
  const env = await setup();
  let acknowledge!: () => void;
  try {
    const q = addMessageQuestion(env);
    env.rpc.steerWait = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    await env.runtime.command({
      type: "user-question.answer",
      runId: env.id,
      questionId: q.id,
      text: "学校教学",
      commandId: randomUUID(),
    });
    env.rpc.finish(env.rpc.dispatches[0]);
    assert.equal(env.run().status, "running");
    assert.equal(env.rpc.dispatches.length, 1);
    acknowledge();
    await until(() => env.run().status === "completed");
    assert.equal(env.run().userQuestions?.[0].answer?.delivery, "delivered");
    assert.equal(env.rpc.dispatches.length, 1);
  } finally {
    acknowledge?.();
    await env.close();
  }
});

test("steering 明确拒绝且旧回合已结束时，只把排队答案带入一次后续回合", async () => {
  const env = await setup();
  let acknowledge!: () => void;
  try {
    const q = addMessageQuestion(env);
    env.rpc.steerWait = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    env.rpc.steerError = new Error("turn already completed");
    await env.runtime.command({
      type: "user-question.answer",
      runId: env.id,
      questionId: q.id,
      text: "在线学习",
      commandId: randomUUID(),
    });
    env.rpc.finish(env.rpc.dispatches[0]);
    acknowledge();
    const next = await until(() => env.rpc.dispatches[1]);
    assert.match(JSON.stringify(next.payload.userQuestions), /在线学习/);
    assert.equal(env.rpc.dispatches.length, 2);
    assert.equal(env.run().inputs.length, 2);
    assert.equal(env.run().userQuestions?.[0].answer?.delivery, "delivered");
  } finally {
    acknowledge?.();
    await env.close();
  }
});

test("中断重开保留结构化问题与出处，排队回答不会自动重启程序工作", async () => {
  const env = await setup();
  let reopened: Runtime | undefined;
  try {
    const q = addMessageQuestion(env);
    await env.runtime.close();
    const rpc = new QuestionCodex();
    reopened = new Runtime(
      new Store(path.join(env.directory, "state.sqlite")),
      {
        client: rpc,
        toolInfo: { path: process.execPath, version: "questions-test" },
      },
    );
    const restored = reopened.snapshot().runs.find((run) => run.id === env.id)!;
    assert.equal(restored.userQuestions?.[0].id, q.id);
    assert.equal(restored.userQuestions?.[0].itemId, "question-message");
    assert.ok(["paused", "recoverable"].includes(restored.status));
    await reopened.command({
      type: "user-question.answer",
      runId: env.id,
      questionId: q.id,
      text: "学校教学",
      commandId: randomUUID(),
    });
    assert.equal(rpc.dispatches.length, 0);
    assert.equal(
      reopened.snapshot().runs.find((run) => run.id === env.id)
        ?.userQuestions?.[0].answer?.delivery,
      "queued",
    );
    await reopened.command({
      type: "run.resume",
      runId: env.id,
      commandId: randomUUID(),
    });
    await until(() => rpc.dispatches[0]);
    assert.match(
      JSON.stringify(rpc.dispatches[0].payload.userQuestions),
      /学校教学/,
    );
  } finally {
    await reopened?.close();
    await env.close();
  }
});

test("旧问题的回答交给同对话最新兼容轮，不能复活旧轮抢占原生会话", async () => {
  const env = await setup();
  try {
    const q = addMessageQuestion(env);
    env.rpc.finish(env.rpc.dispatches[0]);
    await until(() => env.run().status === "completed");
    const next = await env.runtime.command({
      type: "conversation.message",
      conversationId: env.run().conversationId,
      text: "先整理课程资料",
      commandId: randomUUID(),
    });
    await until(() => env.rpc.dispatches[1]);
    const answered = await env.runtime.command({
      type: "user-question.answer",
      runId: env.id,
      questionId: q.id,
      text: "学校教学",
      commandId: randomUUID(),
    });
    assert.equal(answered.runId, next.runId);
    await until(
      () => env.run().userQuestions?.[0].answer?.delivery === "delivered",
    );
    assert.equal(env.run().status, "completed");
    assert.equal(
      env.runtime
        .snapshot()
        .runs.find((run) => run.id === next.runId)
        ?.inputs.at(-1)?.kind,
      "answer",
    );
    assert.equal(env.rpc.dispatches.length, 2);
  } finally {
    await env.close();
  }
});

test("阻塞请求被原生清理后保留取消记录，不能通过旧卡片恢复执行", async () => {
  const env = await setup();
  try {
    const d = env.rpc.dispatches[0];
    const id = env.rpc.ask(d, true);
    const q = env.run().userQuestions![0];
    env.rpc.emit("notification", {
      method: "serverRequest/resolved",
      params: { threadId: d.threadId, requestId: id },
    });
    assert.equal(env.run().userQuestions?.[0].status, "cancelled");
    await assert.rejects(
      env.runtime.command({
        type: "user-question.answer",
        runId: env.id,
        questionId: q.id,
        text: "学校教学",
        commandId: randomUUID(),
      }),
      /已回答或已变化/,
    );
    assert.equal(env.run().inputs.length, 1);
  } finally {
    await env.close();
  }
});

test("包含敏感输入的原生问题保持完整表单，回答不写入普通对话历史", async () => {
  const env = await setup();
  try {
    const nativeId = env.rpc.ask(
      env.rpc.dispatches[0],
      true,
      ["输入访问令牌"],
      true,
    );
    assert.equal(env.run().userQuestions?.length ?? 0, 0);
    assert.equal(env.run().prompts[0].questions?.[0].secret, true);
    await env.runtime.command({
      type: "prompt.answer",
      runId: env.id,
      promptId: env.run().prompts[0].id,
      answers: { "q-0": ["sensitive-value"] },
      commandId: randomUUID(),
    });
    assert.deepEqual(env.rpc.responses.get(nativeId), {
      answers: { "q-0": { answers: ["sensitive-value"] } },
    });
    assert.equal(env.run().inputs.length, 1);
    assert.doesNotMatch(JSON.stringify(env.run()), /sensitive-value/);
  } finally {
    await env.close();
  }
});

for (const withReference of [false, true])
  test(`handoff 的${withReference ? "带引用" : "单选"}答复持久留痕并接续`, async () => {
    const env = await setup();
    try {
      const d = env.rpc.dispatches[0];
      env.rpc.item(d, {
        id: "handoff-message",
        type: "agentMessage",
        text: "数据保留方式需要你决定。",
      });
      const nativeId = randomUUID();
      env.rpc.emit("request", {
        id: nativeId,
        method: "item/tool/call",
        params: {
          threadId: d.threadId,
          turnId: d.turn.id,
          tool: "selfme_handoff",
          callId: nativeId,
          arguments: {
            basisRevision: 1,
            action: "ask_user",
            summary: "等待确认保留方式",
            nextTask: null,
            question: {
              title: "如何保留已有资料？",
              options: [
                {
                  label: "保留全部",
                  description: "不覆盖现有内容",
                  recommended: true,
                },
                {
                  label: "另存一份",
                  description: "创建新副本",
                  recommended: false,
                },
              ],
            },
          },
        },
      });
      await until(() => env.rpc.responses.has(nativeId));
      env.rpc.finish(d);
      await until(
        () => env.run().status === "awaiting_input" && !!env.run().question,
      );
      const question = env.run().userQuestions![0];
      assert.equal(question.mode, "blocking");
      assert.equal(question.source, "handoff");
      assert.equal(question.id, env.run().question?.id);
      assert.equal(question.itemId, "handoff-message");
      const answer = withReference ? "请按〔保留约定〕处理" : "保留全部";
      const references = withReference
        ? [
            {
              start: 2,
              end: 8,
              source: {
                kind: "message" as const,
                id: "preservation",
                label: "保留约定",
                excerpt: "每次变更单独存档",
              },
            },
          ]
        : undefined;
      await env.runtime.command({
        type: "user-question.answer",
        runId: env.id,
        questionId: question.id,
        text: answer,
        references,
        commandId: randomUUID(),
      });
      const next = await until(() => env.rpc.dispatches[1]);
      if (withReference)
        assert.match(JSON.stringify(next.payload), /每次变更单独存档/);
      assert.equal(env.run().inputs.at(-1)?.text, answer);
      assert.deepEqual(env.run().inputs.at(-1)?.references, references);
      assert.equal(env.run().question, null);
      assert.equal(env.run().userQuestions?.[0].status, "sent");
      assert.equal(env.run().userQuestions?.[0].answer?.delivery, "delivered");
    } finally {
      await env.close();
    }
  });

test("改变项目归属后旧问题只能查阅，不能回答或恢复旧项目的工作", async () => {
  const env = await setup();
  try {
    const q = addMessageQuestion(env);
    env.rpc.finish(env.rpc.dispatches[0]);
    await until(() => env.run().status === "completed");
    await env.runtime.command({
      type: "conversation.assign",
      conversationId: env.run().conversationId,
      projectId: null,
      confirmed: true,
      expectedProjectId: env.run().projectId,
      commandId: randomUUID(),
    });
    await assert.rejects(
      env.runtime.command({
        type: "user-question.answer",
        runId: env.id,
        questionId: q.id,
        text: "学校教学",
        commandId: randomUUID(),
      }),
      /原来的项目|当前归属/,
    );
    assert.equal(env.run().userQuestions?.[0].status, "open");
    assert.equal(env.run().inputs.length, 1);
    assert.equal(env.rpc.dispatches.length, 1);
  } finally {
    await env.close();
  }
});

test("回答异步问题不会替用户批准另一个阻塞请求，阻塞解除后才送达队列", async () => {
  const env = await setup();
  try {
    const q = addMessageQuestion(env);
    const nativeId = env.rpc.ask(env.rpc.dispatches[0], true, [
      "是否继续这段检查？",
    ]);
    const blocker = env
      .run()
      .userQuestions!.find((entry) => entry.mode === "blocking")!;
    await env.runtime.command({
      type: "user-question.answer",
      runId: env.id,
      questionId: q.id,
      text: "学校教学",
      commandId: randomUUID(),
    });
    assert.equal(env.rpc.responses.has(nativeId), false);
    assert.equal(env.rpc.steers.length, 0);
    assert.equal(
      env.run().userQuestions?.find((entry) => entry.id === q.id)?.answer
        ?.delivery,
      "queued",
    );
    await env.runtime.command({
      type: "user-question.answer",
      runId: env.id,
      questionId: blocker.id,
      text: "学校教学",
      commandId: randomUUID(),
    });
    await until(
      () =>
        env.run().userQuestions?.find((entry) => entry.id === q.id)?.answer
          ?.delivery === "delivered",
    );
    assert.equal(env.rpc.steers.length, 1);
    assert.equal(env.run().prompts.length, 0);
  } finally {
    await env.close();
  }
});

test("同一回合先发结构化问题再handoff同题时复用记录和ID，不产生重复问题", async () => {
  const env = await setup();
  try {
    const d = env.rpc.dispatches[0];
    const original = addMessageQuestion(env);
    const nativeId = randomUUID();
    env.rpc.emit("request", {
      id: nativeId,
      method: "item/tool/call",
      params: {
        threadId: d.threadId,
        turnId: d.turn.id,
        tool: "selfme_handoff",
        callId: nativeId,
        arguments: {
          basisRevision: 1,
          action: "ask_user",
          summary: "需要确认使用场景",
          nextTask: null,
          question: {
            title: original.title,
            options: original.options.map((option, index) => ({
              ...option,
              description: "补充的分支说明",
              recommended: index === 0,
            })),
          },
        },
      },
    });
    await until(() => env.rpc.responses.has(nativeId));
    env.rpc.finish(d);
    await until(
      () =>
        env.run().status === "awaiting_input" &&
        env.run().userQuestions?.[0].mode === "blocking",
    );
    assert.equal(env.run().userQuestions?.length, 1);
    const question = env.run().userQuestions![0];
    assert.equal(question.id, original.id);
    assert.equal(question.itemId, original.itemId);
    assert.equal(question.sourceKey, original.sourceKey);
    assert.equal(question.mode, "blocking");
    assert.equal(question.source, "handoff");
    assert.equal(question.options[0].description, "补充的分支说明");
    assert.equal(env.run().question?.id, original.id);
    await env.runtime.command({
      type: "user-question.answer",
      runId: env.id,
      questionId: question.id,
      text: "学校教学",
      commandId: randomUUID(),
    });
    await until(() => env.rpc.dispatches[1]);
    assert.equal(env.run().userQuestions?.length, 1);
    assert.equal(env.run().userQuestions?.[0].status, "sent");
  } finally {
    await env.close();
  }
});

for (const ended of [false, true]) {
  test(`${ended ? "已结束轮次" : "活动轮次"}回答受理与原问题状态原子提交，存储失败后可用原标识重试`, async () => {
    const env = await setup();
    const event = env.runtime.store.event.bind(env.runtime.store);
    try {
      const q = addMessageQuestion(env);
      if (ended) {
        env.rpc.finish(env.rpc.dispatches[0]);
        await until(() => env.run().status === "completed");
      }
      const command = {
        type: "user-question.answer",
        runId: env.id,
        questionId: q.id,
        text: "学校教学",
        commandId: randomUUID(),
      };
      env.runtime.store.event = (runId, kind, payload) => {
        if (kind === "question.answer.recorded")
          throw new Error("injected question persistence failure");
        event(runId, kind, payload);
      };
      await assert.rejects(
        env.runtime.command(command),
        /injected question persistence failure/,
      );
      assert.equal(env.run().userQuestions?.[0].status, "open");
      assert.equal(env.run().userQuestions?.[0].answer, undefined);
      assert.equal(env.runtime.store.receipt(command.commandId), null);
      assert.equal(env.runtime.store.input(command.commandId), null);
      assert.equal(env.runtime.snapshot().runs.length, 1);
      assert.equal(env.run().inputs.length, 1);
      assert.equal(env.rpc.steers.length, 0);
      assert.equal(env.rpc.dispatches.length, 1);
      env.runtime.store.event = event;
      const accepted = await env.runtime.command(command);
      if (ended) await until(() => env.rpc.dispatches[1]);
      await until(
        () => env.run().userQuestions?.[0].answer?.delivery === "delivered",
      );
      assert.equal(
        env.runtime.store.receipt(command.commandId)?.runId,
        accepted.runId ?? env.id,
      );
      assert.equal(
        env.runtime.store.input(command.commandId)?.questionId,
        q.id,
      );
      assert.equal(env.run().userQuestions?.[0].status, "sent");
      const count = env.runtime.snapshot().runs.length;
      await env.runtime.command(command);
      assert.equal(env.runtime.snapshot().runs.length, count);
    } finally {
      env.runtime.store.event = event;
      await env.close();
    }
  });
}

test("原生回合结束后的文件核对期间回答只排队，绝不送往已经结束的native turn", async () => {
  const env = await setup();
  try {
    const q = addMessageQuestion(env);
    env.rpc.finish(env.rpc.dispatches[0]);
    assert.equal(
      env.run().status,
      "running",
      "Core has not finalized its own post-turn observation yet.",
    );
    await env.runtime.command({
      type: "user-question.answer",
      runId: env.id,
      questionId: q.id,
      text: "学校教学",
      commandId: randomUUID(),
    });
    assert.equal(env.rpc.steers.length, 0);
    const next = await until(() => env.rpc.dispatches[1]);
    assert.equal(env.rpc.dispatches.length, 2);
    assert.match(JSON.stringify(next.payload.userQuestions), /学校教学/);
    await until(
      () => env.run().userQuestions?.[0].answer?.delivery === "delivered",
    );
    assert.equal(env.rpc.steers.length, 0);
  } finally {
    await env.close();
  }
});

for (const mode of ["blocking", "async", "legacy-prompt"] as const) {
  test(`quoted composer answers reach the ${mode} native question and keep clean history`, async () => {
    const env = await setup();
    try {
      const nativeId = env.rpc.ask(env.rpc.dispatches[0], mode !== "async");
      const q = env.run().userQuestions![0];
      const prompt = env.run().prompts[0];
      const text = "请按〔验收约定〕检查";
      const references = [
        {
          start: 2,
          end: 8,
          source: {
            kind: "message" as const,
            id: "selected-msg",
            label: "验收约定",
            excerpt: "逐项核对权限",
          },
        },
      ];
      const commandId = randomUUID();
      if (mode === "legacy-prompt") {
        const raw = env.runtime.store.run(env.id);
        delete raw.userQuestions;
        env.runtime.store.putRun(raw);
        await env.runtime.command({
          type: "prompt.answer",
          runId: env.id,
          promptId: prompt.id,
          answers: { [prompt.questions![0].id]: [text] },
          references,
          commandId,
        });
      } else
        await env.runtime.command({
          type: "user-question.answer",
          runId: env.id,
          questionId: q.id,
          text,
          references,
          commandId,
        });
      const reply = JSON.stringify(env.rpc.responses.get(nativeId));
      assert.match(reply, /逐项核对权限/);
      assert.match(reply, /selected-msg/);
      assert.equal(env.run().inputs.at(-1)?.text, text);
      assert.deepEqual(env.run().inputs.at(-1)?.references, references);
      assert.equal(env.run().inputs.at(-1)?.delivery, "delivered");
      assert.equal(env.run().prompts.length, 0);
      if (mode !== "legacy-prompt")
        assert.equal(env.run().userQuestions![0].answer?.text, text);
    } finally {
      await env.close();
    }
  });
}
