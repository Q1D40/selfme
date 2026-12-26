import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { KimiClient } from "../packages/engine/src/kimi/client.ts";
import { KimiConnection } from "../packages/engine/src/kimi/connection.ts";
import { KimiRequestError } from "../packages/engine/src/kimi/errors.ts";
import {
  findKimi,
  KimiExecutableNotFound,
} from "../packages/engine/src/kimi/executable.ts";
import { Store } from "../packages/engine/src/store.ts";
import { DISCUSSION_TOOL } from "../packages/engine/src/discussion-intake.ts";
import { AGENT_TOOLS } from "../packages/engine/src/codex/agent-tools.ts";
import { EVOLUTION_INTENT_TOOL } from "../packages/engine/src/project-evolution.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { approvalChoices } from "../packages/engine/src/prompts.ts";
import { nativeThreadTool } from "../packages/contracts/src/ui-services.ts";
import { NativeSessionUnavailable } from "../packages/engine/src/native-session.ts";
import type {
  Notification,
  ServerRequest,
} from "../packages/engine/src/codex/rpc.ts";

const fixture = path.resolve("tests/fixtures/kimi-acp-protocol.mjs");
async function until(fn: () => unknown) {
  const end = Date.now() + 7000;
  while (!fn()) {
    assert.ok(Date.now() < end, "Timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function setup() {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-kimi-test-")),
  );
  const store = new Store(path.join(root, "test.sqlite"));
  const launches: Array<{ cwd: string; args: string[] }> = [];
  const make = () =>
    new KimiClient(process.execPath, {
      store,
      connection: (exe, args, cwd) => {
        launches.push({ cwd, args });
        return new KimiConnection(
          exe,
          [fixture, ...args, "--fixture-store", path.join(root, "native")],
          cwd,
        );
      },
    });
  const client = make(),
    notifications: Notification[] = [],
    requests: ServerRequest[] = [];
  client.on("notification", (n) => notifications.push(n));
  client.on("request", (r) => requests.push(r));
  await client.connect();
  const ended = () =>
    notifications.filter((n) => n.method === "turn/completed").length;
  return {
    root,
    store,
    make,
    client,
    launches,
    notifications,
    requests,
    ended,
    native: (id: string) =>
      path.join(root, "native", id.slice("kimi:".length) + ".json"),
    async close(closed = false) {
      await client.close();
      if (!closed) store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
test("Kimi discovers declared thinking choices per model and restores the exact native session", async () => {
  const f = await setup();
  let next: KimiClient | undefined;
  try {
    const catalog = await f.client.request<any>("model/list", {});
    assert.deepEqual(
      catalog.data[0].supportedReasoningEfforts.map(
        (e: any) => e.reasoningEffort,
      ),
      ["off", "on"],
    );
    assert.deepEqual(
      catalog.data[1].supportedReasoningEfforts.map(
        (e: any) => e.reasoningEffort,
      ),
      ["on"],
    );
    assert.ok(catalog.data.every((m: any) => m.supportsSpeed === false));
    assert.ok(
      catalog.data
        .filter((m: any) => m.supportedReasoningEfforts)
        .every((m: any) => m.reasoningEffortLabel === "思考模式"),
    );
    assert.equal(catalog.data[2].supportedReasoningEfforts, undefined);
    const params = {
      cwd: f.root,
      model: "kimi-fixture-pro",
      config: { model_reasoning_effort: "off" },
    };
    const { thread, reasoningEffort } = await f.client.request<any>(
      "thread/start",
      {
        ...params,
        config: { model_reasoning_effort: "on" },
      },
    );
    assert.equal(reasoningEffort, "on");
    assert.equal(nativeThreadTool(thread.id), "kimi");
    assert.match(thread.id, /^kimi:session_/);
    await f.client.request("turn/start", {
      threadId: thread.id,
      effort: "off",
      input: [{ type: "text", text: "hello" }],
    });
    await until(() => f.ended() === 1);
    const native = JSON.parse(await readFile(f.native(thread.id), "utf8"));
    assert.equal(native.effort, "off");
    assert.equal(native.model, params.model);
    assert.deepEqual(f.launches[0].args, ["acp"]);
    await f.client.close();
    next = f.make();
    await next.connect();
    const restored = await next.request<any>("thread/resume", {
      threadId: thread.id,
      ...params,
    });
    assert.equal(restored.thread.id, thread.id);
    assert.equal(restored.thread.turns.length, 1);
    assert.equal(restored.reasoningEffort, "off");
    await next.request("turn/start", {
      threadId: thread.id,
      model: "kimi-fixture-basic",
      input: [{ type: "text", text: "no thinking option" }],
    });
    const basic = await next.request<any>("thread/read", {
      threadId: thread.id,
    });
    assert.equal(basic.model, "kimi-fixture-basic");
    assert.equal(basic.reasoningEffort, null);
    await assert.rejects(
      next.request("thread/start", {
        cwd: f.root,
        model: "kimi-fixture-flash",
        effort: "off",
      }),
      /未声明支持/,
    );
  } finally {
    await next?.close();
    await f.close();
  }
});
test("Kimi native multi-select questions and session approvals preserve their original reply contracts", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[NATIVE_QUESTION] [APPROVE] [CHILD]" }],
    });
    await until(() => f.requests.length === 1);
    const q = f.requests[0];
    assert.equal(q.method, "item/tool/requestUserInput");
    assert.equal((q.params.questions as any)[0].multiSelect, true);
    assert.equal((q.params.questions as any)[0].isOther, false);
    f.client.respond(q.id, {
      answers: { q0: { answers: ["Course", "Homework"] } },
    });
    await until(() => f.requests.length === 2);
    const choices = approvalChoices(f.requests[1]);
    assert.deepEqual(
      choices.map((c) => c.kind),
      ["once", "session", "decline"],
    );
    assert.equal(choices[0].label, "仅本次");
    assert.equal(choices[1].label, "本会话");
    f.client.respond(f.requests[1].id, { decision: choices[1].native });
    await until(() => f.ended() === 1);
    assert.deepEqual(
      JSON.parse(
        await readFile(path.join(f.root, "native/native-answer.json"), "utf8"),
      ),
      { action: "accept", content: { q0: ["Course", "Homework"] } },
    );
    assert.equal(
      JSON.parse(
        await readFile(path.join(f.root, "native/permission.json"), "utf8"),
      ).outcome.optionId,
      "approve_always",
    );
    assert.ok(
      f.notifications
        .filter(
          (n) =>
            n.method === "item/completed" &&
            (n.params.item as any).type === "agentMessage",
        )
        .every((n) => !(n.params.item as any).text.includes("CHILD PRIVATE")),
    );
  } finally {
    await f.close();
  }
});

test("Kimi admits one call per request to the active app's two conversational MCP tools", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd: f.root, dynamicTools: [DISCUSSION_TOOL, EVOLUTION_INTENT_TOOL] },
    );
    const prompt = (text: string) =>
      f.client.request("turn/start", {
        threadId: thread.id,
        input: [{ type: "text", text }],
      });
    for (const [index, [marker, tool]] of (
      [
        ["[DISCUSSION_APPROVAL]", DISCUSSION_TOOL],
        ["[FOLLOW_UP_APPROVAL]", EVOLUTION_INTENT_TOOL],
      ] as const
    ).entries()) {
      await prompt(marker);
      await until(() => f.requests.length === index + 1);
      const managed = f.requests[index];
      assert.equal(managed.method, "item/tool/call");
      assert.equal(managed.params.tool, tool.name);
      assert.equal(managed.params.nativeItemId, "discussion-approval");
      f.client.respond(managed.id, { success: true, contentItems: [] });
      await until(() => f.ended() === index + 1);
    }

    for (const [index, marker] of [
      "[DISCUSSION_APPROVAL] [EXTERNAL_SERVER]",
      "[FOLLOW_UP_APPROVAL] [OTHER_SESSION]",
    ].entries()) {
      await prompt(marker);
      await until(() => f.requests.length === index + 3);
      const request = f.requests.at(-1)!;
      assert.equal(request.method, "item/tool/requestApproval");
      const decline = approvalChoices(request).find(
        (choice) => choice.kind === "decline",
      );
      assert.ok(decline);
      f.client.respond(request.id, { decision: decline.native });
      await until(() => f.ended() === index + 3);
    }
  } finally {
    await f.close();
  }
});
test("Kimi admits each registered collaboration RPC once in Plan, preserving write and plan-exit restrictions", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<{ thread: { id: string } }>(
      "thread/start",
      {
        cwd: f.root,
        readOnly: true,
        dynamicTools: structuredClone(AGENT_TOOLS),
      },
    );
    for (const [index, tool] of AGENT_TOOLS.entries()) {
      const previous = f.requests.length;
      const repeat = index === 0;
      const { turn } = await f.client.request<{ turn: { id: string } }>(
        "turn/start",
        {
          threadId: thread.id,
          input: [
            {
              type: "text",
              text: `[COLLABORATION ${tool.name}] ${repeat ? "[REPEAT] [PLAN_EXIT] [DEVELOP]" : ""}`,
            },
          ],
        },
      );
      await until(() => f.requests.length > previous);
      const managed = f.requests[previous];
      assert.equal(managed.method, "item/tool/call");
      assert.equal(managed.params.threadId, thread.id);
      assert.equal(managed.params.turnId, turn.id);
      assert.equal(managed.params.tool, tool.name);
      assert.equal(managed.params.nativeItemId, "collaboration-approval");
      f.client.respond(managed.id, { success: true, contentItems: [] });
      if (repeat) {
        await until(() => f.requests.length === previous + 2);
        const repeated = f.requests.at(-1)!;
        assert.equal(repeated.method, "item/tool/requestApproval");
        f.client.respond(repeated.id, { decision: "decline" });
      }
      await until(() => f.ended() === index + 1);
    }
    assert.equal(
      JSON.parse(await readFile(f.native(thread.id), "utf8")).mode,
      "plan",
    );
    assert.equal(
      JSON.parse(
        await readFile(path.join(f.root, "native/plan-exit.json"), "utf8"),
      ).outcome.outcome,
      "cancelled",
    );
    await assert.rejects(readFile(path.join(f.root, "course.js")));
  } finally {
    await f.close();
  }
});

test("Kimi never trusts a collaboration title without the active registered tool and matching native call", async () => {
  const f = await setup();
  try {
    const [tool, other, duplicate] = AGENT_TOOLS;
    const { thread } = await f.client.request<{ thread: { id: string } }>(
      "thread/start",
      {
        cwd: f.root,
        dynamicTools: [
          tool,
          duplicate,
          structuredClone(duplicate),
          { ...other, inputSchema: { type: "string" } },
          { ...tool, name: "selfme_agent_probe" },
        ],
      },
    );
    const markers = [
      "[EXTERNAL_SERVER]",
      "[OTHER_SESSION]",
      "[NO_OBSERVATION]",
      "[UPDATE_ONLY]",
      "[RENAME]",
      "[OTHER_ID]",
      "[SHELL]",
      "[SPOOF]",
      "[META_SPOOF]",
      "[CHANGED_INPUT]",
      "[SESSION_ONLY]",
      "[DUPLICATE_OPTION]",
      "[UNLABELED_DUPLICATE]",
      "[CANCEL_THEN_REOPEN]",
      "[CLOSED]",
    ].map((marker) => `[COLLABORATION ${tool.name}] ${marker}`);
    markers.push(
      `[COLLABORATION ${other.name}]`,
      `[COLLABORATION ${duplicate.name}]`,
      "[COLLABORATION selfme_agent_probe]",
      "[COLLABORATION selfme_agent_ack]",
    );
    for (const [index, text] of markers.entries()) {
      await f.client.request("turn/start", {
        threadId: thread.id,
        input: [{ type: "text", text }],
      });
      await until(
        () => f.requests.length === index + 1 || f.ended() === index + 1,
      );
      const request = f.requests[index];
      assert.equal(request?.method, "item/tool/requestApproval", text);
      const decline = approvalChoices(request).find(
        (choice) => choice.kind === "decline",
      );
      assert.ok(decline);
      f.client.respond(request.id, { decision: decline.native });
      await until(() => f.ended() === index + 1);
    }
  } finally {
    await f.close();
  }
});

test("Kimi Plan reaches the runtime delegation check and cannot authorize a write", async () => {
  const f = await setup();
  const runtime = new Runtime(f.store, {
    kimiClient: f.client,
    kimiToolInfo: { path: process.execPath, version: "2.6.0" },
    client: new CodexRPC(process.execPath, [
      path.resolve("tests/fixtures/app-server.mjs"),
    ]),
    toolInfo: { path: process.execPath, version: "fixture" },
    workspaceRoot: path.join(f.root, "workspaces"),
    threadOptions: { sandbox: "read-only", approvalPolicy: "on-request" },
  });
  try {
    await runtime.connect("kimi");
    const result = await runtime.command({
      type: "conversation.start",
      commandId: randomUUID(),
      toolOverride: "kimi",
      permissionMode: "plan",
      text: "[COLLABORATION selfme_agents_delegate]",
    });
    const runId = result.runId!;
    await until(() => f.store.run(runId).status === "completed");
    assert.ok(
      f.requests.some(
        (r) =>
          r.method === "item/tool/call" &&
          r.params.tool === "selfme_agents_delegate",
      ),
    );
    assert.equal(
      runtime.collaboration.delegationContext(runId).failedAttempts,
      1,
    );
    assert.equal(runtime.collaboration.list(runId).length, 0);
    assert.ok(
      f.store
        .items(runId)
        .some(
          (i) =>
            i.type === "mcpToolCall" &&
            i.status === "failed" &&
            i.details.includes("只读"),
        ),
    );
    assert.equal(f.store.run(runId).permissionSnapshot?.policy.readOnly, true);
  } finally {
    await runtime.close();
    await f.close(true);
  }
});

test("Kimi readonly phases enter native Plan and cannot approve leaving it", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
      readOnly: true,
    });
    assert.equal(
      (await f.client.request<any>("thread/read", { threadId: thread.id }))
        .nativeMode,
      "plan",
    );
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[PLAN_EXIT] [DEVELOP]" }],
    });
    await until(() => f.ended() === 1);
    assert.equal(f.requests.length, 0);
    assert.equal(
      JSON.parse(
        await readFile(path.join(f.root, "native/plan-exit.json"), "utf8"),
      ).outcome.outcome,
      "cancelled",
    );
    await assert.rejects(readFile(path.join(f.root, "course.js")));
    const next = await f.client.request<any>("thread/start", { cwd: f.root });
    await f.client.request("turn/start", {
      threadId: next.thread.id,
      input: [{ type: "text", text: "[PLAN_EXIT]" }],
    });
    await until(() => f.requests.length === 1);
    const choices = approvalChoices(f.requests[0]);
    assert.equal(choices[0].label, "按计划继续");
    f.client.respond(f.requests[0].id, { decision: choices[0].native });
    await until(() => f.ended() === 2);
  } finally {
    await f.close();
  }
});
test("Kimi file edits without native diffs use bounded before/after evidence and distinguish new from empty existing files", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    for (const [index, type] of ["add", "update"].entries()) {
      if (index) await writeFile(path.join(f.root, "course.js"), "");
      await f.client.request("turn/start", {
        threadId: thread.id,
        input: [{ type: "text", text: "[DEVELOP]" }],
      });
      await until(() => f.ended() === index + 1);
      const items = f.notifications.filter(
        (n) =>
          n.method === "item/completed" &&
          (n.params.item as any).type === "fileChange",
      );
      const item: any = items.at(-1)!.params.item;
      assert.equal(item.changes[0].kind.type, type);
      assert.equal(item.source, "selfme.kimiFileObservation");
      assert.match(item.changes[0].diff, /Learning/);
    }
  } finally {
    await f.close();
  }
});

test("Kimi pauses, resumes, and rejects unsupported live steering without claiming delivery", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[HOLD]" }],
    });
    await until(() =>
      f.notifications.some((n) => n.method === "item/agentMessage/delta"),
    );
    await assert.rejects(
      f.client.request("turn/steer", {
        threadId: thread.id,
        input: [{ type: "text", text: "new input" }],
      }),
      /本轮结束后/,
    );
    await f.client.request("turn/interrupt", { threadId: thread.id });
    assert.equal(f.ended(), 1);
    await f.client.request("thread/resume", {
      threadId: thread.id,
      cwd: f.root,
    });
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "resume" }],
    });
    await until(() => f.ended() === 2);
    assert.deepEqual(
      f.notifications
        .filter((n) => n.method === "turn/completed")
        .map((n) => (n.params.turn as any).status),
      ["interrupted", "completed"],
    );
  } finally {
    await f.close();
  }
});

test("Kimi keeps fragmented inline thoughts out of live replies and saved history", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[INLINE_THINKING]" }],
    });
    await until(() => f.ended() === 1);
    const visible =
      "已重新检查页面。\n\n```xml\n<thinking>Markup example</thinking>\n```\nEnglish summary.";
    assert.equal(
      f.notifications
        .filter((n) => n.method === "item/agentMessage/delta")
        .map((n) => n.params.delta)
        .join(""),
      visible,
    );
    assert.doesNotMatch(
      JSON.stringify(f.notifications),
      /Private typed|Private inline|Still private|Private child/,
    );
    const saved = await f.client.request<any>("thread/read", {
      threadId: thread.id,
    });
    const items = saved.thread.turns[0].items;
    const reply = items.find((item: any) => item.type === "agentMessage");
    const child = items.find((item: any) =>
      item.id.startsWith("kimi-child-message:"),
    );
    assert.equal(reply.text, visible);
    assert.equal(child.native.text, "发现了一个问题。");
  } finally {
    await f.close();
  }
});

test("Kimi Runtime preserves the selected model, file diffs, artifacts and independent CLI sessions and permission bindings", async () => {
  const f = await setup();
  const runtime = new Runtime(f.store, {
    kimiClient: f.client,
    kimiToolInfo: { path: process.execPath, version: "2.6.0" },
    client: new CodexRPC(process.execPath, [
      path.resolve("tests/fixtures/app-server.mjs"),
    ]),
    toolInfo: { path: process.execPath, version: "fixture" },
    workspaceRoot: path.join(f.root, "workspaces"),
  });
  try {
    await runtime.connect("kimi");
    await runtime.command({ type: "tool.select", id: "kimi" });
    await runtime.command({
      type: "role.save",
      expectedRevision: f.store.agentRoles().revision,
      role: {
        ...f.store.agentRoles().assistant,
        tool: "kimi",
        model: "kimi-fixture-pro",
        tuning: { effort: "off" },
      },
    });
    assert.throws(
      () =>
        runtime.kimiToolSettings.validateSelection("kimi-fixture-pro", {
          effort: "ultra",
        }),
      /未声明/,
    );
    assert.throws(
      () =>
        runtime.kimiToolSettings.validateSelection("kimi-fixture-pro", {
          effort: "off",
          speed: "priority",
        }),
      /未声明/,
    );
    const started = await runtime.command({
      type: "conversation.start",
      commandId: randomUUID(),
      text: "[QUESTION] [APPROVE] [DEVELOP]",
    });
    const id = started.runId!;
    await until(() => f.store.run(id).prompts.length);
    let prompt = f.store.run(id).prompts[0];
    await runtime.command({
      type: "prompt.answer",
      runId: id,
      promptId: prompt.id,
      answers: { scope: ["课程"] },
      commandId: randomUUID(),
    });
    await until(() =>
      f.store.run(id).prompts.some((p) => p.kind === "command"),
    );
    prompt = f.store.run(id).prompts.find((p) => p.kind === "command")!;
    await runtime.command({
      type: "prompt.answer",
      runId: id,
      promptId: prompt.id,
      decisionKey: "0",
      commandId: randomUUID(),
    });
    await until(() => f.store.run(id).status === "completed");
    const run = f.store.run(id);
    assert.equal(run.configuration?.effective.model, "kimi-fixture-pro");
    assert.equal(run.configuration?.effective.effort, "off");
    assert.equal(run.permissionSnapshot?.policy.toolId, "kimi");
    assert.ok(
      f.store
        .items(id)
        .some((i) => i.type === "fileChange" && i.status === "completed"),
    );
    assert.equal(run.artifacts?.length, 1);
    assert.match(await readFile(run.artifacts![0].path!, "utf8"), /Learning/);
    const conversation = f.store.conversation(run.conversationId!);
    await runtime.command({
      type: "tool.select",
      id: "codex",
      conversationId: conversation.id,
    });
    assert.equal(f.store.conversation(conversation.id).threadId, null);
    await runtime.command({
      type: "tool.select",
      id: "kimi",
      conversationId: conversation.id,
    });
    assert.equal(f.store.conversation(conversation.id).threadId, run.threadId);
    const next = await runtime.command({
      type: "conversation.message",
      conversationId: conversation.id,
      commandId: randomUUID(),
      text: "continue",
    });
    await until(() => f.store.run(next.runId!).status === "completed");
    assert.equal(f.store.run(next.runId!).threadId, run.threadId);
    assert.equal(runtime.snapshot().tools?.kimi?.name, "Kimi Code");
    const view = await runtime.command({
      type: "permissions.read",
      conversationId: conversation.id,
    });
    assert.equal(view.permissions?.toolId, "kimi");
    assert.equal(
      view.permissions?.options.find((o) => o.id === "auto-review")?.available,
      true,
    );
  } finally {
    await runtime.close();
    await f.close(true);
  }
});
test("Kimi reports missing history explicitly and leaves saved SelfMe records untouched", async () => {
  const f = await setup();
  let next: KimiClient | undefined;
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    await f.client.close();
    await rm(f.native(thread.id));
    next = f.make();
    await next.connect();
    await assert.rejects(
      next.request("thread/resume", { threadId: thread.id, cwd: f.root }),
      (e) => e instanceof NativeSessionUnavailable && e.toolId === "kimi",
    );
    assert.ok(f.store.preference("kimi.session." + thread.id.slice(5)));
    assert.equal(
      new KimiRequestError("session/resume", {
        code: -32603,
        message: "Network unavailable",
      }).isMissingSession(thread.id),
      false,
    );
  } finally {
    await next?.close();
    await f.close();
  }
});
test("one disconnected native Kimi process does not fail sibling conversations or reset the adapter", async () => {
  const f = await setup();
  const disconnected: unknown[] = [];
  f.client.on("disconnected", (e) => disconnected.push(e));
  try {
    const a = await f.client.request<any>("thread/start", { cwd: f.root });
    const b = await f.client.request<any>("thread/start", { cwd: f.root });
    await f.client.request("turn/start", {
      threadId: a.thread.id,
      input: [{ type: "text", text: "[HOLD]" }],
    });
    await f.client.request("turn/start", {
      threadId: b.thread.id,
      input: [{ type: "text", text: "[DISCONNECT]" }],
    });
    await until(() => f.ended() === 1);
    const done = f.notifications.find((n) => n.method === "turn/completed")!;
    assert.equal(done.params.threadId, b.thread.id);
    assert.equal((done.params.turn as any).status, "failed");
    assert.equal(
      (await f.client.request<any>("thread/read", { threadId: a.thread.id }))
        .thread.status.type,
      "active",
    );
    assert.equal(disconnected.length, 0);
    const c = await f.client.request<any>("thread/start", { cwd: f.root });
    await f.client.request("turn/start", {
      threadId: c.thread.id,
      input: [{ type: "text", text: "hello" }],
    });
    await until(() => f.ended() === 2);
    await f.client.request("turn/interrupt", { threadId: a.thread.id });
    assert.equal(f.ended(), 3);
  } finally {
    await f.close();
  }
});

test("Kimi reloads CLI-owned defaults for new work and refreshes without changing an existing native session", async () => {
  const f = await setup();
  try {
    const before = await f.client.request<any>("config/read", { cwd: f.root });
    assert.equal(before.config.model, "kimi-fixture-pro");
    const existing = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    await writeFile(
      path.join(f.root, "native/model-defaults.json"),
      JSON.stringify({ model: "kimi-fixture-flash", effort: "on" }),
    );
    const after = await f.client.request<any>("config/read", { cwd: f.root });
    assert.equal(after.config.model, "kimi-fixture-flash");
    assert.equal(after.config.model_reasoning_effort, "on");
    const catalog = await f.client.request<any>("model/list", {});
    assert.equal(
      catalog.data.find((m: any) => m.isDefault).model,
      "kimi-fixture-flash",
    );
    assert.equal(
      (
        await f.client.request<any>("thread/read", {
          threadId: existing.thread.id,
        })
      ).model,
      "kimi-fixture-pro",
    );
    const next = await f.client.request<any>("thread/start", { cwd: f.root });
    assert.equal(next.model, "kimi-fixture-flash");
  } finally {
    await f.close();
  }
});

test("Kimi omits a rejected model without losing the other models and their independent thinking choices", async () => {
  const f = await setup();
  try {
    await writeFile(
      path.join(f.root, "native/model-defaults.json"),
      JSON.stringify({ rejectedModel: "kimi-fixture-flash" }),
    );
    const catalog = await f.client.request<any>("model/list", {});
    assert.deepEqual(
      catalog.data.map((model: any) => model.model),
      ["kimi-fixture-pro", "kimi-fixture-basic"],
    );
    assert.equal(catalog.data[0].supportedReasoningEfforts.length, 2);
    assert.equal(catalog.data[1].supportedReasoningEfforts, undefined);
  } finally {
    await f.close();
  }
});

test("Kimi executable detection validates the native program and distinguishes a missing binary from a broken installation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-kimi-path-"));
  try {
    const exe = path.join(root, "Kimi Code");
    await writeFile(
      exe,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "kimi 2.6.0 (fixture)"; else echo "stdio headless --model"; fi\n',
    );
    await chmod(exe, 0o755);
    assert.equal((await findKimi(exe)).version, "2.6.0");
    await assert.rejects(
      findKimi(path.join(root, "missing")),
      (e) => e instanceof KimiExecutableNotFound,
    );
    await writeFile(
      exe,
      '#!/bin/sh\necho "dependency not found" >&2\nexit 1\n',
    );
    await assert.rejects(
      findKimi(exe),
      (e) => !(e instanceof KimiExecutableNotFound),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Kimi does not apply another model's inherited thinking setting to a model without that capability", async () => {
  const f = await setup();
  const runtime = new Runtime(f.store, {
    kimiClient: f.client,
    kimiToolInfo: { path: process.execPath, version: "2.6.0" },
    workspaceRoot: path.join(f.root, "workspaces"),
  });
  try {
    await runtime.connect("kimi");
    await runtime.command({ type: "tool.select", id: "kimi" });
    await runtime.command({
      type: "role.save",
      expectedRevision: f.store.agentRoles().revision,
      role: {
        ...f.store.agentRoles().assistant,
        tool: "kimi",
        model: "kimi-fixture-basic",
        tuning: undefined,
      },
    });
    const started = await runtime.command({
      type: "conversation.start",
      text: "hello",
      commandId: randomUUID(),
    });
    await until(() => f.store.run(started.runId!).status === "completed");
    assert.equal(
      f.store.run(started.runId!).configuration?.effective.model,
      "kimi-fixture-basic",
    );
    assert.equal(
      f.store.run(started.runId!).configuration?.effective.effort,
      null,
    );
  } finally {
    await runtime.close();
    await f.close(true);
  }
});
