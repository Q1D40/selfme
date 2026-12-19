import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  rm,
  stat,
  writeFile,
  realpath,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import type { RunView } from "../packages/contracts/src/contracts.ts";
import { orderSidebarEntries } from "../apps/studio/src/sidebar-organization.ts";

async function environment() {
  const directory = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-organization-")),
  );
  const first = path.join(directory, "first"),
    second = path.join(directory, "second");
  await Promise.all([mkdir(first), mkdir(second)]);
  const database = path.join(directory, "state.sqlite");
  const rpc = new CodexRPC(process.execPath, [
    fileURLToPath(new URL("./fixtures/app-server.mjs", import.meta.url)),
  ]);
  const starts: Array<Record<string, any>> = [];
  const request = rpc.request.bind(rpc);
  rpc.request = ((method: string, params: unknown, timeout?: number) => {
    if (
      method === "turn/start" ||
      method === "thread/start" ||
      method === "thread/resume"
    )
      starts.push({ method, ...(params as object) });
    return request(method, params, timeout);
  }) as typeof rpc.request;
  const runtime = new Runtime(new Store(database), {
    client: rpc,
    toolInfo: { path: process.execPath, version: "fixture" },
    workspaceRoot: path.join(directory, "isolated"),
  });
  const send = (command: { type: string; [key: string]: unknown }) =>
    runtime.command({ ...command, commandId: randomUUID() });
  return {
    directory,
    first,
    second,
    database,
    runtime,
    starts,
    send,
    close: async () => {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
async function until(
  runtime: Runtime,
  runId: string,
  predicate = (run: RunView) => run.status === "completed",
) {
  for (let attempts = 0; attempts < 400; attempts++) {
    const run = runtime.snapshot().runs.find((value) => value.id === runId)!;
    if (predicate(run)) return run;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("fixture did not reach expected state");
}

test("消息书签只存当前对话的输入 ID，归档保留，不更新活动时间或重放任务", async () => {
  const env = await environment();
  try {
    const a = await env.send({ type: "conversation.start", text: "ordinary" });
    await until(env.runtime, a.runId!);
    const b = await env.send({ type: "conversation.start", text: "another" });
    await until(env.runtime, b.runId!);
    const store = env.runtime.store;
    const conversationId = a.conversationId!;
    const before = store.conversation(conversationId);
    const input = store.inputs(a.runId!)[0];
    const turns = env.starts.length;
    const request = {
      type: "conversation.bookmark",
      conversationId,
      inputId: input.id,
      bookmarked: true,
    };
    const updated = await env.send(request);
    assert.deepEqual(
      updated.snapshot.conversations.find((c) => c.id === conversationId)
        ?.bookmarkedInputIds,
      [input.id],
    );
    await env.send(request);
    assert.deepEqual(store.conversation(conversationId), {
      ...before,
      bookmarkedInputIds: [input.id],
    });
    await assert.rejects(
      env.send({ ...request, conversationId: b.conversationId }),
      /消息已不存在/,
    );
    await assert.rejects(
      env.send({ ...request, inputId: randomUUID() }),
      /消息已不存在/,
    );
    await env.send({
      type: "conversation.archive",
      conversationId,
      archived: true,
    });
    await env.send({
      type: "conversation.archive",
      conversationId,
      archived: false,
    });
    assert.deepEqual(store.conversation(conversationId).bookmarkedInputIds, [
      input.id,
    ]);
    await env.send({ ...request, bookmarked: false });
    assert.equal(
      store.conversation(conversationId).bookmarkedInputIds,
      undefined,
    );
    assert.deepEqual(store.inputs(a.runId!)[0], input);
    assert.equal(env.starts.length, turns);
  } finally {
    await env.close();
  }
});

test("无项目可真实开始，独立对话使用不同私有工作目录与上下文作用域，不伪造可见项目", async () => {
  const env = await environment();
  try {
    assert.equal(env.runtime.snapshot().projects.length, 0);
    const command = {
      type: "conversation.start",
      projectId: null,
      text: "ordinary",
      commandId: randomUUID(),
    };
    const [a, duplicate] = await Promise.all([
      env.runtime.command(command),
      env.runtime.command(command),
    ]);
    assert.equal(a.runId, duplicate.runId);
    await until(env.runtime, a.runId!);
    const b = await env.send({
      type: "conversation.start",
      text: "ordinary second conversation",
    });
    await until(env.runtime, b.runId!);
    const snapshot = env.runtime.snapshot(),
      [first, second] = snapshot.conversations;
    assert.equal(snapshot.projects.length, 0);
    assert.equal(first.projectId, null);
    assert.equal(second.projectId, null);
    assert.notEqual(first.scopeId, second.scopeId);
    assert.notEqual(first.cwd, second.cwd);
    assert.ok(
      first.cwd!.startsWith(path.join(env.directory, "isolated") + path.sep),
    );
    assert.ok((await stat(first.cwd!)).isDirectory());
    assert.notEqual(
      snapshot.projectContexts[0].projectId,
      snapshot.projectContexts[1].projectId,
    );
    await assert.rejects(
      env.send({
        type: "conversation.start",
        projectId: null,
        cwd: env.first,
        text: "ordinary",
      }),
      /关联/,
    );
  } finally {
    await env.close();
  }
});

test("新结果跨重启保留，旧的阅读回执不能清除更新的结果", async () => {
  const env = await environment();
  try {
    const first = await env.send({
      type: "conversation.start",
      text: "ordinary",
    });
    const completed = await until(env.runtime, first.runId!);
    const id = first.conversationId!;
    const initial = env.runtime.snapshot().conversationCompletions![id];
    assert.equal(initial.runId, completed.id);
    assert.equal(initial.turnId, completed.turnId);
    env.runtime.store.putRun(env.runtime.store.run(completed.id));
    assert.deepEqual(
      env.runtime.snapshot().conversationCompletions![id],
      initial,
    );

    const second = await env.send({
      type: "conversation.message",
      conversationId: id,
      text: "ordinary update",
    });
    await until(env.runtime, second.runId!);
    const latest = env.runtime.snapshot().conversationCompletions![id];
    assert.ok(latest.sequence > initial.sequence);
    assert.deepEqual(
      (
        await env.runtime.command({
          type: "conversation.completion.seen",
          conversationId: id,
          sequence: initial.sequence,
        })
      ).snapshot.conversationCompletions![id],
      latest,
    );

    const reopened = new Store(env.database);
    try {
      assert.deepEqual(reopened.conversationCompletions()[id], latest);
      assert.equal(
        reopened.seeConversationCompletion(randomUUID(), latest.sequence),
        false,
      );
    } finally {
      reopened.close();
    }
    assert.equal(
      (
        await env.runtime.command({
          type: "conversation.completion.seen",
          conversationId: id,
          sequence: latest.sequence,
        })
      ).snapshot.conversationCompletions![id],
      undefined,
    );
    const old = { ...env.runtime.store.run(completed.id), id: randomUUID() };
    env.runtime.store.putRun(old);
    assert.equal(
      env.runtime.snapshot().conversationCompletions![id],
      undefined,
    );

    const unsuccessful = {
      ...old,
      id: randomUUID(),
      status: "running" as const,
    };
    env.runtime.store.putRun(unsuccessful);
    env.runtime.store.putRun({
      ...unsuccessful,
      status: "failed",
      error: "示例执行失败",
    });
    const failure = env.runtime.snapshot().conversationCompletions![id];
    assert.equal(failure.runId, unsuccessful.id);
    assert.ok(failure.sequence > latest.sequence);
  } finally {
    await env.close();
  }
});

test("发送后对话排在所属列表首位，其他条目和手动拖放可分别核对", async () => {
  const env = await environment();
  try {
    const { projectId } = await env.send({
      type: "project.create",
      name: "Field Notes",
      directories: [env.first],
    });
    const start = async (projectId: string | null, title: string) => {
      const result = await env.send({
        type: "conversation.start",
        projectId,
        text: "ordinary " + title,
      });
      await until(env.runtime, result.runId!);
      return result.conversationId!;
    };
    const displayed = (store: Store, projectId: string | null) =>
      orderSidebarEntries(
        store
          .conversations(projectId)
          .filter((record) => !record.pinnedAt && !record.archivedAt)
          .map((record) => ({ kind: "conversation", record })),
        projectId ? `conversations:${projectId}` : "conversations",
        store.organization(),
      ).map(({ record }) => record.id);
    const order = new Map<string | null, string[]>();
    const store = env.runtime.store;
    for (const group of [projectId!, null]) {
      const first = await start(group, "first");
      const second = await start(group, "second");
      const pinned = await start(group, "pinned");
      await env.send({
        type: "conversation.pin",
        conversationId: pinned,
        pinned: true,
      });
      await env.send({
        type: "organization.reorder",
        scope: "conversations",
        projectId: group ?? undefined,
        entries: [first, second].map((id) => `conversation:${id}`),
      });
      const legacy = store.conversation(second);
      store.putConversation({ ...legacy, manualOrder: undefined });
      const pinnedBefore = store.conversation(pinned);
      const latest = await start(group, "latest");
      assert.deepEqual(displayed(store, group), [latest, first, second]);
      assert.deepEqual(store.conversation(pinned), pinnedBefore);
      assert.equal(store.conversation(first).manualOrder, 0);
      assert.equal(store.conversation(second).manualOrder, undefined);
      const followUp = {
        type: "conversation.message" as const,
        conversationId: first,
        text: "ordinary follow-up",
        commandId: randomUUID(),
      };
      const resumed = await env.runtime.command(followUp);
      assert.deepEqual(displayed(store, group), [first, latest, second]);
      await until(env.runtime, resumed.runId!);
      assert.deepEqual(displayed(store, group), [first, latest, second]);
      const manual = [second, first, latest];
      await env.send({
        type: "organization.reorder",
        scope: "conversations",
        projectId: group ?? undefined,
        entries: manual.map((id) => `conversation:${id}`),
      });
      assert.equal((await env.runtime.command(followUp)).runId, resumed.runId);
      assert.deepEqual(displayed(store, group), manual);
      order.set(group, manual);
    }
    await env.send({
      type: "organization.sort",
      scope: "conversations",
      mode: "recent",
    });
    assert.equal(displayed(store, null)[0], order.get(null)![1]);
    await env.send({
      type: "organization.sort",
      scope: "conversations",
      mode: "manual",
    });
    for (const [group, ids] of order)
      assert.deepEqual(displayed(store, group), ids);
    await env.runtime.close();
    const reopened = new Store(env.database);
    try {
      for (const [group, ids] of order)
        assert.deepEqual(displayed(reopened, group), ids);
    } finally {
      reopened.close();
    }
  } finally {
    await env.close();
  }
});

test("逻辑项目支持平级多目录与共享目录，编辑不静默改变历史工作位置，第二目录资源可读", async () => {
  const env = await environment();
  try {
    const a = await env.send({
      type: "project.create",
      name: "Multi",
      directories: [env.first, env.second],
    });
    const b = await env.send({
      type: "project.create",
      name: "Shared",
      directories: [env.second],
    });
    assert.notEqual(a.projectId, b.projectId);
    const started = await env.send({
      type: "conversation.start",
      projectId: a.projectId,
      cwd: env.second,
      text: "ordinary",
    });
    const run = await until(env.runtime, started.runId!);
    assert.equal(run.cwd, env.second);
    assert.deepEqual(
      env.starts.find((value) => value.method === "thread/start")!.config[
        "sandbox_workspace_write.writable_roots"
      ],
      [env.first, env.second],
    );
    await env.send({
      type: "project.update",
      projectId: a.projectId,
      name: "Changed",
      directories: [env.first],
    });
    assert.equal(
      env.runtime.store.conversation(started.conversationId!).cwd,
      env.second,
    );
    assert.equal(env.runtime.store.run(started.runId!).cwd, env.second);
    await env.send({
      type: "project.update",
      projectId: a.projectId,
      name: "Changed",
      directories: [env.first, env.second],
    });
    await writeFile(
      path.join(env.second, "readme.md"),
      "# Second peer directory",
    );
    const resource = await env.runtime.command({
      type: "resource.open",
      projectId: a.projectId!,
      href: path.join(env.second, "readme.md"),
    });
    assert.equal(resource.resource?.kind, "markdown");
  } finally {
    await env.close();
  }
});

test("真实默认目录须明确确认，既有目录不覆盖，创建receipt及组织数据重开保持", async () => {
  const env = await environment();
  try {
    await assert.rejects(
      env.send({ type: "project.create", name: "Empty", directories: [] }),
      /确认/,
    );
    const destination = path.join(env.directory, "default", "New Project");
    const command = {
      type: "project.create",
      name: "New Project",
      directories: [],
      createDirectory: { path: destination, confirmed: true },
      commandId: randomUUID(),
    };
    const first = await env.runtime.command(command),
      second = await env.runtime.command(command);
    assert.equal(first.projectId, second.projectId);
    assert.ok((await stat(destination)).isDirectory());
    await assert.rejects(
      env.runtime.command({ ...command, commandId: randomUUID() }),
      /EEXIST/,
    );
    await env.send({
      type: "project.pin",
      projectId: first.projectId,
      pinned: true,
    });
    await env.send({
      type: "organization.sort",
      scope: "projects",
      mode: "recent",
    });
    await env.runtime.close();
    const reopened = new Runtime(new Store(env.database));
    try {
      assert.equal(reopened.snapshot().projects[0].pinnedAt != null, true);
      assert.equal(reopened.snapshot().organization!.sort.projects, "recent");
      assert.equal(reopened.snapshot().runs.length, 0);
    } finally {
      await reopened.close();
    }
  } finally {
    await env.close();
  }
});

test("迁移先确认，保留cwd与旧thread历史，新thread只承接自身交流而不承接旧项目共享背景", async () => {
  const env = await environment();
  try {
    const a = await env.send({
      type: "project.create",
      name: "A",
      directories: [env.first],
    });
    const b = await env.send({
      type: "project.create",
      name: "B",
      directories: [env.second],
    });
    const started = await env.send({
      type: "conversation.start",
      projectId: a.projectId,
      text: "ordinary original discussion",
    });
    const old = await until(env.runtime, started.runId!);
    const oldConversation = env.runtime.store.conversation(
      started.conversationId!,
    );
    const source = env.runtime.store.inputs(old.id)[0];
    env.runtime.store.putProjectContext({
      projectId: a.projectId!,
      revision: 1,
      decisions: [],
      records: [
        {
          id: randomUUID(),
          version: 1,
          revision: 1,
          projectId: a.projectId!,
          conversationId: null,
          kind: "decision",
          state: "active",
          scope: "project",
          topic: "A private background",
          body: "Never silently inject A context into B",
          source: {
            runId: old.id,
            type: "input",
            id: source.id,
            quote: source.text,
          },
          supersedes: null,
          createdAt: old.createdAt,
        },
      ],
    });
    const pending = await env.send({
      type: "conversation.assign",
      conversationId: oldConversation.id,
      projectId: b.projectId,
    });
    assert.equal(pending.assignment?.requiresConfirmation, true);
    assert.equal(
      env.runtime.store.conversation(oldConversation.id).projectId,
      a.projectId,
    );
    await env.send({
      type: "conversation.assign",
      conversationId: oldConversation.id,
      projectId: b.projectId,
      confirmed: true,
      expectedProjectId: a.projectId,
    });
    const moved = env.runtime.store.conversation(oldConversation.id);
    assert.equal(moved.cwd, env.first);
    assert.equal(moved.threadId, null);
    assert.equal(env.runtime.store.run(old.id).threadId, old.threadId);
    await assert.rejects(
      env.send({ type: "run.resume", runId: old.id }),
      /原来/,
    );
    const continued = await env.send({
      type: "conversation.message",
      conversationId: moved.id,
      text: "ordinary after moving",
    });
    const latest = await until(env.runtime, continued.runId!);
    assert.notEqual(latest.threadId, old.threadId);
    assert.equal(latest.projectId, b.projectId);
    assert.equal(latest.cwd, env.first);
    const dispatch = env.starts
      .filter((value) => value.method === "turn/start")
      .at(-1)!;
    const payload = JSON.parse(
      dispatch.input[0].text.slice(dispatch.input[0].text.indexOf("{")),
    );
    assert.equal(payload.projectContext.snapshots.length, 0);
    assert.ok(
      payload.conversationHistory.messages.some((message: { text: string }) =>
        message.text.includes("original discussion"),
      ),
    );
    assert.ok(!dispatch.input[0].text.includes("Never silently inject"));
  } finally {
    await env.close();
  }
});

test("活动执行阻止归属、删除、归档与目录修改，停止后允许移动且旧run不可重启", async () => {
  const env = await environment();
  try {
    const p = await env.send({
      type: "project.create",
      name: "A",
      directories: [env.first],
    });
    const started = await env.send({
      type: "conversation.start",
      projectId: p.projectId,
      text: "hold",
    });
    await until(
      env.runtime,
      started.runId!,
      (run) => run.status === "running" && !!run.turnId,
    );
    for (const command of [
      {
        type: "conversation.assign",
        conversationId: started.conversationId,
        projectId: null,
      },
      { type: "conversation.delete", conversationId: started.conversationId },
      { type: "project.archive", projectId: p.projectId, archived: true },
      {
        type: "project.update",
        projectId: p.projectId,
        name: "Still A",
        directories: [env.second],
      },
    ])
      await assert.rejects(env.send(command), /停止/);
    await env.send({ type: "run.pause", runId: started.runId });
    await until(env.runtime, started.runId!, (run) => run.status === "paused");
    const uncertain = env.runtime.store.run(started.runId!);
    env.runtime.store.putRun({ ...uncertain, status: "recoverable" });
    await env.send({
      type: "conversation.assign",
      conversationId: started.conversationId,
      projectId: null,
      confirmed: true,
      expectedProjectId: p.projectId,
    });
    const independentWork = await env.send({
      type: "conversation.start",
      projectId: p.projectId,
      text: "ordinary new work in original project",
    });
    await until(env.runtime, independentWork.runId!);
    await assert.rejects(
      env.send({ type: "run.resume", runId: started.runId }),
      /原来/,
    );
    assert.equal(env.runtime.snapshot().conversations[0].projectId, null);
  } finally {
    await env.close();
  }
});

test("跨组拖放校验失败整次回滚，手动排序与置顶独立保存", async () => {
  const env = await environment();
  try {
    const a = await env.send({
      type: "project.create",
      name: "A",
      directories: [env.first],
    });
    const b = await env.send({
      type: "project.create",
      name: "B",
      directories: [env.second],
    });
    const before = env.runtime.snapshot();
    await assert.rejects(
      env.send({
        type: "organization.drop",
        kind: "project",
        id: a.projectId,
        scope: "pinned",
        before: `project:${randomUUID()}`,
      }),
      /目标/,
    );
    assert.equal(
      env.runtime.snapshot().projects[0].pinnedAt,
      before.projects[0].pinnedAt,
    );
    await env.send({
      type: "project.pin",
      projectId: a.projectId,
      pinned: true,
    });
    await env.send({
      type: "project.pin",
      projectId: b.projectId,
      pinned: true,
    });
    await env.send({
      type: "organization.reorder",
      scope: "pinned",
      entries: [`project:${a.projectId}`, `project:${b.projectId}`],
    });
    assert.equal(env.runtime.snapshot().projects[0].pinnedOrder, 0);
    await assert.rejects(
      env.send({
        type: "organization.reorder",
        scope: "pinned",
        entries: [`project:${a.projectId}`, `project:${a.projectId}`],
      }),
      /排序/,
    );
  } finally {
    await env.close();
  }
});

test("项目移除仅解除归属并保留磁盘及来源，撤销仅恢复未重新使用的原成员", async () => {
  const env = await environment();
  try {
    const p = await env.send({
      type: "project.create",
      name: "A",
      directories: [env.first],
    });
    const a = await env.send({
      type: "conversation.start",
      projectId: p.projectId,
      text: "ordinary A",
    });
    await until(env.runtime, a.runId!);
    const b = await env.send({
      type: "conversation.start",
      projectId: p.projectId,
      text: "ordinary B",
    });
    await until(env.runtime, b.runId!);
    const oldB = env.runtime.store.conversation(b.conversationId!);
    await env.send({ type: "project.remove", projectId: p.projectId });
    assert.equal(env.runtime.snapshot().projects.length, 0);
    assert.ok(
      env.runtime.snapshot().conversations.every((c) => c.projectId === null),
    );
    assert.ok((await stat(env.first)).isDirectory());
    const extra = await env.send({
      type: "conversation.message",
      conversationId: a.conversationId,
      text: "ordinary new standalone work",
    });
    await until(env.runtime, extra.runId!);
    await env.send({ type: "project.restore", projectId: p.projectId });
    assert.equal(
      env.runtime.store.conversation(a.conversationId!).projectId,
      null,
    );
    assert.equal(
      env.runtime.store.conversation(b.conversationId!).projectId,
      p.projectId,
    );
    assert.equal(
      env.runtime.store.conversation(b.conversationId!).threadId,
      oldB.threadId,
    );
    await env.send({
      type: "conversation.archive",
      conversationId: b.conversationId,
      archived: true,
    });
    await assert.rejects(
      env.send({
        type: "conversation.message",
        conversationId: b.conversationId,
        text: "cannot send",
      }),
      /归档/,
    );
    await env.send({
      type: "conversation.archive",
      conversationId: b.conversationId,
      archived: false,
    });
    await env.send({
      type: "conversation.delete",
      conversationId: b.conversationId,
    });
    assert.ok(
      !env.runtime
        .snapshot()
        .conversations.some((c) => c.id === b.conversationId),
    );
    await env.send({
      type: "conversation.restore",
      conversationId: b.conversationId,
    });
    assert.ok(
      env.runtime
        .snapshot()
        .conversations.some((c) => c.id === b.conversationId),
    );
    assert.ok(
      env.runtime.store.runsByConversation(b.conversationId!).length > 0,
    );
  } finally {
    await env.close();
  }
});

test("已删除对话的原项目后来移除，恢复只保留自身历史并重新隔离，不复活旧项目或执行", async () => {
  const env = await environment();
  try {
    const project = await env.send({
      type: "project.create",
      name: "Original",
      directories: [env.first],
    });
    const started = await env.send({
      type: "conversation.start",
      projectId: project.projectId,
      text: "ordinary retained history",
    });
    const original = await until(env.runtime, started.runId!);
    await env.send({
      type: "conversation.delete",
      conversationId: started.conversationId,
    });
    await env.send({ type: "project.remove", projectId: project.projectId });
    await env.send({
      type: "conversation.restore",
      conversationId: started.conversationId,
    });
    const restored = env.runtime.store.conversation(started.conversationId!);
    assert.equal(restored.projectId, null);
    assert.equal(restored.threadId, null);
    assert.equal(restored.cwd, env.first);
    assert.equal(env.runtime.snapshot().projects.length, 0);
    assert.equal(
      env.runtime.store.run(original.id).threadId,
      original.threadId,
    );
    await assert.rejects(
      env.send({ type: "run.resume", runId: original.id }),
      /原来/,
    );
    assert.equal(env.runtime.snapshot().runs.length, 1);
  } finally {
    await env.close();
  }
});
