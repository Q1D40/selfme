import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  AgentRouter,
  type AgentClient,
} from "../packages/engine/src/agent-client.ts";
import { CompassService } from "../packages/engine/src/compass.ts";
import { CompassExecution } from "../packages/engine/src/compass-runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import {
  AGENT_TOOL_IDS,
  type AgentToolId,
  type ExecutionConfiguration,
} from "../packages/contracts/src/ui-services.ts";

class TextClient extends EventEmitter implements AgentClient {
  starts: Record<string, any>[] = [];
  turns: Array<{ threadId: string; turnId: string }> = [];
  deleted: string[] = [];
  rejected: string[] = [];
  early = false;
  hold = false;
  readOnly = true;
  body = "";
  constructor(readonly tool: AgentToolId) {
    super();
  }
  async connect() {}
  async close() {}
  respond() {}
  reject(_id: string | number, message: string) {
    this.rejected.push(message);
  }
  finish(threadId: string, turnId: string, text = this.body) {
    this.emit("notification", {
      method: "item/completed",
      params: {
        threadId,
        turnId,
        item: { id: "message", type: "agentMessage", text },
      },
    });
    this.emit("notification", {
      method: "turn/completed",
      params: {
        threadId,
        turn: {
          id: turnId,
          status: "completed",
          items: [{ id: "message", type: "agentMessage", text }],
        },
      },
    });
  }
  async request<T = unknown>(method: string, raw: unknown): Promise<T> {
    const p = raw as Record<string, any>;
    let result: unknown = {};
    if (method === "config/read")
      result = { config: { mcp_servers: { fixture_server: {} } } };
    if (method === "thread/start") {
      this.starts.push(p);
      result = {
        thread: { id: `${this.tool}:${randomUUID()}` },
        sandbox: { type: this.readOnly ? "readOnly" : "workspaceWrite" },
        approvalPolicy: "never",
      };
    }
    if (method === "turn/start") {
      const turnId = randomUUID();
      this.turns.push({ threadId: p.threadId, turnId });
      this.emit("notification", {
        method: "turn/started",
        params: {
          threadId: p.threadId,
          turn: { id: turnId, status: "inProgress" },
        },
      });
      this.emit("notification", {
        method: "item/completed",
        params: {
          threadId: p.threadId,
          turnId,
          item: { id: "task", type: "userMessage", content: p.input },
        },
      });
      if (!this.hold) {
        if (this.early) this.finish(p.threadId, turnId);
        else setImmediate(() => this.finish(p.threadId, turnId));
      }
      result = {
        turn: {
          id: turnId,
          status: this.early && !this.hold ? "completed" : "inProgress",
        },
      };
    }
    if (method === "thread/delete") this.deleted.push(p.threadId);
    return result as T;
  }
}
async function setup(tool: AgentToolId = "codex", timeout = 5000) {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-compass-runtime-")),
    store = new Store(path.join(root, "state.sqlite")),
    router = new AgentRouter(),
    client = new TextClient(tool);
  router.set(tool, client);
  let execution: CompassExecution;
  const service = new CompassService(
    store,
    {
      busy: () => false,
      tool: () => tool,
      launch: (job) => execution.launch(job),
      interrupt: (job) => execution.interrupt(job),
    },
    { idleMs: 0, cooldownMs: 0, batchSize: 4, capacity: 8, lowWater: 2 },
  );
  execution = new CompassExecution(
    service,
    router,
    {
      workspaceRoot: path.join(root, "workspaces"),
      connect: async () => {},
      configuration: async () =>
        ({
          tool,
          path: "fixture",
          version: "fixture",
          requested: { model: "", effort: "", speed: "" },
          effective: { model: "fixture-model" },
        }) as ExecutionConfiguration,
    },
    timeout,
  );
  router.on("notification", (message) => execution.notification(message));
  router.on("request", (request) => execution.request(request));
  client.body = JSON.stringify({
    language: "en",
    quotes: Array.from({ length: 4 }, () => ({
      text: "A small, clear next step can help.",
      direction: "encouragement",
    })),
  });
  service.claim({
    type: "compass.claim",
    locale: "en",
    commandId: randomUUID(),
  });
  return {
    root,
    store,
    router,
    client,
    service,
    execution,
    async close() {
      await execution.close();
      await router.close();
      store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
async function until(check: () => unknown) {
  const end = Date.now() + 3000;
  while (!check()) {
    assert.ok(Date.now() < end, "Compass runtime timed out.");
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("the common native protocol generates isolated text for every CLI, including completion before start acknowledgment", async () => {
  for (const tool of AGENT_TOOL_IDS) {
    const f = await setup(tool);
    f.client.early = tool === "codex";
    try {
      await f.service.tick();
      await until(() => !f.service.current());
      assert.equal(f.service.inspect("en").remaining, 4);
      assert.equal(f.client.turns.length, 1);
      const start = f.client.starts[0];
      assert.equal(start.backgroundText, true);
      assert.equal(start.ephemeral, true);
      assert.equal(start.readOnly, true);
      assert.deepEqual(start.dynamicTools, []);
      assert.ok(start.cwd.startsWith(path.join(f.root, "workspaces")));
      if (tool === "codex") {
        assert.equal(start.config["features.shell_tool"], false);
        assert.equal(start.config["mcp_servers.fixture_server.enabled"], false);
      }
      await until(() => f.client.deleted.length === 1);
      assert.equal(f.store.runs().length, 0);
      assert.equal(f.store.conversations().length, 0);
    } finally {
      await f.close();
    }
  }
});
test("permissions, tools and user questions are never approved by the background text generator", async () => {
  const f = await setup();
  f.client.hold = true;
  try {
    await f.service.tick();
    const job = f.service.current()!;
    f.client.emit("request", {
      id: "unowned",
      method: "item/tool/requestUserInput",
      params: { threadId: job.threadId, turnId: job.turnId },
    });
    await until(() => !f.service.current());
    assert.equal(f.client.rejected.length, 1);
    assert.equal(f.service.inspect("en").remaining, 0);
    f.client.finish(job.threadId!, job.turnId!);
    assert.equal(f.service.inspect("en").remaining, 0);
  } finally {
    await f.close();
  }
});
test("foreground preemption and timeouts cannot publish late text or leave a live job", async () => {
  for (const timeout of [5000, 20]) {
    const f = await setup("codex", timeout);
    f.client.hold = true;
    try {
      await f.service.tick();
      const job = f.service.current()!;
      if (timeout === 5000) f.service.foreground();
      else await until(() => !f.service.current());
      f.client.finish(job.threadId!, job.turnId!);
      assert.equal(f.service.inspect("en").remaining, 0);
      if (timeout === 5000)
        assert.equal(f.service.current()?.status, "waiting");
      await until(() => f.client.deleted.length === 1);
    } finally {
      await f.close();
    }
  }
});
test("unconfirmed native access, tool activity and invalid model output keep fallback available", async () => {
  for (const mode of ["permissions", "tools", "invalid"] as const) {
    const f = await setup();
    f.client.readOnly = mode !== "permissions";
    f.client.hold = mode === "tools";
    if (mode === "invalid") f.client.body = "not a JSON batch";
    try {
      await f.service.tick();
      if (mode === "tools") {
        const job = f.service.current()!;
        f.router.emit("notification", {
          method: "item/started",
          params: {
            threadId: job.threadId,
            turnId: job.turnId,
            item: {
              id: "bad",
              type: "commandExecution",
              command: "do-not-run",
            },
          },
        });
      }
      await until(() => !f.service.current());
      assert.equal(f.service.inspect("en").remaining, 0);
      assert.equal(
        f.service.claim({
          type: "compass.claim",
          locale: "en",
          commandId: randomUUID(),
        })?.source,
        "bundled",
      );
    } finally {
      await f.close();
    }
  }
});
