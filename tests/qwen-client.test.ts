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
import { QwenClient } from "../packages/engine/src/qwen/client.ts";
import { QwenConnection } from "../packages/engine/src/qwen/connection.ts";
import { QwenRequestError } from "../packages/engine/src/qwen/errors.ts";
import {
  findQwen,
  QwenExecutableNotFound,
} from "../packages/engine/src/qwen/executable.ts";
import { Store } from "../packages/engine/src/store.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { approvalChoices } from "../packages/engine/src/prompts.ts";
import { nativeThreadTool } from "../packages/contracts/src/ui-services.ts";
import { NativeSessionUnavailable } from "../packages/engine/src/native-session.ts";
import type {
  Notification,
  ServerRequest,
} from "../packages/engine/src/codex/rpc.ts";

const fixture = path.resolve("tests/fixtures/qwen-acp-protocol.mjs");
async function until(fn: () => unknown) {
  const end = Date.now() + 7000;
  while (!fn()) {
    assert.ok(Date.now() < end, "Timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function setup(fixtureFlags: string[] = []) {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-qwen-test-")),
  );
  const store = new Store(path.join(root, "test.sqlite"));
  const launches: Array<{ cwd: string; args: string[] }> = [];
  const make = () =>
    new QwenClient(process.execPath, {
      store,
      connection: (exe, args, cwd) => {
        launches.push({ cwd, args });
        return new QwenConnection(
          exe,
          [
            fixture,
            ...args,
            ...fixtureFlags,
            "--fixture-store",
            path.join(root, "native"),
          ],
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
      path.join(root, "native", id.slice("qwen:".length) + ".json"),
    async close(closed = false) {
      await client.close();
      if (!closed) store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
test("Qwen text-only background sessions explicitly disable built-ins, ambient MCP and disk hooks", async () => {
  const f = await setup();
  try {
    const thread = await f.client.request<any>("thread/start", {
      cwd: f.root,
      readOnly: true,
      sandbox: "read-only",
      ephemeral: true,
      backgroundText: true,
      dynamicTools: [],
    });
    assert.equal(thread.readOnly, true);
    const args = f.launches.at(-1)!.args;
    assert.ok(args.includes("--tools"));
    assert.equal(args[args.indexOf("--tools") + 1], "");
    assert.ok(args.includes("--strict-mcp-config"));
    assert.equal(args[args.indexOf("--mcp-config") + 1], '{"mcpServers":{}}');
    assert.deepEqual(JSON.parse(args[args.indexOf("--settings") + 1]), {
      disableAllHooks: true,
    });
    await assert.rejects(
      () =>
        f.client.request("thread/start", {
          cwd: f.root,
          readOnly: true,
          backgroundText: true,
          dynamicTools: [{ name: "unexpected" }],
        }),
      /cannot load tools/,
    );
  } finally {
    await f.close();
  }
});
test("qwen resolves an explicitly selected model in an isolated metadata session during concurrent refresh", async () => {
  const f = await setup();
  try {
    const [catalog, selected] = await Promise.all([
      f.client.request<any>("model/list", {}),
      f.client.request<any>("config/read", {
        cwd: f.root,
        model: "qwen-fixture-flash",
      }),
    ]);
    assert.ok(catalog.data.length > 1);
    assert.equal(selected.config.model, "qwen-fixture-flash");
    const nativeDefault = await f.client.request<any>("config/read", {
      cwd: f.root,
    });
    assert.notEqual(nativeDefault.config.model, selected.config.model);
    assert.ok(!f.notifications.some((n) => n.method === "turn/started"));
  } finally {
    await f.close();
  }
});
test("Qwen accepts a config-options-only catalog and prioritizes the current native effort option", async () => {
  const f = await setup(["--fixture-options-only"]);
  try {
    const { data } = await f.client.request<any>("model/list", {});
    assert.deepEqual(
      data.map((e: any) => e.model),
      ["qwen-fixture-pro", "qwen-fixture-flash"],
    );
    assert.deepEqual(
      data[0].supportedReasoningEfforts.map((e: any) => e.reasoningEffort),
      ["xhigh", "high", "medium", "low"],
    );
    assert.equal(data[1].supportedReasoningEfforts, undefined);
    assert.ok(!f.notifications.some((n) => n.method === "turn/started"));
  } finally {
    await f.close();
  }
});
test("Qwen adopts per-process model/effort flags, reports only declared options, and restores the exact session", async () => {
  const f = await setup();
  let next: QwenClient | undefined;
  try {
    const catalogue = await f.client.request<any>("model/list", {});
    assert.equal(catalogue.data[0].supportedReasoningEfforts.length, 4);
    assert.deepEqual(catalogue.data[1].supportedReasoningEfforts, [
      { reasoningEffort: "high" },
      { reasoningEffort: "low" },
    ]);
    assert.ok(catalogue.data.every((m: any) => m.supportsSpeed === false));
    const params = {
      cwd: f.root,
      model: "qwen-fixture-flash",
      config: { model_reasoning_effort: "low" },
    };
    const { thread, model } = await f.client.request<any>(
      "thread/start",
      params,
    );
    assert.equal(nativeThreadTool(thread.id), "qwen");
    assert.equal(model, params.model);
    // Qwen's effort flag is fixed at process launch. Reject a stale process before sending input.
    await assert.rejects(
      f.client.request("turn/start", {
        threadId: thread.id,
        effort: "high",
        input: [{ type: "text", text: "wrong process" }],
      }),
      /推理强度/,
    );
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "hello" }],
    });
    await until(() => f.ended() === 1);
    const native = JSON.parse(await readFile(f.native(thread.id), "utf8"));
    assert.equal(native.model, params.model);
    assert.equal(native.effort, "low");
    assert.ok(native.flags.includes("--model"));
    assert.ok(native.flags.includes("--reasoning-effort"));
    assert.ok(!native.flags.includes("--tools"));
    assert.ok(!native.flags.includes("--strict-mcp-config"));
    await f.client.close();
    next = f.make();
    await next.connect();
    const resumed = await next.request<any>("thread/resume", {
      threadId: thread.id,
      ...params,
    });
    assert.equal(resumed.thread.id, thread.id);
    assert.equal(resumed.thread.turns.length, 1);
    assert.equal(resumed.model, params.model);
  } finally {
    await next?.close();
    await f.close();
  }
});
test("Qwen native questions, native forms, approval scopes and original ids round trip", async () => {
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
    f.client.respond(q.id, {
      answers: { q0: { answers: ["Course", "Homework"] } },
    });
    await until(() => f.requests.length === 2);
    assert.deepEqual(
      JSON.parse(
        await readFile(path.join(f.root, "native/native-answer.json"), "utf8"),
      ),
      { action: "accept", content: { q0: ["Course", "Homework"] } },
    );
    const approval = f.requests[1],
      choices = approvalChoices(approval);
    assert.deepEqual(
      choices.map((c) => c.kind),
      ["persistent", "once", "decline"],
    );
    assert.equal(choices[0].label, "记住此命令规则");
    assert.equal(choices[0].scopeText, "命令规则：node --test");
    f.client.respond(approval.id, { decision: choices[1].native });
    await until(() => f.ended() === 1);
    assert.equal(
      JSON.parse(
        await readFile(path.join(f.root, "native/permission.json"), "utf8"),
      ).outcome.optionId,
      "proceed_once",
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
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[ELICIT]" }],
    });
    await until(() => f.requests.length === 3);
    assert.equal(f.requests[2].method, "mcpServer/elicitation/request");
    f.client.respond(f.requests[2].id, {
      action: "accept",
      content: { title: "Course" },
    });
    await until(() => f.ended() === 2);
  } finally {
    await f.close();
  }
});
test("Qwen read-only sessions enforce a native tool allowlist, isolate MCP and hooks, and never offer write approvals", async () => {
  const f = await setup();
  try {
    const count = f.launches.length;
    const thread = await f.client.request<{
      thread: { id: string };
      readOnly: boolean;
      nativeMode: string;
    }>("thread/start", {
      cwd: f.root,
      readOnly: true,
      nativePermissionMode: "yolo",
      dynamicTools: [
        {
          name: "selfme_project_state",
          description: "Read owned state",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "unsafe_write",
          description: "Must not be exposed",
          inputSchema: { type: "object" },
        },
      ],
      config: { "mcp_servers.ambient": { url: "http://127.0.0.1:1/mcp" } },
    });
    assert.equal(thread.readOnly, true);
    assert.equal(thread.nativeMode, "default");
    const args = f.launches.at(-1)!.args;
    const tools = args.slice(
      args.indexOf("--tools") + 1,
      args.indexOf("--strict-mcp-config"),
    );
    assert.deepEqual(tools, ["Read", "Glob", "Grep", "WebFetch"]);
    assert.ok(args.includes('{"mcpServers":{}}'));
    assert.ok(args.includes('{"disableAllHooks":true}'));
    assert.ok(args.includes("mcp__selfme__selfme_project_state"));
    assert.ok(!args.includes("mcp__selfme__unsafe_write"));
    const saved = JSON.parse(
      await readFile(
        path.join(f.root, "native", thread.thread.id.slice(5) + ".json"),
        "utf8",
      ),
    );
    assert.equal(saved.mcp.length, 1);
    assert.equal(saved.mcp[0].name, "selfme");
    const descriptor = saved.mcp[0];
    const headers = Object.fromEntries(
      descriptor.headers.map((h: { name: string; value: string }) => [
        h.name,
        h.value,
      ]),
    );
    const response = await fetch(descriptor.url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    });
    const listed = (await response.json()) as {
      result: { tools: { name: string }[] };
    };
    assert.ok(!listed.result.tools.some((t) => t.name === "unsafe_write"));
    await f.client.request("turn/start", {
      threadId: thread.thread.id,
      input: [{ type: "text", text: "[APPROVE]" }],
    });
    await until(() => f.ended() === 1);
    assert.equal(f.requests.length, 0);
    const decision = JSON.parse(
      await readFile(path.join(f.root, "native", "permission.json"), "utf8"),
    );
    assert.equal(decision.outcome.outcome, "cancelled");
    assert.equal(f.launches.length, count + 1);
    const policy = await f.client.request<any>("permissions/read", {
      cwd: f.root,
      mode: "auto-review",
    });
    assert.equal(policy.policy.nativeMode, "auto");
  } finally {
    await f.close();
  }
});
test("Qwen restricted web reads request only one-off consent and cannot save a broader native rule", async () => {
  const f = await setup();
  try {
    const opened = await f.client.request<any>("thread/start", {
      cwd: f.root,
      readOnly: true,
      nativePermissionMode: "yolo",
      dynamicTools: [
        {
          name: "selfme_browser",
          description: "Owned browser channel",
          inputSchema: { type: "object" },
        },
      ],
    });
    assert.equal(opened.readOnly, true);
    await f.client.request("turn/start", {
      threadId: opened.thread.id,
      input: [{ type: "text", text: "[WEB_BATCH]" }],
    });
    await until(() => f.requests.length === 3);
    for (const [index, request] of f.requests.entries()) {
      const choices = request.params.availableDecisions as Array<{
        nativeApproval: { id: string; kind: string };
      }>;
      assert.deepEqual(
        choices.map((c) => c.nativeApproval.kind),
        ["once", "decline"],
      );
      f.client.respond(request.id, {
        decision: {
          nativeApproval: {
            id: index === 0 ? "proceed_always_and_save" : "proceed_once",
          },
        },
      });
    }
    await until(() => f.requests.length === 4);
    const initial = JSON.parse(
      await readFile(
        path.join(f.root, "native", "web-batch-first.json"),
        "utf8",
      ),
    );
    assert.equal(
      initial[0].outcome.outcome,
      "cancelled",
      "forged broad choices cannot widen the restricted session",
    );
    f.client.respond(f.requests[3].id, {
      decision: { nativeApproval: { id: "proceed_once" } },
    });
    await until(() => f.ended() === 1);
    assert.equal(
      (
        await f.client.request<any>("thread/read", {
          threadId: opened.thread.id,
        })
      ).readOnly,
      true,
    );
    const args = f.launches.at(-1)!.args;
    assert.ok(
      args.join(" ").includes("selfme_browser"),
      "the restricted SelfMe browser route remains available",
    );
  } finally {
    await f.close();
  }
});
test("Qwen restricted reads reject disguised writes and credential URLs before presenting consent", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
      readOnly: true,
    });
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[READ_PERMISSION_SCOPE]" }],
    });
    await until(() => f.requests.length === 1);
    assert.equal(f.requests[0].params.itemId, "read-scope-6");
    f.client.respond(f.requests[0].id, {
      decision: { nativeApproval: { id: "proceed_once" } },
    });
    await until(() => f.ended() === 1);
    const results = JSON.parse(
      await readFile(path.join(f.root, "native", "read-scope.json"), "utf8"),
    );
    assert.deepEqual(
      results.slice(0, 6).map((r: any) => r.outcome.outcome),
      Array(6).fill("cancelled"),
    );
    assert.equal(results[6].outcome.optionId, "proceed_once");
    assert.equal(
      f.requests.length,
      1,
      "a reassuring display title must not turn an unsupported operation into an approval",
    );
  } finally {
    await f.close();
  }
});
test("Qwen pauses, resumes, and rejects unsupported live steering without claiming delivery", async () => {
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

test("Qwen Runtime preserves the selected model, file diffs, artifacts and independent CLI sessions and permission bindings", async () => {
  const f = await setup();
  const runtime = new Runtime(f.store, {
    qwenClient: f.client,
    qwenToolInfo: { path: process.execPath, version: "1.0.0-preview.1" },
    client: new CodexRPC(process.execPath, [
      path.resolve("tests/fixtures/app-server.mjs"),
    ]),
    toolInfo: { path: process.execPath, version: "fixture" },
    workspaceRoot: path.join(f.root, "workspaces"),
  });
  try {
    await runtime.connect("qwen");
    await runtime.command({ type: "tool.select", id: "qwen" });
    await runtime.command({
      type: "role.save",
      expectedRevision: f.store.agentRoles().revision,
      role: {
        ...f.store.agentRoles().assistant,
        tool: "qwen",
        model: "qwen-fixture-pro",
        tuning: { effort: "low" },
      },
    });
    assert.throws(
      () =>
        runtime.qwenToolSettings.validateSelection("qwen-fixture-pro", {
          effort: "ultra",
        }),
      /未声明/,
    );
    assert.throws(
      () =>
        runtime.qwenToolSettings.validateSelection("qwen-fixture-pro", {
          effort: "low",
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
    assert.equal(run.configuration?.effective.model, "qwen-fixture-pro");
    assert.equal(run.configuration?.effective.effort, "low");
    assert.equal(run.permissionSnapshot?.policy.toolId, "qwen");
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
      id: "qwen",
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
    assert.equal(runtime.snapshot().tools?.qwen?.name, "Qwen Code");
    const view = await runtime.command({
      type: "permissions.read",
      conversationId: conversation.id,
    });
    assert.equal(view.permissions?.toolId, "qwen");
    assert.equal(
      view.permissions?.options.find((o) => o.id === "auto-review")?.available,
      true,
    );
  } finally {
    await runtime.close();
    await f.close(true);
  }
});
test("Qwen reports missing history explicitly and leaves saved SelfMe records untouched", async () => {
  const f = await setup();
  let next: QwenClient | undefined;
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
      (e) => e instanceof NativeSessionUnavailable && e.toolId === "qwen",
    );
    assert.ok(f.store.preference("qwen.session." + thread.id.slice(5)));
    assert.equal(
      new QwenRequestError("session/resume", {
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
test("one disconnected native Qwen process does not fail sibling conversations or reset the adapter", async () => {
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

test("Qwen reloads CLI-owned defaults for new work and refreshes without changing an existing native session", async () => {
  const f = await setup();
  try {
    const before = await f.client.request<any>("config/read", { cwd: f.root });
    assert.equal(before.config.model, "qwen-fixture-pro");
    const existing = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    await writeFile(
      path.join(f.root, "native/model-defaults.json"),
      JSON.stringify({ model: "qwen-fixture-flash", effort: "low" }),
    );
    const after = await f.client.request<any>("config/read", { cwd: f.root });
    assert.equal(after.config.model, "qwen-fixture-flash");
    assert.equal(after.config.model_reasoning_effort, "low");
    const catalog = await f.client.request<any>("model/list", {});
    assert.equal(
      catalog.data.find((m: any) => m.isDefault).model,
      "qwen-fixture-flash",
    );
    assert.equal(
      (
        await f.client.request<any>("thread/read", {
          threadId: existing.thread.id,
        })
      ).model,
      "qwen-fixture-pro",
    );
    const next = await f.client.request<any>("thread/start", { cwd: f.root });
    assert.equal(next.model, "qwen-fixture-flash");
  } finally {
    await f.close();
  }
});

for (const followsCli of [true, false]) {
  test(`Retrying failed Qwen work ${followsCli ? "follows the current native model" : "keeps the explicitly selected model"}`, async () => {
    const f = await setup();
    const runtime = new Runtime(f.store, {
      qwenClient: f.client,
      qwenToolInfo: { path: process.execPath, version: "fixture" },
      workspaceRoot: path.join(f.root, "workspaces"),
    });
    try {
      await runtime.connect("qwen");
      const started = await runtime.command({
        type: "conversation.start",
        toolOverride: "qwen",
        modelOverride: followsCli ? undefined : "qwen-fixture-pro",
        text: "[FAIL_ONCE]",
        commandId: randomUUID(),
      });
      const runId = started.runId!;
      await until(() => f.store.run(runId).status === "failed");
      const failed = f.store.run(runId);
      assert.match(failed.error!, /Native model service unavailable/);
      assert.equal(failed.configuration?.effective.model, "qwen-fixture-pro");
      assert.ok(failed.threadId);
      await writeFile(
        path.join(f.root, "native/model-defaults.json"),
        JSON.stringify({
          model: "qwen-fixture-flash",
          effort: "low",
          ...(followsCli ? { retiredModel: "qwen-fixture-pro" } : {}),
        }),
      );
      await runtime.command({ type: "tool.models.refresh", id: "qwen" });
      assert.equal(
        runtime.qwenToolSettings.read().effective?.model,
        "qwen-fixture-flash",
      );
      assert.equal(
        f.store.run(runId).configuration?.effective.model,
        "qwen-fixture-pro",
      );
      await f.client.request("thread/unsubscribe", {
        threadId: failed.threadId,
      });

      await runtime.command({
        type: "run.resume",
        runId,
        commandId: randomUUID(),
      });
      await until(() =>
        ["completed", "failed"].includes(f.store.run(runId).status),
      );
      const retried = f.store.run(runId);
      const expected = followsCli ? "qwen-fixture-flash" : "qwen-fixture-pro";
      assert.equal(retried.status, "completed", retried.error ?? "");
      assert.equal(retried.threadId, failed.threadId);
      assert.deepEqual(
        retried.configuration?.requested,
        failed.configuration?.requested,
      );
      assert.equal(retried.configuration?.effective.model, expected);
      const native = JSON.parse(
        await readFile(f.native(retried.threadId!), "utf8"),
      );
      assert.equal(native.model, expected);
      assert.equal(native.promptCount, 2);
    } finally {
      await runtime.close();
      await f.close(true);
    }
  });
}

test("Qwen native English permission labels are localized without changing persistent or edit-session option ids", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    for (const [index, marker, id, kind, label] of [
      [
        0,
        "[RAW_SCOPE]",
        "proceed_always_and_save",
        "persistent",
        "记住此命令规则",
      ],
      [1, "[EDIT_SCOPE]", "proceed_always", "session", "本会话"],
    ] as const) {
      await f.client.request("turn/start", {
        threadId: thread.id,
        input: [{ type: "text", text: `[APPROVE] ${marker}` }],
      });
      await until(() => f.requests.length === index + 1);
      const request = f.requests[index],
        choices = approvalChoices(request);
      assert.equal(choices[0].kind, kind);
      assert.equal(choices[0].label, label);
      f.client.respond(request.id, { decision: choices[0].native });
      await until(() => f.ended() === index + 1);
      const response = JSON.parse(
        await readFile(path.join(f.root, "native/permission.json"), "utf8"),
      );
      assert.equal(response.outcome.optionId, id);
    }
  } finally {
    await f.close();
  }
});

test("Qwen executable detection validates the native program and distinguishes a missing binary from a broken installation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-qwen-path-"));
  try {
    const exe = path.join(root, "Qwen Code");
    await writeFile(
      exe,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "qwen 1.0.0-preview.1 (fixture)"; else echo "stdio headless --model"; fi\n',
    );
    await chmod(exe, 0o755);
    assert.equal((await findQwen(exe)).version, "1.0.0-preview.1");
    await assert.rejects(
      findQwen(path.join(root, "missing")),
      (e) => e instanceof QwenExecutableNotFound,
    );
    await writeFile(
      exe,
      '#!/bin/sh\necho "dependency not found" >&2\nexit 1\n',
    );
    await assert.rejects(
      findQwen(exe),
      (e) => !(e instanceof QwenExecutableNotFound),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Qwen's versioned missing-session errors require the exact native receipt", () => {
  const id = randomUUID();
  assert.equal(
    new QwenRequestError("session/resume", {
      code: -32602,
      message: `Invalid session identifier "${id}".`,
      data: { code: "INVALID_SESSION_IDENTIFIER", sessionId: id },
    }).isMissingSession(id),
    true,
  );
  assert.equal(
    new QwenRequestError("session/resume", {
      code: -32002,
      message: "No previous sessions found",
      data: { code: "NO_SESSIONS_FOUND", sessionId: id },
    }).isMissingSession(id),
    true,
  );
  assert.equal(
    new QwenRequestError("session/resume", {
      code: 500,
      message: "Authentication unavailable",
      data: { sessionId: id },
    }).isMissingSession(id),
    false,
  );
  assert.equal(
    new QwenRequestError("session/resume", {
      code: -32602,
      message: "Invalid session identifier",
      data: { code: "INVALID_SESSION_IDENTIFIER", sessionId: randomUUID() },
    }).isMissingSession(id),
    false,
  );
});

test("a native permission request alone never creates a running command or phantom result", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    const work = f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[PERMISSION_ONLY]" }],
    });
    await until(() =>
      f.requests.some((r) => r.method === "item/tool/requestApproval"),
    );
    const permission = f.requests.find(
      (r) => r.method === "item/tool/requestApproval",
    )!;
    assert.equal(
      f.notifications.some(
        (n) => (n.params as any).item?.id === "permission-only",
      ),
      false,
    );
    const launchCount = f.launches.length;
    f.client.respond(permission.id, {
      decision: { nativeApproval: { id: "proceed_always" } },
    });
    await work;
    await until(() => f.ended() === 1);
    assert.equal(
      f.notifications.some(
        (n) => (n.params as any).item?.id === "permission-only",
      ),
      false,
    );
    assert.equal(
      JSON.parse(
        await readFile(
          path.join(f.root, "native", "permission-only.json"),
          "utf8",
        ),
      ).outcome.optionId,
      "proceed_always",
    );
    assert.equal(
      f.launches.filter((v) => v.args.includes("--acp")).length,
      launchCount,
      "approval must not recreate a task session",
    );
  } finally {
    await f.close();
  }
});
