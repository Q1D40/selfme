import { miniMaxActivity } from "../packages/engine/src/minimax/activity.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  realpath,
  rm,
  readFile,
  writeFile,
  chmod,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { MiniMaxClient } from "../packages/engine/src/minimax/client.ts";
import { MiniMaxConnection } from "../packages/engine/src/minimax/connection.ts";
import { MiniMaxRequestError } from "../packages/engine/src/minimax/errors.ts";
import {
  findMiniMax,
  MiniMaxExecutableNotFound,
} from "../packages/engine/src/minimax/executable.ts";
import { Store } from "../packages/engine/src/store.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { ToolSettingsService } from "../packages/engine/src/tool-settings.ts";
import {
  CodexRPC,
  UncertainCodexRequest,
} from "../packages/engine/src/codex/rpc.ts";
import {
  approvalChoices,
  buildPrompt,
} from "../packages/engine/src/prompts.ts";
import { nativeThreadTool } from "../packages/contracts/src/ui-services.ts";
import { NativeSessionUnavailable } from "../packages/engine/src/native-session.ts";
import {
  describePermission,
  permissionView,
} from "../packages/engine/src/codex/permissions.ts";
import type {
  Notification,
  ServerRequest,
} from "../packages/engine/src/codex/rpc.ts";
const MODEL = "m:fixture:pro:v:thinking",
  FLASH = "m:fixture:flash:v:";
async function until(fn: () => unknown) {
  const end = Date.now() + 10000;
  while (!fn()) {
    assert.ok(Date.now() < end, "Timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function setup(flags: string[] = []) {
  const root = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-minimax-test-")),
    ),
    store = new Store(path.join(root, "test.sqlite"));
  const launches: Array<{ args: string[]; cwd: string }> = [];
  const make = (extra: string[] = []) =>
    new MiniMaxClient(process.execPath, {
      store,
      connection: (exe, args, cwd) => {
        launches.push({ args, cwd });
        return new MiniMaxConnection(
          exe,
          [
            path.resolve("tests/fixtures/minimax-acp-protocol.mjs"),
            ...args,
            "--fixture-store",
            path.join(root, "native"),
            ...flags,
            ...extra,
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
  return {
    root,
    store,
    make,
    client,
    notifications,
    requests,
    launches,
    ended: () =>
      notifications.filter((n) => n.method === "turn/completed").length,
    native: (id: string) =>
      path.join(root, "native", id.slice("minimax:".length) + ".json"),
    close: async (closed = false) => {
      await client.close();
      if (!closed) store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
test("MiniMax keeps tagged thoughts out of the public reply and retains mixed-language sources", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[REPLY-LANGUAGE]" }],
    });
    await until(() => f.ended() === 1);
    const visible = f.notifications.filter(
      ({ method }) => method === "item/agentMessage/delta",
    );
    const expected =
      "已更新 README.md，原文是 ‘Run the test before committing.’";
    assert.deepEqual(
      visible.map(({ params }) => params.delta),
      [expected],
    );
    const { thread: result } = await f.client.request<any>("thread/read", {
      threadId: thread.id,
    });
    assert.deepEqual(
      result.turns.at(-1).items.map((item: { text: string }) => item.text),
      [expected],
    );
  } finally {
    await f.close();
  }
});

test("MiniMax keeps opaque provider/model/variant identities and per-model effort declarations through native restore", async () => {
  const f = await setup();
  let next: MiniMaxClient | undefined;
  try {
    const catalog = await f.client.request<any>("model/list", {});
    assert.equal(catalog.data[0].model, MODEL);
    assert.deepEqual(
      catalog.data[0].supportedReasoningEfforts.map(
        (e: any) => e.reasoningEffort,
      ),
      ["low", "high", "max"],
    );
    assert.equal(catalog.data[1].supportedReasoningEfforts, undefined);
    assert.ok(catalog.data.every((m: any) => m.supportsSpeed === false));
    const params = {
      cwd: f.root,
      model: MODEL,
      config: {
        model_reasoning_effort: "max",
        "sandbox_workspace_write.writable_roots": [path.join(f.root, "other")],
      },
    };
    const { thread, reasoningEffort } = await f.client.request<any>(
      "thread/start",
      {
        ...params,
        config: { ...params.config, model_reasoning_effort: "low" },
      },
    );
    assert.equal(reasoningEffort, "low");
    assert.equal(nativeThreadTool(thread.id), "minimax");
    assert.match(thread.id, /^minimax:mvs_[a-f0-9]{32}$/);
    await f.client.request("turn/start", {
      threadId: thread.id,
      effort: "max",
      input: [{ type: "text", text: "hello" }],
    });
    await until(() => f.ended() === 1);
    const native = JSON.parse(await readFile(f.native(thread.id), "utf8"));
    assert.equal(native.model, MODEL);
    assert.equal(native.effort, "max");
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
    assert.equal(restored.reasoningEffort, "max");
    await assert.rejects(
      next.request("thread/start", {
        cwd: f.root,
        model: FLASH,
        effort: "high",
      }),
      /未声明支持/,
    );
  } finally {
    await next?.close();
    await f.close();
  }
});
test("MiniMax native questionnaires retain exact enum IDs, optional fields and other-text, while persistent permission scope stays honest", async () => {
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
    assert.equal(q.method, "mcpServer/elicitation/request");
    const visible = buildPrompt(q, {
      toolId: "minimax",
      revision: 1,
      turnId: "turn",
    } as any)!;
    assert.equal(visible.title, "需要补充信息");
    assert.equal(visible.source, "MiniMax Code");
    assert.deepEqual(
      (q.params.requestedSchema as any).properties.scope.items.anyOf[0],
      { const: "course", title: "Course" },
    );
    f.client.respond(q.id, {
      action: "accept",
      content: { scope: ["course", "homework"], scope__other: "Exams" },
    });
    await until(() => f.requests.length === 2);
    const choices = approvalChoices(f.requests[1]);
    assert.deepEqual(
      choices.map((c) => c.kind),
      ["once", "persistent", "decline"],
    );
    assert.equal(choices[1].label, "以后允许");
    assert.match(choices[1].detail, /未提供具体匹配范围/);
    f.client.respond(f.requests[1].id, { decision: choices[1].native });
    await until(() => f.ended() === 1);
    assert.deepEqual(
      JSON.parse(
        await readFile(path.join(f.root, "native/native-answer.json"), "utf8"),
      ),
      {
        action: "accept",
        content: { scope: ["course", "homework"], scope__other: "Exams" },
      },
    );
    assert.equal(
      JSON.parse(
        await readFile(path.join(f.root, "native/permission.json"), "utf8"),
      ).outcome.optionId,
      "allow-always",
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
test("MiniMax process permission, deferred Plan entry and readonly plan review are separate and cannot affect sibling processes", async () => {
  const f = await setup();
  try {
    const base = await f.client.request<any>("permissions/read", {
      cwd: f.root,
    });
    assert.equal(base.policy.nativeMode, "auto");
    assert.equal(describePermission(base.policy).id, "auto-review");
    const selected = await f.client.request<any>("permissions/read", {
      cwd: f.root,
      mode: "full-access",
    });
    assert.equal(selected.policy.nativeMode, "bypassPermissions");
    assert.equal(describePermission(selected.policy).id, "full-access");
    assert.ok(
      permissionView(null, selected.policy, selected.requirements).options.find(
        (o) => o.id === "auto-review",
      )?.available,
    );
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
      readOnly: true,
    });
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[PLAN_EXIT] [DEVELOP]" }],
    });
    await until(() => f.ended() === 1);
    assert.equal(f.requests.length, 0);
    assert.deepEqual(
      JSON.parse(
        await readFile(path.join(f.root, "native/plan-exit.json"), "utf8"),
      ),
      { action: "cancel" },
    );
    await assert.rejects(readFile(path.join(f.root, "course.js")));
    const another = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    assert.equal(another.nativeMode, "auto");
    assert.equal(
      (await f.client.request<any>("thread/read", { threadId: thread.id }))
        .nativeMode,
      "plan",
    );
  } finally {
    await f.close();
  }
});
test("MiniMax rapid native argument chunks preserve a small number of activity transitions and the final output", async () => {
  const f = await setup();
  try {
    const { thread } = await f.client.request<any>("thread/start", {
      cwd: f.root,
    });
    await f.client.request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: "[TOOL_UPDATE_BURST]" }],
    });
    await until(() => f.ended() === 1);
    const activity = f.notifications.filter(
      (note) => (note.params.item as any)?.id === "burst",
    );
    assert.equal(
      activity.filter(({ method }) => method === "item/started").length,
      2,
    );
    const completed = activity.filter(
      ({ method }) => method === "item/completed",
    );
    assert.equal(completed.length, 1);
    assert.equal((completed[0].params.item as any)?.status, "completed");
    assert.match(JSON.stringify(completed[0].params.item), /Finished the read/);
  } finally {
    await f.close();
  }
});

test("MiniMax completed-only native writes get bounded file evidence, not a generic tool placeholder", async () => {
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
      const item = items.at(-1)!.params.item as any;
      assert.equal(item.source, "selfme.minimaxFileObservation");
      assert.equal(item.changes[0].kind.type, type);
      assert.match(item.changes[0].diff, /Learning/);
    }
  } finally {
    await f.close();
  }
});
test("MiniMax active steering requires a native receipt and preserves idempotency; pause and resume retain original history", async () => {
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
    const turn = (
      await f.client.request<any>("thread/read", { threadId: thread.id })
    ).thread.turns.at(-1).id;
    const response = await f.client.request<any>("turn/steer", {
      threadId: thread.id,
      expectedTurnId: turn,
      clientUserMessageId: "input-1",
      input: [{ type: "text", text: "new input" }],
    });
    assert.equal(response.accepted, true);
    assert.equal(response.turnId, turn);
    assert.equal(
      JSON.parse(await readFile(path.join(f.root, "native/steer.json"), "utf8"))
        .clientRequestId,
      "input-1",
    );
    await assert.rejects(
      f.client.request("turn/steer", {
        threadId: thread.id,
        expectedTurnId: "other-turn",
        input: [],
      }),
      /已变化/,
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
  } finally {
    await f.close();
  }
});
test("MiniMax unknown steering receipt stays uncertain and an undeclared extension never pretends delivery", async () => {
  for (const [flag, expected] of [
    ["--fixture-bad-steer", UncertainCodexRequest],
    ["--fixture-no-steer", Error],
  ] as const) {
    const f = await setup([flag]);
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
          input: [{ type: "text", text: "input" }],
        }),
        expected,
      );
    } finally {
      await f.close();
    }
  }
});
test("MiniMax precise missing-session receipt cannot turn authentication failures into a rebind", async () => {
  const f = await setup();
  let next: MiniMaxClient | undefined;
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
      NativeSessionUnavailable,
    );
    assert.ok(
      f.store.preference(
        "minimax.session." + thread.id.slice("minimax:".length),
      ),
    );
    for (const error of [
      { code: -32603, message: "Auth failed" },
      {
        code: -32002,
        message: "Resource not found: different",
        data: { uri: "different" },
      },
    ])
      assert.equal(
        new MiniMaxRequestError("session/resume", error).isMissingSession(
          thread.id.slice("minimax:".length),
        ),
        false,
      );
  } finally {
    await next?.close();
    await f.close();
  }
});
test("one failed MiniMax session cannot stop another conversation owned by the same adapter", async () => {
  const f = await setup();
  try {
    const one = await f.client.request<any>("thread/start", { cwd: f.root }),
      two = await f.client.request<any>("thread/start", { cwd: f.root });
    await f.client.request("turn/start", {
      threadId: one.thread.id,
      input: [{ type: "text", text: "[HOLD]" }],
    });
    await until(() =>
      f.notifications.some((n) => n.method === "item/agentMessage/delta"),
    );
    await f.client.request("turn/start", {
      threadId: two.thread.id,
      input: [{ type: "text", text: "[DISCONNECT]" }],
    });
    await until(() => f.ended() === 1);
    assert.equal(
      (await f.client.request<any>("thread/read", { threadId: one.thread.id }))
        .thread.status.type,
      "active",
    );
    await f.client.request("turn/interrupt", { threadId: one.thread.id });
  } finally {
    await f.close();
  }
});
test("MiniMax native default refresh does not reconfigure existing work or leak inherited effort to a model without effort controls", async () => {
  const f = await setup();
  try {
    const one = await f.client.request<any>("thread/start", { cwd: f.root });
    await writeFile(
      path.join(f.root, "native/model-defaults.json"),
      JSON.stringify({ model: FLASH, effort: "" }),
    );
    const config = await f.client.request<any>("config/read", { cwd: f.root });
    assert.equal(config.config.model, FLASH);
    assert.equal(config.config.model_reasoning_effort, null);
    assert.equal(
      (await f.client.request<any>("thread/read", { threadId: one.thread.id }))
        .model,
      MODEL,
    );
  } finally {
    await f.close();
  }
});
test("MiniMax executable detection distinguishes absent and invalid programs", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-minimax-path-"));
  try {
    const executable = path.join(root, "mcode");
    await writeFile(executable, "#!/bin/sh\necho 0.7.7\n");
    await chmod(executable, 0o755);
    assert.equal((await findMiniMax(executable)).version, "0.7.7");
    await assert.rejects(
      findMiniMax(path.join(root, "missing")),
      MiniMaxExecutableNotFound,
    );
    await writeFile(executable, "#!/bin/sh\necho unrelated\n");
    await assert.rejects(
      findMiniMax(executable),
      (e) => e instanceof Error && !(e instanceof MiniMaxExecutableNotFound),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("MiniMax Runtime preserves the selected model, file diffs, artifacts and independent CLI sessions and permission bindings", async () => {
  const f = await setup();
  const runtime = new Runtime(f.store, {
    minimaxClient: f.client,
    minimaxToolInfo: { path: process.execPath, version: "0.7.7" },
    client: new CodexRPC(process.execPath, [
      path.resolve("tests/fixtures/app-server.mjs"),
    ]),
    toolInfo: { path: process.execPath, version: "fixture" },
    workspaceRoot: path.join(f.root, "workspaces"),
  });
  try {
    await runtime.connect("minimax");
    await runtime.command({ type: "tool.select", id: "minimax" });
    await runtime.command({
      type: "role.save",
      expectedRevision: f.store.agentRoles().revision,
      role: {
        ...f.store.agentRoles().assistant,
        tool: "minimax",
        model: MODEL,
        tuning: { effort: "max" },
      },
    });
    assert.throws(
      () =>
        runtime.minimaxToolSettings.validateSelection(MODEL, {
          effort: "ultra",
        }),
      /未声明/,
    );
    assert.throws(
      () =>
        runtime.minimaxToolSettings.validateSelection(MODEL, {
          effort: "max",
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
    assert.equal(run.configuration?.effective.model, MODEL);
    assert.equal(run.configuration?.effective.effort, "max");
    assert.equal(run.permissionSnapshot?.policy.toolId, "minimax");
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
      id: "minimax",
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
    assert.equal(runtime.snapshot().tools?.minimax?.name, "MiniMax Code");
    const view = await runtime.command({
      type: "permissions.read",
      conversationId: conversation.id,
    });
    assert.equal(view.permissions?.toolId, "minimax");
    assert.equal(
      view.permissions?.options.find((o) => o.id === "auto-review")?.available,
      true,
    );
  } finally {
    await runtime.close();
    await f.close(true);
  }
});

test("MiniMax rejected catalog variants cannot erase usable models or inherit another model effort", async () => {
  const f = await setup(["--fixture-bad-model"]);
  try {
    const catalog = await f.client.request<any>("model/list", {});
    assert.equal(catalog.data.length, 4);
    assert.equal(catalog.data[3].supportedReasoningEfforts, undefined);
    assert.equal(catalog.data[3].hidden, true);
    const settings = new ToolSettingsService(f.store, () => {}, "minimax");
    await settings.refresh(f.client);
    assert.deepEqual(
      settings.read().models.map((m) => m.value),
      catalog.data.slice(0, 3).map((m: { model: string }) => m.model),
    );
    assert.throws(() => settings.forRole(catalog.data[3].model), /未列出/);
    assert.equal(settings.forRole(FLASH).model, FLASH);
    assert.equal(
      (await f.client.request<any>("config/read", {})).config.model,
      MODEL,
    );
  } finally {
    await f.close();
  }
});

test("MiniMax metadata requests are isolated from simultaneous refresh, selected-model resolution and permission reads", async () => {
  const f = await setup();
  try {
    const [catalog, config, permissions] = await Promise.all([
      f.client.request<any>("model/list", {}),
      f.client.request<any>("config/read", { cwd: f.root, model: FLASH }),
      f.client.request<any>("permissions/read", {
        cwd: f.root,
        mode: "on-request",
      }),
    ]);
    assert.equal(catalog.data.length, 3);
    assert.equal(config.config.model, FLASH);
    assert.equal(config.config.model_reasoning_effort, null);
    assert.equal(permissions.policy.nativeMode, "default");
  } finally {
    await f.close();
  }
});

test("MiniMax shell output and exit status come from native process receipts without reading native output files", () => {
  const raw = {
    toolCallId: "shell",
    kind: "execute",
    status: "completed",
    rawInput: { command: "printf marker" },
    rawOutput: {
      content: [{ type: "text", text: "marker" }],
      details: {
        processOutput: {
          stdout: "marker",
          stderr: "",
          exitCode: 0,
          rawOutputPath: "/must-not-read.log",
        },
      },
    },
  };
  const native = miniMaxActivity(raw, "/project");
  assert.equal(native.item.aggregatedOutput, "marker");
  assert.equal(native.item.exitCode, 0);
  assert.equal(native.item.native, raw);
  const contentOnly = miniMaxActivity(
    {
      ...raw,
      rawOutput: { content: [{ type: "text", text: "from native result" }] },
    },
    "/project",
  );
  assert.equal(contentOnly.item.aggregatedOutput, "from native result");
});

test("MiniMax background-task output survives when ACP omits content", () => {
  const text =
    '<task_output status="succeeded">\nCommand exited with code 0\nsteps=20\n</task_output>';
  const raw = {
    toolCallId: "task-result",
    name: "task_output",
    kind: "other",
    status: "completed",
    content: [],
    rawOutput: { content: [{ type: "text", text }] },
  };
  const receipt = miniMaxActivity(raw, "/project");
  assert.equal(receipt.item.type, "mcpToolCall");
  assert.deepEqual(receipt.item.result, {
    content: [{ type: "content", content: { type: "text", text } }],
  });
  assert.equal(receipt.item.native, raw);
  const existing = [
    { type: "content", content: { type: "text", text: "ACP result" } },
  ];
  assert.deepEqual(
    miniMaxActivity({ ...raw, content: existing }, "/project").item.result,
    { content: existing },
  );
});
