import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  Runtime,
  type RuntimeOptions,
} from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { BrowserTaskError } from "../packages/engine/src/browser.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import {
  ComputerDriverError,
  type ComputerDriver,
  type NativeComputerRequest,
} from "../packages/engine/src/computer-driver.ts";
import {
  COMPUTER_PAUSED_BY_LOCK,
  COMPUTER_REQUIRES_UNLOCK,
} from "../packages/contracts/src/computer-use.ts";
import { TASK_REQUIRES_UNLOCK } from "../packages/contracts/src/screen-work.ts";
import {
  AGENT_TOOL_IDS,
  agentToolName,
  type AgentToolId,
} from "../packages/contracts/src/ui-services.ts";

// All eight adapters enter the real common Runtime via its native protocol.
// No CLI/model, browser, shell task, user database or credentials are involved.
class ApprovalFixture extends CodexRPC {
  malformedTurn = false;
  lastInput = "";
  responses = new Map<string, any>();
  turns = new Map<string, { id: string; status: string; items: [] }>();
  constructor(
    readonly tool: AgentToolId,
    readonly networkAccess = false,
  ) {
    super(process.execPath, []);
  }
  override async connect() {}
  override async close() {}
  override respond(id: string | number, value: unknown) {
    this.responses.set(String(id), value);
  }
  override reject(id: string | number, message: string) {
    this.responses.set(String(id), { error: message });
  }
  override async request<T = unknown>(
    method: string,
    raw: unknown,
  ): Promise<T> {
    const p = raw as Record<string, any>;
    const policy =
      this.tool === "codex"
        ? {
            sandbox: {
              type: "workspaceWrite",
              writableRoots: [],
              networkAccess: this.networkAccess,
            },
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
          }
        : {
            toolId: this.tool,
            nativeMode: "default",
            readOnly: false,
            sandbox: { type: "externalSandbox" },
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
          };
    let value: unknown = {};
    if (method === "account/read")
      value = { account: { type: "native" }, requiresOpenaiAuth: false };
    if (method === "config/read")
      value = {
        config: {
          model: "fixture-model",
          sandbox_mode: "workspace-write",
          approval_policy: "on-request",
        },
      };
    if (method === "model/list")
      value = { data: [{ model: "fixture-model" }], nextCursor: null };
    if (method === "configRequirements/read") value = { requirements: null };
    if (method === "permissions/read") value = { policy, requirements: null };
    if (method === "workspace/prepare") value = { ready: true };
    if (method === "thread/start" || method === "thread/resume") {
      const id =
        p.threadId ??
        (this.tool === "codex" ? "" : this.tool + ":") + randomUUID();
      value = {
        thread: {
          id,
          turns: this.turns.has(id) ? [this.turns.get(id)] : [],
          status: { type: "idle" },
        },
        model: "fixture-model",
        modelProvider: this.tool,
        ...policy,
      };
    }
    if (method === "turn/start") {
      this.lastInput = JSON.stringify(p.input);
      if (this.malformedTurn) return {} as T;
      const turn = { id: randomUUID(), status: "inProgress", items: [] as [] };
      this.turns.set(p.threadId, turn);
      this.emit("notification", {
        method: "turn/started",
        params: { threadId: p.threadId, turn },
      });
      value = { turn };
    }
    if (method === "thread/read")
      value = {
        thread: {
          id: p.threadId,
          turns: [this.turns.get(p.threadId)].filter(Boolean),
          status: { type: "idle" },
        },
      };
    if (method === "mcpServerStatus/list")
      value = { data: [], nextCursor: null };
    // Interrupt deliberately has no acknowledgement until the test delivers it.
    return value as T;
  }
  ask(
    threadId: string,
    id: string,
    turnId = this.turns.get(threadId)!.id,
    url = "https://example.org/docs",
  ) {
    this.emit("request", {
      id,
      method: "item/tool/requestApproval",
      params: {
        threadId,
        turnId,
        toolName: "WebFetch",
        reason: "Read the requested page",
        source: agentToolName(this.tool),
        nativeCall: {
          kind: "fetch",
          name: "WebFetch",
          rawInput: { url },
        },
        availableDecisions: [
          "accept",
          {
            nativeApproval: {
              id: "source-persistent-id",
              label: "Native saved rule",
              detail: "exact native rule",
              kind: "persistent",
            },
          },
          "decline",
        ],
      },
    });
  }
  finish(threadId: string, status = "interrupted", answer?: string) {
    const turn = this.turns.get(threadId)!;
    turn.status = status;
    this.emit("notification", {
      method: "turn/completed",
      params: {
        threadId,
        turn: answer
          ? {
              ...turn,
              items: [{ id: randomUUID(), type: "agentMessage", text: answer }],
            }
          : turn,
      },
    });
  }
}
async function until(predicate: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, "approval fixture timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

for (const tool of AGENT_TOOL_IDS)
  test(`${tool}: native scopes, request retry, pause race, completion and stale answers`, async () => {
    const root = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-approval-lifecycle-")),
    );
    const client = new ApprovalFixture(tool);
    const options: RuntimeOptions = {
      workspaceRoot: path.join(root, "workspaces"),
    };
    if (tool === "codex")
      Object.assign(options, {
        client,
        toolInfo: { path: process.execPath, version: "fixture" },
      });
    else
      Object.assign(options, {
        [tool + "Client"]: client,
        [tool + "ToolInfo"]: { path: process.execPath, version: "fixture" },
      });
    const runtime = new Runtime(new Store(":memory:"), options);
    try {
      const project = await runtime.command({
        type: "project.add",
        path: root,
      });
      const started = await runtime.command({
        type: "conversation.start",
        projectId: project.projectId,
        toolId: tool,
        text: "Owned approval lifecycle fixture.",
        commandId: randomUUID(),
      });
      const current = () =>
        runtime.snapshot().runs.find((v) => v.id === started.runId)!;
      await until(() => !!current()?.turnId);
      const threadId = current().threadId!,
        firstTurn = current().turnId!;
      client.ask(threadId, "persist");
      client.ask(threadId, "persist");
      await until(() => current().prompts.length === 1);
      const original = current().prompts[0];
      assert.equal(original.source, agentToolName(tool));
      const live = runtime.store.run(started.runId!);
      runtime.store.putRun({
        ...live,
        permissionSnapshot: {
          selection: "plan",
          policy: { ...live.permissionSnapshot!.policy, readOnly: true },
        },
      });
      await assert.rejects(
        runtime.command({
          type: "prompt.answer",
          runId: live.id,
          promptId: original.id,
          decisionKey: "0",
          commandId: randomUUID(),
        }),
        /只读/,
      );
      client.ask(threadId, "out-of-scope");
      await until(() => !!client.responses.get("out-of-scope")?.error);
      assert.equal(
        current().prompts.length,
        1,
        "a new approval cannot escape a read-only role",
      );
      assert.equal(client.responses.has("persist"), false);
      runtime.store.putRun({
        ...live,
        permissionSnapshot: {
          selection: "inherited",
          policy: { ...live.permissionSnapshot!.policy, readOnly: true },
        },
      });
      client.emit("request", {
        id: "native-desktop",
        method: "mcpServer/elicitation/request",
        params: {
          threadId,
          turnId: firstTurn,
          serverName: "cua_repl",
          mode: "form",
          message: "Allow desktop access?",
          requestedSchema: { type: "object", properties: {} },
        },
      });
      await until(() => client.responses.has("native-desktop"));
      assert.match(client.responses.get("native-desktop").error, /只读/);
      const verifyBrowserScope = async (id: string) => {
        const send = (suffix: string, args: object) =>
          client.emit("request", {
            id: id + suffix,
            method: "item/tool/call",
            params: {
              threadId,
              turnId: firstTurn,
              tool: "selfme_browser",
              itemId: id + suffix,
              arguments: args,
            },
          });
        send("-pages", { operation: "pages" });
        await until(() => client.responses.has(id + "-pages"));
        assert.equal(client.responses.get(id + "-pages").success, true);
        send("-fill", {
          operation: "fill",
          pageId: randomUUID(),
          revision: 1,
          target: { label: "Title" },
          value: "Draft",
        });
        await until(() => client.responses.has(id + "-fill"));
        const result = client.responses.get(id + "-fill");
        assert.equal(result.success, false);
        assert.equal(
          JSON.parse(result.contentItems[0].text).code,
          "read_only_permission",
        );
      };
      await verifyBrowserScope("inherited-read-only");
      runtime.store.putRun({
        ...live,
        agent: { id: randomUUID(), rootRunId: live.id, access: "read" },
      });
      await verifyBrowserScope("delegated-read-only");
      runtime.store.putRun({ ...live, status: "pausing" });
      await assert.rejects(
        runtime.command({
          type: "prompt.answer",
          runId: started.runId!,
          promptId: original.id,
          decisionKey: "0",
          commandId: randomUUID(),
        }),
        /已失效/,
      );
      assert.equal(
        client.responses.has("persist"),
        false,
        "a racing answer cannot grant after a stop latch",
      );
      runtime.store.putRun(live);
      const saved = original.choices!.find((v) => v.kind === "persistent")!;
      await runtime.command({
        type: "prompt.answer",
        runId: started.runId!,
        promptId: original.id,
        decisionKey: saved.key,
        commandId: randomUUID(),
      });
      assert.equal(
        client.responses.get("persist").decision.nativeApproval.id,
        "source-persistent-id",
      );
      assert.equal(current().prompts.length, 0);
      const mutable = {
        threadId,
        turnId: firstTurn,
        reason: "original reason",
        availableDecisions: [
          "accept",
          {
            nativeApproval: {
              id: "original-option",
              label: "Original native rule",
              detail: "original scope",
              kind: "persistent",
            },
          },
          "decline",
        ],
      };
      client.emit("request", {
        id: "immutable",
        method: "item/tool/requestApproval",
        params: mutable,
      });
      await until(() => current().prompts.length === 1);
      const immutable = current().prompts[0];
      (
        mutable.availableDecisions[1] as { nativeApproval: { id: string } }
      ).nativeApproval.id = "changed-after-delivery";
      await runtime.command({
        type: "prompt.answer",
        runId: started.runId!,
        promptId: immutable.id,
        decisionKey: immutable.choices!.find((c) => c.kind === "persistent")!
          .key,
        commandId: randomUUID(),
      });
      assert.equal(
        client.responses.get("immutable").decision.nativeApproval.id,
        "original-option",
        "the delivered native request is immutable",
      );
      // Native ids can be reused after the first request has actually resolved.
      client.ask(threadId, "persist");
      await until(() => current().prompts.length === 1);
      const cancelled = current().prompts[0];
      client.emit("notification", {
        method: "serverRequest/resolved",
        params: { threadId, requestId: "persist" },
      });
      await until(() => current().prompts.length === 0);
      await assert.rejects(
        runtime.command({
          type: "prompt.answer",
          runId: started.runId!,
          promptId: cancelled.id,
          decisionKey: "0",
          commandId: randomUUID(),
        }),
        /已失效/,
      );
      client.ask(threadId, "changed-native-request");
      await until(() => current().prompts.length === 1);
      const collision = current().prompts[0];
      client.ask(
        threadId,
        "changed-native-request",
        current().turnId!,
        "https://other.example.org/",
      );
      await until(
        () => !!client.responses.get("changed-native-request")?.error,
      );
      assert.equal(
        current().prompts.length,
        0,
        "changed content invalidates the old native request",
      );
      await assert.rejects(
        runtime.command({
          type: "prompt.answer",
          runId: started.runId!,
          promptId: collision.id,
          decisionKey: "0",
          commandId: randomUUID(),
        }),
        /已失效/,
      );
      client.ask(threadId, "before-pause");
      await until(() => current().prompts.length === 1);
      const beforePause = current().prompts[0];
      await runtime.command({
        type: "run.pause",
        runId: started.runId!,
        commandId: randomUUID(),
      });
      assert.equal(current().status, "pausing");
      assert.equal(current().prompts.length, 0);
      assert.equal(client.responses.get("before-pause").decision, "cancel");
      client.ask(threadId, "late-during-pause");
      await until(() => client.responses.has("late-during-pause"));
      assert.match(
        client.responses.get("late-during-pause").error,
        /当前在途回合/,
      );
      await assert.rejects(
        runtime.command({
          type: "prompt.answer",
          runId: started.runId!,
          promptId: beforePause.id,
          decisionKey: "0",
          commandId: randomUUID(),
        }),
        /已失效/,
      );
      client.finish(threadId);
      await until(() => current().status === "paused");
      client.ask(threadId, "late-after-pause");
      await until(() => client.responses.has("late-after-pause"));
      assert.ok(client.responses.get("late-after-pause").error);
      await runtime.command({
        type: "run.resume",
        runId: started.runId!,
        commandId: randomUUID(),
      });
      await until(
        () =>
          !!current().turnId &&
          current().turnId !== firstTurn &&
          current().status === "running",
      );
      client.ask(threadId, "old-turn", firstTurn);
      await until(() => client.responses.has("old-turn"));
      assert.ok(client.responses.get("old-turn").error);
      client.ask(threadId, "before-end");
      await until(() => current().prompts.length === 1);
      client.finish(threadId);
      await until(() => current().status === "recoverable");
      assert.equal(current().prompts.length, 0);
      assert.equal(client.responses.get("before-end").decision, "cancel");
      assert.ok(current().error?.startsWith(agentToolName(tool)));
      client.ask(threadId, "late-after-end");
      await until(() => client.responses.has("late-after-end"));
      assert.ok(client.responses.get("late-after-end").error);
      client.malformedTurn = true;
      await runtime.command({
        type: "run.resume",
        runId: started.runId!,
        commandId: randomUUID(),
      });
      await until(() => current().status === "failed");
      assert.equal(
        current().error,
        `${agentToolName(tool)} 没有返回有效执行回合。`,
      );
    } finally {
      await runtime.close();
      await rm(root, { recursive: true, force: true });
    }
  });

for (const tool of AGENT_TOOL_IDS) {
  test(
    tool + ": no window is a blocked start, not an unverified desktop action",
    async (t) => {
      const root = await realpath(
        await mkdtemp(path.join(os.tmpdir(), "selfme-no-window-")),
      );
      const client = new ApprovalFixture(tool);
      const runtime = new Runtime(new Store(":memory:"), {
        workspaceRoot: path.join(root, "workspaces"),
        computer: {
          platform: "darwin",
          async call<T>(request: NativeComputerRequest): Promise<T> {
            if (request.operation === "permissions")
              return { screen: true, input: true } as T;
            if (request.operation === "find" || request.operation === "list")
              return [] as T;
            throw Error("unexpected desktop action");
          },
          close() {},
        },
        [tool === "codex" ? "client" : tool + "Client"]: client,
        [tool === "codex" ? "toolInfo" : tool + "ToolInfo"]: {
          path: process.execPath,
          version: "fixture",
        },
      });
      t.after(async () => {
        await runtime.close();
        await rm(root, { recursive: true, force: true });
      });
      const { projectId } = await runtime.command({
        type: "project.add",
        path: root,
      });
      const { runId } = await runtime.command({
        type: "conversation.start",
        projectId,
        toolId: tool,
        text: "Inspect the fixture window.",
        commandId: randomUUID(),
      });
      const current = () =>
        runtime.snapshot().runs.find((r) => r.id === runId)!;
      await until(() => current()?.status === "running" && !!current().turnId);
      const { threadId, turnId } = current();
      const id = "no-window";
      client.emit("request", {
        id,
        method: "item/tool/call",
        params: {
          threadId,
          turnId,
          tool: "selfme_computer",
          itemId: id,
          arguments: {
            operation: "open",
            application: "Fixture",
            access: "control",
          },
        },
      });
      await until(() => client.responses.has(id));
      const result = JSON.parse(client.responses.get(id).contentItems[0].text);
      assert.equal(result.code, "window_unavailable");
      assert.equal(result.performed, false);
      client.finish(threadId!, "completed");
      await until(() => current().status === "paused");
      assert.match(current().summary ?? "", /尚未连接到目标窗口/);
      assert.equal(runtime.computerUse?.view().session, null);
    },
  );
}

const computerStops = [
  { tool: "codex" as const, reason: "pause" },
  ...AGENT_TOOL_IDS.map((tool) => ({ tool, reason: "screen lock" })),
];
for (const tool of AGENT_TOOL_IDS) {
  test(
    tool +
      ": dedicated window choice survives a background default and does not authorize a desktop",
    async (t) => {
      const root = await realpath(
        await mkdtemp(path.join(os.tmpdir(), "selfme-window-choice-")),
      );
      const client = new ApprovalFixture(tool, true);
      const runtime = new Runtime(new Store(":memory:"), {
        workspaceRoot: path.join(root, "workspaces"),
        browser: { executablePath: path.join(root, "Google Chrome") },
        computer: {
          platform: "darwin",
          close() {},
          async call<T>(req: NativeComputerRequest) {
            if (req.operation === "permissions")
              return { screen: true, input: true } as T;
            if (req.operation === "list")
              return [
                {
                  id: "existing",
                  application: "Chrome",
                  title: "Personal",
                  pid: 100,
                  bounds: { x: 1, y: 1, width: 440, height: 320 },
                },
              ] as T;
            assert.fail("unexpected desktop action: " + req.operation);
          },
        },
        [tool === "codex" ? "client" : tool + "Client"]: client,
        [tool === "codex" ? "toolInfo" : tool + "ToolInfo"]: {
          path: process.execPath,
          version: "fixture",
        },
      });
      t.after(async () => {
        await runtime.close();
        await rm(root, { recursive: true, force: true });
      });
      const pages: unknown[] = [];
      runtime.browser.call = async (_scope, _id, args) => {
        pages.push(args);
        return { value: { pageId: "fixture", display: "window", revision: 1 } };
      };
      const { projectId } = await runtime.command({
        type: "project.add",
        path: root,
      });
      const { runId } = await runtime.command({
        type: "conversation.start",
        projectId,
        toolId: tool,
        text: "Open a new browser page.",
        commandId: randomUUID(),
      });
      const current = () =>
        runtime.snapshot().runs.find((r) => r.id === runId)!;
      await until(() => !!current()?.turnId);
      const { threadId, turnId } = current();
      const invoke = (id: string, tool: string, args: object) =>
        client.emit("request", {
          id,
          method: "item/tool/call",
          params: { threadId, turnId, tool, itemId: id, arguments: args },
        });
      const read = async (id: string) => {
        await until(() => client.responses.has(id));
        return JSON.parse(client.responses.get(id).contentItems[0].text);
      };
      const open = {
        operation: "open",
        application: "Chrome",
        access: "control",
        launch: true,
      };
      invoke("choose", "selfme_computer", open);
      await until(
        () => runtime.computerUse?.view().session?.state === "confirm",
      );
      const session = runtime.computerUse!.view().session!;
      assert.equal(session.browserAlternative, true);
      await runtime.command({
        type: "computer.session.control",
        action: "browser",
        runId: runId!,
        sessionId: session.id,
        revision: session.revision,
      });
      const selected = await read("choose");
      assert.equal(selected.windowTool, "selfme_browser");
      assert.equal(selected.desktopAccess, false);
      assert.equal(runtime.computerUse!.view().session, null);
      assert.deepEqual(pages, []);
      invoke("retry", "selfme_computer", open);
      assert.equal((await read("retry")).code, "browser_selected");
      const page = {
        operation: "open",
        url: "https://example.org/",
        display: "background",
      };
      invoke("web", "selfme_browser", page);
      assert.equal((await read("web")).display, "window");
      assert.deepEqual(pages, [{ ...page, display: "window" }]);
      assert.equal(runtime.computerUse!.view().session, null);
      client.emit("notification", {
        method: "agent/retrying",
        params: { threadId, turnId, status: 503 },
      });
      assert.match(current().activity.label, /重试/);
      let confirmed = false;
      const pageId = randomUUID();
      runtime.browser.pendingHandoff = (owner, confirm) => {
        assert.equal(owner.runId, runId);
        if (confirm) confirmed = true;
        return {
          pageId,
          confirmed,
          progress: { repeat: { count: 5, completed: 2 } },
          instruction: "Check the same page.",
          verify: "Keep completed actions.",
        };
      };
      runtime.browser.call = async () => {
        throw new BrowserTaskError("user_operating", "testing", {
          pageId,
          waitingForUser: true,
        });
      };
      invoke("takeover", "selfme_browser", { operation: "click", pageId });
      await until(() => current().status === "pausing");
      assert.equal(confirmed, false);
      assert.doesNotMatch(current().activity.label, /重试/);
      client.finish(threadId!);
      await until(() => current().status === "paused");
      assert.match(current().computerPause!, /网页操作已暂停/);
      assert.equal(current().prompts.length, 0);
      await runtime.command({
        type: "run.resume",
        runId: runId!,
        commandId: randomUUID(),
      });
      await until(
        () => current().status === "running" && current().turnId !== turnId,
      );
      assert.equal(confirmed, true);
      assert.match(client.lastInput, new RegExp(pageId));
      assert.match(client.lastInput, /Keep completed actions/);
      assert.equal(current().inputs.length, 1);
      assert.equal(current().computerPause, undefined);
      runtime.browser.pendingHandoff = () => undefined;
      client.finish(threadId!, "completed");
      await until(() => current().status !== "running");
      assert.notEqual(current().status, "paused");
    },
  );
}
for (const { tool, reason } of computerStops) {
  test(`${tool}: ${reason} drains computer input, explicit resume rebinds, and final results need evidence`, async () => {
    const root = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-computer-lifecycle-")),
    );
    const client = new ApprovalFixture(tool);
    const window = {
      id: "owned-window",
      pid: 42,
      instance: "owned-process-start",
      application: "Fixture",
      title: "Fixture window",
      bounds: { x: 50, y: 50, width: 500, height: 300 },
    };
    let releaseAction: (() => void) | undefined;
    let failAction = false;
    let actions = 0;
    const driver: ComputerDriver = {
      platform: "darwin",
      async call<T>(request: NativeComputerRequest): Promise<T> {
        switch (request.operation) {
          case "permissions":
            return { screen: true, input: true } as T;
          case "list":
            return [window] as T;
          case "observe":
            return {
              window,
              elements: [
                {
                  path: [0],
                  name: "Run",
                  role: "AXButton",
                  press: true,
                  editable: false,
                  bounds: { x: 135, y: 155, width: 64, height: 24 },
                },
              ],
            } as T;
          case "act":
            actions++;
            if (failAction)
              throw new ComputerDriverError(
                "input_focus",
                "尚未确认目标窗口的键盘输入位置。请重新观察。",
              );
            await new Promise<void>((resolve) => {
              releaseAction = resolve;
            });
            return {} as T;
          default:
            assert.fail("Unexpected operation: " + request.operation);
        }
      },
      close() {},
    };
    const configured =
      tool === "codex"
        ? { client, toolInfo: { path: process.execPath, version: "fixture" } }
        : {
            [tool + "Client"]: client,
            [tool + "ToolInfo"]: { path: process.execPath, version: "fixture" },
          };
    const runtime = new Runtime(new Store(":memory:"), {
      ...configured,
      computer: driver,
    });
    try {
      const project = await runtime.command({
        type: "project.add",
        path: root,
      });
      const started = await runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId: project.projectId,
        text: "Verify the owned desktop fixture.",
        commandId: randomUUID(),
      });
      const runId = started.runId!;
      const current = () =>
        runtime.snapshot().runs.find((value) => value.id === runId)!;
      const session = () => runtime.computerUse?.view().session;
      await until(() => !!current()?.turnId);
      const threadId = current().threadId!;
      const firstTurn = current().turnId!;
      function call(
        id: string,
        operation: string,
        args: Record<string, unknown> = {},
      ) {
        client.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId,
            turnId: current().turnId,
            tool: "selfme_computer",
            itemId: id,
            arguments: { operation, ...args },
          },
        });
      }
      const result = async (id: string) => {
        await until(() => client.responses.has(id));
        return client.responses.get(id);
      };
      const payload = async (id: string) =>
        JSON.parse((await result(id)).contentItems[0].text);
      const open = { application: "Fixture", access: "control" };
      call("open", "open", open);
      await until(() => session()?.state === "confirm");
      const control = async (action: "allow" | "pause" | "end") => {
        const view = session()!;
        await runtime.command({
          type: "computer.session.control",
          runId,
          action,
          sessionId: view.id,
          revision: view.revision,
          windowId: window.id,
        });
      };
      await control("allow");
      const original = (await payload("open")).sessionId;
      client.emit("request", {
        id: "overlapping-cua",
        method: "mcpServer/elicitation/request",
        params: {
          threadId,
          turnId: firstTurn,
          serverName: "cua_repl",
          mode: "form",
          message: "Allow desktop access?",
          requestedSchema: { type: "object", properties: {} },
        },
      });
      assert.deepEqual(await result("overlapping-cua"), {
        action: "decline",
        content: null,
      });
      assert.equal(current().prompts.length, 0);
      assert.equal(session()?.id, original);
      if (tool === "dsh") {
        client.emit("request", {
          id: "overlapping-dsh",
          method: "mcpServer/elicitation/request",
          params: {
            threadId,
            turnId: firstTurn,
            serverName: "DeepSeek Harness",
            selfmeAgentSource: "dsh",
            computerConsent: {
              field: "cua-app-access",
              target: "Fixture",
              choices: [{ value: "yes", label: "Allow once", allows: true }],
            },
          },
        });
        assert.deepEqual(await result("overlapping-dsh"), {
          action: "decline",
          content: null,
        });
        assert.equal(session()?.id, original);
      }
      call("look", "observe", { sessionId: original, screenshot: false });
      const first = await payload("look");
      const writable = runtime.store.run(runId);
      runtime.store.putRun({
        ...writable,
        permissionSnapshot: {
          selection: "plan",
          policy: { ...writable.permissionSnapshot!.policy, readOnly: true },
        },
      });
      call("restricted-control", "closeWindow", {
        sessionId: original,
        observationId: first.observationId,
      });
      const denied = await result("restricted-control");
      assert.equal(denied.success, false);
      assert.match(denied.contentItems[0].text, /只允许观察/);
      assert.equal(actions, 0);
      runtime.store.putRun(writable);
      call("first-input", "repeat", {
        sessionId: original,
        observationId: first.observationId,
        repeat: { refs: ["control-1"], count: 3, intervalMs: 250 },
      });
      await until(() => !!releaseAction);
      client.ask(threadId, "shell-fallback");
      await until(() => current().prompts.length === 1);
      const screenLock = reason === "screen lock";
      if (screenLock) await runtime.computerUse!.setScreenLocked(true);
      else await control("pause");
      client.finish(threadId);
      assert.equal(
        current().status,
        "pausing",
        "The native input is still draining",
      );
      assert.equal((await result("shell-fallback")).decision, "cancel");
      call("late-input", "act", {
        sessionId: original,
        observationId: first.observationId,
        action: { kind: "key", key: "b" },
      });
      assert.ok((await result("late-input")).error);
      releaseAction!();
      await until(() => current().status === "paused");
      const stopped = await payload("first-input");
      assert.equal(stopped.code, "work_stopped");
      assert.equal(stopped.repeat.completed, 1);
      assert.equal(stopped.repeat.count, 3);
      assert.equal(actions, 1);
      assert.equal(runtime.computerUse?.view().pointer, null);
      if (screenLock) {
        assert.equal(current().computerPause, COMPUTER_PAUSED_BY_LOCK);
        assert.equal(runtime.snapshot().computerUse?.screenLocked, true);
        await assert.rejects(
          runtime.command({
            type: "run.resume",
            runId,
            commandId: randomUUID(),
          }),
          { message: COMPUTER_REQUIRES_UNLOCK },
        );
        await runtime.computerUse!.setScreenLocked(false);
        assert.equal(current().status, "paused");
        assert.equal(actions, 1);
      }
      await runtime.command({
        type: "run.resume",
        runId,
        commandId: randomUUID(),
      });
      await until(
        () => current().status === "running" && current().turnId !== firstTurn,
      );
      assert.notEqual(current().summary, COMPUTER_PAUSED_BY_LOCK);
      if (screenLock) {
        call("old-session-act", "act", {
          sessionId: original,
          observationId: first.observationId,
          action: { kind: "key", key: "b" },
        });
        const ignored = await payload("old-session-act");
        assert.equal(ignored.performed, false);
        assert.equal(ignored.observeAgain, true);
        assert.equal(actions, 1);
        call("rebind", "observe", { sessionId: original, screenshot: false });
      } else call("rebind", "open", open);
      const reboundResult = await payload("rebind");
      const rebound = reboundResult.sessionId;
      if (screenLock) {
        assert.equal(reboundResult.resumed, true);
        assert.notEqual(reboundResult.observationId, first.observationId);
      }
      assert.notEqual(rebound, original);
      call("stale", "act", {
        sessionId: rebound,
        observationId: first.observationId,
        action: { kind: "key", key: "b" },
      });
      assert.equal((await payload("stale")).code, "stale_observation");
      assert.equal(actions, 1);
      call("look-again", "observe", { sessionId: rebound, screenshot: false });
      failAction = true;
      call("input-without-focus", "act", {
        sessionId: rebound,
        observationId: (await payload("look-again")).observationId,
        action: { kind: "key", key: "b" },
      });
      assert.equal((await payload("input-without-focus")).code, "input_focus");
      assert.equal(
        session()?.state,
        "active",
        "Missing input focus is not protected input",
      );
      const update = (method: string, item: Record<string, unknown>) =>
        client.emit("notification", {
          method,
          params: { threadId, turnId: current().turnId, item },
        });
      const note = {
        type: "agentMessage",
        id: "unverified-native-reply",
        text: "The input has not reached a verified destination.",
      };
      update("item/started", { ...note, text: "" });
      update("item/completed", note);
      client.finish(threadId, "completed");
      await until(() => current().status === "paused");
      assert.equal(current().summary, "电脑操作的结果还未核对。");
      const stored = current().items.find((item) => item.id === note.id)!;
      assert.equal(stored.text, note.text);
      assert.equal(JSON.parse(stored.details).computerNote, true);

      const failedTurn = current().turnId;
      await runtime.command({
        type: "run.resume",
        runId,
        commandId: randomUUID(),
      });
      await until(
        () =>
          current().status === "running" &&
          !!current().turnId &&
          current().turnId !== failedTurn,
      );
      update("item/completed", {
        type: "agentMessage",
        id: "ordinary-reply",
        text: "Here is the English answer you asked for.",
      });
      client.finish(threadId, "completed");
      await until(() => current().status === "completed");
      assert.equal(
        current().summary,
        "Here is the English answer you asked for.",
      );
    } finally {
      releaseAction?.();
      await runtime.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}

for (const tool of AGENT_TOOL_IDS)
  test(
    tool +
      ": a protected SelfMe target interrupts this turn before permission or redirection",
    async (t) => {
      const root = await realpath(
        await mkdtemp(path.join(os.tmpdir(), "selfme-protected-window-")),
      );
      const client = new ApprovalFixture(tool);
      let nativeCalls = 0;
      const options: RuntimeOptions = {
        workspaceRoot: path.join(root, "workspaces"),
        computer: {
          platform: "darwin",
          async call<T>(): Promise<T> {
            nativeCalls++;
            throw Error("No permission checks or captures expected");
          },
          close() {},
        },
        [tool === "codex" ? "client" : tool + "Client"]: client,
        [tool === "codex" ? "toolInfo" : tool + "ToolInfo"]: {
          path: process.execPath,
          version: "fixture",
        },
      };
      const runtime = new Runtime(new Store(":memory:"), options);
      t.after(async () => {
        await runtime.close();
        await rm(root, { recursive: true, force: true });
      });
      const { projectId } = await runtime.command({
        type: "project.add",
        path: root,
      });
      const { runId } = await runtime.command({
        type: "conversation.start",
        projectId,
        toolId: tool,
        text: "Use the desktop fixture.",
        commandId: randomUUID(),
      });
      const current = () =>
        runtime.snapshot().runs.find((r) => r.id === runId)!;
      await until(() => current()?.status === "running" && !!current().turnId);
      const threadId = current().threadId!;
      const turnId = current().turnId!;
      const send = (id: string, application: string) =>
        client.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId,
            turnId,
            tool: "selfme_computer",
            itemId: id,
            arguments: { operation: "open", application, access: "control" },
          },
        });
      if (tool === "dsh") {
        client.emit("request", {
          id: "blocked",
          method: "mcpServer/elicitation/request",
          params: {
            threadId,
            turnId,
            serverName: "DeepSeek Harness",
            selfmeAgentSource: "dsh",
            computerConsent: {
              field: "cua-app-access",
              target: "SelfMe",
              choices: [{ label: "不允许", value: "Deny", allows: false }],
            },
          },
        });
      } else send("blocked", "ai.selfme.desktop");
      await until(() => client.responses.has("blocked"));
      if (tool === "dsh")
        assert.equal(client.responses.get("blocked").action, "decline");
      else
        assert.equal(
          JSON.parse(client.responses.get("blocked").contentItems[0].text).code,
          "protected_target",
        );
      assert.equal(current().status, "pausing");
      send("redirect", "Ghostty");
      await until(() => client.responses.has("redirect"));
      assert.ok(client.responses.get("redirect").error);
      client.finish(threadId);
      await until(() => current().status === "paused");
      assert.match(current().computerPause ?? "", /无法操作自己的窗口/);
      assert.equal(current().prompts.length, 0);
      assert.equal(nativeCalls, 0);
    },
  );

test("DSH: an accepted form containing Deny stops this turn before another desktop operation", async (t) => {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-deny-input-")),
  );
  const client = new ApprovalFixture("dsh");
  const runtime = new Runtime(new Store(":memory:"), {
    workspaceRoot: path.join(root, "workspaces"),
    dshClient: client,
    dshToolInfo: { path: process.execPath, version: "fixture" },
  });
  t.after(async () => {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  });
  const { projectId } = await runtime.command({
    type: "project.add",
    path: root,
  });
  const started = await runtime.command({
    type: "conversation.start",
    projectId,
    toolId: "dsh",
    text: "Use the desktop fixture.",
    commandId: randomUUID(),
  });
  const current = () =>
    runtime.snapshot().runs.find((r) => r.id === started.runId)!;
  await until(() => current()?.status === "running" && !!current().turnId);
  const threadId = current().threadId!;
  const turnId = current().turnId!;
  const field = "cua-system-input";
  const choices = [
    { label: "仅本次", value: "Allow once", allows: true },
    { label: "不允许", value: "Deny", allows: false },
  ];
  client.emit("request", {
    id: "native-input",
    method: "mcpServer/elicitation/request",
    params: {
      threadId,
      turnId,
      serverName: "DeepSeek Harness",
      selfmeAgentSource: "dsh",
      mode: "form",
      message: "Use the system mouse and keyboard?",
      computerConsent: { field, target: "", choices },
      requestedSchema: {
        type: "object",
        properties: {
          [field]: {
            type: "string",
            title: "Use system input?",
            oneOf: choices.map((c) => ({ title: c.value, const: c.value })),
          },
        },
        required: [field],
      },
    },
  });
  await until(
    () => !!current().prompts.length || client.responses.has("native-input"),
  );
  const prompt = current().prompts[0];
  assert.equal(prompt?.title, "允许使用系统鼠标和键盘？");
  await runtime.command({
    type: "prompt.answer",
    runId: started.runId!,
    promptId: prompt.id,
    decision: "accept",
    content: { [field]: "Deny" },
    commandId: randomUUID(),
  });
  assert.deepEqual(client.responses.get("native-input"), {
    action: "accept",
    content: { [field]: "Deny" },
  });
  assert.equal(current().status, "pausing");
  client.finish(threadId);
  await until(() => current().status === "paused");
  assert.match(current().computerPause ?? "", /已拒绝/);
});

test("a first desktop request while locked pauses only its own conversation", async () => {
  const directory = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-computer-locked-")),
  );
  const first = await mkdtemp(path.join(directory, "first-"));
  const second = await mkdtemp(path.join(directory, "second-"));
  const client = new ApprovalFixture("codex");
  const nativeCalls: NativeComputerRequest[] = [];
  const driver: ComputerDriver = {
    platform: "darwin",
    async call<T>(request: NativeComputerRequest): Promise<T> {
      nativeCalls.push(request);
      assert.equal(request.operation, "permissions");
      return { screen: true, input: true } as T;
    },
    close() {},
  };
  const runtime = new Runtime(new Store(":memory:"), {
    client,
    toolInfo: { path: process.execPath, version: "fixture" },
    computer: driver,
  });
  try {
    const start = async (cwd: string) => {
      const { projectId } = await runtime.command({
        type: "project.add",
        path: cwd,
      });
      const { runId } = await runtime.command({
        type: "conversation.start",
        projectId,
        text: "Run the fixture.",
        commandId: randomUUID(),
      });
      const current = () =>
        runtime.snapshot().runs.find((value) => value.id === runId)!;
      await until(() => current()?.status === "running" && !!current().turnId);
      return current;
    };
    const desktop = await start(first);
    const ordinary = await start(second);
    await runtime.computerUse!.setScreenLocked(true);
    client.emit("request", {
      id: "open-while-locked",
      method: "item/tool/call",
      params: {
        threadId: desktop().threadId,
        turnId: desktop().turnId,
        tool: "selfme_computer",
        itemId: "open-while-locked",
        arguments: {
          operation: "open",
          application: "Fixture",
          access: "control",
          launch: true,
        },
      },
    });
    await until(() => client.responses.has("open-while-locked"));
    assert.equal(
      JSON.parse(client.responses.get("open-while-locked").contentItems[0].text)
        .code,
      "screen_locked",
    );
    assert.equal(runtime.computerUse?.view().session, null);
    assert.deepEqual(nativeCalls, []);
    client.finish(desktop().threadId!);
    await until(() => desktop().status === "paused");
    assert.equal(desktop().computerPause, COMPUTER_PAUSED_BY_LOCK);
    assert.equal(ordinary().status, "running");
    client.finish(
      ordinary().threadId!,
      "completed",
      "Background work finished.",
    );
    await until(() => ordinary().status === "completed");
    assert.equal(runtime.computerUse?.screenLocked, true);
    await runtime.computerUse!.setScreenLocked(false);
    assert.equal(desktop().status, "paused");
  } finally {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
});

for (const tool of AGENT_TOOL_IDS) {
  test(`${tool}: the lock preference pauses ordinary tasks and requires explicit resumption`, async () => {
    const root = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-locked-work-")),
    );
    const client = new ApprovalFixture(tool);
    const toolInfo = { path: process.execPath, version: "fixture" };
    const options =
      tool === "codex"
        ? { client, toolInfo }
        : { [tool + "Client"]: client, [tool + "ToolInfo"]: toolInfo };
    const runtime = new Runtime(new Store(":memory:"), options);
    try {
      const { projectId } = await runtime.command({
        type: "project.add",
        path: root,
      });
      const { runId, conversationId } = await runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId,
        text: "Continue the ordinary fixture task.",
        commandId: randomUUID(),
      });
      const current = () =>
        runtime.snapshot().runs.find((value) => value.id === runId)!;
      await until(() => current()?.status === "running" && !!current().turnId);
      const firstTurn = current().turnId;
      const originalThread = current().threadId!;
      const nextText = "Do the next queued task.";
      await runtime.command({
        type: "conversation.message.queue",
        conversationId,
        afterRunId: runId,
        text: nextText,
        draft: { text: nextText },
        commandId: randomUUID(),
      });

      await runtime.setScreenWorkState({ locked: true, pauseTasks: false });
      assert.equal(current().status, "running");
      await runtime.setScreenWorkState({ locked: true, pauseTasks: true });
      assert.equal(current().status, "pausing");
      assert.equal(runtime.snapshot().tasksSuspendedByLock, true);
      client.finish(originalThread);
      await until(() => current().status === "paused");
      assert.equal(current().pausedForScreenLock, true);
      assert.equal(current().computerPause, undefined);
      const resume = { type: "run.resume", runId, commandId: randomUUID() };
      await assert.rejects(runtime.command(resume), {
        message: TASK_REQUIRES_UNLOCK,
      });
      await assert.rejects(
        runtime.command({
          type: "conversation.start",
          toolId: tool,
          projectId,
          text: "Don't start yet.",
          commandId: randomUUID(),
        }),
        { message: TASK_REQUIRES_UNLOCK },
      );

      await runtime.setScreenWorkState({ locked: false, pauseTasks: false });
      assert.equal(current().status, "paused");
      assert.equal(runtime.snapshot().runs.length, 1);
      await runtime.command(resume);
      await until(
        () =>
          current().status === "running" &&
          !!current().turnId &&
          current().turnId !== firstTurn,
      );
      assert.equal(current().pausedForScreenLock, undefined);
      client.finish(current().threadId!, "completed", "Resumed task finished.");
      await until(() => current().status === "completed");
      await until(() =>
        runtime
          .snapshot()
          .runs.some(
            (value) => value.goal === nextText && value.status === "running",
          ),
      );
    } finally {
      await runtime.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}

for (const outcome of ["completion", "interrupt", "disconnect"] as const)
  test(`native desktop permissions reserve shared input until ${outcome}`, async (t) => {
    const root = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-native-reservation-")),
    );
    const tool = outcome === "disconnect" ? "codex" : "dsh";
    const client = new ApprovalFixture(tool, true);
    const toolInfo = { path: process.execPath, version: "fixture" };
    const runtime = new Runtime(new Store(":memory:"), {
      workspaceRoot: path.join(root, "workspaces"),
      ...(tool === "codex"
        ? { client, toolInfo }
        : { dshClient: client, dshToolInfo: toolInfo }),
      browser: { openExternal: async () => {} },
      computer: {
        platform: "darwin",
        close() {},
        async call<T>(request: NativeComputerRequest) {
          assert.equal(request.operation, "permissions");
          return { screen: true, input: true } as T;
        },
      },
    });
    t.after(async () => {
      await runtime.close();
      await rm(root, { recursive: true, force: true });
    });
    const start = async () => {
      const { projectId } = await runtime.command({
        type: "project.add",
        path: await mkdtemp(path.join(root, "project-")),
      });
      const { runId } = await runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId,
        text: "Inspect the fixture.",
        commandId: randomUUID(),
      });
      const current = () =>
        runtime.snapshot().runs.find((run) => run.id === runId)!;
      await until(() => current()?.status === "running" && !!current().turnId);
      const { threadId, turnId } = current();
      return {
        current,
        request: (
          id: string,
          field = "cua-app-access",
          serverName = "cua_repl",
        ) => {
          client.emit("request", {
            id,
            method: "mcpServer/elicitation/request",
            params: {
              threadId,
              turnId,
              mode: "form",
              message: "Allow desktop access?",
              requestedSchema: {
                type: "object",
                required: [field],
                properties: {
                  [field]: {
                    type: "string",
                    oneOf: [{ title: "OK", const: "OK" }],
                  },
                },
              },
              ...(tool === "codex"
                ? { serverName }
                : {
                    serverName: "DeepSeek Harness",
                    selfmeAgentSource: "dsh",
                    computerConsent: {
                      field,
                      target: "Fixture",
                      choices: [
                        {
                          label: "OK",
                          value: "OK",
                          allows: field !== "cua-first-use",
                        },
                      ],
                    },
                  }),
            },
          });
        },
        accept: (field = "cua-app-access") =>
          runtime.command({
            type: "prompt.answer",
            runId,
            promptId: current().prompts[0].id,
            decision: "accept",
            content: { [field]: "OK" },
            commandId: randomUUID(),
          }),
      };
    };
    const first = await start(),
      second = await start();
    const desktop = runtime.computerUse!;
    if (tool === "dsh") {
      first.request("intro", "cua-first-use");
      await until(() => first.current().prompts.length === 1);
      await first.accept("cua-first-use");
    }
    first.request("controller");
    await until(() => first.current().prompts.length === 1);
    assert.equal(desktop.reserveDisplay("fixture").ok, true);
    await assert.rejects(first.accept(), /桌面正在使用/);
    assert.equal(client.responses.has("controller"), false);
    desktop.releaseDisplay("fixture");
    await first.accept();
    assert.equal(client.responses.get("controller").action, "accept");
    assert.equal(desktop.reserveDisplay("fixture").ok, false);
    first.request("another", "cua-system-input");
    await until(() => first.current().prompts.length === 1);
    await first.accept("cua-system-input");
    second.request("conflicting", "cua-app-access", "computer_use");
    await until(() => client.responses.has("conflicting"));
    assert.deepEqual(client.responses.get("conflicting"), {
      action: "decline",
      content: null,
    });
    assert.equal(second.current().prompts.length, 0);
    const browserScope = {
      runId: second.current().id,
      conversationId: second.current().id,
      executionEpoch: 0,
      active: () => true,
    };
    const open = {
      operation: "open_external",
      url: "https://example.invalid/fixture",
    };
    await assert.rejects(runtime.browser.call(browserScope, "blocked", open), {
      code: "display_busy",
    });
    assert.deepEqual(
      (
        await runtime.browser.call(browserScope, "pages", {
          operation: "pages",
        })
      ).value.pages,
      [],
    );
    if (outcome === "disconnect") {
      client.emit("disconnected", Error("fixture disconnected"));
      await until(() => first.current().status === "recoverable");
    } else {
      if (outcome === "interrupt") {
        await runtime.command({
          type: "run.pause",
          runId: first.current().id,
          commandId: randomUUID(),
        });
        assert.equal(first.current().status, "pausing");
        assert.equal(desktop.reserveDisplay("fixture").ok, false);
      }
      client.finish(
        first.current().threadId!,
        outcome === "interrupt" ? "interrupted" : "completed",
        outcome === "completion" ? "Released the desktop." : undefined,
      );
      await until(
        () =>
          first.current().status ===
          (outcome === "interrupt" ? "paused" : "completed"),
      );
    }
    assert.equal(desktop.reserveDisplay("fixture").ok, true);
    desktop.releaseDisplay("fixture");
  });

test("a pause waits for an external browser request and the native call identity cannot be replayed", async (t) => {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-external-browser-")),
  );
  const client = new ApprovalFixture("codex", true);
  const requested: string[] = [];
  const dispatched = Promise.withResolvers<void>();
  const runtime = new Runtime(new Store(":memory:"), {
    client,
    toolInfo: { path: process.execPath, version: "fixture" },
    workspaceRoot: path.join(root, "workspaces"),
    browser: {
      openExternal: async (url) => {
        requested.push(url);
        await dispatched.promise;
      },
    },
  });
  t.after(async () => {
    dispatched.resolve();
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  });
  const { projectId } = await runtime.command({
    type: "project.add",
    path: root,
  });
  const { runId } = await runtime.command({
    type: "conversation.start",
    projectId,
    text: "Open the fixture link.",
    commandId: randomUUID(),
  });
  const current = () =>
    runtime.snapshot().runs.find((run) => run.id === runId)!;
  await until(() => current()?.status === "running" && !!current().turnId);
  const { threadId, turnId } = current();
  const url = "https://example.invalid/fixture";
  const request = (id: string) =>
    client.emit("request", {
      id,
      method: "item/tool/call",
      params: {
        threadId,
        turnId,
        itemId: "one-action",
        tool: "selfme_browser",
        arguments: { operation: "open_external", url },
      },
    });
  request("first");
  await until(() => requested.length === 1);
  request("duplicate");
  await until(() => client.responses.has("duplicate"));
  assert.equal(client.responses.get("duplicate").success, false);
  await runtime.command({ type: "run.pause", runId, commandId: randomUUID() });
  client.finish(threadId!);
  assert.equal(current().status, "pausing");
  request("late");
  await until(() => client.responses.has("late"));
  assert.ok(client.responses.get("late").error);
  assert.equal(current().status, "pausing");
  dispatched.resolve();
  await until(
    () => current().status === "paused" && client.responses.has("first"),
  );
  assert.deepEqual(requested, [url]);
});
