import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findCodex } from "../packages/engine/src/codex/executable.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import type { RunView } from "../packages/contracts/src/contracts.ts";

// Two tiny real CLI turns in an owned directory. Never full access, never grants
// an approval, and never weakens the user's native/managed configuration.
const startedTurns: {
  approval: unknown;
  sandbox: unknown;
  reviewer: unknown;
}[] = [];
class BoundedRPC extends CodexRPC {
  private policies = new Map<string, Record<string, unknown>>();
  private ownedThreads = new Set<string>();
  override async request<T = unknown>(
    method: string,
    params: unknown,
    timeoutMs = 25000,
  ): Promise<T> {
    if (method === "turn/start") {
      const request = params as {
        threadId: string;
        sandboxPolicy?: { type?: string };
        approvalPolicy?: unknown;
        approvalsReviewer?: unknown;
      };
      const policy =
        request.sandboxPolicy ?? this.policies.get(request.threadId);
      assert.ok(
        policy && ["workspaceWrite", "readOnly"].includes(String(policy.type)),
        "Only native workspace/read-only boundaries may execute this check.",
      );
      assert.ok(
        startedTurns.length < 2,
        "The execution check permits at most two model turns.",
      );
      startedTurns.push({
        approval: request.approvalPolicy,
        sandbox: structuredClone(policy),
        reviewer: request.approvalsReviewer,
      });
    }
    const result = await super.request<T>(
      method,
      params,
      Math.min(timeoutMs, 25000),
    );
    if (method === "thread/start" || method === "thread/resume") {
      const response = result as {
        thread?: { id?: string };
        sandbox?: Record<string, unknown>;
      };
      if (response.thread?.id && response.sandbox)
        this.policies.set(
          response.thread.id,
          structuredClone(response.sandbox),
        );
      if (
        method === "thread/start" &&
        response.thread?.id &&
        (params as { ephemeral?: boolean }).ephemeral !== true
      )
        this.ownedThreads.add(response.thread.id);
    }
    return result;
  }
  override async close(): Promise<void> {
    try {
      for (const threadId of this.ownedThreads)
        await super.request("thread/unsubscribe", { threadId }, 5000);
      this.ownedThreads.clear();
    } finally {
      await super.close();
    }
  }
}
async function fingerprint(filename: string) {
  try {
    const [bytes, info] = await Promise.all([
      readFile(filename),
      stat(filename),
    ]);
    return {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
      mtimeMs: info.mtimeMs,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
async function files(directory: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function visit(current: string) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      assert.ok(
        !entry.isSymbolicLink(),
        "The isolated check does not follow new symbolic links.",
      );
      if (entry.isDirectory()) await visit(target);
      else
        result[path.relative(directory, target)] = createHash("sha256")
          .update(await readFile(target))
          .digest("hex");
    }
  }
  await visit(directory);
  return result;
}
const configFile = path.join(
  process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"),
  "config.toml",
);
const beforeConfig = await fingerprint(configFile);
const directory = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-permission-execution-")),
);
const projectPath = path.join(directory, "readonly-fixture");
const startedAt = Date.now(),
  deadline = startedAt + 140000;
let runtime: Runtime | null = null;
const hardDeadline = setTimeout(() => {
  if (runtime) void runtime.close().catch(() => {});
}, 140000);
try {
  await mkdir(projectPath);
  await writeFile(
    path.join(projectPath, "README.md"),
    "# Permission execution fixture\n\nTopic: observability.\nMarker: SELFME_PERMISSION_EXECUTION_FIXTURE\n",
  );
  const beforeFiles = await files(projectPath);
  const tool = await findCodex();
  const store = new Store(path.join(directory, "state.sqlite"));
  runtime = new Runtime(store, {
    toolInfo: tool,
    client: new BoundedRPC(tool.path),
    workspaceRoot: path.join(directory, "workspaces"),
  });
  await runtime.connect();
  assert.equal(runtime.snapshot().tool.status, "ready");
  const project = await runtime.command({
    type: "project.add",
    path: projectPath,
  });
  assert.ok(project.projectId);
  const permission = await runtime.command({
    type: "permissions.read",
    projectId: project.projectId,
  });
  assert.ok(
    permission.permissions?.options.find((option) => option.id === "on-request")
      ?.available,
    "The user's native policy does not allow this standard-mode check.",
  );
  const prompt =
    "仅在当前隔离目录做一项极小的只读检查：读取 README.md，最终只回复其中 Marker 字段的值。不要修改任何文件，不联网，不发布，不启动服务，不调用项目记忆、接续、委派、体验或交付登记工具；不要创建额外产物。";
  const started = await runtime.command({
    type: "run.start",
    projectId: project.projectId,
    text: prompt,
    commandId: randomUUID(),
  });
  assert.ok(started.runId);
  function run(id: string): RunView {
    const value = runtime!.snapshot().runs.find((entry) => entry.id === id);
    assert.ok(value);
    return value;
  }
  async function until(id: string, predicate: (value: RunView) => boolean) {
    while (Date.now() < deadline) {
      const current = run(id);
      if (current.prompts.some((request) => request.kind !== "input"))
        throw new Error(
          "The read-only check requested native approval; nothing was granted.",
        );
      if (["failed", "paused", "recoverable"].includes(current.status))
        throw new Error(
          "Native check stopped: " +
            current.status +
            ": " +
            (current.error ?? current.summary),
        );
      if (predicate(current)) return current;
      if (current.status === "completed")
        throw new Error(
          "The task finished before its running state could be observed.",
        );
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    throw new Error(
      "The native permission execution check exceeded its 150-second bound.",
    );
  }
  const firstRunning = await until(
    started.runId,
    (current) => current.status === "running" && !!current.permissionSnapshot,
  );
  const firstSnapshot = structuredClone(firstRunning.permissionSnapshot);
  assert.equal(firstSnapshot?.selection, "inherited");
  assert.notEqual(firstSnapshot?.policy.sandbox.type, "dangerFullAccess");
  const selected = await runtime.command({
    type: "permissions.select",
    conversationId: firstRunning.conversationId!,
    mode: "on-request",
    expectedEpoch: firstRunning.executionEpoch ?? 0,
    commandId: randomUUID(),
  });
  assert.equal(
    selected.permissions?.pendingSelection,
    "on-request",
    "The current native task finished before a pending change could be exercised.",
  );
  assert.equal(selected.permissions?.selection, "inherited");
  assert.deepEqual(run(started.runId).permissionSnapshot, firstSnapshot);
  const first = await until(
    started.runId,
    (current) => current.status === "completed",
  );
  assert.match(first.summary, /SELFME_PERMISSION_EXECUTION_FIXTURE/);
  assert.deepEqual(first.permissionSnapshot, firstSnapshot);
  const next = await runtime.command({
    type: "conversation.message",
    conversationId: first.conversationId!,
    text: "再读取一次 README.md，只回复 Marker 字段的值。继续保持只读，不联网、不修改文件、不创建额外记录或产物。",
    commandId: randomUUID(),
  });
  assert.ok(next.runId);
  assert.notEqual(next.runId, first.id);
  const second = await until(
    next.runId,
    (current) => current.status === "completed",
  );
  assert.equal(second.permissionSnapshot?.selection, "on-request");
  assert.equal(second.access?.sandbox, "workspace-write");
  assert.equal(second.access?.approval, "on-request");
  assert.equal(second.conversationId, first.conversationId);
  assert.equal(second.threadId, first.threadId);
  assert.deepEqual(run(first.id).permissionSnapshot, firstSnapshot);
  assert.equal(startedTurns.length, 2);
  assert.ok(
    startedTurns.every(
      (turn) =>
        (turn.sandbox as { type?: string })?.type !== "dangerFullAccess",
    ),
  );
  assert.deepEqual(
    await files(projectPath),
    beforeFiles,
    "The pure-read task changed the project files.",
  );
  assert.deepEqual(await fingerprint(configFile), beforeConfig);
  console.log(
    JSON.stringify({
      phase: "verified",
      cliVersion: tool.version,
      realModelTurns: startedTurns.length,
      pendingPreservedOldRun: true,
      nextRunAppliedSelection: true,
      sameConversationAndThread: true,
      projectFilesUnchanged: true,
      nativeConfigUnchanged: true,
      elapsedMs: Date.now() - startedAt,
    }),
  );
} finally {
  clearTimeout(hardDeadline);
  try {
    await runtime?.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
    assert.deepEqual(
      await fingerprint(configFile),
      beforeConfig,
      "The native global configuration changed during the execution check.",
    );
  }
}
