import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import type { Run } from "../packages/contracts/src/contracts.ts";
import {
  AGENT_TOOL_IDS,
  type AgentToolId,
} from "../packages/contracts/src/ui-services.ts";
import type { DreamReport } from "../packages/contracts/src/memory-dream.ts";
import type { ContextSource } from "../packages/contracts/src/project-context.ts";

class DreamClient extends CodexRPC {
  starts: Array<Record<string, any>> = [];
  turns: Array<{
    threadId: string;
    turnId: string;
    dream: boolean;
    prompt: string;
  }> = [];
  interrupted: string[] = [];
  deleted: string[] = [];
  early = false;
  hold = false;
  terminalActivity = false;
  replacementQuote: string | null = null;
  private threads = new Map<string, { dream: boolean; text: boolean }>();
  private replies = new Map<string, (value: any) => void>();
  constructor(readonly toolId: AgentToolId) {
    super(process.execPath, []);
  }
  override async connect() {}
  override async close() {}
  override respond(id: string | number, result: unknown) {
    this.replies.get(String(id))?.(result);
    this.replies.delete(String(id));
  }
  override reject(id: string | number, message: string) {
    this.respond(id, { success: false, contentItems: [{ text: message }] });
  }
  private async tool(
    threadId: string,
    turnId: string,
    name: string,
    args: unknown,
  ) {
    const id = randomUUID();
    const response = new Promise<any>((resolve) =>
      this.replies.set(id, resolve),
    );
    this.emit("request", {
      id,
      method: "item/tool/call",
      params: { threadId, turnId, itemId: id, tool: name, arguments: args },
    });
    const value = await response;
    if (!value.success) throw Error(value.contentItems[0].text);
    return JSON.parse(value.contentItems[0].text);
  }
  private async work(threadId: string, turnId: string) {
    const state = await this.tool(threadId, turnId, "selfme_dream_read", {
      sourceIndex: null,
      offset: 0,
      limit: 20,
    });
    await this.tool(
      threadId,
      turnId,
      "selfme_dream_report",
      this.report(state),
    );
    if (!this.hold) this.finish(threadId, turnId);
  }
  private report({
    basis,
    sources,
    personalInputIds,
  }: {
    basis: string;
    sources: ContextSource[];
    personalInputIds?: string[];
  }): DreamReport {
    const { runId, type, id, quote } = sources.find(
      (source) => source.type === "item",
    )!;
    return {
      basis,
      ...(personalInputIds && {
        preferences: [
          {
            text: "评审时先列出风险",
            area: "review" as const,
            inputIds: personalInputIds.slice(0, 2),
          },
        ],
      }),
      lessons: [
        {
          targetId: null,
          targetVersion: null,
          topic: "小文件预览",
          body: "先预览列名与示例行。",
          applicability: "仅限本轮核对的小型 CSV。",
          basedOn: [],
          sources: [
            {
              runId,
              type,
              id,
              quote: this.replacementQuote ?? quote,
            },
          ],
        },
      ],
      merges: [],
      forgets: [],
    };
  }
  finish(
    threadId: string,
    turnId: string,
    status = "completed",
    items: Record<string, unknown>[] = [],
  ) {
    this.emit("notification", {
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status, items } },
    });
  }
  textReport(threadId: string, turnId: string, prompt: string) {
    const material = JSON.parse(prompt.slice(prompt.indexOf("\n{") + 1));
    const text = JSON.stringify(this.report(material));
    const itemId = "dream-reply-" + turnId;
    if (this.toolId === "antigravity" || this.toolId === "grok") {
      this.emit("notification", {
        method: "item/agentMessage/delta",
        params: { threadId, turnId, itemId, delta: text },
      });
      if (!this.hold) this.finish(threadId, turnId);
    } else if (!this.hold) {
      this.finish(threadId, turnId, "completed", [
        {
          id: itemId,
          type: "agentMessage",
          content: [{ type: "text", text: "```json\n" + text + "\n```" }],
        },
        ...(this.terminalActivity
          ? [{ id: randomUUID(), type: "commandExecution" }]
          : []),
      ]);
    }
  }
  override async request<T = unknown>(
    method: string,
    raw: unknown,
  ): Promise<T> {
    const p = raw as Record<string, any>;
    let value: unknown = {};
    if (method === "account/read")
      value = { account: { type: "chatgpt" }, requiresOpenaiAuth: false };
    else if (method === "config/read")
      value = {
        config: {
          sandbox_mode: "read-only",
          approval_policy: "never",
          mcp_servers: { actual_server: { command: "fixture-native" } },
        },
      };
    else if (method === "configRequirements/read")
      value = { requirements: null };
    else if (method === "workspace/prepare") value = { ready: true };
    else if (method === "permissions/read")
      value = {
        policy: {
          toolId: this.toolId,
          nativeMode: "plan",
          sandbox: { type: "readOnly", networkAccess: false },
          readOnly: true,
          approvalPolicy: "never",
          approvalsReviewer: "user",
        },
        requirements: null,
      };
    else if (
      ["model/list", "mcpServerStatus/list", "skills/list"].includes(method)
    )
      value = {
        data: method === "mcpServerStatus/list" ? [{ name: "codex_app" }] : [],
        nextCursor: null,
      };
    else if (method === "thread/start" || method === "thread/resume") {
      this.starts.push(p);
      const id =
        p.threadId ??
        (this.toolId === "codex" ? "" : `${this.toolId}:`) + randomUUID();
      this.threads.set(id, {
        dream: p.backgroundMemory === true,
        text: p.backgroundText === true,
      });
      value = {
        thread: { id, turns: [] },
        ...(this.toolId !== "codex"
          ? { toolId: this.toolId, nativeMode: "plan", readOnly: true }
          : {}),
        sandbox: { type: "readOnly", networkAccess: false },
        approvalPolicy: "never",
      };
    } else if (method === "turn/start") {
      const id = randomUUID(),
        { dream, text } = this.threads.get(p.threadId)!,
        prompt = p.input[0].text;
      this.turns.push({ threadId: p.threadId, turnId: id, dream, prompt });
      this.emit("notification", {
        method: "turn/started",
        params: { threadId: p.threadId, turn: { id, status: "inProgress" } },
      });
      if (text && dream) {
        if (this.early) this.textReport(p.threadId, id, prompt);
        else setImmediate(() => this.textReport(p.threadId, id, prompt));
      } else if (dream) {
        if (this.early) await this.work(p.threadId, id);
        else
          setImmediate(
            () =>
              void this.work(p.threadId, id).catch((e) => {
                this.emit("fixture-error", e);
                this.finish(p.threadId, id, "failed");
              }),
          );
      }
      value = {
        turn: {
          id,
          status:
            this.early && dream && !this.hold ? "completed" : "inProgress",
        },
      };
    } else if (method === "turn/interrupt") {
      this.interrupted.push(p.threadId);
      this.finish(p.threadId, p.turnId, "interrupted");
    } else if (method === "thread/delete") {
      this.deleted.push(p.threadId);
      this.threads.delete(p.threadId);
    }
    return value as T;
  }
}
async function until(check: () => boolean) {
  const end = Date.now() + 10000;
  while (!check()) {
    assert.ok(Date.now() < end, "Dream runtime timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function setup(tool: AgentToolId = "codex") {
  const root = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-dream-runtime-")),
    ),
    store = new Store(path.join(root, "selfme.sqlite")),
    id = randomUUID(),
    stamp = new Date().toISOString();
  const projectDirectory = path.join(root, "project");
  const workspaceRoot = path.join(root, "workspaces");
  await mkdir(projectDirectory);
  await writeFile(
    path.join(projectDirectory, "not-dream-evidence.txt"),
    "PROJECT_DISK_SENTINEL",
    "utf8",
  );
  store.putProject({
    id,
    name: "Notes",
    path: projectDirectory,
    createdAt: stamp,
  });
  const r: Run = {
    id: randomUUID(),
    projectId: id,
    goal: "已有核对",
    revision: 1,
    status: "completed",
    threadId: null,
    turnId: null,
    createdAt: stamp,
    updatedAt: stamp,
    summary: "已核对",
    error: null,
    continuationCount: 0,
    emptyContinuations: 0,
    question: null,
    prompts: [],
    handoff: null,
    toolId: tool,
  };
  store.putRun(r);
  const conversation = store.conversation(store.run(r.id).conversationId!);
  store.putConversation({
    ...conversation,
    toolId: tool,
    cwd: projectDirectory,
  });
  store.putItem(
    r.id,
    "evidence",
    {
      id: "observed",
      type: "commandExecution",
      text: "真实记录：小文件预览显示了列名和示例行。",
    },
    true,
  );
  const client = new DreamClient(tool);
  const toolInfo = { path: process.execPath, version: "fixture" };
  const clients =
    tool === "codex"
      ? { client, toolInfo }
      : {
          client: new DreamClient("codex"),
          toolInfo,
          [`${tool}Client`]: client,
          [`${tool}ToolInfo`]: toolInfo,
        };
  const runtime = new Runtime(store, { ...clients, workspaceRoot });
  await runtime.connect(tool);
  return {
    root,
    store,
    client,
    runtime,
    workspaceRoot,
    projectDirectory,
    projectId: id,
    sourceRun: store.run(r.id),
    async close() {
      await runtime.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("real core routes a dedicated dream, commits once even before the start acknowledgment, and does not create a user session", async () => {
  for (const early of [false, true]) {
    const f = await setup();
    f.client.early = early;
    try {
      const command = {
        type: "memory.dream.control" as const,
        action: "start" as const,
        projectId: f.projectId,
        jobId: null,
        commandId: randomUUID(),
      };
      await f.runtime.command(command);
      await until(() => !f.runtime.memoryDream.current());
      await f.runtime.command(command);
      assert.equal(f.runtime.memoryDream.view().history[0].status, "completed");
      assert.equal(f.runtime.snapshot().conversations.length, 1);
      assert.equal(f.store.inputs(f.sourceRun.id).length, 0);
      assert.equal(
        f.runtime.projectContext.read(f.sourceRun.id).records[0].kind,
        "experience",
      );
      const request = f.client.starts.find((p) => p.backgroundMemory)!;
      assert.equal(request.config["features.shell_tool"], false);
      assert.equal(request.config["features.apps"], false);
      assert.equal(request.config["mcp_servers.actual_server.enabled"], false);
      assert.equal(request.config["mcp_servers.codex_app.enabled"], undefined);
      assert.equal(request.ephemeral, true);
      assert.equal(f.client.turns.filter((t) => t.dream).length, 1);
      await until(() => f.client.deleted.includes(f.client.turns[0].threadId));
    } finally {
      await f.close();
    }
  }
});

test("a paused conversation's optional question does not block a newer run's material", async () => {
  const f = await setup("minimax");
  try {
    const oldId = randomUUID();
    const question = {
      id: randomUUID(),
      title: "继续使用当前页面吗？",
      options: [],
      mode: "async" as const,
      source: "message" as const,
      status: "open" as const,
      turnId: "earlier-turn",
      itemId: "earlier-message",
      sourceKey: "earlier-question",
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    const old: Run = {
      ...f.sourceRun,
      id: oldId,
      conversationId: oldId,
      toolId: "codex",
      status: "paused",
      updatedAt: question.createdAt,
      userQuestions: [question],
    };
    f.store.putRun(old);
    assert.equal(f.runtime.memoryDream.view().blockedReason, "");
    await f.runtime.command({
      type: "memory.dream.control",
      action: "start",
      projectId: f.projectId,
      jobId: null,
      commandId: randomUUID(),
    });
    await until(() => !f.runtime.memoryDream.current());
    assert.equal(f.runtime.memoryDream.view().history[0].status, "completed");
    assert.equal(f.store.run(oldId).userQuestions?.[0].status, "open");

    f.store.putRun({
      ...old,
      status: "awaiting_input",
      question: {
        id: question.id,
        title: question.title,
        options: [],
        revision: old.revision,
      },
      userQuestions: [{ ...question, mode: "blocking", source: "handoff" }],
    });
    assert.equal(
      f.runtime.memoryDream.view().blockedReason,
      "项目正在等待回答或确认，完成后可以整理。",
    );
    await assert.rejects(
      f.runtime.memoryDream.start(f.projectId),
      /等待回答或确认/,
    );
  } finally {
    await f.close();
  }
});

test("sending a real foreground message yields the background task; a late completion cannot publish it and manual continuation uses a fresh native session", async () => {
  const f = await setup();
  f.client.hold = true;
  try {
    await f.runtime.command({
      type: "memory.dream.control",
      action: "start",
      projectId: f.projectId,
      jobId: null,
      commandId: randomUUID(),
    });
    await until(() => f.runtime.memoryDream.current()?.phase === "checking");
    const old = f.runtime.memoryDream.current()!;
    const main = await f.runtime.command({
      type: "conversation.message",
      conversationId: f.sourceRun.conversationId!,
      text: "继续处理实际工作。",
      commandId: randomUUID(),
    });
    await until(() => f.client.turns.some((t) => !t.dream));
    assert.equal(f.runtime.memoryDream.current()?.status, "waiting");
    f.client.finish(old.threadId!, old.turnId!);
    assert.equal(f.store.projectContext(f.projectId).revision, 0);
    const foreground = f.client.turns.find((t) => !t.dream)!;
    f.client.finish(foreground.threadId, foreground.turnId, "completed", [
      {
        id: randomUUID(),
        type: "agentMessage",
        text: "Foreground task completed.",
      },
    ]);
    await until(() => f.store.run(main.runId!).status === "completed");
    f.client.hold = false;
    await f.runtime.command({
      type: "memory.dream.control",
      action: "resume",
      jobId: old.id,
      projectId: null,
      commandId: randomUUID(),
    });
    await until(() => !f.runtime.memoryDream.current());
    assert.equal(f.runtime.memoryDream.view().history[0].status, "completed");
    const next = f.client.turns.filter((t) => t.dream).at(-1)!;
    assert.notEqual(next.threadId, old.threadId);
    assert.equal(f.runtime.snapshot().conversations.length, 1);
  } finally {
    await f.close();
  }
});

for (const tool of AGENT_TOOL_IDS.filter((id) => id !== "codex")) {
  test(`${tool} uses the project's tool for independent dreaming and yields before foreground work`, async () => {
    const f = await setup(tool);
    const conversationId = f.sourceRun.conversationId!;
    const control = (action: "start" | "resume", jobId: string | null) =>
      f.runtime.command({
        type: "memory.dream.control",
        action,
        jobId,
        projectId: action === "start" ? f.projectId : null,
        commandId: randomUUID(),
      });
    try {
      f.client.hold = true;
      await control("start", null);
      await until(() => f.client.turns.some((turn) => turn.dream));
      const old = f.runtime.memoryDream.current()!;
      const start = f.client.starts.find((value) => value.backgroundMemory)!;
      const oldTurn = f.client.turns.find((turn) => turn.dream)!;
      assert.equal(old.toolId, tool);
      assert.equal(start.ephemeral, true);
      assert.equal(start.readOnly, true);
      assert.equal(start.approvalPolicy, "never");
      if (tool === "claude") {
        assert.equal(start.dynamicTools.length, 2);
        assert.equal(start.backgroundText, undefined);
      } else {
        assert.equal(start.backgroundText, true);
        assert.deepEqual(start.dynamicTools, []);
        assert.equal(path.dirname(start.cwd), f.workspaceRoot);
        assert.doesNotMatch(
          oldTurn.prompt,
          /PROJECT_DISK_SENTINEL|not-dream-evidence/,
        );
        assert.ok(
          JSON.parse(
            oldTurn.prompt.slice(oldTurn.prompt.indexOf("\n{") + 1),
          ).sources.some((source: ContextSource) => source.id === "observed"),
        );
      }
      assert.equal(f.store.projectContext(f.projectId).revision, 0);

      const front = await f.runtime.command({
        type: "conversation.message",
        conversationId,
        text: "核对正在进行的前台工作。",
        commandId: randomUUID(),
      });
      await until(() => f.client.turns.some((turn) => !turn.dream));
      assert.equal(f.runtime.memoryDream.current()?.status, "waiting");
      await until(() => f.client.interrupted.includes(oldTurn.threadId));
      f.client.finish(oldTurn.threadId, oldTurn.turnId);
      assert.equal(f.store.projectContext(f.projectId).revision, 0);
      const foreground = f.client.turns.find((turn) => !turn.dream)!;
      f.client.finish(foreground.threadId, foreground.turnId, "completed", [
        {
          id: randomUUID(),
          type: "agentMessage",
          text: "Foreground task completed.",
        },
      ]);
      await until(() => f.store.run(front.runId!).status === "completed");

      f.client.hold = false;
      f.client.early = true;
      await control("resume", old.id);
      await until(() => !f.runtime.memoryDream.current());
      const result = f.runtime.memoryDream.view().history[0];
      assert.equal(result.status, "completed", result.reason);
      assert.equal(result.toolId, tool);
      assert.deepEqual(
        result.effects.map((effect) => effect.action),
        ["learned"],
      );
      const current = f.client.turns.filter((turn) => turn.dream).at(-1)!;
      assert.notEqual(current.threadId, oldTurn.threadId);
      assert.equal(f.runtime.snapshot().conversations.length, 1);
      assert.equal(f.store.inputs(f.sourceRun.id).length, 0);
      assert.equal(f.store.runsByConversation(conversationId).length, 2);
      assert.equal(
        await readFile(
          path.join(f.projectDirectory, "not-dream-evidence.txt"),
          "utf8",
        ),
        "PROJECT_DISK_SENTINEL",
      );
      if (tool !== "claude")
        await until(() =>
          f.client.starts
            .filter((entry) => entry.backgroundMemory)
            .every((entry) => !existsSync(entry.cwd)),
        );
    } finally {
      await f.close();
    }
  });
}

test("a text-only dream discards a report that cites an unshared excerpt or comes with native tool activity", async () => {
  for (const failure of ["unshared-excerpt", "tool-activity"]) {
    const f = await setup("kimi");
    try {
      if (failure === "unshared-excerpt") {
        const unseen = "This line was never passed to the background session.";
        f.store.putItem(
          f.sourceRun.id,
          "evidence",
          {
            id: "observed",
            type: "commandExecution",
            text: "Visible before the excerpt limit. ".repeat(25) + unseen,
          },
          true,
        );
        f.client.replacementQuote = unseen;
      } else f.client.terminalActivity = true;
      await f.runtime.command({
        type: "memory.dream.control",
        action: "start",
        projectId: f.projectId,
        jobId: null,
        commandId: randomUUID(),
      });
      await until(() => !f.runtime.memoryDream.current());
      const result = f.runtime.memoryDream.view().history[0];
      assert.equal(result.status, "failed");
      assert.match(
        result.reason,
        failure === "unshared-excerpt" ? /没有提供的原文/ : /超出范围/,
      );
      assert.equal(f.store.projectContext(f.projectId).revision, 0);
      assert.equal(f.store.runs().length, 1);
      await until(
        () =>
          !existsSync(
            f.client.starts.find((value) => value.backgroundMemory)!.cwd,
          ),
      );
    } finally {
      await f.close();
    }
  }
});

for (const tool of AGENT_TOOL_IDS) {
  test(
    tool + " consolidates a corroborated habit separately from project lessons",
    async (t) => {
      const f = await setup(tool);
      t.after(() => f.close());
      await f.runtime.command({
        type: "memory.personal.change",
        commandId: randomUUID(),
        expectedRevision: 0,
        change: { action: "configure", mode: "auto" },
      });
      for (const goal of [
        "我习惯评审时先列出风险。",
        "评审时先列出风险，然后再给建议。",
      ]) {
        const run = {
          ...f.sourceRun,
          goal,
          id: randomUUID(),
          conversationId: randomUUID(),
        };
        f.store.putRun(run);
        f.store.putInput({
          id: randomUUID(),
          runId: run.id,
          kind: "goal",
          revision: 1,
          createdAt: new Date().toISOString(),
          text: goal,
          delivery: "delivered",
        });
      }
      await f.runtime.command({
        type: "memory.dream.control",
        action: "start",
        projectId: f.projectId,
        jobId: null,
        commandId: randomUUID(),
      });
      await until(() => !f.runtime.memoryDream.current());
      const start = f.client.starts.find((value) => value.backgroundMemory)!;
      assert.match(start.developerInstructions, /personalInputIds/);
      if (!start.backgroundText) {
        const report = start.dynamicTools.find(
          (item: { name: string }) => item.name === "selfme_dream_report",
        );
        assert.ok(report.inputSchema.properties.preferences);
      }
      const result = f.runtime.memoryDream.view().history[0];
      assert.equal(result.status, "completed", result.reason);
      assert.equal(result.personalCount, 1);
      assert.equal(
        f.runtime.personalMemory.view().entries[0]?.text,
        "评审时先列出风险",
      );
      assert.doesNotMatch(
        JSON.stringify(f.store.projectContext(f.projectId)),
        /评审时先列出风险/,
      );
      assert.doesNotMatch(JSON.stringify(result), /评审时先列出风险/);
    },
  );
}
