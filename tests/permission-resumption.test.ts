import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import type {
  NativePermissionPolicy,
  RunView,
} from "../packages/contracts/src/contracts.ts";

/** Native protocol fixture only: no executable, shell command or model is run. */
class PermissionLifecycleRPC extends CodexRPC {
  readonly threads = new Map<
    string,
    {
      policy: NativePermissionPolicy;
      turns: Array<{ id: string; status: string; items: [] }>;
    }
  >();
  readonly dispatches: Array<{
    threadId: string;
    policy: NativePermissionPolicy;
  }> = [];
  constructor() {
    super(process.execPath, []);
  }
  override async connect(): Promise<void> {}
  override async close(): Promise<void> {}
  private policy(
    params: Record<string, unknown>,
    prior?: NativePermissionPolicy,
  ): NativePermissionPolicy {
    const sandbox =
      params.sandboxPolicy ??
      (params.sandbox === "danger-full-access"
        ? { type: "dangerFullAccess" }
        : params.sandbox === "read-only"
          ? { type: "readOnly", networkAccess: false }
          : params.sandbox === "workspace-write"
            ? {
                type: "workspaceWrite",
                writableRoots: [],
                networkAccess: false,
              }
            : (prior?.sandbox ?? {
                type: "workspaceWrite",
                writableRoots: [],
                networkAccess: false,
              }));
    return {
      sandbox: structuredClone(sandbox as Record<string, unknown>),
      approvalPolicy:
        params.approvalPolicy ?? prior?.approvalPolicy ?? "on-request",
      approvalsReviewer: String(
        params.approvalsReviewer ?? prior?.approvalsReviewer ?? "user",
      ),
    };
  }
  override async request<T = unknown>(
    method: string,
    raw: unknown,
  ): Promise<T> {
    const params = raw as Record<string, unknown>;
    let result: unknown;
    if (method === "account/read")
      result = { account: { type: "apiKey" }, requiresOpenaiAuth: false };
    else if (method === "config/read")
      result = {
        config: {
          sandbox_mode: "workspace-write",
          approval_policy: "on-request",
          approvals_reviewer: "user",
          sandbox_workspace_write: { network_access: false },
        },
      };
    else if (method === "configRequirements/read")
      result = { requirements: null };
    else if (method === "thread/start") {
      const id = randomUUID(),
        state = { policy: this.policy(params), turns: [] };
      this.threads.set(id, state);
      result = {
        thread: { id, turns: [] },
        sandbox: state.policy.sandbox,
        approvalPolicy: state.policy.approvalPolicy,
        approvalsReviewer: state.policy.approvalsReviewer,
      };
    } else if (method === "thread/unsubscribe") result = {};
    else if (method === "thread/resume") {
      const id = String(params.threadId),
        state = this.threads.get(id)!;
      assert.ok(state, "only fixture-owned threads may resume");
      state.policy = this.policy(params, state.policy);
      result = {
        thread: { id, turns: state.turns },
        sandbox: state.policy.sandbox,
        approvalPolicy: state.policy.approvalPolicy,
        approvalsReviewer: state.policy.approvalsReviewer,
      };
    } else if (method === "turn/start") {
      const id = String(params.threadId),
        state = this.threads.get(id)!;
      state.policy = this.policy(params, state.policy);
      const turn = { id: randomUUID(), status: "inProgress", items: [] as [] };
      state.turns.push(turn);
      this.dispatches.push({
        threadId: id,
        policy: structuredClone(state.policy),
      });
      result = { turn };
    } else if (method === "turn/interrupt") {
      const id = String(params.threadId),
        turn = this.threads.get(id)!.turns.at(-1)!;
      turn.status = "interrupted";
      setImmediate(() =>
        this.emit("notification", {
          method: "turn/completed",
          params: { threadId: id, turn },
        }),
      );
      result = {};
    } else throw new Error("Unsupported method " + method);
    return result as T;
  }
}
async function waitFor(
  runtime: Runtime,
  id: string,
  predicate: (run: RunView) => boolean,
) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const run = runtime.snapshot().runs.find((value) => value.id === id)!;
    if (predicate(run)) return run;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    "Permission lifecycle fixture did not reach its expected state.",
  );
}
for (const action of ["run.resume", "conversation.message"] as const) {
  test(`${action}: 手动接续使用新确认的权限，历史回合与当前对话身份保留`, async () => {
    const directory = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-permission-resume-")),
    );
    const rpc = new PermissionLifecycleRPC(),
      runtime = new Runtime(new Store(":memory:"), {
        client: rpc,
        toolInfo: { path: process.execPath, version: "fixture" },
        workspaceRoot: path.join(directory, "workspaces"),
      });
    try {
      await runtime.connect();
      const added = await runtime.command({
        type: "project.add",
        path: directory,
      });
      const started = await runtime.command({
        type: "conversation.start",
        projectId: added.projectId,
        text: "A local protocol lifecycle check.",
        permissionMode: "full-access",
        permissionConfirmed: true,
        commandId: randomUUID(),
      });
      const id = started.runId!,
        initial = await waitFor(
          runtime,
          id,
          (run) => run.status === "running" && !!run.turnId,
        );
      const conversationId = initial.conversationId!,
        threadId = initial.threadId;
      assert.equal(rpc.dispatches[0].policy.sandbox.type, "dangerFullAccess");
      await runtime.command({
        type: "run.pause",
        runId: id,
        commandId: randomUUID(),
      });
      await waitFor(runtime, id, (run) => run.status === "paused");
      const selected = await runtime.command({
        type: "permissions.select",
        conversationId,
        mode: "on-request",
        expectedEpoch: initial.executionEpoch ?? 0,
        commandId: randomUUID(),
      });
      assert.equal(selected.permissions?.active.id, "on-request");
      assert.equal(
        runtime.store.run(id).permissionSnapshot?.policy.sandbox.type,
        "dangerFullAccess",
        "selecting a preference must not rewrite the old attempt",
      );
      const before = runtime.store.inputs(id).length;
      await runtime.command(
        action === "run.resume"
          ? { type: action, runId: id, commandId: randomUUID() }
          : {
              type: action,
              conversationId,
              text: "Continue this work with the newly selected permissions.",
              commandId: randomUUID(),
            },
      );
      const resumed = await waitFor(
        runtime,
        id,
        (run) => run.status === "running" && rpc.dispatches.length === 2,
      );
      assert.equal(resumed.conversationId, conversationId);
      assert.equal(resumed.threadId, threadId);
      assert.equal(rpc.dispatches[0].policy.sandbox.type, "dangerFullAccess");
      assert.equal(rpc.dispatches[1].policy.sandbox.type, "workspaceWrite");
      assert.equal(rpc.dispatches[1].policy.approvalPolicy, "on-request");
      assert.equal(resumed.access?.sandbox, "workspace-write");
      assert.equal(
        runtime.store.run(id).permissionSnapshot?.selection,
        "on-request",
      );
      assert.equal(
        runtime.store.inputs(id).length,
        before + (action === "conversation.message" ? 1 : 0),
      );
    } finally {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
