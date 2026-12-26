import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type {
  Query,
  Options,
  SDKMessage,
  SDKUserMessage,
  HookInput,
  CanUseTool,
} from "@anthropic-ai/claude-agent-sdk/core";
import { ClaudeClient } from "../packages/engine/src/claude/client.ts";
import {
  ToolSettingsService,
  configurationThread,
  configurationValues,
} from "../packages/engine/src/tool-settings.ts";
import {
  AgentRouter,
  type AgentClient,
} from "../packages/engine/src/agent-client.ts";
import { Store } from "../packages/engine/src/store.ts";
import { buildPrompt } from "../packages/engine/src/prompts.ts";
import { testRun } from "./fixtures/tasks.ts";
import { questionBindings } from "../apps/studio/src/activity-bindings.ts";

class Queue<T> implements AsyncIterable<T> {
  list: T[] = [];
  stopped = false;
  wake?: () => void;
  push(v: T) {
    this.list.push(v);
    this.wake?.();
  }
  close() {
    this.stopped = true;
    this.list = [];
    this.wake?.();
  }
  async *[Symbol.asyncIterator]() {
    while (!this.stopped) {
      if (this.list.length) yield this.list.shift()!;
      else
        await new Promise<void>((r) => {
          this.wake = r;
        });
    }
  }
}
const models = [
  {
    value: "default",
    displayName: "Default",
    description: "",
    resolvedModel: "claude-fixture-opus",
    supportedEffortLevels: ["low", "high"],
    supportsFastMode: true,
  },
  {
    value: "opus",
    displayName: "Opus",
    description: "",
    resolvedModel: "claude-fixture-opus",
    supportedEffortLevels: ["low", "high"],
    supportsFastMode: true,
  },
  {
    value: "sonnet",
    displayName: "Sonnet",
    description: "",
    resolvedModel: "claude-fixture-sonnet",
    supportedEffortLevels: ["high"],
    supportsFastMode: false,
  },
];
function sdkFixture() {
  const queries: Array<{
    options: Options;
    inputs: SDKUserMessage[];
    events: Queue<SDKMessage>;
    q: Query;
    closed: boolean;
  }> = [];
  const query = (({
    prompt,
    options,
  }: {
    prompt: AsyncIterable<SDKUserMessage>;
    options: Options;
  }) => {
    const events = new Queue<SDKMessage>(),
      inputs: SDKUserMessage[] = [];
    const value = {
      options,
      inputs,
      events,
      q: null as unknown as Query,
      closed: false,
    };
    const q = Object.assign(events[Symbol.asyncIterator](), {
      initializationResult: async () => ({
        models,
        commands: [],
        fastModeState: "off",
      }),
      supportedModels: async () => models,
      mcpServerStatus: async () => [
        {
          name: "selfme_notes",
          status: "connected",
          tools: [{ name: "read_notes" }],
        },
      ],
      setPermissionMode: async () => {},
      close() {
        value.closed = true;
        events.close();
      },
      interrupt() {
        throw new Error(
          "Plain native interrupt leaves queued work alive; must not be used for Stop",
        );
      },
    }) as unknown as Query;
    value.q = q;
    queries.push(value);
    void (async () => {
      for await (const message of prompt)
        if (!value.closed) inputs.push(message);
    })();
    return q;
  }) as unknown as typeof import("@anthropic-ai/claude-agent-sdk/core").query;
  return { query, queries };
}
async function until(check: () => boolean) {
  const end = Date.now() + 3000;
  while (!check()) {
    assert.ok(Date.now() < end, "Timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}
async function setup() {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-claude-test-")),
  );
  const store = new Store(path.join(root, "test.sqlite")),
    fake = sdkFixture();
  const client = new ClaudeClient("/owned/local/claude", {
    store,
    query: fake.query,
    authenticate: async () => ({ loggedIn: true }),
  });
  const notifications: Array<{ method: string; params: Record<string, any> }> =
    [];
  client.on("notification", (v) => notifications.push(v));
  await client.connect();
  return {
    root,
    store,
    fake,
    client,
    notifications,
    async start(params: Record<string, unknown> = {}) {
      const t = await client.request<{
        thread: { id: string };
        modelSource?: string;
      }>("thread/start", {
        cwd: root,
        model: "claude-fixture-opus",
        ...params,
      });
      assert.equal(t.modelSource, "configuration");
      const turn = await client.request<{ turn: { id: string } }>(
        "turn/start",
        {
          threadId: t.thread.id,
          clientUserMessageId: randomUUID(),
          input: [{ type: "text", text: "owned fixture task" }],
        },
      );
      const native = fake.queries.at(-1)!;
      await until(() => native.inputs.length === 1);
      return { threadId: t.thread.id, turnId: turn.turn.id, native };
    },
    async close() {
      await client.close();
      store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
function emit(
  native: ReturnType<typeof sdkFixture>["queries"][number],
  value: unknown,
) {
  native.events.push(value as SDKMessage);
}
function details(signal = new AbortController().signal) {
  return {
    signal,
    requestId: randomUUID(),
    toolUseID: randomUUID(),
    suggestions: [],
    mcpServer: undefined,
  } satisfies Parameters<CanUseTool>[2];
}

test("Claude compaction follows the owning SDK session and only a confirmed boundary completes it", async () => {
  const f = await setup();
  try {
    const t = await f.start();
    const signal = (subtype: string, uuid: string, fields = {}) =>
      emit(t.native, {
        type: "system",
        subtype,
        uuid,
        session_id: t.threadId.slice(7),
        ...fields,
      });
    const compactions = () =>
      f.notifications.filter(
        (n) => n.params.item?.type === "contextCompaction",
      );
    signal("status", "start", { status: "compacting" });
    signal("status", "repeated-start", { status: "compacting" });
    signal("status", "thinking", { status: "requesting" });
    signal("compact_boundary", "nested", { parent_tool_use_id: "child" });
    signal("compact_boundary", "foreign", { session_id: randomUUID() });
    signal("compact_boundary", "boundary", {
      compact_metadata: { trigger: "auto", pre_tokens: 100000 },
    });
    signal("compact_boundary", "boundary");
    signal("status", "failure-start", { status: "compacting" });
    signal("status", "failure-end", { status: null, compact_result: "failed" });
    signal("compact_boundary", "without-start");
    await until(() => compactions().length === 5);
    assert.deepEqual(
      compactions().map((n) => [n.params.item.id, n.params.item.status]),
      [
        ["start", "inProgress"],
        ["start", "completed"],
        ["failure-start", "inProgress"],
        ["failure-start", "failed"],
        ["without-start", "completed"],
      ],
    );
    assert.ok(
      compactions().every(
        (n) => n.params.threadId === t.threadId && n.params.turnId === t.turnId,
      ),
    );
    emit(t.native, { type: "result", is_error: false });
    await until(() =>
      f.notifications.some((n) => n.method === "turn/completed"),
    );
    signal("compact_boundary", "idle");
    await until(() =>
      f.notifications.some((n) => n.method === "agent/contextCompacted"),
    );
    assert.deepEqual(
      f.notifications.find((n) => n.method === "agent/contextCompacted")!
        .params,
      { threadId: t.threadId, id: "idle" },
    );
  } finally {
    await f.close();
  }
});

test("a background memory session exposes only its managed tools and leaves ordinary sessions unchanged", async () => {
  const f = await setup();
  try {
    const task = await f.start({
      readOnly: true,
      ephemeral: true,
      backgroundMemory: true,
    });
    const opts = task.native.options;
    assert.deepEqual(opts.tools, []);
    assert.equal(opts.strictMcpConfig, true);
    assert.deepEqual(opts.plugins, []);
    assert.equal(opts.persistSession, false);
    assert.equal(opts.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
    assert.equal(JSON.parse(String(opts.settings)).disableAllHooks, true);
    assert.deepEqual(opts.settingSources, ["user", "project", "local"]);
    const ordinary = await f.start();
    assert.equal(ordinary.native.options.tools, undefined);
    assert.equal(ordinary.native.options.strictMcpConfig, undefined);
    assert.equal(
      ordinary.native.options.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY,
      undefined,
    );
  } finally {
    await f.close();
  }
});

test("Claude adapter uses the explicitly installed CLI, keeps native configuration sources and isolates read-only project phases", async () => {
  const f = await setup();
  try {
    const t = await f.start({
      readOnly: true,
      nativePermissionMode: "bypassPermissions",
      developerInstructions: "SelfMe scope",
      config: {
        "mcp_servers.selfme_notes": {
          command: "notes-server",
          args: ["--stdio"],
        },
      },
    });
    const opts = t.native.options;
    assert.equal(opts.pathToClaudeCodeExecutable, "/owned/local/claude");
    assert.deepEqual(opts.settingSources, ["user", "project", "local"]);
    assert.deepEqual(opts.systemPrompt, {
      type: "preset",
      preset: "claude_code",
      append: "SelfMe scope",
    });
    assert.equal(opts.persistSession, true);
    assert.equal(opts.permissionMode, "default");
    assert.equal(opts.allowDangerouslySkipPermissions, false);
    assert.equal(opts.strictMcpConfig, undefined);
    assert.deepEqual(
      (opts.mcpServers!.selfme_notes as any).command,
      "notes-server",
    );
    const settings = JSON.parse(opts.settings as string);
    assert.equal(settings.sandbox.enabled, true);
    assert.equal(settings.sandbox.allowUnsandboxedCommands, false);
    assert.ok(settings.sandbox.filesystem.denyWrite.includes(f.root));
    const hook = opts.hooks!.PreToolUse![0].hooks[0];
    const denied = await hook(
      {
        hook_event_name: "PreToolUse",
        tool_use_id: "write",
        tool_name: "Write",
        tool_input: { file_path: path.join(f.root, "bad.txt"), content: "bad" },
      } as HookInput,
      "write",
      { signal: new AbortController().signal },
    );
    assert.equal((denied as any).hookSpecificOutput.permissionDecision, "deny");
    assert.equal(opts.hooks!.PreToolUse![0].onFailure, "block");
  } finally {
    await f.close();
  }
});

test("native model catalogue retains aliases and native parameter support without duplicate defaults or inferred entitlements", async () => {
  const f = await setup();
  try {
    const result = await f.client.request<{ data: any[] }>("model/list", {});
    assert.equal(result.data.length, 2);
    assert.deepEqual(result.data[0].aliases, ["default", "opus"]);
    assert.equal(result.data[0].model, "claude-fixture-opus");
    assert.deepEqual(result.data[1].serviceTiers, []);
    assert.deepEqual(result.data[0].supportedReasoningEfforts, [
      { reasoningEffort: "low" },
      { reasoningEffort: "high" },
    ]);
    assert.ok(f.fake.queries.every((q) => q.inputs.length === 0));
    await assert.rejects(
      f.client.request("permissions/read", {
        cwd: f.root,
        mode: "auto-review",
      }),
      /账号资格/,
    );
  } finally {
    await f.close();
  }
});

test("Claude resolves fresh native aliases without shadowing an exact ID or duplicating the model name", async () => {
  const f = await setup();
  try {
    const catalog = [
      { ...models[0], value: "opus", resolvedModel: "new-opus" },
      {
        ...models[1],
        value: "other",
        displayName: "opus",
        resolvedModel: "opus",
      },
      { ...models[2], resolvedModel: "new-sonnet" },
    ];
    f.fake.queries[0].q.supportedModels = async () =>
      catalog as Awaited<ReturnType<Query["supportedModels"]>>;
    const read = async (model: string) =>
      (await f.client.request<any>("config/read", { model })).config.model;
    assert.equal(await read("sonnet"), "new-sonnet");
    assert.equal(await read("opus"), "opus");
    const result = await f.client.request<any>("model/list", {});
    assert.equal(result.data[1].displayName, "opus");
  } finally {
    await f.close();
  }
});

test("public native text streams once, hidden reasoning stays private and model routing follows actual assistant metadata", async () => {
  const f = await setup();
  try {
    const t = await f.start();
    emit(t.native, {
      type: "stream_event",
      event: { type: "message_start", message: { id: "a" } },
    });
    emit(t.native, {
      type: "stream_event",
      event: {
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking" },
      },
    });
    emit(t.native, {
      type: "stream_event",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "private" },
      },
    });
    emit(t.native, {
      type: "stream_event",
      event: {
        type: "content_block_start",
        index: 1,
        content_block: { type: "text", text: "" },
      },
    });
    emit(t.native, {
      type: "stream_event",
      event: {
        type: "content_block_delta",
        index: 1,
        delta: { type: "text_delta", text: "hello" },
      },
    });
    emit(t.native, {
      type: "stream_event",
      event: { type: "content_block_stop", index: 1 },
    });
    emit(t.native, {
      type: "assistant",
      message: {
        id: "a",
        model: "actual-relay-model",
        content: [
          { type: "thinking", thinking: "private" },
          { type: "text", text: "hello" },
        ],
      },
    });
    emit(t.native, {
      type: "assistant",
      parent_tool_use_id: "sub",
      message: { id: "b", content: [{ type: "text", text: "child details" }] },
    });
    emit(t.native, {
      type: "result",
      is_error: false,
      user_message_uuids: t.native.inputs.map((i) => i.uuid),
    });
    await until(() =>
      f.notifications.some((n) => n.method === "turn/completed"),
    );
    const completed = f.notifications.find(
      (n) => n.method === "turn/completed",
    )!.params.turn;
    assert.deepEqual(
      completed.items.map((i: any) => ({ id: i.id, text: i.text })),
      [{ id: "a:1", text: "hello" }],
    );
    assert.equal(
      f.notifications.filter((n) => n.method === "item/agentMessage/delta")
        .length,
      1,
    );
    assert.ok(!JSON.stringify(f.notifications).includes("private"));
    assert.ok(
      f.notifications.some(
        (n) =>
          n.method === "agent/configuration" &&
          n.params.model === "actual-relay-model",
      ),
    );
  } finally {
    await f.close();
  }
});

test("native Write/Edit produce truthful file changes; an unreadable old file is never reported as newly created", async () => {
  const f = await setup();
  try {
    const t = await f.start(),
      hooks = t.native.options.hooks!;
    const invoke = async (
      event: string,
      id: string,
      name: string,
      input: unknown,
      extra = {},
    ) =>
      hooks[event as keyof typeof hooks]![0].hooks[0](
        {
          hook_event_name: event,
          tool_use_id: id,
          tool_name: name,
          tool_input: input,
          ...extra,
        } as HookInput,
        id,
        { signal: new AbortController().signal },
      );
    const file = path.join(f.root, "new.mjs"),
      input = { file_path: file, content: "export const n=1;\n" };
    await invoke("PreToolUse", "w", "Write", input);
    await writeFile(file, input.content);
    await invoke("PostToolUse", "w", "Write", input, {
      tool_response: { success: true },
    });
    const written = f.notifications.find(
      (n) => n.method === "item/completed" && n.params.item.id === "w",
    )!.params.item;
    assert.equal(written.type, "fileChange");
    assert.equal(written.changes[0].kind.type, "add");
    await invoke("PreToolUse", "e", "Edit", {
      file_path: file,
      old_string: "n=1",
      new_string: "n=2",
    });
    await writeFile(file, "export const n=2;\n");
    await invoke(
      "PostToolUse",
      "e",
      "Edit",
      { file_path: file },
      { tool_response: { success: true } },
    );
    const edited = f.notifications.find(
      (n) => n.method === "item/completed" && n.params.item.id === "e",
    )!.params.item;
    assert.equal(edited.changes[0].kind.type, "update");
    assert.match(edited.changes[0].diff, /-export const n=1/);
    const large = path.join(f.root, "large.txt");
    await writeFile(large, "a".repeat(130 * 1024));
    await invoke("PreToolUse", "large", "Write", { file_path: large });
    await writeFile(large, "short");
    await invoke(
      "PostToolUse",
      "large",
      "Write",
      { file_path: large },
      { tool_response: { success: true } },
    );
    assert.notEqual(
      f.notifications.find(
        (n) => n.method === "item/completed" && n.params.item.id === "large",
      )!.params.item.type,
      "fileChange",
    );
    await invoke("PreToolUse", "bash", "Bash", { command: "node --test" });
    await invoke(
      "PostToolUse",
      "bash",
      "Bash",
      { command: "node --test" },
      { tool_response: { stdout: "pass 1", stderr: "" } },
    );
    const bash = f.notifications.find(
      (n) => n.method === "item/completed" && n.params.item.id === "bash",
    )!.params.item;
    assert.equal(bash.aggregatedOutput, "pass 1");
    assert.equal(
      bash.exitCode,
      undefined,
      "success must not invent a numeric native exit code",
    );
  } finally {
    await f.close();
  }
});

test("native questions preserve all choices and multi-select semantics; no option is chosen without a response", async () => {
  const f = await setup();
  try {
    const t = await f.start();
    let request: any;
    f.client.once("request", (r) => {
      request = r;
    });
    const question = {
      question: "Which targets?",
      header: "Targets",
      multiSelect: true,
      options: [
        { label: "macOS", description: "Mac" },
        { label: "Windows", description: "PC" },
      ],
    };
    const pending = t.native.options.canUseTool!(
      "AskUserQuestion",
      { questions: [question] },
      details(),
    );
    await until(() => !!request);
    assert.equal(request.params.questions[0].multiSelect, true);
    const prompt = buildPrompt(request, testRun({ toolId: "claude" }));
    assert.equal(prompt!.questions![0].multiple, true);
    assert.deepEqual(
      questionBindings([testRun({ prompts: [prompt!] })]),
      [],
      "multi-select stays in the complete native form",
    );
    f.client.respond(request.id, {
      answers: { 0: { answers: ["macOS", "Windows"] } },
    });
    const answer = await pending;
    assert.ok(answer);
    assert.equal(answer.behavior, "allow");
    if (answer.behavior === "allow")
      assert.deepEqual(answer.updatedInput?.answers, {
        "Which targets?": "macOS, Windows",
      });
    f.client.once("request", (r) => f.client.respond(r.id, { answers: {} }));
    assert.equal(
      (
        await t.native.options.canUseTool!(
          "AskUserQuestion",
          { questions: [question] },
          details(),
        )
      )?.behavior,
      "deny",
    );
  } finally {
    await f.close();
  }
});

test("native approvals use the common approval card and cancellation clears the exact request", async () => {
  const f = await setup();
  try {
    const t = await f.start();
    let request: any;
    f.client.once("request", (r) => {
      request = r;
    });
    const controller = new AbortController();
    const pending = t.native.options.canUseTool!(
      "Bash",
      { command: "node --test" },
      details(controller.signal),
    );
    await until(() => !!request);
    assert.equal(request.method, "item/tool/requestApproval");
    const prompt = buildPrompt(request, testRun({ toolId: "claude" }));
    assert.equal(prompt!.source, "Claude Code");
    assert.deepEqual(prompt!.options, ["accept", "decline"]);
    controller.abort();
    await assert.rejects(pending, /取消/);
    assert.ok(
      f.notifications.some(
        (n) =>
          n.method === "serverRequest/resolved" &&
          n.params.requestId === request.id,
      ),
    );
  } finally {
    await f.close();
  }
});

test("Stop kills the owned CLI and queued messages, then explicit continuation resumes only the Claude native UUID", async () => {
  const f = await setup();
  try {
    const t = await f.start();
    await f.client.request("turn/steer", {
      threadId: t.threadId,
      clientUserMessageId: randomUUID(),
      input: [{ type: "text", text: "queued instruction" }],
    });
    await f.client.request("turn/interrupt", { threadId: t.threadId });
    assert.equal(t.native.closed, true);
    assert.equal(
      f.notifications.find((n) => n.method === "turn/completed")!.params.turn
        .status,
      "interrupted",
    );
    await f.client.request("turn/start", {
      threadId: t.threadId,
      input: [{ type: "text", text: "explicit continuation" }],
    });
    const resumed = f.fake.queries.at(-1)!;
    await until(() => resumed.inputs.length === 1);
    assert.equal(resumed.options.resume, t.threadId.slice(7));
    assert.equal(resumed.options.sessionId, undefined);
    assert.equal(resumed.inputs[0].message.content, "explicit continuation");
    await assert.rejects(
      f.client.request("thread/resume", {
        cwd: f.root,
        threadId: randomUUID(),
      }),
      /标识无效/,
    );
  } finally {
    await f.close();
  }
});

test("queued asynchronous input is not marked finished by the first result, and native failure remains a failure", async () => {
  const f = await setup();
  try {
    const t = await f.start(),
      uuid = randomUUID();
    await f.client.request("turn/steer", {
      threadId: t.threadId,
      clientUserMessageId: uuid,
      input: [{ type: "text", text: "follow-up" }],
    });
    emit(t.native, {
      type: "result",
      is_error: false,
      user_message_uuids: [t.native.inputs[0].uuid],
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(
      f.notifications.filter((n) => n.method === "turn/completed").length,
      0,
    );
    emit(t.native, {
      type: "result",
      is_error: true,
      errors: ["native error"],
      user_message_uuids: [uuid],
    });
    await until(() =>
      f.notifications.some((n) => n.method === "turn/completed"),
    );
    const completion = f.notifications.find(
      (n) => n.method === "turn/completed",
    )!.params.turn;
    assert.equal(completion.status, "failed");
    assert.equal(completion.error.message, "native error");
  } finally {
    await f.close();
  }
});

test("session approval uses only native allow suggestions and never persists native settings", async () => {
  const f = await setup();
  try {
    const t = await f.start();
    let request: any;
    f.client.once("request", (r) => {
      request = r;
    });
    const pending = t.native.options.canUseTool!(
      "Bash",
      { command: "node --test" },
      {
        ...details(),
        suggestions: [
          {
            type: "addRules",
            behavior: "allow",
            rules: [{ toolName: "Bash", ruleContent: "node --test" }],
            destination: "userSettings",
          },
          {
            type: "setMode",
            mode: "bypassPermissions",
            destination: "userSettings",
          },
        ],
      },
    );
    await until(() => !!request);
    assert.deepEqual(request.params.availableDecisions, [
      "accept",
      "acceptForSession",
      "decline",
    ]);
    const prompt = buildPrompt(request, testRun({ toolId: "claude" }))!;
    assert.equal(
      prompt.choices!.find((c) => c.kind === "session")!.rule instanceof Array,
      true,
    );
    f.client.respond(request.id, { decision: "acceptForSession" });
    const answer = await pending;
    assert.ok(answer && answer.behavior === "allow");
    assert.deepEqual(answer.updatedPermissions, [
      {
        type: "addRules",
        behavior: "allow",
        rules: [{ toolName: "Bash", ruleContent: "node --test" }],
        destination: "session",
      },
    ]);
  } finally {
    await f.close();
  }
});

test("MCP URL elicitation remains an explicit user request rather than being silently declined or automatically accepted", async () => {
  const f = await setup();
  try {
    const t = await f.start();
    let request: any;
    f.client.once("request", (r) => {
      request = r;
    });
    const pending = t.native.options.onElicitation!(
      {
        mode: "url",
        serverName: "owned",
        message: "Complete sign-in",
        url: "https://example.invalid/authorize",
        elicitationId: "fixture",
      },
      { signal: new AbortController().signal, requestId: randomUUID() },
    );
    await until(() => !!request);
    assert.equal(request.params.mode, "url");
    const prompt = buildPrompt(request, testRun({ toolId: "claude" }))!;
    assert.equal(prompt.url, "https://example.invalid/authorize");
    f.client.respond(request.id, { action: "decline" });
    assert.equal((await pending)?.action, "decline");
  } finally {
    await f.close();
  }
});

test("configuration changes restart an idle native process with the same session, including new read-only restrictions", async () => {
  const f = await setup();
  try {
    const t = await f.start();
    emit(t.native, {
      type: "result",
      is_error: false,
      user_message_uuids: t.native.inputs.map((i) => i.uuid),
    });
    await until(() =>
      f.notifications.some((n) => n.method === "turn/completed"),
    );
    await f.client.request("turn/start", {
      threadId: t.threadId,
      model: "claude-fixture-sonnet",
      effort: "high",
      serviceTier: "default",
      readOnly: true,
      input: [{ type: "text", text: "inspect only" }],
    });
    const next = f.fake.queries.at(-1)!;
    assert.notEqual(next, t.native);
    assert.equal(t.native.closed, true);
    assert.equal(next.options.resume, t.threadId.slice(7));
    assert.equal(next.options.model, "claude-fixture-sonnet");
    assert.equal(next.options.effort, "high");
    assert.equal(
      JSON.parse(next.options.settings as string).sandbox.enabled,
      true,
    );
  } finally {
    await f.close();
  }
});

class Stub extends EventEmitter implements AgentClient {
  calls: unknown[] = [];
  responses: unknown[] = [];
  async connect() {}
  async request<T>(method: string, params: unknown) {
    this.calls.push({ method, params });
    return {} as T;
  }
  respond(id: unknown, result: unknown) {
    this.responses.push({ id, result });
  }
  reject(id: unknown, result: unknown) {
    this.responses.push({ id, result });
  }
  async close() {}
}
test("router isolates native sessions, colliding request IDs, resolved prompts and detached clients", async () => {
  const router = new AgentRouter(),
    a = new Stub(),
    b = new Stub(),
    seen: any[] = [],
    resolved: any[] = [];
  router.set("codex", a);
  router.set("claude", b);
  router.on("request", (r) => seen.push(r));
  router.on("notification", (n) => resolved.push(n));
  await router.request("thread/start", {
    agentTool: "claude",
    cwd: "/project",
  });
  await router.request("turn/start", { threadId: `claude:${randomUUID()}` });
  await router.request("turn/start", { threadId: randomUUID() });
  assert.equal(a.calls.length, 1);
  assert.equal(b.calls.length, 2);
  assert.equal(JSON.stringify(b.calls).includes("agentTool"), false);
  a.emit("request", { id: 1, method: "ask", params: {} });
  b.emit("request", { id: 1, method: "ask", params: {} });
  assert.notEqual(seen[0].id, seen[1].id);
  b.emit("notification", {
    method: "serverRequest/resolved",
    params: { requestId: 1, threadId: "claude:owned" },
  });
  assert.equal(resolved[0].params.requestId, seen[1].id);
  router.respond(seen[0].id, { decision: "accept" });
  assert.equal(a.responses.length, 1);
  assert.equal(b.responses.length, 0);
  router.remove("claude");
  b.emit("request", { id: 2, method: "ask", params: {} });
  assert.equal(seen.length, 2);
  await router.close();
});

test("Claude isolates role effort and Fast on the same model and clears both on a model-only switch", async () => {
  const f = await setup();
  const settings = new ToolSettingsService(f.store, () => {}, "claude");
  try {
    await settings.refresh(f.client);
    const start = async (effort: string, speed: string) => {
      const configuration = await settings.resolve(
        f.client,
        { path: "/owned/local/claude", version: "fixture" },
        f.root,
        settings.forRole("opus", { effort, speed }),
      );
      return f.start({
        ...configurationThread(configuration),
        config: configurationValues(configuration),
      });
    };
    const assistant = await start("low", "fast");
    const expert = await start("high", "default");
    const fastMode = (options: Options) =>
      JSON.parse((options.settings as string) || "{}").fastMode;
    assert.notEqual(assistant.threadId, expert.threadId);
    assert.equal(assistant.native.options.model, "claude-fixture-opus");
    assert.equal(assistant.native.options.effort, "low");
    assert.equal(fastMode(assistant.native.options), true);
    assert.equal(expert.native.options.effort, "high");
    assert.equal(fastMode(expert.native.options), false);
    emit(assistant.native, {
      type: "result",
      is_error: false,
      user_message_uuids: assistant.native.inputs.map((i) => i.uuid),
    });
    await until(() =>
      f.notifications.some((n) => n.method === "turn/completed"),
    );
    await f.client.request("turn/start", {
      threadId: assistant.threadId,
      model: "claude-fixture-sonnet",
      input: [{ type: "text", text: "use native options" }],
    });
    const next = f.fake.queries.at(-1)!.options;
    assert.equal(next.effort, undefined);
    assert.equal(fastMode(next), undefined);
    assert.equal(expert.native.closed, false);
    assert.equal(settings.forRole().speed, "inherit");
  } finally {
    await f.close();
  }
});

test("Claude inherited effort and speed stay native, and a new run clears an old Fast override on resume", async () => {
  const f = await setup();
  try {
    const config = await f.client.request<any>("config/read", {
      cwd: f.root,
      model: "sonnet",
    });
    assert.equal(config.config.model, "claude-fixture-sonnet");
    assert.equal(config.config.model_reasoning_effort, null);
    assert.equal(config.config.service_tier, null);
    const started = await f.client.request<any>("thread/start", {
      cwd: f.root,
      model: "claude-fixture-opus",
      serviceTier: "fast",
      config: { model_reasoning_effort: "high" },
      ephemeral: true,
    });
    assert.equal(f.fake.queries.at(-1)!.options.effort, "high");
    assert.equal(
      JSON.parse((f.fake.queries.at(-1)!.options.settings as string) || "{}")
        .fastMode,
      true,
    );
    await f.client.request("thread/unsubscribe", {
      threadId: started.thread.id,
    });
    const durable = await f.client.request<any>("thread/start", {
      cwd: f.root,
      model: "claude-fixture-opus",
      serviceTier: "fast",
      config: { model_reasoning_effort: "high" },
    });
    await f.client.request("thread/unsubscribe", {
      threadId: durable.thread.id,
    });
    const resumed = await f.client.request<any>("thread/resume", {
      threadId: durable.thread.id,
      cwd: f.root,
      model: "claude-fixture-sonnet",
      config: {},
      ephemeral: true,
    });
    assert.equal(f.fake.queries.at(-1)!.options.effort, undefined);
    assert.equal(
      JSON.parse((f.fake.queries.at(-1)!.options.settings as string) || "{}")
        .fastMode,
      undefined,
    );
    assert.equal(resumed.serviceTier, null);
    assert.equal(resumed.reasoningEffort, null);
  } finally {
    await f.close();
  }
});

test("native retry notices carry no provider messages or request payloads", async () => {
  const f = await setup();
  try {
    const t = await f.start();
    emit(t.native, {
      type: "system",
      subtype: "api_retry",
      attempt: 3,
      error_status: 503,
      retry_delay_ms: 15000,
      error: "private upstream details",
    });
    await until(() =>
      f.notifications.some((n) => n.method === "agent/retrying"),
    );
    assert.deepEqual(
      f.notifications.find((n) => n.method === "agent/retrying")!.params,
      {
        threadId: t.threadId,
        turnId: t.turnId,
        attempt: 3,
        status: 503,
        delayMs: 15000,
      },
    );
  } finally {
    await f.close();
  }
});
