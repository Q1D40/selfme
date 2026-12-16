import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../packages/engine/src/store.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { ToolSettingsService } from "../packages/engine/src/tool-settings.ts";
import {
  CodexRPC,
  UncertainCodexRequest,
} from "../packages/engine/src/codex/rpc.ts";
import {
  AGENT_TOOL_IDS,
  type AgentToolId,
} from "../packages/contracts/src/ui-services.ts";
const key = (id: AgentToolId) =>
  "tool-settings.v1" + (id === "codex" ? "" : "." + id);
const saved = (id: AgentToolId) => ({
  mode: "manual",
  path: `/fixture/${id}`,
  defaults: { model: "fixture-model", effort: "inherit", speed: "inherit" },
  customModels: ["fixture-model"],
});
class StartupRPC extends CodexRPC {
  opened = 0;
  closed = 0;
  calls: string[] = [];
  constructor(
    private id: AgentToolId,
    private probe: (id: AgentToolId, starting: boolean) => void,
    private fail = false,
  ) {
    super("unused");
  }
  override async connect() {
    this.opened++;
    this.probe(this.id, true);
    try {
      await new Promise((r) => setTimeout(r, 12));
      if (this.fail) throw new Error("fixture connection failed");
    } finally {
      this.probe(this.id, false);
    }
  }
  override async request<T>(method: string): Promise<T> {
    this.calls.push(method);
    return (
      method === "account/read"
        ? { account: { type: "native" }, requiresOpenaiAuth: false }
        : method === "config/read"
          ? {
              config: {
                model: "fixture-model",
                model_provider: this.id,
                approval_policy: "on-request",
                sandbox_mode: "workspace-write",
              },
            }
          : method === "model/list"
            ? {
                data: [{ model: "fixture-model", supportsSpeed: false }],
                nextCursor: null,
              }
            : { data: [], nextCursor: null }
    ) as T;
  }
  override async close() {
    this.closed++;
  }
}
function fixture({
  selected = "codex",
  configured = AGENT_TOOL_IDS,
  failed,
}: {
  selected?: AgentToolId;
  configured?: readonly AgentToolId[];
  failed?: AgentToolId;
} = {}) {
  const store = new Store(":memory:");
  store.putPreference("agent.default", selected);
  for (const id of configured) store.putPreference(key(id), saved(id));
  let concurrent = 0,
    peak = 0;
  const starts: AgentToolId[] = [];
  const clients = Object.fromEntries(
    AGENT_TOOL_IDS.map((id) => [
      id,
      new StartupRPC(
        id,
        (id, start) => {
          concurrent += start ? 1 : -1;
          peak = Math.max(peak, concurrent);
          if (start) starts.push(id);
        },
        id === failed,
      ),
    ]),
  ) as Record<AgentToolId, StartupRPC>;
  const options: Record<string, unknown> = {
    client: clients.codex,
    toolInfo: { path: "/fixture/codex", version: "fixture" },
  };
  for (const id of AGENT_TOOL_IDS.filter((id) => id !== "codex")) {
    options[id + "Client"] = clients[id];
    options[id + "ToolInfo"] = { path: `/fixture/${id}`, version: "fixture" };
  }
  return {
    store,
    clients,
    starts,
    peak: () => peak,
    runtime: new Runtime(store, options),
  };
}
test("startup restores every saved adapter, including later CLIs, without resetting preferences or starting a model task", async () => {
  const f = fixture({ selected: "minimax" });
  try {
    const operation = f.runtime.restoreTools();
    assert.equal(f.runtime.restoreTools(), operation);
    for (const id of AGENT_TOOL_IDS)
      assert.equal(f.runtime.snapshot().toolSettings![id].status, "checking");
    await operation;
    assert.equal(f.starts[0], "minimax");
    assert.ok(f.peak() <= 2);
    for (const id of AGENT_TOOL_IDS) {
      const state = f.runtime.snapshot().toolSettings![id];
      assert.equal(state.status, "ready", id);
      assert.equal(state.path, `/fixture/${id}`);
      assert.deepEqual(f.store.preference(key(id)), saved(id));
      assert.equal(f.clients[id].opened, 1);
      assert.ok(!f.clients[id].calls.includes("turn/start"));
    }
  } finally {
    await f.runtime.close();
  }
});
test("one failed startup adapter keeps its saved path and cannot prevent other configured tools from restoring", async () => {
  const f = fixture({ failed: "qwen" });
  try {
    await f.runtime.restoreTools();
    for (const id of AGENT_TOOL_IDS)
      assert.equal(
        f.runtime.snapshot().toolSettings![id].status,
        id === "qwen" ? "failed" : "ready",
      );
    assert.equal(f.runtime.snapshot().toolSettings!.qwen.path, "/fixture/qwen");
    assert.deepEqual(f.store.preference(key("qwen")), saved("qwen"));
  } finally {
    await f.runtime.close();
  }
});
test("startup does not scan unconfigured adapters or pretend saved configuration is a live connection", async () => {
  const f = fixture({ selected: "codex", configured: ["grok"] });
  try {
    const fresh = new ToolSettingsService(f.store, () => {}, "grok");
    assert.equal(fresh.read().path, "/fixture/grok");
    assert.equal(fresh.read().status, "unconfigured");
    assert.equal(fresh.hasSavedConfiguration(), true);
    await f.runtime.restoreTools();
    assert.deepEqual(f.starts.sort(), ["codex", "grok"]);
    for (const id of [
      "claude",
      "antigravity",
      "qwen",
      "kimi",
      "minimax",
    ] as const) {
      assert.equal(f.clients[id].opened, 0);
      assert.equal(
        f.runtime.snapshot().toolSettings![id].status,
        "unconfigured",
      );
    }
  } finally {
    await f.runtime.close();
  }
});

test("a transient account timeout shares a single read retry without starting work or refreshing credentials", async () => {
  const f = fixture();
  const client = f.clients.codex;
  const original = client.request.bind(client);
  let reads = 0;
  client.request = async <T>(method: string, params?: unknown) => {
    if (method === "account/read") {
      assert.deepEqual(params, { refreshToken: false });
      if (++reads === 1) throw new UncertainCodexRequest("timeout");
    }
    return original<T>(method);
  };
  try {
    await Promise.all([f.runtime.connect(), f.runtime.connect()]);
    assert.equal(reads, 2);
    assert.equal(client.opened, 1);
    assert.equal(f.runtime.snapshot().tool.status, "ready");
    assert.ok(!client.calls.includes("turn/start"));
    assert.equal(f.store.runs().length, 0);
  } finally {
    await f.runtime.close();
  }
});

test("account timeouts are bounded and sign-in or transport errors are never retried", async () => {
  for (const reason of ["timeout", "auth", "transport"]) {
    const f = fixture();
    let reads = 0;
    f.clients.codex.request = async <T>(method: string) => {
      assert.equal(method, "account/read");
      reads++;
      if (reason === "auth")
        return { requiresOpenaiAuth: true, account: null } as T;
      if (reason === "transport") throw Error("fixture disconnected");
      throw new UncertainCodexRequest("timeout");
    };
    try {
      await assert.rejects(
        f.runtime.connect(),
        reason === "auth"
          ? /尚未登录/
          : reason === "timeout"
            ? /登录状态.*超时/
            : /fixture disconnected/,
      );
      assert.equal(reads, reason === "timeout" ? 2 : 1);
      assert.equal(f.clients.codex.closed, 1);
      assert.equal(f.runtime.snapshot().tool.status, "unavailable");
      assert.deepEqual(f.store.preference(key("codex")), saved("codex"));
    } finally {
      await f.runtime.close();
    }
  }
});
