import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import {
  writeFileSync,
  appendFileSync,
  existsSync,
  readFileSync,
} from "node:fs";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { Store } from "../packages/engine/src/store.ts";

interface Dispatch {
  threadId: string;
  turnId: string;
  done?: boolean;
  input: {
    workingDirectory: string;
    projectDirectories: string[];
    revision: number;
    projectContext: { runId: string; revision: number };
    delegation: {
      availableInputs: {
        id: string;
        type: "input";
        runId: string;
        quote: string;
      }[];
    };
    collaboration?: {
      agentId: string;
      parentAgentId?: string;
      attemptId: string;
      phase: string;
      access: string;
      outputFiles?: string[];
      tasks: {
        key: string;
        delivery?: { status: string; candidateDirectory?: string };
      }[];
    };
  };
}
interface ToolReply {
  success: boolean;
  contentItems: { text: string }[];
}

// Control acceptance and terminal notifications independently. An interrupt
// request may succeed long before we know the native execution has stopped.
class ManualClient extends CodexRPC {
  starts: Dispatch[] = [];
  interrupts: string[] = [];
  startResponse?: Promise<void>;
  interjectionReceipt?: { turnId?: string };
  peak = 0;
  private replies = new Map<string, (result: ToolReply) => void>();
  constructor(
    readonly writeLog: string,
    readonly foreign = false,
  ) {
    super(process.execPath, []);
  }
  override async connect() {}
  override async request<T = unknown>(method: string, raw: unknown) {
    const p = raw as Record<string, unknown>;
    let result: unknown = {};
    if (method === "account/read")
      result = { account: { type: "chatgpt" }, requiresOpenaiAuth: false };
    if (method === "config/read")
      result = {
        config: {
          sandbox_mode: "workspace-write",
          approval_policy: "on-request",
        },
      };
    if (method === "configRequirements/read") result = { requirements: null };
    if (method === "permissions/read" && this.foreign)
      result = {
        policy: {
          toolId: "claude",
          nativeMode: "default",
          readOnly: false,
          sandbox: { type: "externalSandbox" },
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
        },
        requirements: { allowedNativeModes: ["default"] },
      };
    if (method === "thread/start" || method === "thread/resume")
      result = {
        thread: {
          id: p.threadId ?? (this.foreign ? "claude:" : "") + randomUUID(),
          turns: [],
          status: { type: "idle" },
        },
        ...(this.foreign
          ? {
              toolId: "claude",
              nativeMode: "default",
              readOnly: p.readOnly === true,
            }
          : {}),
        sandbox: this.foreign
          ? { type: "externalSandbox" }
          : {
              type: p.sandbox === "read-only" ? "readOnly" : "workspaceWrite",
              writableRoots: [p.cwd],
              excludeTmpdirEnvVar:
                (p.config as Record<string, unknown>)?.[
                  "sandbox_workspace_write.exclude_tmpdir_env_var"
                ] === true,
              excludeSlashTmp:
                (p.config as Record<string, unknown>)?.[
                  "sandbox_workspace_write.exclude_slash_tmp"
                ] === true,
              networkAccess: true,
            },
        approvalPolicy: p.approvalPolicy ?? "on-request",
        approvalsReviewer: "user",
      };
    if (method === "turn/start") {
      const text = (p.input as { text: string }[])[0].text;
      const turn = { id: randomUUID(), status: "inProgress" };
      const start: Dispatch = {
        threadId: String(p.threadId),
        turnId: turn.id,
        input: JSON.parse(text.slice(text.indexOf("{"))),
      };
      this.starts.push(start);
      this.peak = Math.max(
        this.peak,
        this.startedChildren().filter((d) => !d.done).length,
      );
      const task = start.input.collaboration;
      if (
        task?.parentAgentId &&
        task.access === "write" &&
        !task.outputFiles &&
        task.phase === "execute"
      )
        appendFileSync(this.writeLog, "sent\n");
      this.emit("notification", {
        method: "turn/started",
        params: { threadId: p.threadId, turn },
      });
      if (this.startResponse) await this.startResponse;
      result = { turn };
    }
    if (method === "turn/interrupt") this.interrupts.push(String(p.turnId));
    if (method === "turn/steer") {
      if (!this.interjectionReceipt) throw Error("Interjection not available");
      result = this.interjectionReceipt;
    }
    return result as T;
  }
  startedChildren() {
    return this.starts.filter((d) => d.input.collaboration?.parentAgentId);
  }
  override respond(id: string | number, result: unknown) {
    const reply = this.replies.get(String(id))!;
    this.replies.delete(String(id));
    reply(result as ToolReply);
  }
  async toolReply(d: Dispatch, tool: string, args: unknown) {
    const id = randomUUID();
    const response = new Promise<ToolReply>((resolve) =>
      this.replies.set(id, resolve),
    );
    this.emit("request", {
      id,
      method: "item/tool/call",
      params: {
        threadId: d.threadId,
        turnId: d.turnId,
        itemId: id,
        tool,
        arguments: args,
      },
    });
    return response;
  }
  async tool(d: Dispatch, tool: string, args: unknown) {
    const reply = await this.toolReply(d, tool, args);
    assert.ok(reply.success, reply.contentItems[0].text);
    return reply.contentItems[0].text;
  }
  async delegate(
    d: Dispatch,
    tasks: {
      key: string;
      dependsOn?: string[];
      access?: "write";
      outputFiles?: string[];
      roleId?: string;
    }[],
  ) {
    const { revision, projectContext, delegation } = d.input;
    await this.tool(d, "selfme_agents_delegate", {
      basisRunRevision: revision,
      basisProjectRevision: projectContext.revision,
      tasks: tasks.map((task) => ({
        title: task.key,
        task: "复查 " + task.key + " 的数据",
        access: "read",
        verification: "核对入库记录",
        sources: [delegation.availableInputs.at(-1)],
        ...task,
      })),
    });
  }
  finish(d: Dispatch, status = "completed") {
    d.done = true;
    this.emit("notification", {
      method: "turn/completed",
      params: {
        threadId: d.threadId,
        turn: {
          id: d.turnId,
          status,
          items: [{ id: randomUUID(), type: "agentMessage", text: "已检查。" }],
        },
      },
    });
  }
  async report(d: Dispatch) {
    const { agentId, attemptId } = d.input.collaboration!;
    const id = randomUUID(),
      quote = "实际记录与预期一致";
    this.emit("notification", {
      method: "item/completed",
      params: {
        threadId: d.threadId,
        turnId: d.turnId,
        item: {
          id,
          type: "commandExecution",
          command: "node check.mjs",
          status: "completed",
          exitCode: 0,
          aggregatedOutput: quote,
        },
      },
    });
    await this.tool(d, "selfme_agent_result", {
      agentId,
      attemptId,
      summary: quote,
      outcome: "succeeded",
      assessments: [
        {
          agentId,
          verdict: "met",
          evidenceIds: [id],
          finding: quote,
          limitations: "仅核对当前批次",
        },
      ],
      evidence: [
        { type: "item", id, runId: d.input.projectContext.runId, quote },
      ],
    });
    this.finish(d);
  }
}

async function until(check: () => boolean) {
  const deadline = Date.now() + 4000;
  while (!check()) {
    assert.ok(Date.now() < deadline, "Timed out waiting for " + check);
    await delay(5);
  }
}

async function setup(t: TestContext, concurrent = 4, mixed = false) {
  const dir = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-admission-")),
  );
  const cwd = path.join(dir, "archive");
  await mkdir(cwd);
  const client = new ManualClient(path.join(cwd, "writes"));
  const foreign = new ManualClient(client.writeLog, true);
  const open = () =>
    new Runtime(new Store(path.join(dir, "state.sqlite")), {
      client,
      ...(mixed
        ? {
            claudeClient: foreign,
            claudeToolInfo: { path: process.execPath, version: "manual" },
          }
        : {}),
      toolInfo: { path: process.execPath, version: "manual" },
      discussionIntakeTimeoutMs: 50,
      collaborationLimits: { concurrent },
    });
  let runtime = open();
  t.after(async () => {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  });
  await runtime.connect();
  if (mixed) await runtime.connect("claude");
  const { projectId } = await runtime.command({
    type: "project.add",
    path: cwd,
  });
  const { runId } = await runtime.command({
    type: "conversation.start",
    projectId,
    text: "核实馆藏目录的入库记录。",
    ...(mixed
      ? {
          expertIds: ["verification"],
          expertToolOverrides: { verification: "claude" },
        }
      : {}),
    commandId: randomUUID(),
  });
  await until(() => !!client.starts.length);
  const children = () =>
    runtime.collaboration.list(runId!).filter((a) => a.parentId);
  const agent = (key: string) => children().find((a) => a.key === key)!;
  const dispatch = (key: string) =>
    client
      .startedChildren()
      .findLast((d) => d.input.collaboration!.agentId === agent(key).id)!;
  return {
    client,
    foreign,
    root: client.starts[0],
    get runtime() {
      return runtime;
    },
    get service() {
      return runtime.collaboration;
    },
    agent,
    dispatch,
    status: () => runtime.store.run(runId!).status,
    run: (key: string) => runtime.store.findRun(agent(key).executionRunId),
    messages: () => runtime.collaboration.messages(runId!),
    command: (type: string, key?: string) =>
      runtime.command({
        type,
        runId,
        commandId: randomUUID(),
        ...(key ? { agentId: agent(key).id } : {}),
      }),
    async reopen() {
      await runtime.close();
      runtime = open();
      await runtime.connect();
    },
  };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

async function sendWrite(f: Fixture, from: Dispatch, key: string) {
  await f.client.delegate(from, [{ key, access: "write" }]);
  f.client.finish(from);
  await until(() => !!f.dispatch(key));
  return f.dispatch(key);
}

async function join(f: Fixture, text: string) {
  const runId = f.root.input.projectContext.runId;
  const inputId = randomUUID();
  await f.runtime.command({
    type: "conversation.message.queue",
    conversationId: f.runtime.store.run(runId).conversationId,
    afterRunId: runId,
    commandId: inputId,
    text,
    draft: { text },
  });
  await f.runtime.command({
    type: "conversation.message.route",
    runId,
    inputId,
    action: "join",
    commandId: randomUUID(),
  });
  return inputId;
}

test("an unconfirmed interjection cannot release the coordinator's staged write", async (t) => {
  const f = await setup(t, 1);
  await f.client.delegate(f.root, [{ key: "archive", access: "write" }]);
  assert.equal(f.agent("archive").status, "proposed");
  f.client.interjectionReceipt = {};
  const inputId = await join(f, "请先核实缺失条目，暂缓归档。");
  const receipt = () => f.runtime.store.pendingRunningMessage(inputId)?.state;
  await until(() => receipt() === "adjustment-unconfirmed");
  f.client.finish(f.root);
  await until(
    () =>
      ["cancelled", "stale"].includes(f.agent("archive").status) ||
      f.client.startedChildren().length > 0,
  );
  await until(() => f.status() === "recoverable");
  for (const restart of [false, true]) {
    if (restart) await f.reopen();
    assert.equal(existsSync(f.client.writeLog), false);
    assert.equal(f.client.startedChildren().length, 0);
    assert.ok(["cancelled", "stale"].includes(f.agent("archive").status));
    assert.equal(f.run("archive"), undefined);
    assert.equal(receipt(), "adjustment-unconfirmed");
    assert.equal(f.runtime.store.input(inputId), null);
  }
});

test("joining the coordinator invalidates an older worker's authority to delegate new writes", async (t) => {
  const f = await setup(t, 1);
  const worker = await sendWrite(f, f.root, "publisher");
  const inputId = await join(f, "先复查馆藏目录，等核对完再整理新的批次。");
  assert.equal(f.runtime.store.input(inputId)?.delivery, "queued");
  await assert.rejects(
    f.client.delegate(worker, [{ key: "old-batch", access: "write" }]),
    /stale-basis/,
  );
  await f.client.report(worker);
  await until(() => f.dispatch("publisher") !== worker);
  const check = f.dispatch("publisher");
  assert.equal(check.input.collaboration?.phase, "reconcile");
  await assert.rejects(
    f.client.delegate(check, [{ key: "escalation", access: "write" }]),
    /只读/,
  );
  await f.client.report(check);
  await until(() => f.runtime.store.input(inputId)?.delivery === "delivered");
  const coordinator = f.client.starts.at(-1)!;
  assert.equal(coordinator.input.revision, 2);
  assert.equal(readFileSync(f.client.writeLog, "utf8"), "sent\n");
  const fresh = await sendWrite(f, coordinator, "new-batch");
  assert.equal(f.agent("new-batch").basis.runRevision, 2);
  assert.equal(fresh.input.collaboration?.phase, "execute");
  assert.equal(readFileSync(f.client.writeLog, "utf8"), "sent\nsent\n");
});

test("a change to a waiting parent invalidates staged and new descendant writes until the parent re-evaluates", async (t) => {
  const f = await setup(t, 1);
  const editor = await sendWrite(f, f.root, "editor");
  const operator = await sendWrite(f, editor, "operator");
  await f.client.delegate(operator, [{ key: "staged", access: "write" }]);
  const messageId = randomUUID();
  await f.runtime.command({
    type: "agent.message",
    runId: f.root.input.projectContext.runId,
    agentId: f.agent("editor").id,
    commandId: messageId,
    text: "请先核对原始记录，再决定如何调整。",
  });
  assert.equal(f.run("editor")?.revision, 2);
  await assert.rejects(
    f.client.delegate(operator, [{ key: "later", access: "write" }]),
    /stale-basis/,
  );
  f.client.finish(operator);
  await until(() => f.dispatch("operator") !== operator);
  assert.equal(f.agent("staged").status, "stale");
  assert.equal(f.run("staged"), undefined);
  const check = f.dispatch("operator");
  assert.equal(check.input.collaboration?.phase, "reconcile");
  assert.ok(!JSON.stringify(check.input).includes(messageId));
  assert.equal(readFileSync(f.client.writeLog, "utf8"), "sent\nsent\n");
  await f.client.report(check);
  await until(() => f.dispatch("editor") !== editor);
  assert.equal(f.agent("operator").attempts.length, 2);
  assert.equal(f.agent("operator").status, "completed");
  assert.equal(f.runtime.store.input(messageId)?.delivery, "delivered");
  assert.equal(f.dispatch("editor").input.revision, 2);
  assert.equal(readFileSync(f.client.writeLog, "utf8"), "sent\nsent\nsent\n");
  await sendWrite(f, f.dispatch("editor"), "approved");
  assert.equal(f.agent("approved").parentRevision, 2);
  assert.equal(
    readFileSync(f.client.writeLog, "utf8"),
    "sent\nsent\nsent\nsent\n",
  );
});

test("a committed descendant also rechecks its ancestors before using a reconciled dependency", async (t) => {
  const f = await setup(t, 1);
  const editor = await sendWrite(f, f.root, "editor");
  const operator = await sendWrite(f, editor, "operator");
  await f.client.delegate(operator, [
    { key: "audit" },
    { key: "publish", access: "write", dependsOn: ["audit"] },
  ]);
  f.client.finish(operator);
  await until(() => !!f.dispatch("audit"));
  const audit = f.dispatch("audit");
  assert.equal(f.agent("publish").status, "queued");
  await f.runtime.command({
    type: "agent.message",
    runId: f.root.input.projectContext.runId,
    agentId: f.agent("editor").id,
    commandId: randomUUID(),
    text: "Revisit the last two entries before submission.",
  });
  await f.client.report(audit);
  await until(() => f.dispatch("audit") !== audit);
  assert.equal(f.dispatch("audit").input.collaboration?.phase, "reconcile");
  await f.client.report(f.dispatch("audit"));
  await until(() => f.dispatch("operator") !== operator);
  assert.ok(f.service.validDelivery(f.agent("audit")));
  assert.equal(f.agent("publish").status, "stale");
  assert.equal(f.run("publish"), undefined);
  const check = f.dispatch("operator");
  assert.equal(check.input.collaboration?.phase, "reconcile");
  assert.equal(readFileSync(f.client.writeLog, "utf8"), "sent\nsent\n");
  await f.client.report(check);
  await until(() => f.dispatch("editor") !== editor);
  assert.equal(f.dispatch("editor").input.revision, 2);
});

for (const position of ["first", "last"])
  test(`an absent queued run (${position}) does not block peer interrupts or allow early recovery`, async (t) => {
    const f = await setup(t);
    const queue = { key: "queue", dependsOn: ["catalog"] };
    const active = ["catalog", "origin", "format", "dates"].map((key) => ({
      key,
    }));
    await f.client.delegate(
      f.root,
      position === "first" ? [queue, ...active] : [...active, queue],
    );
    f.client.finish(f.root);
    await until(() => f.client.startedChildren().length === 4);
    assert.equal(f.run("queue"), undefined);
    f.client.finish(f.dispatch("catalog"), "failed");
    const peers = ["format", "origin", "dates"].map(f.dispatch);
    await until(
      () =>
        f.client.interrupts.length === peers.length ||
        f.status() === "recoverable",
    );
    assert.deepEqual(
      f.client.interrupts.toSorted(),
      peers.map((d) => d.turnId).sort(),
    );
    assert.equal(f.status(), "pausing");
    f.client.finish(peers[2], "interrupted");
    f.client.finish(peers[1], "interrupted");
    await until(
      () =>
        f.run("dates")?.status === "paused" &&
        f.run("origin")?.status === "paused",
    );
    await assert.rejects(f.command("run.resume"));
    f.client.finish(peers[0], "interrupted");
    await until(() => f.status() === "recoverable");
    for (const key of ["catalog", "format", "origin", "dates"]) {
      assert.equal(f.agent(key).attempts.at(-1)?.state, "unknown");
      assert.equal(f.agent(key).phase, "reconcile");
      assert.ok(!["running", "pausing"].includes(f.run(key)!.status));
    }
    await f.command("run.resume");
    await until(() => f.client.startedChildren().length === 8);
    assert.ok(
      f.client
        .startedChildren()
        .slice(4)
        .every((d) => d.input.collaboration?.phase === "reconcile"),
    );
    assert.equal(f.client.peak, 4);
  });

for (const restart of [false, true])
  test(`an interrupted proposal and its message stay uncommitted after ${restart ? "restart" : "resume"}`, async (t) => {
    const f = await setup(t);
    await f.client.delegate(f.root, [{ key: "export", access: "write" }]);
    await f.client.tool(f.root, "selfme_agent_message", {
      key: "instruction",
      kind: "instruction",
      to: f.agent("export").id,
      text: "仅导出原件。",
    });
    await f.command("run.pause");
    f.client.finish(f.root, "interrupted");
    await until(() => f.status() === "paused");
    assert.equal(f.agent("export").status, "cancelled");
    if (restart) {
      // Simulate a database written by a version that paused proposals
      // without committing them. No acceptance event exists for this one.
      f.service.setStatus(f.agent("export").id, "paused");
      await f.reopen();
    }
    await f.command("run.resume");
    await until(() => f.client.starts.length >= 2);
    assert.equal(f.agent("export").status, "cancelled");
    assert.equal(f.messages()[0].state, "cancelled");
    assert.equal(f.run("export"), undefined);
    assert.equal(existsSync(f.client.writeLog), false);
    assert.equal(
      f.client.starts[1].input.projectContext.runId,
      f.root.input.projectContext.runId,
    );
  });

for (const sent of [false, true])
  test(`restart distinguishes ${sent ? "unacknowledged dispatch" : "local preparation"} from a committed queue entry`, async (t) => {
    const f = await setup(t, 1);
    await f.client.delegate(f.root, [
      { key: "export", access: "write" },
      { key: "archive", access: "write", dependsOn: ["export"] },
    ]);
    const rootId = f.root.input.projectContext.runId;
    // Simulate process loss on either side of the last durable check,
    // before a native turn id or a terminal notification is available.
    f.service.commit(rootId, f.root.turnId, true);
    const run = f.service.createRun(f.service.ready(rootId)[0]);
    f.service.start(run.id);
    if (sent) {
      assert.equal(f.service.readyToSend(run.id), true);
      appendFileSync(f.client.writeLog, "sent\n");
    }
    await f.reopen();
    assert.equal(f.agent("archive").status, "paused");
    await f.command("run.resume");
    await until(() => !!f.dispatch("export"));
    assert.equal(
      f.dispatch("export").input.collaboration!.phase,
      sent ? "reconcile" : "execute",
    );
    assert.equal(readFileSync(f.client.writeLog, "utf8"), "sent\n");
    assert.equal(f.run("archive"), undefined);
    await f.client.report(f.dispatch("export"));
    await until(() => !!f.dispatch("archive"));
    assert.equal(f.dispatch("archive").input.collaboration!.phase, "execute");
    assert.equal(readFileSync(f.client.writeLog, "utf8"), "sent\nsent\n");
    assert.equal(f.client.peak, 1);
  });

test("a disconnected coordinator and worker keep uncommitted descendants out of recovery", async (t) => {
  const f = await setup(t, 1);
  await f.client.delegate(f.root, [{ key: "stock", access: "write" }]);
  f.client.finish(f.root);
  await until(() => !!f.dispatch("stock"));
  const stock = f.dispatch("stock");
  await f.client.delegate(stock, [{ key: "labels", access: "write" }]);
  f.client.emit("disconnected", new Error("Transport closed"));
  await until(() => f.status() === "recoverable");
  assert.equal(f.agent("labels").status, "cancelled");
  assert.equal(f.agent("stock").attempts[0].state, "unknown");
  await f.reopen();
  await f.command("run.resume");
  await until(() => f.client.startedChildren().length === 2);
  assert.equal(f.dispatch("stock").input.collaboration!.phase, "reconcile");
  assert.equal(f.run("labels"), undefined);
  assert.equal(readFileSync(f.client.writeLog, "utf8"), "sent\n");
});

test("dropping the coordinator adapter stops a peer on another adapter before recovery", async (t) => {
  const f = await setup(t, 2, true);
  await f.client.delegate(f.root, [
    { key: "catalog" },
    { key: "review", roleId: "verification" },
  ]);
  f.client.finish(f.root);
  await until(
    () => !!f.dispatch("catalog") && f.foreign.startedChildren().length === 1,
  );
  const review = f.foreign.startedChildren()[0];
  f.client.emit("disconnected", new Error("Transport closed"));
  await until(
    () => f.foreign.interrupts.length > 0 || f.status() === "recoverable",
  );
  assert.deepEqual(f.foreign.interrupts, [review.turnId]);
  assert.equal(f.status(), "pausing");
  f.foreign.finish(review, "interrupted");
  await until(() => f.status() === "recoverable");
  assert.equal(f.run("review")?.status, "paused");
  assert.equal(f.agent("review").phase, "reconcile");
});

test("a pending interrupt holds its slot and an individual resume competes with queued work", async (t) => {
  const f = await setup(t, 2);
  await f.client.delegate(f.root, [
    { key: "region" },
    { key: "title" },
    { key: "period" },
  ]);
  f.client.finish(f.root);
  await until(() => f.client.startedChildren().length === 2);
  const original = f.dispatch("region");
  await f.command("agent.pause", "region");
  assert.deepEqual(f.client.interrupts, [original.turnId]);
  await delay(50);
  assert.equal(f.run("period"), undefined);
  f.client.finish(original, "interrupted");
  await until(() => !!f.dispatch("period"));
  await f.command("agent.resume", "region");
  await delay(50);
  assert.equal(f.dispatch("region"), original);
  await f.client.report(f.dispatch("period"));
  await until(() => f.dispatch("region") !== original);
  assert.equal(f.dispatch("region").input.collaboration!.phase, "reconcile");
  f.client.emit("notification", {
    method: "turn/started",
    params: {
      threadId: original.threadId,
      turn: { id: original.turnId, status: "inProgress" },
    },
  });
  f.client.finish(original, "interrupted");
  assert.equal(f.run("region")?.turnId, f.dispatch("region").turnId);
  assert.equal(f.run("region")?.status, "running");
  assert.equal(f.client.peak, 2);
});

test("a late start response cannot interrupt the same native turn twice", async (t) => {
  const f = await setup(t);
  await f.client.delegate(f.root, [{ key: "publisher" }]);
  const response = Promise.withResolvers<void>();
  f.client.startResponse = response.promise;
  f.client.finish(f.root);
  try {
    await until(() => !!f.dispatch("publisher"));
    await f.command("run.pause");
  } finally {
    response.resolve();
  }
  const started = f.dispatch("publisher");
  await delay(25);
  assert.deepEqual(f.client.interrupts, [started.turnId]);
  f.client.finish(started, "interrupted");
  await until(() => f.status() === "paused");
});

test("a parent returning from nested work must acquire a new slot", async (t) => {
  const f = await setup(t, 2);
  await f.client.delegate(f.root, [{ key: "source" }, { key: "provider" }]);
  f.client.finish(f.root);
  await until(() => f.client.startedChildren().length === 2);
  const parent = f.dispatch("source");
  await f.client.delegate(parent, [{ key: "ledger" }]);
  f.client.finish(parent);
  await until(() => !!f.dispatch("ledger"));
  const provider = f.dispatch("provider");
  await f.client.delegate(provider, [{ key: "invoice" }, { key: "receipt" }]);
  f.client.finish(provider);
  await until(() => !!f.dispatch("invoice"));
  await f.client.report(f.dispatch("ledger"));
  await until(() => f.client.startedChildren().length >= 5);
  await delay(50);
  assert.equal(f.client.peak, 2);
  await f.client.report(f.dispatch("invoice"));
  await until(() => !!f.dispatch("receipt") && f.dispatch("source") !== parent);
  await f.client.report(f.dispatch("source"));
  await f.client.report(f.dispatch("receipt"));
  await until(() => f.dispatch("provider") !== provider);
  await f.client.report(f.dispatch("provider"));
  await until(
    () =>
      f.client.starts.at(-1)?.input.projectContext.runId ===
      f.root.input.projectContext.runId,
  );
  assert.equal(f.client.peak, 2);
});

test("answers to a paused member stay with that member and a closed member's old question cannot target the lead", async (t) => {
  const f = await setup(t, 2);
  await f.client.delegate(f.root, [{ key: "research" }, { key: "survey" }]);
  f.client.finish(f.root);
  await until(() => f.client.startedChildren().length === 2);
  const research = f.dispatch("research");
  const runId = research.input.projectContext.runId;
  const leadId = f.root.input.projectContext.runId;
  f.client.emit("notification", {
    method: "item/completed",
    params: {
      threadId: research.threadId,
      turnId: research.turnId,
      item: {
        id: randomUUID(),
        type: "agentMessage",
        text: "Reviewing the incoming records.",
        status: "completed",
        questions: [
          { title: "Which archive?", options: [] },
          { title: "Which folder?", options: [] },
        ],
      },
    },
  });
  const [first, second] = f.run("research")!.userQuestions!;
  await f.command("agent.pause", "research");
  f.client.finish(research, "interrupted");
  await until(() => f.run("research")?.status === "paused");
  const commandId = randomUUID(),
    text = "PRIVATE_ARCHIVE_" + randomUUID();
  const answer = {
    type: "user-question.answer",
    runId,
    questionId: first.id,
    text,
    commandId,
  } as const;
  const saved = await f.runtime.command(answer);
  assert.equal(saved.runId, runId);
  assert.equal(f.runtime.store.input(commandId)?.runId, runId);
  assert.equal(f.runtime.store.input(commandId)?.delivery, "queued");
  assert.equal(f.run("research")?.status, "paused");
  assert.equal(f.client.starts.length, 3);
  assert.ok(
    !f.runtime.store.inputs(leadId).some((input) => input.id === commandId),
  );
  await f.command("agent.resume", "research");
  await until(() => f.dispatch("research") !== research);
  const resumed = f.dispatch("research");
  const frame = resumed.input as Dispatch["input"] & {
    userQuestions: { id: string; answer: string | null }[];
  };
  assert.equal(
    frame.userQuestions.find((q) => q.id === first.id)?.answer,
    text,
  );
  assert.equal(f.runtime.store.input(commandId)?.delivery, "delivered");
  assert.ok(
    !f.service
      .delegationContext(runId)
      .availableInputs.some((source) => source.id === commandId),
  );
  await f.client.report(resumed);
  await until(() => f.agent("research").status === "completed");
  const late = randomUUID();
  await assert.rejects(
    f.runtime.command({ ...answer, questionId: second.id, commandId: late }),
    /结束|已变化/,
  );
  assert.equal(f.runtime.store.input(late), null);
  await f.client.report(f.dispatch("survey"));
  await until(
    () => f.client.starts.at(-1)?.input.projectContext.runId === leadId,
  );
  assert.ok(!JSON.stringify(f.client.starts.at(-1)!.input).includes(text));
});

test("native source paging returns the exact delegation and a queued directed note can only be delivered through its mailbox", async (t) => {
  const f = await setup(t, 2);
  const original = f.root.input.delegation.availableInputs.at(-1)!;
  const quote = "馆藏目录";
  assert.ok(original.quote.includes(quote));
  const request = structuredClone(f.root);
  request.input.delegation.availableInputs.at(-1)!.quote = quote;
  await f.client.delegate(request, [{ key: "first" }, { key: "second" }]);
  f.client.finish(f.root);
  await until(() => f.client.startedChildren().length === 2);
  const first = f.dispatch("first"),
    second = f.dispatch("second");
  const args = {
    runId: original.runId,
    id: original.id,
    type: "input",
    offset: 0,
    limit: 100,
  };
  const page = JSON.parse(
    await f.client.tool(first, "selfme_context_source", args),
  );
  assert.equal(page.text, quote);
  assert.equal(page.excerpt, true);
  const commandId = randomUUID(),
    text = "DIRECTED_" + randomUUID();
  await f.runtime.command({
    type: "agent.message",
    runId: original.runId,
    agentId: f.agent("first").id,
    commandId,
    text,
  });
  const input = f.runtime.store.input(commandId)!;
  assert.equal(input.delivery, "queued");
  const directed = { ...args, id: commandId, runId: input.runId };
  const state = await f.client.tool(first, "selfme_project_state", {});
  assert.ok(!state.includes(text));
  await assert.rejects(
    f.client.tool(first, "selfme_context_source", directed),
    /范围/,
  );
  await assert.rejects(
    f.client.tool(second, "selfme_context_source", directed),
    /范围/,
  );
  const result = await f.client.tool(first, "selfme_agents_state", {
    messageId: commandId + ":" + f.agent("first").id,
  });
  assert.ok(result.includes(text));
  assert.equal(f.runtime.store.input(commandId)?.delivery, "delivered");
  assert.equal(
    JSON.parse(await f.client.tool(first, "selfme_context_source", directed))
      .text,
    text,
  );
  await assert.rejects(
    f.client.tool(second, "selfme_context_source", directed),
    /范围/,
  );
});

const outputTask = (key: string, ...outputFiles: string[]) => ({
  key,
  access: "write" as const,
  outputFiles,
});
test("parallel file assignments work in separate snapshots and publish exactly once before dependent reads", async (t) => {
  const f = await setup(t);
  const cwd = path.dirname(f.client.writeLog);
  writeFileSync(path.join(cwd, "ledger.ts"), "draft unsaved in git");
  writeFileSync(path.join(cwd, ".env"), "excluded");
  await f.client.delegate(f.root, [
    outputTask("code", "ledger.ts"),
    outputTask("doc", "note.txt"),
    { key: "review", dependsOn: ["code", "doc"] },
  ]);
  f.client.finish(f.root);
  await until(() => f.client.startedChildren().length === 2);
  assert.equal(f.client.peak, 2);
  const code = f.dispatch("code"),
    doc = f.dispatch("doc");
  const a = code.input.workingDirectory,
    b = doc.input.workingDirectory;
  assert.equal(new Set([a, b, cwd]).size, 3);
  assert.deepEqual(code.input.projectDirectories, [a]);
  assert.deepEqual(doc.input.projectDirectories, [b]);
  assert.equal(existsSync(path.join(b, ".env")), false);
  assert.deepEqual(code.input.collaboration!.outputFiles, ["ledger.ts"]);
  assert.equal(
    readFileSync(path.join(a, "ledger.ts"), "utf8"),
    "draft unsaved in git",
  );
  await assert.rejects(f.client.tool(doc, "selfme_browser", {}));
  writeFileSync(path.join(a, "ledger.ts"), "change");
  writeFileSync(path.join(b, "note.txt"), "new");
  assert.equal(
    readFileSync(path.join(b, "ledger.ts"), "utf8"),
    "draft unsaved in git",
  );
  assert.equal(existsSync(path.join(cwd, "note.txt")), false);
  await Promise.all([f.client.report(code), f.client.report(doc)]);
  await until(
    () =>
      !!f.dispatch("review") ||
      ["code", "doc"].some((k) => f.agent(k).status === "blocked"),
  );
  for (const key of ["code", "doc"]) {
    const task = f.agent(key);
    assert.equal(task.workspace!.status, "merged", task.reason ?? "");
    assert.equal(f.service.validDelivery(task), true);
  }
  await until(() => !!f.dispatch("review"));
  assert.equal(f.dispatch("review").input.workingDirectory, cwd);
  assert.equal(readFileSync(path.join(cwd, "ledger.ts"), "utf8"), "change");
  assert.equal(readFileSync(path.join(cwd, "note.txt"), "utf8"), "new");
  writeFileSync(path.join(cwd, "ledger.ts"), "human");
  f.client.finish(code);
  await f.client.report(f.dispatch("review"));
  await until(
    () => !f.dispatch("review") || f.agent("review").status === "completed",
  );
  await f.reopen();
  assert.equal(readFileSync(path.join(cwd, "ledger.ts"), "utf8"), "human");
  assert.equal(f.agent("code").attempts.length, 1);
});

test("rejected overlapping scopes are atomic, a declared dependency instead snapshots the previous delivery", async (t) => {
  const f = await setup(t);
  await assert.rejects(
    f.client.delegate(f.root, [
      outputTask("first", "doc.txt"),
      outputTask("second", "DOC.txt"),
    ]),
    /dependsOn/,
  );
  assert.equal(
    f.service.list(f.root.input.projectContext.runId).filter((t) => t.parentId)
      .length,
    0,
  );
  await f.client.delegate(f.root, [
    outputTask("first", "doc.txt"),
    { ...outputTask("second", "doc.txt"), dependsOn: ["first"] },
  ]);
  f.client.finish(f.root);
  await until(() => !!f.dispatch("first"));
  assert.equal(f.dispatch("second"), undefined);
  writeFileSync(
    path.join(f.dispatch("first").input.workingDirectory, "doc.txt"),
    "one",
  );
  await f.client.report(f.dispatch("first"));
  await until(() => !!f.dispatch("second"));
  const file = path.join(
    f.dispatch("second").input.workingDirectory,
    "doc.txt",
  );
  assert.equal(readFileSync(file, "utf8"), "one");
  writeFileSync(file, "two");
  await f.client.report(f.dispatch("second"));
  await until(() => f.agent("second").status === "completed");
  assert.equal(
    readFileSync(path.join(path.dirname(f.client.writeLog), "doc.txt"), "utf8"),
    "two",
  );
});

for (const problem of [
  "out-of-scope",
  "user-edit",
  "dependency-edit",
  "missing",
] as const)
  test(
    "a successful CLI report cannot publish a " +
      problem +
      " delivery and the candidate survives restart",
    async (t) => {
      const f = await setup(t);
      const cwd = path.dirname(f.client.writeLog);
      writeFileSync(path.join(cwd, "original.txt"), "before");
      await f.client.delegate(f.root, [
        outputTask("author", "draft.txt", "chart.bin"),
        { key: "review", dependsOn: ["author"] },
      ]);
      f.client.finish(f.root);
      await until(() => !!f.dispatch("author"));
      const worker = f.dispatch("author"),
        copy = worker.input.workingDirectory;
      writeFileSync(path.join(copy, "draft.txt"), "candidate");
      if (problem !== "missing")
        writeFileSync(path.join(copy, "chart.bin"), Buffer.from([0, 255]));
      if (problem === "user-edit")
        writeFileSync(path.join(cwd, "chart.bin"), "from user");
      if (problem === "out-of-scope")
        writeFileSync(path.join(copy, "original.txt"), "outside");
      if (problem === "dependency-edit")
        writeFileSync(path.join(cwd, "original.txt"), "updated");
      await f.client.report(worker);
      await until(() => f.agent("author").status !== "running");
      assert.equal(
        f.agent("author").status,
        "blocked",
        f.agent("author").reason ?? "",
      );
      assert.equal(f.service.validDelivery(f.agent("author")), false);
      assert.equal(f.agent("author").result, undefined);
      assert.equal(existsSync(path.join(cwd, "draft.txt")), false);
      if (problem === "user-edit")
        assert.equal(
          readFileSync(path.join(cwd, "chart.bin"), "utf8"),
          "from user",
        );
      await until(
        () =>
          f.agent("review").status === "blocked" && f.client.starts.length >= 3,
      );
      const entry = f.client.starts
        .at(-1)!
        .input.collaboration!.tasks.find((t) => t.key === "author")!;
      assert.equal(entry.delivery?.candidateDirectory, copy);
      assert.equal(f.dispatch("review"), undefined);
      await f.reopen();
      assert.equal(f.agent("author").status, "blocked");
      assert.equal(
        readFileSync(path.join(copy, "draft.txt"), "utf8"),
        "candidate",
      );
      assert.equal(f.client.startedChildren().length, 1);
    },
  );

test("the workspace trust receipt covers the live copy alone and expires with it", async (t) => {
  const { AntigravityWorkspaceAuthority, antigravityWorkspaceScope } =
    await import("../packages/engine/src/antigravity/workspace.ts");
  const { rename } = await import("node:fs/promises");
  const f = await setup(t);
  const project = path.dirname(f.client.writeLog);
  await f.client.delegate(f.root, [outputTask("copy", "doc.txt")]);
  f.client.finish(f.root);
  await until(() => !!f.dispatch("copy"));
  const working = f.dispatch("copy").input.workingDirectory;
  const source = await antigravityWorkspaceScope(project),
    copy = await antigravityWorkspaceScope(working);
  const authority = new AntigravityWorkspaceAuthority(
    undefined,
    undefined,
    (cwd) => f.service.workspaces.approvedOrigin(cwd),
  );
  assert.equal(await authority.permits(copy), false);
  await authority.respond(authority.challenge(source).id, true);
  assert.equal(await authority.permits(copy), true);
  assert.equal(authority.approved.has(working), false);
  assert.equal(
    await authority.permits(
      await antigravityWorkspaceScope(working, [path.dirname(working)]),
    ),
    false,
  );
  await rename(working, working + ".old");
  await mkdir(working);
  assert.equal(
    await authority.permits(await antigravityWorkspaceScope(working)),
    false,
  );
  await rm(working, { recursive: true });
  await rename(working + ".old", working);
  assert.equal(await authority.permits(copy), true);
  await f.client.report(f.dispatch("copy"));
  await until(() => f.agent("copy").status === "blocked");
  assert.equal(await authority.permits(copy), false);
});

test("a dependency edited after acceptance stops the next dispatch, without rewriting either version", async (t) => {
  const f = await setup(t);
  const dir = path.dirname(f.client.writeLog);
  await f.client.delegate(f.root, [
    outputTask("write", "doc.txt"),
    { key: "proof", dependsOn: ["write"] },
  ]);
  const send = f.service.readyToSend.bind(f.service);
  f.service.readyToSend = (id) => {
    if (f.service.forRun(id)?.key === "proof")
      writeFileSync(path.join(dir, "doc.txt"), "manual replacement");
    return send(id);
  };
  f.client.finish(f.root);
  await until(() => !!f.dispatch("write"));
  writeFileSync(
    path.join(f.dispatch("write").input.workingDirectory, "doc.txt"),
    "approved",
  );
  await f.client.report(f.dispatch("write"));
  await until(() => f.agent("proof").status === "stale");
  assert.equal(f.dispatch("proof"), undefined);
  assert.equal(
    readFileSync(path.join(dir, "doc.txt"), "utf8"),
    "manual replacement",
  );
  await until(() => f.client.starts.length >= 3);
});

for (const committed of [false, true])
  test(
    "restart recovers the disk receipt without replay when acceptance is interrupted " +
      (committed ? "after" : "before") +
      " commit",
    async (t) => {
      const f = await setup(t);
      const doc = path.join(path.dirname(f.client.writeLog), "doc.txt");
      await f.client.delegate(f.root, [outputTask("copy", "doc.txt")]);
      f.client.finish(f.root);
      await until(() => !!f.dispatch("copy"));
      const task = f.agent("copy"),
        w = task.workspace!;
      writeFileSync(
        path.join(f.dispatch("copy").input.workingDirectory, "doc.txt"),
        "proposed",
      );
      const check = await f.service.workspaces.verify(
        task,
        f.dispatch("copy").turnId,
        () => [],
      );
      assert.ok(check.hashes);
      w.hashes = check.hashes;
      w.status = "applying";
      f.runtime.store.db
        .prepare("UPDATE harness_agents SET data=? WHERE id=?")
        .run(JSON.stringify(task), task.id);
      if (committed)
        assert.equal(f.service.workspaces.apply(task).status, "merged");
      await f.reopen();
      assert.equal(f.agent("copy").status, "blocked");
      assert.equal(
        f.agent("copy").workspace!.status,
        committed ? "merged" : "conflict",
      );
      assert.equal(f.service.validDelivery(f.agent("copy")), false);
      assert.equal(existsSync(doc), committed);
      if (committed) assert.equal(readFileSync(doc, "utf8"), "proposed");
      writeFileSync(doc, "newer version");
      await f.reopen();
      assert.equal(readFileSync(doc, "utf8"), "newer version");
      assert.equal(f.client.startedChildren().length, 1);
    },
  );

test("private, structured readbacks and diffs can be cited on repair; missing exit status and internal reports never qualify", async (t) => {
  const f = await setup(t);
  await f.client.delegate(f.root, [outputTask("author", "proof.txt")]);
  f.client.finish(f.root);
  await until(() => !!f.dispatch("author"));
  const worker = f.dispatch("author"),
    runId = worker.input.projectContext.runId;
  const w = worker.input.workingDirectory;
  assert.equal(f.service.workspaces.includes(w, "proof.txt"), true);
  assert.equal(
    f.service.workspaces.includes(
      w,
      path.join(path.dirname(f.client.writeLog), "proof.txt"),
    ),
    false,
  );
  writeFileSync(path.join(w, "proof.txt"), "line one\nline two");
  const records = [
    {
      id: "read",
      type: "mcpToolCall",
      server: "native",
      tool: "read",
      result: {
        content: [
          {
            type: "content",
            content: { type: "text", text: "line one\nline two" },
          },
        ],
      },
    },
    {
      id: "diff",
      type: "fileChange",
      changes: [{ path: "proof.txt", diff: "+line one\n+line two" }],
    },
    {
      id: "read-object",
      type: "dynamicToolCall",
      tool: "Read",
      result: { file: { content: "line two" } },
    },
    {
      id: "unknown",
      type: "commandExecution",
      command: "verify",
      aggregatedOutput: "OK",
    },
    {
      id: "internal",
      type: "dynamicToolCall",
      tool: "selfme_agents_state",
      result: { text: "not evidence" },
    },
    {
      id: "error",
      type: "dynamicToolCall",
      tool: "read",
      result: { isError: true, text: "not evidence" },
    },
    {
      id: "no-content",
      type: "dynamicToolCall",
      tool: "read",
      arguments: { text: "never quote arguments" },
    },
  ];
  for (const rec of records)
    f.runtime.store.putItem(
      runId,
      worker.turnId,
      { ...rec, status: "completed" },
      true,
    );
  const list = async (w: Dispatch) =>
    JSON.parse(
      await f.client.tool(w, "selfme_agents_state", {}),
    ).availableEvidence.map((r: any) => r.source);
  const before = await list(worker);
  assert.deepEqual(before.map((x: any) => [x.id, x.quote]).sort(), [
    ["diff", "+line one\n+line two"],
    ["read", "line one\nline two"],
    ["read-object", "line two"],
  ]);
  f.client.finish(worker);
  await until(() => f.dispatch("author") !== worker);
  const repair = f.dispatch("author");
  assert.equal(repair.input.collaboration!.phase, "reconcile");
  f.runtime.store.putItem(
    runId,
    repair.turnId,
    { ...records[1], id: "late-write", status: "completed" },
    true,
  );
  assert.deepEqual(await list(repair), before);
  const { agentId, attemptId } = repair.input.collaboration!;
  await f.client.tool(repair, "selfme_agent_result", {
    agentId,
    attemptId,
    summary: "checked",
    outcome: "succeeded",
    assessments: [
      {
        agentId,
        verdict: "met",
        finding: "two lines",
        limitations: "local",
        evidenceIds: ["diff", "read"],
      },
    ],
    evidence: before,
  });
  f.client.finish(repair);
  await until(() => f.agent("author").status === "completed");
  assert.equal(f.service.validDelivery(f.agent("author")), true);
  assert.equal(
    readFileSync(
      path.join(path.dirname(f.client.writeLog), "proof.txt"),
      "utf8",
    ),
    "line one\nline two",
  );
});

test("a concurrently superseded input blocks publication without invalidating the historical delivery", async (t) => {
  const f = await setup(t);
  const cwd = path.dirname(f.client.writeLog);
  await f.client.delegate(f.root, [
    outputTask("origin", "rates.txt"),
    { ...outputTask("derive", "totals.txt"), dependsOn: ["origin"] },
    { ...outputTask("update", "rates.txt"), dependsOn: ["origin"] },
  ]);
  f.client.finish(f.root);
  const put = async (key: string, name: string, text: string) => {
    await until(() => !!f.dispatch(key));
    const d = f.dispatch(key);
    writeFileSync(path.join(d.input.workingDirectory, name), text);
    await f.client.report(d);
  };
  await put("origin", "rates.txt", "old");
  await until(() => !!f.dispatch("derive") && !!f.dispatch("update"));
  const work = f.dispatch("derive").input.workingDirectory;
  assert.equal(readFileSync(path.join(work, "rates.txt"), "utf8"), "old");
  await put("update", "rates.txt", "new");
  await until(() => f.agent("update").status === "completed");
  await put("derive", "totals.txt", "stale");
  await until(() => f.agent("derive").status === "blocked");
  assert.equal(f.service.validDelivery(f.agent("origin")), true);
  assert.equal(f.agent("derive").workspace?.status, "conflict");
  assert.equal(readFileSync(path.join(work, "totals.txt"), "utf8"), "stale");
  assert.equal(readFileSync(path.join(cwd, "rates.txt"), "utf8"), "new");
  assert.equal(existsSync(path.join(cwd, "totals.txt")), false);
});

test("native requests within a staged cwd cannot extend network or file access", async (t) => {
  const f = await setup(t);
  await f.client.delegate(f.root, [outputTask("author", "plan.txt")]);
  f.client.finish(f.root);
  await until(() => !!f.dispatch("author"));
  const worker = f.dispatch("author"),
    cwd = worker.input.workingDirectory;
  const rejected = new Map<string, string>();
  f.client.reject = (id, message) => {
    rejected.set(String(id), message);
  };
  const requests = [
    {
      additionalPermissions: {
        fileSystem: { write: [path.dirname(f.client.writeLog)] },
      },
    },
    { networkApprovalContext: { protocol: "https", host: "example.test" } },
    {
      nativeCall: {
        args: { Path: path.join(path.dirname(f.client.writeLog), "plan.txt") },
      },
    },
    { nativeCall: { locations: [{ path: "../other" }] } },
  ];
  for (const [i, params] of requests.entries())
    f.client.emit("request", {
      method: "item/commandExecution/requestApproval",
      id: String(i),
      params: {
        threadId: worker.threadId,
        turnId: worker.turnId,
        command: "build",
        cwd,
        ...params,
      },
    });
  await until(() => rejected.size === requests.length);
  for (const message of rejected.values()) assert.match(message, /独立工作区/);
  assert.equal(f.run("author")!.prompts.length, 0);
});

for (const mode of ["member", "family", "supplement"]) {
  test(`a delegated browser handoff stays locked until explicit continuation via ${mode === "family" ? "the family" : "the member"}${mode === "supplement" ? " after an unrelated message" : ""}`, async (t) => {
    const f = await setup(t);
    const work = await sendWrite(f, f.root, "inventory");
    const run = f.run("inventory")!;
    const browser = f.runtime.browser;
    const scope = {
      conversationId: run.id,
      runId: run.id,
      executionEpoch: run.executionEpoch ?? 0,
    };
    // Register a page at the same in-memory driver boundary as interaction-resources.
    const pageId = randomUUID();
    const client = { isConnected: () => true, close: async () => {} };
    const context = { browser: () => client, close: async () => {} };
    const driver = browser as unknown as {
      contexts: Map<string, unknown>;
      pages: Map<string, unknown>;
      read: () => Promise<{ value: { pageId: string } }>;
      display: { busy: boolean };
    };
    driver.contexts.set(pageId, context);
    driver.pages.set(pageId, {
      id: pageId,
      owner: scope.conversationId,
      epoch: scope.executionEpoch,
      page: { isClosed: () => false, url: () => "https://example.invalid/" },
      browser: client,
      context,
      display: "window",
      title: "Inventory",
      revision: 1,
      console: [],
      network: [],
      cleanup() {},
    });
    let snapshots = 0;
    driver.read = async () => {
      snapshots++;
      return { value: { pageId } };
    };
    const call = (dispatch: Dispatch, operation: string) =>
      f.client.tool(dispatch, "selfme_browser", { operation, pageId });
    await call(work, "handoff");
    await until(() => f.client.interrupts.includes(work.turnId));
    f.client.finish(work, "interrupted");
    await until(() => f.run("inventory")!.status === "paused");
    assert.equal(browser.pendingHandoff(scope)?.confirmed, false);
    assert.ok(driver.display.busy);
    if (mode !== "member") {
      await f.command("run.pause");
      await until(() => f.status() === "paused");
      if (mode === "supplement") {
        await f.runtime.command({
          type: "conversation.message",
          conversationId: run.conversationId,
          text: "请把仓库编号也列进汇总。",
          commandId: randomUUID(),
        });
        await delay(50);
        assert.equal(f.agent("inventory").status, "paused");
        assert.equal(browser.pendingHandoff(scope)?.confirmed, false);
        assert.equal(f.dispatch("inventory"), work);
      }
    }
    if (mode === "family") await f.command("run.resume");
    else await f.command("agent.resume", "inventory");
    await until(() => f.dispatch("inventory") !== work);
    const resumed = f.dispatch("inventory");
    assert.equal(resumed.input.collaboration!.phase, "reconcile");
    assert.equal(browser.pendingHandoff(scope)?.confirmed, true);
    assert.ok(driver.display.busy);
    await assert.rejects(call(resumed, "handoff"), /read_only_permission/);
    await call(resumed, mode === "family" ? "read" : "resume");
    assert.equal(snapshots, 1);
    assert.equal(browser.pendingHandoff(scope), undefined);
    assert.equal(driver.display.busy, false);
    assert.equal(readFileSync(f.client.writeLog, "utf8"), "sent\n");
  });
}

test("a never-dispatched conversation stays dormant on restart without blocking the interrupted owner", async (t) => {
  const f = await setup(t);
  const owner = f.root.input.projectContext.runId;
  const { runId } = await f.runtime.command({
    type: "conversation.start",
    projectId: f.runtime.store.run(owner).projectId,
    text: "在同一项目检查另一批次的条码。",
    commandId: randomUUID(),
  });
  const waiting = () => f.runtime.store.run(runId!);
  await until(() => waiting().waitingForRunId === owner);
  await f.reopen();
  assert.equal(f.status(), "recoverable");
  assert.equal(waiting().status, "paused");
  assert.equal(waiting().turnId, null);
  assert.equal(f.client.starts.length, 1);
  await f.command("run.resume");
  await until(() => f.client.starts.length === 2);
  const resumed = f.client.starts.at(-1)!;
  assert.equal(resumed.input.projectContext.runId, owner);
  f.client.finish(resumed);
  await until(() => f.status() === "completed");
  assert.equal(waiting().status, "paused");
  assert.equal(f.client.starts.length, 2);
});

for (const mode of ["read", "write", "staged"]) {
  test(`${mode} result errors identify fields and guide only the current worker to its existing evidence`, async (t) => {
    const f = await setup(t);
    const key = "inspect";
    await f.client.delegate(f.root, [
      mode === "staged"
        ? outputTask(key, "stock.txt")
        : mode === "write"
          ? { key, access: "write" }
          : { key },
    ]);
    f.client.finish(f.root);
    await until(() => !!f.dispatch(key));
    const worker = f.dispatch(key);
    const { agentId, attemptId } = worker.input.collaboration!;
    const runId = worker.input.projectContext.runId;
    const store = f.runtime.store;
    const locale = mode === "staged" ? "en" : "zh-CN";
    store.putRun({ ...store.run(runId), executionLocale: locale });
    if (mode === "staged")
      writeFileSync(
        path.join(worker.input.workingDirectory, "stock.txt"),
        "19",
      );
    const id = randomUUID();
    const quote = "19 rows counted";
    store.putItem(
      runId,
      worker.turnId,
      {
        id,
        type: "commandExecution",
        status: "completed",
        command: "node verify.mjs",
        exitCode: 0,
        aggregatedOutput: quote,
      },
      true,
    );
    const assessment = {
      agentId,
      verdict: "met",
      finding: "19",
      limitations: "local",
      evidenceIds: [id],
    };
    const report = {
      agentId,
      attemptId,
      outcome: "succeeded",
      summary: "19",
      assessments: [assessment],
      evidence: [{ id, quote }],
    };
    const reject = async (patch: Record<string, unknown>) => {
      const response = await f.client.toolReply(worker, "selfme_agent_result", {
        ...report,
        ...patch,
      });
      assert.equal(response.success, false);
      const error = response.contentItems[0].text;
      assert.ok(error.length < 620);
      assert.doesNotMatch(
        error,
        /private-field|invalid_type|invalid_value|Zod|19 rows counted/,
      );
      assert.ok(!error.includes(id));
      assert.equal(f.agent(key).attempts[0].report, undefined);
      return error;
    };
    for (const identity of [
      { agentId: randomUUID() },
      { attemptId: randomUUID() },
    ]) {
      const denied = await reject(identity);
      assert.match(denied, /collaboration\.agentId/);
      assert.doesNotMatch(denied, /availableEvidence/);
      assert.equal(f.agent(key).attempts[0].resultRejected, undefined);
    }
    const malformed = await reject({});
    assert.match(malformed, /evidence\[0\]\.runId/);
    assert.match(malformed, /evidence\[0\]\.type/);
    assert.match(malformed, /selfme_agents_state\(\{\}\).*availableEvidence/);
    assert.match(malformed, /assessments/);
    assert.match(malformed, /evidenceIds/);
    assert.match(malformed, /source\.id/);
    assert.match(
      malformed,
      locale === "en" ? /without repeating the work/ : /勿重复执行/,
    );
    assert.equal(!!f.agent(key).attempts[0].resultRejected, mode !== "write");
    const invalid = await reject({
      outcome: "broken",
      summary: "",
      "private-field": "value",
      evidence: Array(20).fill({ "private-field": "value" }),
    });
    assert.match(invalid, /succeeded.*failed.*blocked.*unknown/);
    assert.match(invalid, /6000/);
    const records = JSON.parse(
      await f.client.tool(worker, "selfme_agents_state", {}),
    ).availableEvidence;
    const source = records[0].source;
    assert.deepEqual(source, { runId, type: "item", id, quote });
    for (const assessments of [
      [{ ...assessment, "private-field": "value" }],
      [assessment, assessment],
    ]) {
      const guidance = await reject({ evidence: [source], assessments });
      assert.match(
        guidance,
        /assessments.*1.*agentId.*verdict.*evidenceIds.*finding.*limitations/,
      );
      assert.match(guidance, /met.*unmet.*unknown/);
      assert.doesNotMatch(guidance, /19 rows counted|private-field/);
    }
    for (const bad of [
      { ...source, id: "made-up" },
      { ...source, runId: f.root.input.projectContext.runId },
      { ...source, quote: "wrong" },
    ]) {
      const error = await reject({
        evidence: [worker.input.delegation.availableInputs[0], bad],
      });
      assert.match(error, /evidence\[1\].*availableEvidence/);
    }
    assert.match(
      await reject({
        evidence: [source],
        assessments: [{ ...assessment, evidenceIds: [source] }],
      }),
      /assessments\[0\]\.evidenceIds\[0\]/,
    );
    assert.match(
      await reject({
        evidence: [source],
        assessments: [{ ...assessment, evidenceIds: ["made-up"] }],
      }),
      /availableEvidence.*source\.id/,
    );
    await f.client.tool(worker, "selfme_agent_result", {
      ...report,
      evidence: [source],
      assessments: [{ ...assessment, evidenceIds: [source.id] }],
    });
    f.client.finish(worker);
    await until(() => f.agent(key).status === "completed");
    assert.equal(f.service.validDelivery(f.agent(key)), true);
    assert.equal(f.client.startedChildren().length, 1);
    if (mode === "write")
      assert.equal(readFileSync(f.client.writeLog, "utf8"), "sent\n");
  });
}
