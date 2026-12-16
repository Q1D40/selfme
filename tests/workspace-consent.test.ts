import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  realpath,
  mkdir,
  rename,
  rm,
  readFile,
  readdir,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Store } from "../packages/engine/src/store.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { AntigravityClient } from "../packages/engine/src/antigravity/client.ts";
import { AntigravityConnection } from "../packages/engine/src/antigravity/connection.ts";
import {
  AntigravityWorkspaceAuthority,
  antigravityWorkspaceScope,
} from "../packages/engine/src/antigravity/workspace.ts";
import { createWorkspaceConsentClient } from "../packages/contracts/src/workspace-consent-client.ts";
import type {
  CommandResult,
  DesktopAPI,
  RendererCommand,
  Reply,
  Snapshot,
  WorkspaceTrustRequest,
} from "../packages/contracts/src/contracts.ts";

const fixture = path.resolve("tests/fixtures/antigravity-acp-protocol.mjs");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => unknown) {
  const end = Date.now() + 8000;
  while (!fn()) {
    assert.ok(Date.now() < end, "Timed out");
    await sleep(10);
  }
}
async function setup() {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-workspace-")),
  );
  const managed = path.join(root, "conversation-workspaces");
  const dirs = ["project-a", "project-b", "project-c"].map((p) =>
    path.join(root, p),
  );
  await Promise.all([managed, ...dirs].map((p) => mkdir(p, { mode: 0o700 })));
  const store = new Store(path.join(root, "test.sqlite"));
  let authFailure = false;
  const grants = new Map<string, string>();
  const launches: Array<{ cwd: string; args: string[] }> = [];
  const factory = () =>
    new AntigravityClient(process.execPath, {
      store,
      managedWorkspaceRoot: managed,
      approvedWorkspaces: grants,
      connection: (exe, args, cwd) => {
        launches.push({ cwd, args });
        return new AntigravityConnection(
          exe,
          [
            fixture,
            ...args,
            ...(authFailure ? ["--fixture-auth-required"] : []),
            "--fixture-store",
            path.join(root, "native"),
          ],
          cwd,
        );
      },
    });
  const client = factory();
  const runtime = new Runtime(store, {
    workspaceRoot: managed,
    antigravityClient: client,
    antigravityToolInfo: { path: process.execPath, version: "1.5.17" },
  });
  await runtime.command({ type: "tool.select", id: "antigravity" });
  const project = await runtime.command({
    type: "project.create",
    name: "Scope check",
    directories: dirs.slice(0, 2),
    commandId: randomUUID(),
  });
  return {
    root,
    managed,
    dirs,
    store,
    client,
    runtime,
    launches,
    factory,
    grants,
    projectId: project.projectId!,
    failAuth: () => {
      authFailure = true;
    },
    async close() {
      await runtime.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
const start = (projectId?: string): RendererCommand => ({
  type: "conversation.start",
  projectId,
  text: "hello",
  commandId: randomUUID(),
});

test("choosing a draft policy leaves the project untrusted until the user starts a task or an outline", async () => {
  const f = await setup();
  try {
    const draft = await f.runtime.command({
      type: "permissions.select",
      projectId: f.projectId,
      mode: "on-request",
      commandId: randomUUID(),
    });
    assert.equal(draft.permissions?.selection, "on-request");
    assert.equal(draft.workspaceTrust, undefined);
    assert.equal(f.grants.size, 0);
    assert.ok(
      f.launches.every(
        ({ cwd, args }) => !f.dirs.includes(cwd) && !args.includes("--add-dir"),
      ),
    );
    for (const command of [
      {
        type: "conversation.start" as const,
        projectId: f.projectId,
        text: "hello",
        permissionMode: "on-request" as const,
        commandId: randomUUID(),
      },
      {
        type: "outline.refresh" as const,
        projectId: f.projectId,
        commandId: randomUUID(),
      },
    ]) {
      const pending = await f.runtime.command(command);
      assert.deepEqual(pending.workspaceTrust?.directories, f.dirs.slice(0, 2));
      assert.equal(f.store.runs().length, 0);
      assert.equal(
        f.runtime.productOutline.current(f.projectId).job,
        undefined,
      );
      await respond(f.runtime, pending, false);
    }
    assert.equal(f.grants.size, 0);
  } finally {
    await f.close();
  }
});
async function respond(
  runtime: Runtime,
  result: CommandResult,
  accept: boolean,
) {
  assert.ok(result.workspaceTrust);
  return runtime.command({
    type: "workspace.trust.respond",
    requestId: result.workspaceTrust.id,
    accept,
  });
}

test("Antigravity scope confirmation happens before task creation, cancellation leaves no receipt, and accepted retries execute exactly once", async () => {
  const f = await setup();
  try {
    const command = start(f.projectId);
    const first = await f.runtime.command(command);
    assert.deepEqual(first.workspaceTrust?.directories, f.dirs.slice(0, 2));
    assert.equal(f.store.runs().length, 0);
    assert.equal(f.store.conversations().length, 0);
    assert.equal(
      f.store.receipt((command as { commandId: string }).commandId),
      null,
    );
    assert.equal(
      (await respond(f.runtime, first, false)).workspaceCancelled,
      true,
    );
    assert.equal(f.grants.size, 0);
    assert.equal(f.store.runs().length, 0);
    const second = await f.runtime.command(command);
    assert.ok(second.workspaceTrust);
    assert.notEqual(second.workspaceTrust.id, first.workspaceTrust?.id);
    const [accepted, duplicate] = await Promise.all([
      respond(f.runtime, second, true),
      respond(f.runtime, second, true),
    ]);
    assert.equal(accepted.runId, duplicate.runId);
    await until(() => f.store.run(accepted.runId!).status === "completed");
    assert.equal(f.store.runs().length, 1);
    assert.equal(
      f.store.conversation(accepted.conversationId!).permissions?.effective
        .nativeMode,
      "default",
    );
    assert.equal((await f.runtime.command(command)).runId, accepted.runId);
    const native = JSON.parse(
      await readFile(
        path.join(
          f.root,
          "native",
          f.store.run(accepted.runId!).threadId!.slice("antigravity:".length) +
            ".json",
        ),
        "utf8",
      ),
    );
    assert.equal(native.promptCount, 1);
    assert.ok(native.flags.includes("--add-dir"));
    assert.ok(!native.flags.includes("--dangerously-skip-permissions"));
    assert.ok(native.flags.includes(f.dirs[1]));
    assert.ok(!native.flags.includes("yolo"));
    assert.equal(native.cwd, f.dirs[0]);
    const next = await f.runtime.command({
      type: "conversation.message",
      conversationId: accepted.conversationId!,
      text: "continue",
      commandId: randomUUID(),
    });
    assert.equal(next.workspaceTrust, undefined);
    await until(() => f.store.run(next.runId!).status === "completed");
  } finally {
    await f.close();
  }
});

test("a standalone conversation moved into a multi-directory project confirms the full scope without changing its cwd", async () => {
  const f = await setup();
  try {
    const standalone = await f.runtime.command(start());
    assert.equal(standalone.workspaceTrust, undefined);
    await until(() => f.store.run(standalone.runId!).status === "completed");
    const cwd = f.store.conversation(standalone.conversationId!).cwd!;
    assert.equal(path.dirname(cwd), f.managed);
    await f.runtime.command({
      type: "conversation.assign",
      conversationId: standalone.conversationId!,
      projectId: f.projectId,
      expectedProjectId: null,
      confirmed: true,
      commandId: randomUUID(),
    });
    const message: RendererCommand = {
      type: "conversation.message",
      conversationId: standalone.conversationId!,
      text: "continue in project",
      commandId: randomUUID(),
    };
    const pending = await f.runtime.command(message);
    assert.deepEqual(pending.workspaceTrust?.directories, [
      cwd,
      ...f.dirs.slice(0, 2),
    ]);
    assert.equal(f.store.runs().length, 1);
    assert.equal(
      f.launches.filter((l) => l.cwd === cwd && l.args.includes("--add-dir"))
        .length,
      0,
    );
    const accepted = await respond(f.runtime, pending, true);
    await until(() => f.store.run(accepted.runId!).status === "completed");
    assert.equal(f.store.conversation(accepted.conversationId!).cwd, cwd);
    assert.equal(f.store.run(accepted.runId!).cwd, cwd);
    await f.runtime.command({
      type: "project.update",
      projectId: f.projectId,
      name: "Scope check",
      directories: f.dirs,
      commandId: randomUUID(),
    });
    const more = await f.runtime.command({
      ...message,
      commandId: randomUUID(),
    });
    assert.deepEqual(more.workspaceTrust?.directories, [cwd, ...f.dirs]);
    assert.equal(f.store.runs().length, 2);
    await respond(f.runtime, more, false);
  } finally {
    await f.close();
  }
});

test("changing project scope while confirmation is open invalidates approval and grants nothing", async () => {
  const f = await setup();
  try {
    const pending = await f.runtime.command(start(f.projectId));
    await f.runtime.command({
      type: "project.update",
      projectId: f.projectId,
      name: "Scope check",
      directories: f.dirs,
      commandId: randomUUID(),
    });
    await assert.rejects(respond(f.runtime, pending, true), /工作范围已变化/);
    assert.equal(f.grants.size, 0);
    assert.equal(f.store.runs().length, 0);
    const retry = await f.runtime.command(start(f.projectId));
    assert.deepEqual(retry.workspaceTrust?.directories, f.dirs);
  } finally {
    await f.close();
  }
});

test("directory grants validate directory identity, do not cover new directories, and pending approvals cannot survive close", async () => {
  const f = await setup();
  try {
    const authority = new AntigravityWorkspaceAuthority(f.managed);
    const scope = await antigravityWorkspaceScope(f.dirs[0], [
      f.dirs[1],
      f.dirs[0],
    ]);
    assert.deepEqual(scope.directories, f.dirs.slice(0, 2));
    assert.equal(await authority.permits(scope), false);
    const cancelled = authority.challenge(scope);
    await authority.respond(cancelled.id, false);
    assert.equal(await authority.permits(scope), false);
    const grant = authority.challenge(scope);
    await authority.respond(grant.id, true);
    assert.equal(await authority.permits(scope), true);
    assert.equal(
      await authority.permits(
        await antigravityWorkspaceScope(f.dirs[0], f.dirs),
      ),
      false,
    );
    const stale = authority.challenge(scope);
    await rename(f.dirs[1], f.dirs[1] + "-old");
    await mkdir(f.dirs[1], { mode: 0o700 });
    await assert.rejects(authority.respond(stale.id, true), /目录位置已变化/);
    assert.equal(
      await authority.permits(
        await antigravityWorkspaceScope(f.dirs[0], [f.dirs[1]]),
      ),
      false,
    );
    const pending = authority.challenge(
      await antigravityWorkspaceScope(f.dirs[2]),
    );
    const response = authority.respond(pending.id, true);
    authority.discardPending();
    await assert.rejects(response, /已失效/);
    assert.equal(authority.approved.has(f.dirs[2]), false);
  } finally {
    await f.close();
  }
});

test("native authentication errors after explicit consent remain errors instead of prompting repeatedly", async () => {
  const f = await setup();
  try {
    const prepared = await f.client.request<{ id: string }>(
      "workspace/prepare",
      { cwd: f.dirs[0], roots: f.dirs },
    );
    await f.client.request("workspace/respond", {
      requestId: prepared.id,
      accept: true,
    });
    f.failAuth();
    await assert.rejects(
      f.client.request("thread/start", {
        cwd: f.dirs[0],
        config: { "sandbox_workspace_write.writable_roots": f.dirs },
      }),
      /Antigravity CLI 需要认证/,
    );
    assert.equal(
      (
        await f.client.request<{ ready: boolean }>("workspace/prepare", {
          cwd: f.dirs[0],
          roots: f.dirs,
        })
      ).ready,
      true,
    );
    assert.ok((await readdir(path.join(f.root, "native"))).length > 0);
  } finally {
    await f.close();
  }
});

const empty = {} as Snapshot;
const request = (id = randomUUID()): WorkspaceTrustRequest => ({
  id,
  toolId: "antigravity",
  toolName: "Antigravity CLI",
  cwd: "/work/a",
  directories: ["/work/a", "/work/b"],
});
function host(
  send: (command: RendererCommand) => Promise<Reply<CommandResult>>,
) {
  return { send } as DesktopAPI;
}

test("shared client waits for consent, cancels without a successful send, and never rewrites the original message", async () => {
  const seen: RendererCommand[] = [];
  const challenge = request();
  const original = start();
  const bridge = createWorkspaceConsentClient(
    host(async (command) => {
      seen.push(command);
      return {
        ok: true,
        value: {
          snapshot: empty,
          ...(command.type === "workspace.trust.respond"
            ? { workspaceCancelled: true }
            : { workspaceTrust: challenge }),
        },
      };
    }),
    async () => false,
  );
  const result = await bridge.client.send(original);
  assert.deepEqual(result, { ok: false, error: "", cancelled: true });
  assert.deepEqual(seen, [
    original,
    { type: "workspace.trust.respond", requestId: challenge.id, accept: false },
  ]);
  bridge.close();
});

test("simultaneous commands share one scope question while each server token is answered exactly once", async () => {
  let asked = 0,
    resolve!: (yes: boolean) => void;
  const answers: RendererCommand[] = [];
  const bridge = createWorkspaceConsentClient(
    host(async (c) => {
      if (c.type === "workspace.trust.respond") {
        answers.push(c);
        return { ok: true, value: { snapshot: empty } };
      }
      return {
        ok: true,
        value: { snapshot: empty, workspaceTrust: request() },
      };
    }),
    async () => {
      asked++;
      return new Promise<boolean>((r) => {
        resolve = r;
      });
    },
  );
  const a = bridge.client.send(start()),
    b = bridge.client.send(start());
  await until(() => asked === 1);
  resolve(true);
  assert.ok((await a).ok && (await b).ok);
  assert.equal(asked, 1);
  assert.equal(answers.length, 2);
  assert.ok(
    answers.every((c) => c.type === "workspace.trust.respond" && c.accept),
  );
  bridge.close();
});

test("unmounting cancels unresolved scope questions and never grants a late UI answer", async () => {
  let resolve!: (yes: boolean) => void;
  const answers: boolean[] = [];
  const bridge = createWorkspaceConsentClient(
    host(async (c) => {
      if (c.type === "workspace.trust.respond") {
        answers.push(c.accept);
        return {
          ok: true,
          value: { snapshot: empty, workspaceCancelled: true },
        };
      }
      return {
        ok: true,
        value: { snapshot: empty, workspaceTrust: request() },
      };
    }),
    () =>
      new Promise<boolean>((r) => {
        resolve = r;
      }),
  );
  const result = bridge.client.send(start());
  await until(() => !!resolve);
  bridge.close();
  assert.deepEqual(await result, { ok: false, error: "", cancelled: true });
  resolve(true);
  assert.deepEqual(answers, [false]);
});
