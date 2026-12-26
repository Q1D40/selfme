import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  realpath,
  rm,
  readFile,
  readdir,
  access,
  writeFile,
  chmod,
  mkdir,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { AntigravityClient } from "../packages/engine/src/antigravity/client.ts";
import { AntigravityConnection } from "../packages/engine/src/antigravity/connection.ts";
import { Store } from "../packages/engine/src/store.ts";
import { ToolSettingsService } from "../packages/engine/src/tool-settings.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import {
  permissionView,
  verifyPermission,
} from "../packages/engine/src/codex/permissions.ts";
import type { NativePermissionPolicy } from "../packages/contracts/src/contracts.ts";
import { approvalChoices } from "../packages/engine/src/prompts.ts";
import { SELFME_TOOLS } from "../packages/engine/src/codex/tools.ts";
import { nativeThreadTool } from "../packages/contracts/src/ui-services.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import {
  findAntigravity,
  AntigravityExecutableNotFound,
} from "../packages/engine/src/antigravity/executable.ts";
import { localCliEnvironment } from "../packages/engine/src/acp/environment.ts";
import { AntigravityMcp } from "../packages/engine/src/antigravity/mcp.ts";
import { isManagedAntigravityWorkspace } from "../packages/engine/src/antigravity/workspace.ts";
import type {
  ServerRequest,
  Notification,
} from "../packages/engine/src/codex/rpc.ts";
const fixture = path.resolve("tests/fixtures/antigravity-acp-protocol.mjs");
async function until(fn: () => unknown, timeout = 6000) {
  const end = Date.now() + timeout;
  while (!fn()) {
    assert.ok(Date.now() < end, "Timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function setup(fixtureFlags: string[] = [], connect = true) {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-antigravity-test-")),
  );
  const store = new Store(path.join(root, "test.sqlite"));
  const factory = () =>
    new AntigravityClient(process.execPath, {
      store,
      connection: (executable, args, cwd) =>
        new AntigravityConnection(
          executable,
          [
            fixture,
            ...args,
            ...fixtureFlags,
            "--fixture-store",
            path.join(root, "native"),
          ],
          cwd,
        ),
    });
  const client = factory(),
    notifications: Notification[] = [],
    requests: ServerRequest[] = [];
  client.on("notification", (n) => notifications.push(n));
  client.on("request", (r) => requests.push(r));
  if (connect) await client.connect();
  return {
    root,
    store,
    client,
    factory,
    notifications,
    requests,
    async close(databaseClosed = false) {
      await client.close();
      if (!databaseClosed) store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
test("Antigravity uses native authentication and surfaces a login requirement without choosing a method", async () => {
  const ready = await setup();
  const unauthenticated = await setup(["--fixture-auth-required"], false);
  try {
    const { thread } = await ready.client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd: ready.root },
    );
    assert.match(thread.id, /^antigravity:/);
    await assert.rejects(
      unauthenticated.client.connect(),
      /Antigravity CLI 需要认证/,
    );
    for (const fixture of [ready, unauthenticated]) {
      await assert.rejects(
        access(path.join(fixture.root, "native", "unexpected-authenticate")),
        { code: "ENOENT" },
      );
    }
  } finally {
    await Promise.all([ready.close(), unauthenticated.close()]);
  }
});
test("one settings refresh reads both native defaults and choices from a single fresh session", async () => {
  const f = await setup();
  try {
    const settings = new ToolSettingsService(f.store, () => {}, "antigravity");
    const count = async () =>
      (await readdir(path.join(f.root, "native"))).filter((x) =>
        x.endsWith(".json"),
      ).length;
    const initial = await count();
    await Promise.all([settings.refresh(f.client), settings.refresh(f.client)]);
    assert.equal(await count(), initial + 1);
    await settings.refresh(f.client);
    assert.equal(await count(), initial + 2);
    assert.ok(settings.snapshot().antigravity.models.length);
  } finally {
    await f.close();
  }
});
test("Antigravity surfaces standalone billing diagnostics without misclassifying quoted warnings", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd: f.root },
    );
    for (const [text, expected] of [
      ["\n⚠ 账户余额不足以支付本次请求，请充值后重试\n", "failed"],
      ["⚠️ Insufficient credits for this request.", "failed"],
      ["⚠️ 余额不足时，请展示充值按钮。", "completed"],
      ["⚠️ Payment required before admission.", "completed"],
      [
        "⚠️ Insufficient credits for this request. Show the top-up button.",
        "completed",
      ],
      ["以下是示例\n⚠ 账户余额不足以支付本次请求，请充值后重试", "completed"],
      ["> ⚠ Insufficient credits for this request.", "completed"],
      ["⚠ Please check the balance in your report.", "completed"],
    ] as const) {
      const offset = f.notifications.length;
      await f.client.request("turn/start", {
        threadId: thread.id,
        input: [{ type: "text", text: "[DIAGNOSTIC]" + text }],
      });
      const outcome = () =>
        f.notifications.slice(offset).find((e) => e.method === "turn/completed")
          ?.params.turn as
          { status: string; error?: { message: string } } | undefined;
      await until(() => !!outcome());
      assert.equal(outcome()?.status, expected, text);
      if (expected === "failed")
        assert.equal(
          outcome()?.error?.message,
          text.trim().replace(/^⚠️? /, ""),
        );
    }
  } finally {
    await f.close();
  }
});
test("Antigravity executor failures cannot become successful work when ACP returns end_turn", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd: f.root },
    );
    for (const [text, diagnostic] of [
      ["[EXECUTOR_WARNING]", /Upstream gateway error/],
      ["[EXECUTOR_TIMEOUT]", /error code: 524\n, Status: 524/],
    ] as const) {
      const previousEvents = f.notifications.length;
      await f.client.request("turn/start", {
        threadId: thread.id,
        input: [{ type: "text", text }],
      });
      const completed = () =>
        f.notifications
          .slice(previousEvents)
          .find((event) => event.method === "turn/completed");
      await until(() => Boolean(completed()));
      const turn = completed()!.params.turn as {
        status: string;
        error: { message: string };
      };
      assert.equal(turn.status, "failed");
      assert.match(turn.error.message, diagnostic);
      const messages = f.notifications
        .slice(previousEvents)
        .filter((event) => event.method === "item/completed")
        .map((event) => event.params.item as { type: string; text: string })
        .filter((item) => item.type === "agentMessage");
      assert.deepEqual(
        messages.map((item) => item.text),
        ["先读取当前项目。"],
      );
    }
  } finally {
    await f.close();
  }
});
test("Antigravity exposes declared edit and plan modes, verifies native selection, and retains the inherited mode", async () => {
  const f = await setup(["--fixture-limited-modes"]);
  type Receipt = { policy: NativePermissionPolicy; requirements: unknown };
  try {
    const original = await f.client.request<Receipt>("permissions/read", {
      cwd: f.root,
    });
    const options = permissionView(
      null,
      original.policy,
      original.requirements,
    ).options;
    assert.equal(
      options.find((item) => item.id === "auto-edit")?.available,
      true,
    );
    assert.equal(options.find((item) => item.id === "plan")?.available, true);
    assert.equal(
      options.find((item) => item.id === "full-access")?.available,
      false,
    );
    for (const [mode, nativeMode] of [
      ["auto-edit", "accept-edits"],
      ["plan", "plan"],
    ] as const) {
      const receipt = await f.client.request<Receipt>("permissions/read", {
        cwd: f.root,
        mode,
      });
      assert.equal(receipt.policy.nativeMode, nativeMode);
      assert.equal(receipt.policy.readOnly, mode === "plan");
      verifyPermission(mode, receipt.policy);
      assert.equal(
        (
          await f.client.request<Receipt>("permissions/read", {
            cwd: f.root,
          })
        ).policy.nativeMode,
        original.policy.nativeMode,
      );
    }
  } finally {
    await f.close();
  }
});

test("native steering retains the first conversation turn until the added prompt is acknowledged", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd: f.root },
    );
    const { turn } = await f.client.request<{ turn: { id: string } }>(
      "turn/start",
      {
        threadId: thread.id,
        input: [{ type: "text", text: "[HOLD]" }],
      },
    );
    await until(() =>
      f.notifications.some((n) => n.method === "item/agentMessage/delta"),
    );
    const adjustment = f.client.request("turn/steer", {
      threadId: thread.id,
      expectedTurnId: turn.id,
      input: [{ type: "text", text: "Check arrangement `native-steer`" }],
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(
      f.notifications.some((n) => n.method === "turn/completed"),
      false,
    );
    assert.deepEqual(await adjustment, { turnId: turn.id, accepted: true });
    assert.equal(
      f.notifications.filter((n) => n.method === "turn/completed").length,
      1,
    );
    assert.ok(
      f.notifications.some(
        (n) =>
          n.method === "item/agentMessage/delta" &&
          String(n.params.delta).includes("native-steer"),
      ),
    );
  } finally {
    await f.close();
  }
});
test("Antigravity resolves an explicitly selected model in an isolated metadata session during concurrent refresh", async () => {
  const f = await setup();
  try {
    const [catalog, selected] = await Promise.all([
      f.client.request<any>("model/list", {}),
      f.client.request<any>("config/read", {
        cwd: f.root,
        model: "antigravity-fixture-flash",
      }),
    ]);
    assert.deepEqual(
      catalog.data.map((m: any) =>
        m.supportedReasoningEfforts?.map((e: any) => e.reasoningEffort),
      ),
      [["low", "high"], undefined],
    );
    assert.equal(selected.config.model, "antigravity-fixture-flash");
    const nativeDefault = await f.client.request<any>("config/read", {
      cwd: f.root,
    });
    assert.notEqual(nativeDefault.config.model, selected.config.model);
    assert.ok(!f.notifications.some((n) => n.method === "turn/started"));
  } finally {
    await f.close();
  }
});
test("Antigravity reads only explicit per-model capabilities without selecting models, and maps standard speed", async () => {
  const f = await setup(["--fixture-model-metadata"]);
  try {
    const catalog = await f.client.request<any>("model/list", {});
    const original = catalog.data.find((m: any) => m.isDefault);
    const flash = catalog.data.find((m: any) => m.model.endsWith("-flash"));
    assert.equal(original.model, "antigravity-fixture-pro");
    await assert.rejects(access(path.join(f.root, "native", "config-write")), {
      code: "ENOENT",
    });
    assert.equal(flash.supportsSpeed, false);
    assert.equal(
      catalog.data.find((m: any) => m.model === "plain")
        .supportedReasoningEfforts,
      undefined,
    );
    assert.equal(
      catalog.data.find((m: any) => m.model === "unavailable")
        .supportedReasoningEfforts,
      undefined,
    );
    assert.deepEqual(
      flash.supportedReasoningEfforts.map((e: any) => e.reasoningEffort),
      ["low", "medium", "high"],
    );
    assert.deepEqual(
      original.serviceTiers.map((t: any) => t.id),
      ["default", "fast"],
    );
    const native = await f.client.request<any>("config/read", {});
    assert.equal(native.config.model, original.model);
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
      model: original.model,
      serviceTier: "fast",
    });
    const fast = await f.client.request<any>("thread/read", {
      threadId: thread.id,
    });
    assert.equal(fast.serviceTier, "fast");
    const resumed = await f.client.request<any>("thread/resume", {
      cwd: f.root,
      threadId: thread.id,
      model: original.model,
      serviceTier: "default",
    });
    assert.equal(resumed.serviceTier, "default");
    assert.ok(!f.notifications.some((n) => n.method === "turn/started"));
    assert.equal(f.requests.length, 0);
  } finally {
    await f.close();
  }
});
test("Antigravity ACP preserves legacy native model catalog, explicit selection, and native session recovery", async () => {
  const f = await setup();
  let second: AntigravityClient | undefined;
  try {
    const catalog = await f.client.request<{
      data: Array<{ model: string; supportsSpeed: boolean }>;
    }>("model/list", {});
    assert.deepEqual(
      catalog.data.map((m) => m.model),
      ["antigravity-fixture-pro", "antigravity-fixture-flash"],
    );
    assert.ok(catalog.data.every((m) => m.supportsSpeed === false));
    const started = await f.client.request<{
      thread: { id: string };
      model: string;
    }>("thread/start", {
      cwd: f.root,
      model: "antigravity-fixture-flash",
      config: { model_reasoning_effort: "low" },
      nativePermissionMode: "default",
    });
    assert.equal(nativeThreadTool(started.thread.id), "antigravity");
    assert.equal(started.model, "antigravity-fixture-flash");
    await f.client.request("turn/start", {
      threadId: started.thread.id,
      nativePermissionMode: "yolo",
      effort: "medium",
      input: [{ type: "text", text: "hello" }],
    });
    await until(() =>
      f.notifications.some((n) => n.method === "turn/completed"),
    );
    const active = await f.client.request<{
      nativeMode: string;
      reasoningEffort: string;
    }>("thread/read", { threadId: started.thread.id });
    assert.equal(active.nativeMode, "yolo");
    assert.equal(active.reasoningEffort, "medium");
    await f.client.close();
    second = f.factory();
    await second.connect();
    const resumed = await second.request<{
      thread: { id: string; turns: unknown[] };
      model: string;
    }>("thread/resume", {
      cwd: f.root,
      threadId: started.thread.id,
      model: "antigravity-fixture-flash",
    });
    assert.equal(resumed.thread.id, started.thread.id);
    assert.equal(resumed.model, "antigravity-fixture-flash");
    assert.equal(resumed.thread.turns.length, 1);
  } finally {
    await second?.close();
    await f.close();
  }
});
test("Antigravity MCP questions wait for real structured answers and preserve native approval scopes", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd: f.root, dynamicTools: SELFME_TOOLS },
    );
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[QUESTION] [APPROVE]" }],
    });
    await until(() =>
      f.requests.some((r) => r.method === "item/tool/requestUserInput"),
    );
    assert.equal(
      f.notifications.filter((n) => n.method === "turn/completed").length,
      0,
    );
    const question = f.requests.find(
      (r) => r.method === "item/tool/requestUserInput",
    )!;
    f.client.respond(question.id, {
      answers: { scope: { answers: ["课程"] } },
    });
    await until(() =>
      f.requests.some((r) => r.method === "item/tool/requestApproval"),
    );
    const request = f.requests.find(
      (r) => r.method === "item/tool/requestApproval",
    )!;
    const choices = approvalChoices(request);
    assert.equal(choices.length, 5);
    assert.deepEqual(
      choices.map((c) => c.kind),
      ["once", "session", "session", "persistent", "decline"],
    );
    assert.ok(choices.some((c) => c.label.includes("服务")));
    f.client.respond(request.id, { decision: choices[2].native });
    await until(() =>
      f.notifications.some((n) => n.method === "turn/completed"),
    );
    const value = JSON.parse(
      await readFile(path.join(f.root, "native", "permission.json"), "utf8"),
    );
    assert.equal(value.outcome.optionId, "server-session");
  } finally {
    await f.close();
  }
});
test("Antigravity matches the active MCP wrapper and still asks for foreign, conflicting and unknown tools", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd: f.root, dynamicTools: SELFME_TOOLS },
    );
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[WRAPPED_MCP]" }],
    });
    const rejected = [
      "foreign",
      "conflict",
      "foreign-meta",
      "stale-meta",
      "unregistered",
    ];
    for (const [index, id] of rejected.entries()) {
      await until(() => f.requests.length > index);
      const request = f.requests[index];
      assert.equal(request.method, "item/tool/requestApproval");
      assert.equal(request.params.itemId, id);
      const decline = approvalChoices(request).find(
        (c) => c.kind === "decline",
      )!;
      f.client.respond(request.id, { decision: decline.native });
    }
    await until(() => f.requests.length > rejected.length);
    const request = f.requests[rejected.length];
    assert.equal(request.method, "item/tool/call");
    assert.equal(request.params.tool, "selfme_present");
    assert.equal(request.params.nativeItemId, "wrapped");
    f.client.respond(request.id, {
      success: true,
      contentItems: [{ type: "inputText", text: "registered" }],
    });
    await until(() =>
      f.notifications.some((n) => n.method === "turn/completed"),
    );
    const item = f.notifications.find(
      (n) =>
        n.method === "item/completed" &&
        (n.params.item as any)?.id === "wrapped",
    )?.params.item as any;
    assert.equal(item.server, "selfme");
    assert.equal(item.tool, "selfme_present");
    assert.equal(item.arguments.items[0].path, "course.js");
  } finally {
    await f.close();
  }
});
test("Antigravity reports real added-file diffs and forwards SelfMe tool calls to their owning work", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd: f.root, dynamicTools: SELFME_TOOLS },
    );
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[DEVELOP]" }],
    });
    await until(() => f.requests.some((r) => r.method === "item/tool/call"));
    const request = f.requests.find((r) => r.method === "item/tool/call")!;
    assert.equal(request.params.threadId, thread.id);
    assert.equal(request.params.tool, "selfme_present");
    assert.match(
      await readFile(path.join(f.root, "course.js"), "utf8"),
      /Learning/,
    );
    const file = f.notifications.find(
      (n) =>
        n.method === "item/completed" &&
        (n.params.item as any)?.type === "fileChange",
    )!;
    assert.equal((file.params.item as any).changes[0].kind.type, "add");
    assert.match(
      (file.params.item as any).changes[0].diff,
      /\+export const course/,
    );
    f.client.respond(request.id, {
      success: true,
      contentItems: [{ type: "inputText", text: "registered" }],
    });
    await until(() =>
      f.notifications.some((n) => n.method === "turn/completed"),
    );
  } finally {
    await f.close();
  }
});
test("Antigravity stops owned work and rejects an adjustment with a stale turn, while preserving native plan mode", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd: f.root, readOnly: true },
    );
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[DEVELOP] [HOLD]" }],
    });
    await until(() =>
      f.notifications.some((n) => n.method === "item/completed"),
    );
    await assert.rejects(access(path.join(f.root, "course.js")));
    await assert.rejects(
      f.client.request("turn/steer", {
        threadId: thread.id,
        input: [{ type: "text", text: "new input" }],
      }),
      /原生回合已变化/,
    );
    await f.client.request("turn/interrupt", { threadId: thread.id });
    assert.equal(
      (
        f.notifications.find((n) => n.method === "turn/completed")!.params
          .turn as any
      ).status,
      "interrupted",
    );
    await f.client.request("thread/resume", {
      threadId: thread.id,
      cwd: f.root,
      readOnly: true,
    });
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "resume" }],
    });
    await until(
      () =>
        f.notifications.filter((n) => n.method === "turn/completed").length ===
        2,
    );
  } finally {
    await f.close();
  }
});
test("Antigravity tool settings persist and a real ACP run uses the captured model in the existing Runtime", async () => {
  const f = await setup();
  const runtime = new Runtime(f.store, {
    client: new CodexRPC(process.execPath, [
      path.resolve("tests/fixtures/app-server.mjs"),
    ]),
    toolInfo: { path: process.execPath, version: "fixture" },
    antigravityClient: f.client,
    antigravityToolInfo: { path: process.execPath, version: "1.5.17" },
    workspaceRoot: path.join(f.root, "workspaces"),
  });
  try {
    await runtime.connect("antigravity");
    assert.throws(
      () =>
        runtime.antigravityToolSettings.validateSelection(
          "antigravity-fixture-pro",
          { effort: "max" },
        ),
      /未声明/,
    );
    assert.throws(
      () =>
        runtime.antigravityToolSettings.validateSelection(
          "antigravity-fixture-pro",
          { speed: "priority" },
        ),
      /未声明/,
    );
    await runtime.command({ type: "tool.select", id: "antigravity" });
    await runtime.command({
      type: "role.save",
      expectedRevision: f.store.agentRoles().revision,
      role: {
        ...f.store.agentRoles().assistant,
        tool: "antigravity",
        model: "antigravity-fixture-flash",
        tuning: undefined,
      },
    });
    const result = await runtime.command({
      type: "conversation.start",
      commandId: randomUUID(),
      text: "hello Antigravity",
    });
    await until(() => f.store.run(result.runId!).status === "completed");
    const run = f.store.run(result.runId!);
    assert.equal(run.configuration?.tool, "antigravity");
    assert.equal(
      run.configuration?.effective.model,
      "antigravity-fixture-flash",
    );
    assert.match(run.threadId!, /^antigravity:/);
    assert.equal(
      runtime.snapshot().tools?.antigravity?.name,
      "Antigravity CLI",
    );
    assert.equal(
      runtime.snapshot().agentRoles!.assistant.model,
      "antigravity-fixture-flash",
    );
    const conversation = f.store.conversation(run.conversationId!);
    await runtime.command({
      type: "tool.select",
      id: "codex",
      conversationId: conversation.id,
    });
    assert.equal(f.store.conversation(conversation.id).threadId, null);
    await runtime.command({
      type: "tool.select",
      id: "antigravity",
      conversationId: conversation.id,
    });
    assert.equal(f.store.conversation(conversation.id).threadId, run.threadId);
    const second = await runtime.command({
      type: "conversation.message",
      conversationId: conversation.id,
      text: "继续核对",
      commandId: randomUUID(),
    });
    await until(() => f.store.run(second.runId!).status === "completed");
    assert.equal(f.store.run(second.runId!).threadId, run.threadId);
  } finally {
    await runtime.close();
    await f.close(true);
  }
});
test("Antigravity structured questions, native approval choices, actual file changes and registered artifacts pass through Runtime", async () => {
  const f = await setup();
  const runtime = new Runtime(f.store, {
    antigravityClient: f.client,
    antigravityToolInfo: { path: process.execPath, version: "1.5.17" },
    workspaceRoot: path.join(f.root, "workspaces"),
  });
  try {
    await runtime.command({ type: "tool.select", id: "antigravity" });
    const result = await runtime.command({
      type: "conversation.start",
      text: "[QUESTION] [APPROVE] [DEVELOP]",
      commandId: randomUUID(),
    });
    const id = result.runId!;
    await until(() => f.store.run(id).prompts.length);
    let prompt = f.store.run(id).prompts[0];
    assert.equal(prompt.kind, "input");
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
    assert.equal(prompt.choices?.length, 5);
    await runtime.command({
      type: "prompt.answer",
      runId: id,
      promptId: prompt.id,
      decisionKey: "0",
      commandId: randomUUID(),
    });
    await until(() => f.store.run(id).status === "completed");
    const run = f.store.run(id);
    assert.equal(run.artifacts?.length, 1);
    assert.equal(run.artifacts![0].kind, "file");
    assert.match(await readFile(run.artifacts![0].path!, "utf8"), /Learning/);
    assert.ok(
      f.store
        .items(id)
        .some((i) => i.type === "fileChange" && i.status === "completed"),
    );
  } finally {
    await runtime.close();
    await f.close(true);
  }
});

test("the native question form keeps the original option value and uses Antigravity as its source", async () => {
  const f = await setup();
  const runtime = new Runtime(f.store, {
    antigravityClient: f.client,
    antigravityToolInfo: { path: process.execPath, version: "1.5.17" },
    workspaceRoot: path.join(f.root, "workspaces"),
  });
  try {
    await runtime.command({ type: "tool.select", id: "antigravity" });
    const { runId } = await runtime.command({
      type: "conversation.start",
      text: "[NATIVE_QUESTION]",
      commandId: randomUUID(),
    });
    await until(() => f.store.run(runId!).prompts[0]?.kind === "elicitation");
    const prompt = f.store.run(runId!).prompts[0];
    assert.equal(prompt.source, "Antigravity CLI");
    assert.equal(prompt.title, "需要补充信息");
    await runtime.command({
      type: "prompt.answer",
      runId: runId!,
      promptId: prompt.id,
      decision: "accept",
      content: { q1: "2" },
      commandId: randomUUID(),
    });
    await until(() => f.store.run(runId!).status === "completed");
    assert.deepEqual(
      JSON.parse(
        await readFile(
          path.join(f.root, "native", "native-question.json"),
          "utf8",
        ),
      ),
      { action: "accept", content: { q1: "2" } },
    );
  } finally {
    await runtime.close();
    await f.close(true);
  }
});

test("Antigravity executable detection validates ACP and reports missing paths", async () => {
  if (process.platform === "win32") return;
  const inherited = {
    PATH: "/selfme-inherited/bin",
    NATIVE_MARKER: "retained",
  };
  const environment = localCliEnvironment(inherited);
  assert.equal(inherited.PATH, "/selfme-inherited/bin");
  assert.equal(environment.NATIVE_MARKER, "retained");
  assert.equal(environment.PATH!.split(path.delimiter)[0], inherited.PATH);
  assert.ok(
    environment.PATH!.split(path.delimiter).includes("/opt/homebrew/bin"),
  );
  const root = await mkdtemp(
    path.join(os.tmpdir(), "selfme-antigravity-path-"),
  );
  try {
    const exe = path.join(root, "Antigravity CLI");
    await writeFile(
      exe,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.5.17; else echo "Usage: agy acp (ACP)"; fi\n',
    );
    await chmod(exe, 0o755);
    const found = await findAntigravity(exe);
    assert.equal(found.path, await realpath(exe));
    assert.equal(found.version, "1.5.17");
    for (const name of ["agy.exe", "AGY.EXE", "agy.cmd"]) {
      await writeFile(
        exe,
        `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.5.30; else echo "Usage: ${name} acp [flags]" >&2; fi\n`,
      );
      assert.equal((await findAntigravity(exe)).version, "1.5.30");
    }
    await writeFile(
      exe,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.5.30; else echo "Usage: other-agy.exe acp"; fi\n',
    );
    await assert.rejects(findAntigravity(exe), /未提供.*ACP/);
    await assert.rejects(
      findAntigravity(path.join(root, "missing")),
      (error: unknown) =>
        error instanceof AntigravityExecutableNotFound &&
        /未找到指定位置/.test(error.message),
    );
    await writeFile(exe, "#!/bin/sh\necho 1.5.17\n");
    await assert.rejects(findAntigravity(exe), /未提供.*ACP/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("Antigravity detection reports existing but unrunnable programs as failed, even when their dependency error says not found", async () => {
  if (process.platform === "win32") return;
  const f = await setup();
  const runtime = new Runtime(f.store);
  try {
    await assert.rejects(
      runtime.command({
        type: "tool.detect",
        id: "antigravity",
        path: path.join(f.root, "missing"),
      }),
      /未找到/,
    );
    assert.equal(
      runtime.snapshot().toolSettings?.antigravity.status,
      "missing",
    );
    const broken = path.join(f.root, "unrunnable-agy");
    await writeFile(
      broken,
      "#!/bin/sh\necho '依赖未找到：runtime unavailable' >&2\nexit 3\n",
    );
    await chmod(broken, 0o700);
    await assert.rejects(
      runtime.command({ type: "tool.detect", id: "antigravity", path: broken }),
      /runtime unavailable/,
    );
    assert.equal(runtime.snapshot().toolSettings?.antigravity.status, "failed");
  } finally {
    await runtime.close();
    await f.close(true);
  }
});
test("managed Antigravity workspaces exclude external paths, aliases, writable shared directories", async () => {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-antigravity-owned-")),
  );
  try {
    const managed = path.join(root, "conversation-workspaces");
    const own = path.join(managed, randomUUID());
    await mkdir(own, { recursive: true, mode: 0o700 });
    const external = path.join(root, "external");
    await mkdir(external, { mode: 0o700 });
    assert.equal(await isManagedAntigravityWorkspace(managed, managed), true);
    assert.equal(await isManagedAntigravityWorkspace(managed, own), true);
    assert.equal(await isManagedAntigravityWorkspace(managed, external), false);
    const arbitrary = path.join(managed, "project");
    await mkdir(arbitrary, { mode: 0o700 });
    assert.equal(
      await isManagedAntigravityWorkspace(managed, arbitrary),
      false,
    );
    if (process.platform !== "win32") {
      const alias = path.join(managed, randomUUID());
      await symlink(external, alias);
      assert.equal(await isManagedAntigravityWorkspace(managed, alias), false);
      await chmod(own, 0o777);
      assert.equal(await isManagedAntigravityWorkspace(managed, own), false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("Antigravity permission preflight and messages use host-managed directories without granting external project trust", async () => {
  const f = await setup();
  const managed = path.join(f.root, "conversation-workspaces");
  const own = path.join(managed, randomUUID());
  const external = path.join(f.root, "external");
  await mkdir(own, { recursive: true, mode: 0o700 });
  await mkdir(external, { mode: 0o700 });
  const client = new AntigravityClient(process.execPath, {
    store: f.store,
    managedWorkspaceRoot: managed,
    connection: (exe, args, cwd) =>
      new AntigravityConnection(
        exe,
        [
          fixture,
          ...args,
          "--fixture-native-trust",
          "--fixture-store",
          path.join(f.root, "native-managed"),
        ],
        cwd,
      ),
  });
  const notifications: Notification[] = [];
  client.on("notification", (n) => notifications.push(n));
  try {
    await client.connect();
    const permissions = await client.request<{
      policy: { nativeMode: string };
    }>("permissions/read", { cwd: managed });
    assert.equal(permissions.policy.nativeMode, "default");
    const { thread } = await client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd: own },
    );
    await client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "hello" }],
    });
    await until(() => notifications.some((n) => n.method === "turn/completed"));
    const settings = await client.request<{
      config: { nativePermissionMode: string };
    }>("config/read", { cwd: external });
    assert.equal(settings.config.nativePermissionMode, "default");
    const externalPermissions = await client.request<{
      requirements: { allowedNativeModes: string[] };
    }>("permissions/read", { cwd: external });
    assert.equal(
      externalPermissions.requirements.allowedNativeModes.includes("yolo"),
      false,
    );
    await assert.rejects(
      client.request("permissions/read", {
        cwd: external,
        mode: "full-access",
      }),
      /未提供所选权限模式/,
    );
    await assert.rejects(
      client.request("thread/start", {
        cwd: own,
        config: { "sandbox_workspace_write.writable_roots": [external] },
      }),
      /先在 SelfMe 确认 Antigravity CLI 的完整工作范围/,
    );
  } finally {
    await client.close();
    await f.close();
  }
});
test("Antigravity MCP accepts only session-authenticated tools and confirms actual discovery", async () => {
  const calls: string[] = [];
  const server = new AntigravityMcp(
    [{ name: "read", description: "read", inputSchema: { type: "object" } }],
    async (name) => {
      calls.push(name);
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
  try {
    await server.start();
    const request = (method: string, auth: boolean, name?: string) =>
      fetch(server.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(auth ? { Authorization: `Bearer ${server.token}` } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: name ? { name, arguments: {} } : {},
        }),
      });
    assert.equal((await request("tools/call", false, "read")).status, 403);
    await assert.rejects(server.waitUntilLoaded(10), /未加载/);
    await request("tools/list", true);
    await server.waitUntilLoaded(10);
    const unknown = (await (
      await request("tools/call", true, "foreign")
    ).json()) as { error: { message: string } };
    assert.match(unknown.error.message, /不属于当前会话/);
    await request("tools/call", true, "read");
    assert.deepEqual(calls, ["read"]);
  } finally {
    await server.close();
  }
});
test("stopping Antigravity cancels structured questions and late answers cannot enter resumed work", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd: f.root, dynamicTools: SELFME_TOOLS },
    );
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[QUESTION]" }],
    });
    await until(() =>
      f.requests.some((r) => r.method === "item/tool/requestUserInput"),
    );
    const request = f.requests.find(
      (r) => r.method === "item/tool/requestUserInput",
    )!;
    await f.client.request("turn/interrupt", { threadId: thread.id });
    assert.throws(() => f.client.respond(request.id, { answers: {} }), /失效/);
    assert.ok(
      f.notifications.some((n) => n.method === "serverRequest/resolved"),
    );
    await f.client.request("thread/resume", {
      threadId: thread.id,
      cwd: f.root,
      dynamicTools: SELFME_TOOLS,
    });
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "fresh input" }],
    });
    await until(
      () =>
        f.notifications.filter((n) => n.method === "turn/completed").length ===
        2,
    );
  } finally {
    await f.close();
  }
});
