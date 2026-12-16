import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findCodex } from "../packages/engine/src/codex/executable.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import type {
  Conversation,
  ConversationPermissionView,
} from "../packages/contracts/src/contracts.ts";

// Real native permission/configuration metadata only. A model turn is forbidden,
// including during full-access preflight. No approval request is ever accepted.
const counts = new Map<string, number>();
const nativeReadbacks: {
  sandbox: unknown;
  approval: unknown;
  reviewer: unknown;
}[] = [];
class MetadataOnlyRPC extends CodexRPC {
  override async request<T = unknown>(
    method: string,
    params: unknown,
    timeoutMs = 20000,
  ): Promise<T> {
    assert.notEqual(
      method,
      "turn/start",
      "Permission metadata smoke must never start a model turn.",
    );
    if (method === "thread/start")
      assert.equal(
        (params as { ephemeral?: boolean }).ephemeral,
        true,
        "Permission preflight must use an ephemeral thread.",
      );
    counts.set(method, (counts.get(method) ?? 0) + 1);
    const result = await super.request<T>(
      method,
      params,
      Math.min(timeoutMs, 20000),
    );
    if (method === "thread/start" || method === "thread/resume") {
      const value = result as {
        sandbox?: { type?: string };
        approvalPolicy?: unknown;
        approvalsReviewer?: unknown;
      };
      nativeReadbacks.push({
        sandbox: value.sandbox?.type,
        approval: value.approvalPolicy,
        reviewer: value.approvalsReviewer,
      });
    }
    return result;
  }
}
const configFile = path.join(
  process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"),
  "config.toml",
);
async function configFingerprint() {
  try {
    const [bytes, info] = await Promise.all([
      readFile(configFile),
      stat(configFile),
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
const beforeConfig = await configFingerprint();
const directory = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-native-permissions-")),
);
const projectPath = path.join(directory, "permission-check");
const database = path.join(directory, "state.sqlite");
let runtime: Runtime | null = null;
try {
  await mkdir(projectPath);
  const executable = await findCodex();
  const store = new Store(database);
  runtime = new Runtime(store, {
    toolInfo: executable,
    client: new MetadataOnlyRPC(executable.path),
    workspaceRoot: path.join(directory, "workspaces"),
  });
  await runtime.connect();
  assert.equal(runtime.snapshot().tool.status, "ready");
  const added = await runtime.command({
    type: "project.add",
    path: projectPath,
  });
  assert.ok(added.projectId);
  const projectId = added.projectId;
  const read = async (
    conversationId?: string,
  ): Promise<ConversationPermissionView> => {
    const result = await runtime!.command({
      type: "permissions.read",
      ...(conversationId ? { conversationId } : { projectId }),
    });
    assert.ok(
      result.permissions,
      "Permission read must provide an actual view.",
    );
    return result.permissions;
  };
  const select = async (
    mode: "inherited" | "on-request" | "full-access" | "auto-review",
    conversationId?: string,
    confirmed = false,
  ) => {
    const current = await read(conversationId);
    const result = await runtime!.command({
      type: "permissions.select",
      ...(conversationId ? { conversationId } : { projectId }),
      mode,
      confirmed,
      expectedEpoch: current.executionEpoch,
      commandId: randomUUID(),
    });
    assert.ok(result.permissions);
    return result.permissions;
  };
  const initial = await read();
  assert.equal(
    runtime.snapshot().conversations.length,
    0,
    "Reading a blank scope must not save an empty conversation.",
  );
  const auto = initial.options.find((option) => option.id === "auto-review");
  assert.ok(
    auto && !auto.available && auto.reason.trim(),
    "Unknown automatic-review eligibility must have a disabled option and an explanation.",
  );
  const standard = await select("on-request");
  assert.equal(standard.active.id, "on-request");
  assert.equal(standard.selection, "on-request");
  await assert.rejects(() => select("full-access"), /确认|完全访问|confirm/i);
  const full = await select("full-access", undefined, true);
  assert.equal(full.active.id, "full-access");
  assert.equal(
    runtime.snapshot().conversations.length,
    0,
    "Draft mode preflight must not create conversation history.",
  );
  assert.equal(runtime.snapshot().runs.length, 0);

  // Persisted-conversation fixtures contain metadata only, no invented native run.
  const createdAt = new Date().toISOString();
  const conversations: Conversation[] = [
    "First permission scope",
    "Second permission scope",
  ].map((title) => ({
    id: randomUUID(),
    projectId,
    scopeId: projectId,
    executionEpoch: 0,
    cwd: projectPath,
    title,
    threadId: null,
    createdAt,
    updatedAt: createdAt,
  }));
  for (const conversation of conversations) store.putConversation(conversation);
  const [first, second] = conversations;
  await select("on-request", first.id);
  await select("full-access", second.id, true);
  assert.equal((await read(first.id)).selection, "on-request");
  assert.equal((await read(second.id)).selection, "full-access");
  const archived = {
    ...store.conversation(first.id),
    archivedAt: new Date().toISOString(),
  };
  store.putConversation(archived);
  assert.equal((await read(first.id)).editable, false);
  await assert.rejects(() => select("inherited", first.id), /归档|恢复/);
  assert.equal(runtime.snapshot().runs.length, 0);
  const saved = JSON.parse(
    JSON.stringify(store.conversations()),
  ) as Conversation[];
  await runtime.close();
  runtime = null;
  const restoredStore = new Store(database);
  try {
    assert.deepEqual(restoredStore.conversations(), saved);
    assert.equal(
      restoredStore.conversation(first.id).permissions?.selection,
      "on-request",
    );
    assert.equal(
      restoredStore.conversation(second.id).permissions?.selection,
      "full-access",
    );
  } finally {
    restoredStore.close();
  }
  assert.ok(
    nativeReadbacks.some(
      (value) =>
        value.sandbox === "workspaceWrite" &&
        value.approval === "on-request" &&
        value.reviewer === "user",
    ),
    "No real standard-mode permission readback was observed.",
  );
  assert.ok(
    nativeReadbacks.some(
      (value) =>
        value.sandbox === "dangerFullAccess" && value.approval === "never",
    ),
    "No real full-access configuration-only preflight was observed.",
  );
  assert.deepEqual(
    await configFingerprint(),
    beforeConfig,
    "The native global configuration changed during metadata checks.",
  );
  console.log(
    JSON.stringify({
      phase: "verified",
      cliVersion: executable.version,
      modelTurns: counts.get("turn/start") ?? 0,
      permissionReadbacks: nativeReadbacks.length,
      independentConversations: conversations.length,
      sqliteRestored: true,
      unknownAutoReviewDisabled: true,
      globalConfigUnchanged: true,
    }),
  );
} finally {
  await runtime?.close();
  await rm(directory, { recursive: true, force: true });
  assert.deepEqual(
    await configFingerprint(),
    beforeConfig,
    "The native global configuration changed during metadata checks.",
  );
}
