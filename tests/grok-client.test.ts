import { AGENT_TOOLS } from "../packages/engine/src/codex/agent-tools.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  access,
  chmod,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { acpActivity as projectAcpExecution } from "../packages/engine/src/acp/activity.ts";
import { GrokClient } from "../packages/engine/src/grok/client.ts";
import { GrokConnection } from "../packages/engine/src/grok/connection.ts";
import { GrokRequestError } from "../packages/engine/src/grok/errors.ts";
import {
  findGrok,
  GrokExecutableNotFound,
  readGrokVersion,
} from "../packages/engine/src/grok/executable.ts";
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

const fixture = path.resolve("tests/fixtures/grok-acp-protocol.mjs");
async function until(fn: () => unknown) {
  const end = Date.now() + 7000;
  while (!fn()) {
    assert.ok(Date.now() < end, "Timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function setup(Connection = GrokConnection) {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-grok-test-")),
  );
  const store = new Store(path.join(root, "test.sqlite"));
  const launches: Array<{ cwd: string; args: string[] }> = [];
  const make = (unified = false) =>
    new GrokClient(process.execPath, {
      store,
      connection: (exe, args, cwd) => {
        launches.push({ cwd, args });
        return new Connection(
          exe,
          [
            fixture,
            ...args,
            "--fixture-store",
            path.join(root, "native"),
            ...(unified ? ["--fixture-unified"] : []),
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
      path.join(root, "native", id.slice("grok:".length) + ".json"),
    async close(closed = false) {
      await client.close();
      if (!closed) store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
test("grok resolves an explicitly selected model in an isolated metadata session during concurrent refresh", async () => {
  const f = await setup();
  try {
    const [catalog, selected] = await Promise.all([
      f.client.request<any>("model/list", {}),
      f.client.request<any>("config/read", {
        cwd: f.root,
        model: "grok-fixture-flash",
      }),
    ]);
    assert.ok(catalog.data.length > 1);
    assert.equal(selected.config.model, "grok-fixture-flash");
    const nativeDefault = await f.client.request<any>("config/read", {
      cwd: f.root,
    });
    assert.notEqual(nativeDefault.config.model, selected.config.model);
    assert.ok(!f.notifications.some((n) => n.method === "turn/started"));
  } finally {
    await f.close();
  }
});
test("Grok lists only executable effort choices on the active model and uses other models' own metadata", async () => {
  let configOnly = false;
  class CatalogConnection extends GrokConnection {
    override async request<T>(
      method: string,
      params: unknown,
      timeout?: number,
    ) {
      const result = await super.request<T>(method, params, timeout);
      if (method === "session/new") {
        const session = result as {
          configOptions: Array<{
            category: string;
            options: Record<string, unknown>[];
          }>;
          models: {
            availableModels: Array<{ _meta: Record<string, unknown> }>;
          };
        };
        // The generic catalog advertises four levels, the session permits two.
        // ACP select options can be flat or grouped.
        const options = session.configOptions;
        const effort = options.find((o) => o.category === "thought_level")!;
        effort.options = [
          {
            group: "available",
            name: "Available",
            options: [{ value: "low" }, { value: "high" }, { value: "high" }],
          },
        ];
        session.models.availableModels[1]._meta.reasoningEfforts = [
          "high",
          { value: "low" },
          { id: "high" },
        ];
        if (configOnly) {
          session.configOptions = options.filter((o) => o !== effort);
          const model = options.find((o) => o.category === "model")!;
          model.options.forEach((entry, index) => {
            entry._meta = session.models.availableModels[index]._meta;
          });
          session.models.availableModels = [];
        }
      }
      return result;
    }
  }
  const f = await setup(CatalogConnection);
  try {
    const choices = async () => {
      const catalog = await f.client.request<any>("model/list", {});
      return catalog.data.map((m: any) =>
        m.supportedReasoningEfforts?.map((e: any) => e.reasoningEffort),
      );
    };
    assert.deepEqual(await choices(), [
      ["low", "high"],
      ["high", "low"],
    ]);
    const thread = await f.client.request<any>("thread/start", {
      cwd: f.root,
      config: { model_reasoning_effort: "low" },
    });
    assert.equal(thread.reasoningEffort, "low");
    await assert.rejects(
      f.client.request("thread/start", {
        cwd: f.root,
        config: { model_reasoning_effort: "xhigh" },
      }),
      /未声明支持所选推理强度/,
    );
    configOnly = true;
    assert.deepEqual(await choices(), [undefined, ["high", "low"]]);
    assert.equal(f.ended(), 0);
  } finally {
    await f.close();
  }
});
test("Grok preserves the native catalogue, efforts and session identity across a unified CLI upgrade", async () => {
  const f = await setup();
  let next: GrokClient | undefined;
  try {
    const catalog = await f.client.request<any>("model/list", {});
    assert.deepEqual(
      catalog.data.map((m: any) => m.supportedReasoningEfforts.length),
      [4, 2],
    );
    assert.ok(catalog.data.every((m: any) => m.supportsSpeed === false));
    const { thread, model, reasoningEffort } = await f.client.request<any>(
      "thread/start",
      {
        cwd: f.root,
        model: "grok-fixture-flash",
        config: { model_reasoning_effort: "high" },
      },
    );
    assert.equal(nativeThreadTool(thread.id), "grok");
    assert.equal(model, "grok-fixture-flash");
    assert.equal(reasoningEffort, "high");
    await f.client.request("turn/start", {
      threadId: thread.id,
      effort: "low",
      input: [{ type: "text", text: "hello" }],
    });
    await until(() => f.ended() === 1);
    const native = JSON.parse(await readFile(f.native(thread.id), "utf8"));
    assert.equal(native.id, thread.id.slice(5));
    assert.equal(native.effort, "low");
    await f.client.close();
    next = f.make(true);
    await next.connect();
    const resumed = await next.request<any>("thread/resume", {
      threadId: thread.id,
      cwd: f.root,
    });
    assert.equal(resumed.thread.id, thread.id);
    assert.equal(resumed.thread.turns.length, 1);
    assert.equal(resumed.model, "grok-fixture-flash");
    const saved = JSON.parse(await readFile(f.native(thread.id), "utf8"));
    assert.equal(saved.meta["x.ai/restore_code"], false);
    assert.equal(saved.meta.noReplay, true);
    assert.ok(
      f.launches.every((l) => l.args.join(" ") === "agent --no-leader stdio"),
    );
  } finally {
    await next?.close();
    await f.close();
  }
});
test("Grok native questions preserve multiple selections and free text, while permission options retain persistent scope", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[NATIVE_QUESTION] [APPROVE] [CHILD]" }],
    });
    await until(() => f.requests.length);
    const q = f.requests[0];
    assert.equal(q.method, "item/tool/requestUserInput");
    assert.equal((q.params.questions as any)[0].multiSelect, true);
    assert.equal(f.ended(), 0);
    f.client.respond(q.id, {
      answers: { "grok-question-0": { answers: ["Course", "A custom scope"] } },
    });
    await until(() => f.requests.length === 2);
    const answers = JSON.parse(
      await readFile(path.join(f.root, "native/native-answer.json"), "utf8"),
    );
    assert.deepEqual(answers, {
      outcome: "accepted",
      answers: { "Which scope?": ["Course", "Other"] },
      annotations: { "Which scope?": { notes: "A custom scope" } },
    });
    const request = f.requests[1];
    assert.equal(request.params.threadId, thread.id);
    const choices = approvalChoices(request);
    assert.deepEqual(
      choices.map((c) => c.kind),
      ["once", "persistent", "persistent", "persistent", "decline"],
    );
    f.client.respond(request.id, { decision: choices[0].native });
    await until(() => f.ended() === 1);
    assert.equal(
      JSON.parse(
        await readFile(path.join(f.root, "native/permission.json"), "utf8"),
      ).outcome.optionId,
      "once",
    );
    const rootMessages = f.notifications.filter(
      (n) =>
        n.method === "item/completed" &&
        (n.params.item as any).type === "agentMessage",
    );
    assert.ok(
      rootMessages.every(
        (n) => !(n.params.item as any).text.includes("CHILD PRIVATE OUTPUT"),
      ),
    );
    assert.ok(
      f.notifications.some(
        (n) =>
          n.method === "item/started" &&
          (n.params.item as any).tool === "子智能体输出",
      ),
    );
    assert.equal(
      (await f.client.request<any>("thread/read", { threadId: thread.id }))
        .model,
      "grok-fixture-pro",
    );
  } finally {
    await f.close();
  }
});
test("Grok translates native MCP forms and plan approvals; a discovery phase cannot approve leaving read-only mode", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
      readOnly: true,
    });
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[ELICIT] [PLAN_EXIT] [DEVELOP]" }],
    });
    await until(() => f.requests.length);
    assert.equal(f.requests[0].method, "mcpServer/elicitation/request");
    f.client.respond(f.requests[0].id, {
      action: "accept",
      content: { title: "Course" },
    });
    await until(() => f.ended() === 1);
    assert.deepEqual(
      JSON.parse(
        await readFile(path.join(f.root, "native/elicitation.json"), "utf8"),
      ),
      { outcome: "accept", content: { title: "Course" } },
    );
    assert.equal(
      JSON.parse(
        await readFile(path.join(f.root, "native/plan-exit.json"), "utf8"),
      ).outcome,
      "cancelled",
    );
    await assert.rejects(access(path.join(f.root, "course.js")));
    const normal = await f.client.request<any>("thread/start", { cwd: f.root });
    await f.client.request("turn/start", {
      threadId: normal.thread.id,
      input: [{ type: "text", text: "[PLAN_EXIT]" }],
    });
    await until(() => f.requests.length === 2);
    const request = f.requests[1];
    f.client.respond(request.id, {
      decision: approvalChoices(request)[0].native,
    });
    await until(() => f.ended() === 2);
    assert.equal(
      JSON.parse(
        await readFile(path.join(f.root, "native/plan-exit.json"), "utf8"),
      ).outcome,
      "approved",
    );
    await f.client.request("turn/start", {
      threadId: normal.thread.id,
      input: [{ type: "text", text: "[INNER_PLAN]" }],
    });
    await until(() => f.ended() === 3);
    await f.client.request("thread/resume", {
      threadId: normal.thread.id,
      cwd: f.root,
      nativePermissionMode: "default",
    });
    await f.client.request("turn/start", {
      threadId: normal.thread.id,
      nativePermissionMode: "default",
      input: [{ type: "text", text: "[DEVELOP]" }],
    });
    await until(() => f.ended() === 4);
    const native = JSON.parse(
      await readFile(f.native(normal.thread.id), "utf8"),
    );
    assert.equal(
      native.mode,
      "plan",
      "a follow-up cannot silently leave a native plan review",
    );
    await assert.rejects(access(path.join(f.root, "course.js")));
  } finally {
    await f.close();
  }
});
test("Grok actually delivers interjections, pauses the owned native process and resumes without duplicating a turn", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    const { turn } = await f.client.request<any>("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[HOLD]" }],
    });
    await until(() =>
      f.notifications.some((n) => n.method === "item/agentMessage/delta"),
    );
    await assert.rejects(
      f.client.request("turn/steer", {
        threadId: thread.id,
        expectedTurnId: "stale",
        clientUserMessageId: randomUUID(),
        input: [],
      }),
      /回合已变化/,
    );
    await f.client.request("turn/steer", {
      threadId: thread.id,
      expectedTurnId: turn.id,
      clientUserMessageId: randomUUID(),
      input: [{ type: "text", text: "Use the new direction" }],
    });
    assert.equal(
      JSON.parse(
        await readFile(path.join(f.root, "native/interjection.json"), "utf8"),
      ).text,
      "Use the new direction",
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
test("Grok Runtime preserves the selected model, file diffs, artifacts and independent CLI sessions and permission bindings", async () => {
  const f = await setup();
  const runtime = new Runtime(f.store, {
    grokClient: f.client,
    grokToolInfo: { path: process.execPath, version: "1.0.70" },
    client: new CodexRPC(process.execPath, [
      path.resolve("tests/fixtures/app-server.mjs"),
    ]),
    toolInfo: { path: process.execPath, version: "fixture" },
    workspaceRoot: path.join(f.root, "workspaces"),
  });
  try {
    await runtime.connect("grok");
    await runtime.command({ type: "tool.select", id: "grok" });
    await runtime.command({
      type: "role.save",
      expectedRevision: f.store.agentRoles().revision,
      role: {
        ...f.store.agentRoles().assistant,
        tool: "grok",
        model: "grok-fixture-flash",
        tuning: { effort: "low" },
      },
    });
    assert.throws(
      () =>
        runtime.grokToolSettings.validateSelection("grok-fixture-flash", {
          effort: "xhigh",
        }),
      /未声明/,
    );
    assert.throws(
      () =>
        runtime.grokToolSettings.validateSelection("grok-fixture-flash", {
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
    assert.equal(run.configuration?.effective.model, "grok-fixture-flash");
    assert.equal(run.configuration?.effective.effort, "low");
    assert.equal(run.permissionSnapshot?.policy.toolId, "grok");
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
      id: "grok",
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
    assert.equal(runtime.snapshot().tools?.grok?.name, "Grok Build");
    const view = await runtime.command({
      type: "permissions.read",
      conversationId: conversation.id,
    });
    assert.equal(view.permissions?.toolId, "grok");
    assert.equal(
      view.permissions?.options.find((o) => o.id === "auto-review")?.available,
      false,
    );
  } finally {
    await runtime.close();
    await f.close(true);
  }
});
test("Grok reports missing history explicitly and leaves saved SelfMe records untouched", async () => {
  const f = await setup();
  let next: GrokClient | undefined;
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
      (e) => e instanceof NativeSessionUnavailable && e.toolId === "grok",
    );
    assert.ok(f.store.preference("grok.session." + thread.id.slice(5)));
    assert.equal(
      new GrokRequestError("session/resume", {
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
test("one disconnected native Grok process does not fail sibling conversations or reset the adapter", async () => {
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

test("Grok reloads CLI-owned defaults for new work and refreshes without changing an existing native session", async () => {
  const f = await setup();
  try {
    const before = await f.client.request<any>("config/read", { cwd: f.root });
    assert.equal(before.config.model, "grok-fixture-pro");
    const existing = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    await writeFile(
      path.join(f.root, "native/model-defaults.json"),
      JSON.stringify({ model: "grok-fixture-flash", effort: "low" }),
    );
    const after = await f.client.request<any>("config/read", { cwd: f.root });
    assert.equal(after.config.model, "grok-fixture-flash");
    assert.equal(after.config.model_reasoning_effort, "low");
    const catalog = await f.client.request<any>("model/list", {});
    assert.equal(
      catalog.data.find((m: any) => m.isDefault).model,
      "grok-fixture-flash",
    );
    assert.equal(
      (
        await f.client.request<any>("thread/read", {
          threadId: existing.thread.id,
        })
      ).model,
      "grok-fixture-pro",
    );
    const next = await f.client.request<any>("thread/start", { cwd: f.root });
    assert.equal(next.model, "grok-fixture-flash");
  } finally {
    await f.close();
  }
});

test("Grok native English permission labels are localized without changing persistent or edit-session option ids", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    for (const [index, marker, id, kind, label] of [
      [0, "[RAW_SCOPE]", "always-allow", "persistent", "以后允许此工具"],
      [
        1,
        "[EDIT_SCOPE]",
        "allow-edits-session",
        "session",
        "本会话允许文件修改",
      ],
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

test("Grok executable detection validates the native program and distinguishes a missing binary from a broken installation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-grok-path-"));
  try {
    const exe = path.join(root, "Grok Build");
    await writeFile(
      exe,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "grok 1.0.70 (fixture) [stable]"; else echo "stdio headless --model"; fi\n',
    );
    await chmod(exe, 0o755);
    assert.equal((await findGrok(exe)).version, "1.0.70");
    await writeFile(
      exe,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "grok 2.0.15 (fixture, public 1.0.106) [unified]"; else echo "stdio headless --model"; fi\n',
    );
    assert.equal((await findGrok(exe)).version, "2.0.15");
    assert.deepEqual(await readGrokVersion(exe), {
      version: "2.0.15",
      publicVersion: "1.0.106",
    });
    await assert.rejects(
      findGrok(path.join(root, "missing")),
      (e) => e instanceof GrokExecutableNotFound,
    );
    await writeFile(
      exe,
      '#!/bin/sh\necho "dependency not found" >&2\nexit 1\n',
    );
    await assert.rejects(
      findGrok(exe),
      (e) => !(e instanceof GrokExecutableNotFound),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("completed ACP shell calls preserve nonzero subprocess exits without parsing output", () => {
  for (const field of ["exit_code", "exitCode"]) {
    for (const code of [0, 1, 127]) {
      const { item } = projectAcpExecution(
        {
          toolCallId: "example",
          kind: "execute",
          status: "completed",
          rawInput: { command: "fixture" },
          rawOutput: { [field]: code },
          content: [{ type: "text", text: "error text is not a status" }],
        },
        ".",
        "grok",
        "Grok Build",
      );
      assert.equal(item.exitCode, code);
      assert.equal(item.status, code === 0 ? "completed" : "failed");
    }
  }
});

test("only a registered, observed Grok bridge call with matching session and payload can proceed once", async () => {
  const f = await setup();
  try {
    f.client.on("request", (request: ServerRequest) =>
      f.client.respond(request.id, {
        decision: { nativeApproval: { id: "reject-once" } },
      }),
    );
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
      readOnly: true,
      dynamicTools: [AGENT_TOOLS[0]],
    });
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[BRIDGE_APPROVAL]" }],
    });
    await until(() => f.ended() === 1);
    const results = JSON.parse(
      await readFile(path.join(f.root, "native/bridge-decisions.json"), "utf8"),
    );
    assert.deepEqual(results[0], ["internal", "allow-once"]);
    assert.equal(results.length, 11);
    for (const [scenario, choice] of results.slice(1))
      assert.equal(choice, "reject-once", scenario);
    assert.equal(f.requests.length, 10);
  } finally {
    await f.close();
  }
});
