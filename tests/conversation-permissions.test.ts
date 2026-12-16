import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import type {
  Conversation,
  NativePermissionPolicy,
  PermissionMode,
} from "../packages/contracts/src/contracts.ts";

interface Turn {
  id: string;
  status: string;
  items: Array<{ id: string; type: string; text: string }>;
}
class PermissionsCodex extends CodexRPC {
  config: Record<string, unknown> = {
    sandbox_mode: "workspace-write",
    approval_policy: "on-request",
    approvals_reviewer: "user",
    sandbox_workspace_write: { network_access: false },
  };
  requirements: unknown = null;
  failCandidate: PermissionMode | null = null;
  offline = false;
  broaderResumeReceipt = false;
  calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  threads = new Map<
    string,
    {
      cwd: string;
      policy: NativePermissionPolicy;
      turns: Turn[];
      ephemeral: boolean;
    }
  >();
  turns: Array<{
    threadId: string;
    turn: Turn;
    params: Record<string, unknown>;
  }> = [];
  constructor() {
    super(process.execPath, []);
  }
  override async connect() {}
  override async close() {}
  override async request<T = unknown>(
    method: string,
    raw: unknown,
  ): Promise<T> {
    const params = raw as Record<string, unknown>;
    this.calls.push({ method, params: structuredClone(params) });
    if (this.offline) throw Error("Fixture CLI unavailable");
    let result: unknown;
    if (method === "account/read")
      result = { account: { type: "apiKey" }, requiresOpenaiAuth: false };
    else if (method === "config/read")
      result = { config: structuredClone(this.config) };
    else if (method === "configRequirements/read")
      result = { requirements: structuredClone(this.requirements) };
    else if (method === "thread/unsubscribe") {
      this.threads.delete(String(params.threadId));
      result = { status: "unsubscribed" };
    } else if (method === "thread/start" || method === "thread/resume") {
      if (
        params.ephemeral &&
        ((this.failCandidate === "full-access" &&
          params.sandbox === "danger-full-access") ||
          (this.failCandidate === "on-request" &&
            params.sandbox === "workspace-write"))
      )
        throw new Error("native policy rejected candidate");
      const id =
          method === "thread/start" ? randomUUID() : String(params.threadId),
        prior = this.threads.get(id);
      if (method === "thread/resume") assert.ok(prior);
      const chosen = String(
        params.sandbox ??
          (prior
            ? prior.policy.sandbox.type === "dangerFullAccess"
              ? "danger-full-access"
              : prior.policy.sandbox.type === "readOnly"
                ? "read-only"
                : "workspace-write"
            : this.config.sandbox_mode),
      );
      const config = params.config as Record<string, unknown> | undefined,
        base = this.config.sandbox_workspace_write as {
          network_access?: boolean;
        };
      const policy: NativePermissionPolicy = {
        sandbox:
          chosen === "danger-full-access"
            ? { type: "dangerFullAccess" }
            : chosen === "read-only"
              ? { type: "readOnly", networkAccess: false }
              : {
                  type: "workspaceWrite",
                  networkAccess:
                    config?.["sandbox_workspace_write.network_access"] ??
                    prior?.policy.sandbox.networkAccess ??
                    base.network_access ??
                    false,
                  writableRoots:
                    config?.["sandbox_workspace_write.writable_roots"] ??
                    prior?.policy.sandbox.writableRoots ??
                    [],
                  excludeSlashTmp: false,
                  excludeTmpdirEnvVar: false,
                },
        approvalPolicy:
          params.approvalPolicy ??
          prior?.policy.approvalPolicy ??
          this.config.approval_policy,
        approvalsReviewer: String(
          params.approvalsReviewer ??
            prior?.policy.approvalsReviewer ??
            this.config.approvals_reviewer,
        ),
      };
      const record = {
        cwd: String(params.cwd ?? prior?.cwd),
        policy,
        turns: prior?.turns ?? [],
        ephemeral: params.ephemeral === true,
      };
      this.threads.set(id, record);
      result = {
        thread: { id, turns: structuredClone(record.turns) },
        cwd: record.cwd,
        sandbox:
          this.broaderResumeReceipt && method === "thread/resume"
            ? { type: "dangerFullAccess" }
            : structuredClone(policy.sandbox),
        approvalPolicy: structuredClone(policy.approvalPolicy),
        approvalsReviewer: policy.approvalsReviewer,
      };
    } else if (method === "turn/start") {
      const threadId = String(params.threadId),
        thread = this.threads.get(threadId);
      assert.ok(thread);
      if (params.sandboxPolicy)
        thread.policy.sandbox = structuredClone(
          params.sandboxPolicy as Record<string, unknown>,
        );
      if (params.approvalPolicy)
        thread.policy.approvalPolicy = structuredClone(params.approvalPolicy);
      if (params.approvalsReviewer)
        thread.policy.approvalsReviewer = String(params.approvalsReviewer);
      const turn: Turn = { id: randomUUID(), status: "inProgress", items: [] };
      thread.turns.push(turn);
      this.turns.push({ threadId, turn, params: structuredClone(params) });
      this.emit("notification", {
        method: "turn/started",
        params: { threadId, turn: structuredClone(turn) },
      });
      result = { turn: structuredClone(turn) };
    } else if (method === "turn/interrupt") {
      const turn = this.turns.find(
        (value) =>
          value.threadId === params.threadId && value.turn.id === params.turnId,
      );
      if (turn && turn.turn.status === "inProgress")
        this.finish(turn, "interrupted");
      result = {};
    } else if (method === "turn/steer") result = {};
    else throw new Error("Unexpected fixture RPC: " + method);
    return result as T;
  }
  finish(value: (typeof this.turns)[number], status = "completed") {
    value.turn.status = status;
    value.turn.items.push({
      id: randomUUID(),
      type: "agentMessage",
      text: "本轮已结束。",
    });
    this.emit("notification", {
      method: "turn/completed",
      params: { threadId: value.threadId, turn: structuredClone(value.turn) },
    });
  }
}
async function setup() {
  const directory = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-permission-runtime-")),
    ),
    rpc = new PermissionsCodex(),
    store = new Store(":memory:");
  const runtime = new Runtime(store, {
    client: rpc,
    toolInfo: { path: process.execPath, version: "permissions-fixture" },
    workspaceRoot: directory,
  });
  await runtime.connect();
  const project = await runtime.command({
    type: "project.add",
    path: directory,
  });
  const projectId = project.projectId!;
  const createConversation = () => {
    const now = new Date().toISOString();
    const c: Conversation = {
      id: randomUUID(),
      projectId,
      scopeId: projectId,
      cwd: directory,
      executionEpoch: 0,
      title: "Permission fixture",
      threadId: null,
      createdAt: now,
      updatedAt: now,
    };
    store.putConversation(c);
    return c;
  };
  const read = (conversationId?: string) =>
    runtime.command({
      type: "permissions.read",
      ...(conversationId ? { conversationId } : { projectId }),
    });
  const select = (
    mode: PermissionMode,
    conversationId?: string,
    confirmed = false,
    expectedEpoch = 0,
  ) =>
    runtime.command({
      type: "permissions.select",
      ...(conversationId ? { conversationId } : { projectId }),
      mode,
      confirmed,
      expectedEpoch,
      commandId: randomUUID(),
    });
  return {
    directory,
    rpc,
    store,
    runtime,
    projectId,
    createConversation,
    read,
    select,
    async close() {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
async function until<T>(read: () => T | null | undefined | false): Promise<T> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("Fixture state did not settle.");
}
test("草稿权限真实预检不创建空对话或执行，完全访问先确认", async () => {
  const h = await setup();
  try {
    const before = structuredClone(h.rpc.config);
    assert.equal((await h.read()).permissions?.selection, "inherited");
    assert.equal(
      (await h.select("on-request")).permissions?.active.id,
      "on-request",
    );
    await assert.rejects(() => h.select("full-access"), /确认/);
    assert.equal(
      (await h.select("full-access", undefined, true)).permissions?.active.id,
      "full-access",
    );
    assert.equal(h.runtime.snapshot().conversations.length, 0);
    assert.equal(h.runtime.snapshot().runs.length, 0);
    assert.equal(h.rpc.turns.length, 0);
    assert.deepEqual(h.rpc.config, before);
    assert.ok(
      h.rpc.calls.every((call) => !call.method.includes("config/write")),
    );
    assert.ok(
      h.rpc.calls
        .filter((call) => call.method === "thread/start")
        .every((call) => call.params.ephemeral === true),
    );
  } finally {
    await h.close();
  }
});
test("未知自动审核资格与组织限制不能由界面选择绕过", async () => {
  const h = await setup();
  try {
    const view = (await h.read()).permissions!;
    assert.equal(
      view.options.find((option) => option.id === "auto-review")?.available,
      false,
    );
    await assert.rejects(() => h.select("auto-review"), /未能确认/);
    h.rpc.requirements = { allowedSandboxModes: ["read-only"] };
    await assert.rejects(
      () => h.select("full-access", undefined, true),
      /组织策略/,
    );
    assert.equal(h.runtime.snapshot().conversations.length, 0);
    assert.equal(h.rpc.turns.length, 0);
  } finally {
    await h.close();
  }
});
test("两个对话各自保存模式，原生预检失败保留原状态并允许重试", async () => {
  const h = await setup();
  try {
    const a = h.createConversation(),
      b = h.createConversation();
    await h.select("on-request", a.id);
    await h.select("full-access", b.id, true);
    h.rpc.failCandidate = "full-access";
    const failed = await h.select("full-access", a.id, true);
    assert.equal(failed.permissions?.selection, "on-request");
    assert.equal(failed.permissions?.active.id, "on-request");
    assert.match(failed.permissions!.error, /失败/);
    assert.equal((await h.read(b.id)).permissions?.selection, "full-access");
    h.rpc.failCandidate = null;
    const retried = await h.select("full-access", a.id, true);
    assert.equal(retried.permissions?.selection, "full-access");
    assert.equal(retried.permissions?.error, "");
    assert.equal(
      (await h.select("full-access", a.id)).permissions?.selection,
      "full-access",
      "A current confirmed mode does not need the same confirmation again.",
    );
  } finally {
    await h.close();
  }
});
test("过期epoch和归档阻止修改，不覆盖原权限", async () => {
  const h = await setup();
  try {
    const c = h.createConversation();
    await h.select("on-request", c.id);
    const before = h.store.conversation(c.id);
    await assert.rejects(
      () => h.select("full-access", c.id, true, 1),
      /执行位置已经变化/,
    );
    assert.deepEqual(h.store.conversation(c.id), before);
    h.store.putConversation({
      ...before,
      archivedAt: new Date().toISOString(),
    });
    assert.equal((await h.read(c.id)).permissions?.editable, false);
    await assert.rejects(() => h.select("full-access", c.id, true), /归档/);
    assert.equal(
      h.store.conversation(c.id).permissions?.selection,
      "on-request",
    );
  } finally {
    await h.close();
  }
});
test("运行中权限先排队，旧Run不变，下一条用户工作才采用新快照", async () => {
  const h = await setup();
  try {
    const started = await h.runtime.command({
      type: "run.start",
      projectId: h.projectId,
      text: "先讨论这个想法。",
      commandId: randomUUID(),
    });
    const initial = await until(() => {
      const value = h.runtime
        .snapshot()
        .runs.find((run) => run.id === started.runId);
      return value?.status === "running" && h.rpc.turns[0] ? value : false;
    });
    const saved = structuredClone(initial.permissionSnapshot);
    assert.equal(saved?.selection, "inherited");
    const selected = await h.select(
      "full-access",
      initial.conversationId!,
      true,
    );
    assert.equal(selected.permissions?.pendingSelection, "full-access");
    assert.equal(selected.permissions?.selection, "inherited");
    assert.deepEqual(
      h.runtime.snapshot().runs.find((run) => run.id === initial.id)!
        .permissionSnapshot,
      saved,
    );
    assert.equal(
      (await h.select("full-access", initial.conversationId!)).permissions
        ?.pendingSelection,
      "full-access",
      "A confirmed queued mode does not ask for confirmation again.",
    );
    h.rpc.finish(h.rpc.turns[0]);
    await until(
      () =>
        h.runtime.snapshot().runs.find((run) => run.id === initial.id)
          ?.status === "completed",
    );
    assert.equal(
      (await h.read(initial.conversationId!)).permissions?.pendingSelection,
      "full-access",
      "Finishing or reading does not consume a queued mode.",
    );
    const next = await h.runtime.command({
      type: "conversation.message",
      conversationId: initial.conversationId!,
      text: "继续下一项讨论。",
      commandId: randomUUID(),
    });
    const second = await until(() => {
      const value = h.runtime
        .snapshot()
        .runs.find((run) => run.id === next.runId);
      return value?.status === "running" && h.rpc.turns[1] ? value : false;
    });
    assert.equal(second.permissionSnapshot?.selection, "full-access");
    assert.equal(
      second.permissionSnapshot?.policy.sandbox.type,
      "dangerFullAccess",
    );
    assert.deepEqual(
      h.runtime.snapshot().runs.find((run) => run.id === initial.id)!
        .permissionSnapshot,
      saved,
    );
    assert.equal(
      (h.rpc.turns[1].params.sandboxPolicy as { type: string }).type,
      "dangerFullAccess",
    );
    assert.equal(
      (await h.read(initial.conversationId!)).permissions?.pendingSelection,
      null,
    );
    h.rpc.finish(h.rpc.turns[1]);
    await until(
      () =>
        h.runtime.snapshot().runs.find((run) => run.id === second.id)
          ?.status === "completed",
    );
  } finally {
    await h.close();
  }
});

test("an inherited resume rejects a broader native receipt before sending any further model turn", async () => {
  const h = await setup();
  try {
    const initial = await h.runtime.command({
      type: "conversation.start",
      projectId: h.projectId,
      text: "讨论项目。",
      permissionMode: "full-access",
      permissionConfirmed: true,
      commandId: randomUUID(),
    });
    await until(
      () => h.rpc.turns.length === 1 && !!h.store.run(initial.runId!).turnId,
    );
    const old = h.store.run(initial.runId!);
    h.rpc.finish(h.rpc.turns[0]);
    await until(() => h.store.run(old.id).status === "completed");
    await h.select("inherited", old.conversationId!);
    h.rpc.broaderResumeReceipt = true;
    const next = await h.runtime.command({
      type: "conversation.message",
      conversationId: old.conversationId!,
      text: "继续核对。",
      commandId: randomUUID(),
    });
    const denied = await until(() => h.store.run(next.runId!).error);
    assert.match(denied, /未确认预期权限/);
    assert.equal(h.rpc.turns.length, 1);
    assert.equal(
      h.store.run(old.id).permissionSnapshot?.selection,
      "full-access",
    );
  } finally {
    await h.close();
  }
});

test("an offline SelfMe CLI leaves the shared choice readable and allows choosing read-only for other roles", async () => {
  const h = await setup();
  try {
    const c = h.createConversation();
    await h.select("on-request", c.id);
    h.rpc.offline = true;
    const view = (await h.read(c.id)).permissions!;
    assert.equal(view.selection, "on-request");
    assert.equal(
      view.options.find((option) => option.id === "full-access")?.available,
      false,
    );
    const strict = (await h.select("plan", c.id)).permissions!;
    assert.equal(strict.selection, "plan");
    assert.equal(h.store.conversation(c.id).approvalPolicy?.selection, "plan");
    assert.equal(h.rpc.turns.length, 0);
  } finally {
    await h.close();
  }
});

test("an outdated selection cannot override a different role's current shared permissions", async () => {
  const h = await setup();
  try {
    const c = h.createConversation();
    await h.select("plan", c.id);
    await assert.rejects(
      h.runtime.command({
        type: "permissions.select",
        conversationId: c.id,
        mode: "full-access",
        expectedChoice: "inherited",
        confirmed: true,
        commandId: randomUUID(),
      }),
      /对话权限已变化/,
    );
    assert.equal(h.store.conversation(c.id).approvalPolicy?.selection, "plan");
  } finally {
    await h.close();
  }
});
