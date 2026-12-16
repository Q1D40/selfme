import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { Store } from "../packages/engine/src/store.ts";
import { CapabilityService } from "../packages/engine/src/capabilities.ts";
import { CapabilityRegistry } from "../packages/engine/src/capability-registry.ts";
import { CAPABILITY_TOOLS } from "../packages/engine/src/codex/capability-tools.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import type { CapabilityScope } from "../packages/contracts/src/capability-runtime.ts";
import { ownedMcpServerName } from "../packages/engine/src/native-capabilities.ts";
import capabilityManifest from "../resources/capabilities/manifest.json" with { type: "json" };

const scope = (
  workId: string,
  toolId: CapabilityScope["toolId"] = "codex",
): CapabilityScope => ({
  kind: "run",
  workId,
  toolId,
  projectId: "project",
  conversationId: workId,
  cwd: "/fixture/work",
  executionEpoch: 1,
});
async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "selfme-registry-")),
    database = path.join(directory, "state.sqlite"),
    store = new Store(database),
    capabilities = new CapabilityService(store),
    registry = new CapabilityRegistry(store, capabilities);
  return {
    directory,
    database,
    store,
    capabilities,
    registry,
    async close() {
      registry.close();
      store.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
const readTool = "selfme_capability_read";

test("one registry separates package declarations, local methods, actual reads and host tool receipts", async () => {
  const f = await fixture();
  try {
    const s = f.registry.open(scope("work"), "thread", CAPABILITY_TOOLS),
      initial = f.registry.view("work");
    assert.deepEqual(
      initial.definitions
        .filter((d) => d.kind === "skill")
        .map((d) => d.entryId)
        .sort(),
      capabilityManifest.skills.map((skill) => skill.id).sort(),
    );
    assert.equal(
      initial.definitions.filter((d) => d.kind === "plugin").length,
      6,
    );
    assert.deepEqual(
      initial.definitions
        .filter((d) => d.kind === "connector")
        .map((d) => d.entryId)
        .sort(),
      ["github", "tencent-docs"],
    );
    assert.equal(
      initial.invocations.length,
      0,
      "providing metadata never fabricates method use",
    );
    const browserMethod = initial.definitions.find(
      (d) => d.entryId === "web-design",
    )!;
    assert.ok(browserMethod.toolReferences?.includes("browser-tools"));
    assert.equal(
      initial.bindings.find((b) => b.entryId === "web-design")?.availability,
      "available",
      "a method can be read without pretending its referenced browser is connected",
    );
    assert.ok(!initial.definitions.some((d) => d.entryId === "browser-tools"));
    assert.ok(
      initial.bindings
        .filter((b) => b.interface.kind === "package")
        .every((b) => b.executor === "selfme"),
    );
    const call = f.registry.beginCall(
        s.id,
        readTool,
        "turn",
        "call",
        "thread",
        { id: "requirements-clarify" },
      ),
      loaded = f.capabilities.load("requirements-clarify"),
      use = f.registry.recordMethod(s.id, call, loaded);
    f.registry.completeCall(call.id, true, loaded);
    const view = f.registry.view("work");
    assert.equal(view.invocations.length, 2);
    assert.equal(use.parentInvocationId, call.id);
    assert.equal(use.result?.hash, loaded.sha256);
    assert.equal(use.result?.verified, false);
    assert.equal(
      view.invocations.find((i) => i.id === call.id)?.status,
      "completed",
    );
    assert.throws(
      () =>
        f.registry.beginCall(s.id, readTool, "turn", "call", "thread", {
          id: "other",
        }),
      /已受理/,
    );
    f.capabilities.change(
      "requirements-clarify",
      "disable",
      f.capabilities.snapshot().revision,
    );
    const disabled = f.registry.view("work");
    assert.equal(
      disabled.bindings.find((b) => b.entryId === "requirements-clarify")
        ?.availability,
      "disabled",
    );
    assert.equal(
      disabled.bindings.find((b) => b.id === use.bindingId)?.availability,
      "expired",
    );
    assert.deepEqual(
      disabled.invocations.find((i) => i.id === use.id),
      use,
      "changing availability never rewrites an earlier receipt",
    );
    assert.throws(() => f.capabilities.load("requirements-clarify"), /未启用/);
    assert.equal(
      disabled.bindings.find((b) => b.interface.name === readTool)
        ?.availability,
      "available",
    );
  } finally {
    await f.close();
  }
});

test("plugin components retain identity across manifest reorder; edits create a new version without changing history", async () => {
  const f = await fixture();
  try {
    const root = path.join(f.directory, "plugin");
    for (const name of ["review", "design"]) {
      await mkdir(path.join(root, name), { recursive: true });
      await writeFile(
        path.join(root, name, "SKILL.md"),
        `---\nname: ${name}\ndescription: Actual ${name} method\n---\nOriginal method.`,
      );
    }
    const manifest = path.join(root, "selfme-plugin.json");
    await writeFile(
      manifest,
      JSON.stringify({ schema: 1, version: "1", skills: ["review", "design"] }),
    );
    const id = f.capabilities.add(
      {
        section: "plugins",
        name: "Local",
        summary: "",
        source: { kind: "directory", location: root },
      },
      f.capabilities.snapshot().revision,
    );
    const original = f.capabilities
      .registrations()
      .find((r) => r.definition.entryId === id + ":0")!;
    const s = f.registry.open(scope("plugin-work"), "thread", CAPABILITY_TOOLS),
      call = f.registry.beginCall(s.id, readTool, "turn", "read", "thread", {
        id: id + ":0",
      }),
      use = f.registry.recordMethod(s.id, call, f.capabilities.load(id + ":0"));
    f.registry.completeCall(call.id, true, { read: true });
    await writeFile(
      manifest,
      JSON.stringify({ schema: 1, version: "1", skills: ["design", "review"] }),
    );
    const reordered = f.capabilities
      .registrations()
      .find((r) => r.definition.entryId === id + ":1")!;
    assert.equal(reordered.definition.id, original.definition.id);
    assert.equal(reordered.definition.source, "custom");
    f.registry.refresh();
    const before = f.registry
      .view("plugin-work")
      .definitions.filter((d) => d.id === original.definition.id);
    assert.equal(
      before.length,
      1,
      "positional catalogue aliases do not become component identity or revision",
    );
    await writeFile(
      path.join(root, "review", "SKILL.md"),
      "---\nname: review\ndescription: Actual review method\n---\nChanged method.",
    );
    f.registry.refresh();
    const after = f.registry.view("plugin-work");
    assert.equal(
      after.definitions.filter((d) => d.id === original.definition.id).length,
      2,
    );
    assert.deepEqual(
      after.invocations.find((i) => i.id === use.id),
      use,
    );
    f.capabilities.change(id, "disable", f.capabilities.snapshot().revision);
    assert.ok(
      f.registry
        .view("plugin-work")
        .bindings.filter(
          (b) =>
            b.entryId?.startsWith(id + ":") && b.availability !== "expired",
        )
        .every((b) => b.availability === "disabled"),
    );
    assert.match(
      await readFile(path.join(root, "review", "SKILL.md"), "utf8"),
      /Changed method/,
    );
  } finally {
    await f.close();
  }
});

test("MCP inventory is scoped to a CLI session, has no inferred cross-source equivalence, and expires on disable", async () => {
  const f = await fixture();
  try {
    const id = f.capabilities.add(
      {
        section: "connectors",
        name: "Custom",
        summary: "",
        source: {
          kind: "http",
          location: "https://fixture.invalid/mcp?token=fixture-secret",
        },
      },
      f.capabilities.snapshot().revision,
    );
    f.capabilities.change(id, "enable", f.capabilities.snapshot().revision);
    // A settings/probe observation must not make an unrelated run connected.
    const server = {
      name: "selfme_" + id.replaceAll("-", "_"),
      runtimeStatus: "connected",
      tools: {
        read: { description: "Read fixture", inputSchema: { type: "object" } },
      },
    };
    f.capabilities.observeMcp([server]);
    const a = f.registry.open(scope("a"), "thread-a", CAPABILITY_TOOLS),
      b = f.registry.open(scope("b"), "thread-b", CAPABILITY_TOOLS),
      c = f.registry.open(
        scope("c", "claude"),
        "claude:thread-c",
        CAPABILITY_TOOLS,
      );
    for (const work of ["a", "b", "c"])
      assert.equal(
        f.registry.view(work).bindings.find((x) => x.entryId === id)
          ?.availability,
        "unknown",
      );
    f.registry.observeMcp(
      a.id,
      [server, { name: "native", tools: { read: {} } }],
      a.configurationRevision,
    );
    assert.equal(
      f.registry.view("a").bindings.find((x) => x.entryId === id)?.availability,
      "available",
    );
    assert.equal(
      f.registry.view("b").bindings.find((x) => x.entryId === id)?.availability,
      "unknown",
    );
    assert.equal(
      f.registry.view("c").bindings.find((x) => x.entryId === id)?.availability,
      "unknown",
    );
    const native = { name: "native", tools: { read: {} } };
    f.registry.observeMcp(c.id, [native], c.configurationRevision);
    const nativeA = f.registry
        .view("a")
        .definitions.find((x) => x.owner === "cli" && x.name === "read")!,
      nativeC = f.registry
        .view("c")
        .definitions.find((x) => x.owner === "cli" && x.name === "read")!;
    assert.notEqual(nativeA.id, nativeC.id);
    assert.equal(
      f.registry
        .view("a")
        .definitions.filter((x) => x.kind === "tool" && x.name === "read")
        .length,
      2,
      "SelfMe and native implementations are not silently merged by name",
    );
    assert.ok(!JSON.stringify(f.registry.view()).includes("fixture-secret"));
    const dshName = ownedMcpServerName(id, "dsh");
    assert.match(dshName, /^[A-Za-z0-9_-]{1,32}$/);
    const antigravityName = ownedMcpServerName(id, "antigravity");
    assert.match(antigravityName, /^selfme_[a-f0-9]{16}$/);
    assert.ok(
      Object.hasOwn(
        f.capabilities.mcpConfig([], true, "antigravity"),
        `mcp_servers.${antigravityName}`,
      ),
    );
    const dsh = f.registry.open(
      scope("dsh", "dsh"),
      "dsh:fixture",
      CAPABILITY_TOOLS,
    );
    f.registry.observeItem(
      dsh.id,
      "turn",
      {
        id: "remote",
        type: "mcpToolCall",
        server: "DeepSeek Harness",
        tool: `mcp__${dshName}__read`,
        status: "completed",
        result: { content: [{ type: "text", text: "Read confirmed" }] },
      },
      true,
    );
    const receiptView = f.registry.view("dsh");
    const invocation = receiptView.invocations.find(
      (i) => i.callId === "remote",
    );
    assert.equal(invocation?.result?.success, true);
    assert.equal(invocation?.result?.verified, false);
    assert.equal(
      receiptView.definitions.find((d) => d.id === invocation?.definitionId)
        ?.owner,
      "selfme",
    );
    f.capabilities.change(id, "disable", f.capabilities.snapshot().revision);
    assert.equal(
      f.registry.view("a").bindings.find((x) => x.entryId === id)?.availability,
      "disabled",
    );
    assert.ok(
      f.registry
        .view("a")
        .bindings.filter((x) => x.interface.server === server.name)
        .every((x) => x.availability === "expired"),
    );
    f.registry.observeItem(
      a.id,
      "turn",
      {
        id: "late-receipt",
        type: "mcpToolCall",
        server: server.name,
        tool: "read",
        status: "completed",
        success: true,
      },
      true,
    );
    const late = f.registry.view("a"),
      receipt = late.invocations.find((i) => i.callId === "late-receipt")!;
    assert.equal(
      late.definitions.find(
        (d) =>
          d.id === receipt.definitionId &&
          d.revision === receipt.definitionRevision,
      )?.owner,
      "selfme",
    );
    assert.equal(
      late.bindings.find((b) => b.id === receipt.bindingId)?.availability,
      "expired",
      "recording an in-flight native receipt does not re-enable a connector",
    );
    f.capabilities.change(id, "enable", f.capabilities.snapshot().revision);
    assert.equal(f.capabilities.availability(id).available, false);
    assert.equal(
      f.registry.view("a").bindings.find((x) => x.entryId === id)?.availability,
      "unknown",
    );
    f.registry.observeMcp(a.id, [server], a.configurationRevision);
    assert.equal(
      f.registry.view("a").bindings.find((x) => x.entryId === id)?.availability,
      "unknown",
      "late inventory from the earlier config is ignored",
    );
    const revision = f.registry.current("run", "a")!.configurationRevision;
    f.registry.observeMcp(a.id, [server], revision);
    assert.equal(
      f.registry.view("a").bindings.find((x) => x.entryId === id)?.availability,
      "available",
    );
    f.registry.observeMcp(a.id, [], revision);
    assert.equal(
      f.registry.view("a").bindings.find((x) => x.entryId === id)?.availability,
      "unavailable",
    );
    f.capabilities.change(
      id,
      "remove-custom",
      f.capabilities.snapshot().revision,
    );
    assert.ok(
      f.registry
        .view("a")
        .bindings.filter((x) => x.entryId === id)
        .every((x) => x.availability === "expired"),
    );
    assert.equal(
      (Object.values(f.capabilities.mcpConfig())[0] as { enabled: boolean })
        .enabled,
      false,
    );
    assert.ok(f.registry.current("run", "b"));
    assert.ok(b.id);
  } finally {
    await f.close();
  }
});

test("native activity records actual outcomes without inventing a callable interface or consuming host calls twice", async () => {
  const f = await fixture();
  try {
    const s = f.registry.open(scope("native"), "thread", CAPABILITY_TOOLS);
    f.registry.observeItem(
      s.id,
      "turn",
      {
        id: "host",
        type: "dynamicToolCall",
        tool: readTool,
        status: "inProgress",
      },
      false,
    );
    assert.equal(f.registry.view("native").invocations.length, 0);
    f.registry.observeItem(
      s.id,
      "turn",
      {
        id: "sdk-wrapper",
        type: "mcpToolCall",
        tool: `mcp__selfme__${readTool}`,
        status: "inProgress",
      },
      false,
    );
    assert.equal(f.registry.view("native").invocations.length, 0);
    const host = f.registry.beginCall(
      s.id,
      readTool,
      "turn",
      "host",
      "thread",
      {},
    );
    f.registry.completeCall(host.id, false, { error: "invalid arguments" });
    const command = {
      id: "command",
      type: "commandExecution",
      command: "fixture only",
      status: "inProgress",
    };
    f.registry.observeItem(s.id, "turn", command, false);
    f.registry.observeItem(
      s.id,
      "turn",
      { ...command, status: "completed", exitCode: 1 },
      true,
    );
    f.registry.observeItem(s.id, "turn", command, false);
    f.registry.observeItem(
      s.id,
      "turn",
      {
        id: "external",
        type: "mcpToolCall",
        server: "unknown",
        tool: "read",
        result: { isError: true },
        status: "completed",
      },
      true,
    );
    const view = f.registry.view("native");
    assert.equal(view.invocations.length, 3);
    assert.ok(view.invocations.every((i) => i.status === "failed"));
    assert.ok(
      view.bindings
        .filter((b) => b.interface.kind === "native-activity")
        .every((b) => b.availability === "unknown"),
    );
    assert.ok(view.invocations.every((i) => i.result?.verified === false));
    assert.throws(
      () =>
        f.registry.beginCall(s.id, "read", "turn", "external", "thread", {}),
      /没有提供/,
    );
  } finally {
    await f.close();
  }
});

test("disconnect, work-scope changes and process restart preserve completed evidence but never revive pending work", async () => {
  const f = await fixture();
  let reopened: Store | undefined, r: CapabilityRegistry | undefined;
  try {
    const a = f.registry.open(scope("a"), "thread-a", CAPABILITY_TOOLS),
      b = f.registry.open(
        scope("b", "claude"),
        "claude:thread-b",
        CAPABILITY_TOOLS,
      ),
      complete = f.registry.beginCall(
        a.id,
        readTool,
        "turn",
        "done",
        "thread-a",
        {},
      ),
      pending = f.registry.beginCall(
        a.id,
        readTool,
        "turn",
        "pending",
        "thread-a",
        {},
      );
    f.registry.completeCall(complete.id, true, { ok: true });
    f.registry.disconnected("codex");
    assert.ok(f.registry.current("run", "b"));
    assert.equal(
      f.registry.view("a").invocations.find((i) => i.id === pending.id)?.status,
      "unknown",
    );
    assert.equal(
      f.registry.view("a").invocations.find((i) => i.id === complete.id)
        ?.status,
      "completed",
    );
    assert.throws(
      () =>
        f.registry.beginCall(a.id, readTool, "turn", "late", "thread-a", {}),
      /已失效/,
    );
    const changed = f.registry.open(
      { ...scope("b", "claude"), cwd: "/other" },
      "claude:thread-b",
      CAPABILITY_TOOLS,
    );
    assert.notEqual(changed.id, b.id);
    assert.equal(
      f.registry.view("b").sessions.find((s) => s.id === b.id)?.closeReason,
      "scope-changed",
    );
    const beforeCrash = f.registry.beginCall(
      changed.id,
      readTool,
      "turn",
      "crash",
      "claude:thread-b",
      {},
    );
    // Simulated crash: close only SQLite, deliberately skip the registry shutdown.
    f.store.close();
    reopened = new Store(f.database);
    const c = new CapabilityService(reopened);
    r = new CapabilityRegistry(reopened, c);
    const restored = r.view();
    assert.ok(restored.sessions.every((s) => s.state === "closed"));
    assert.ok(restored.bindings.every((b) => b.availability === "expired"));
    assert.equal(
      restored.invocations.find((i) => i.id === beforeCrash.id)?.status,
      "unknown",
    );
    assert.equal(
      restored.invocations.find((i) => i.id === complete.id)?.status,
      "completed",
    );
    assert.equal(r.current("run", "b"), undefined);
    const fresh = r.open(
      scope("b", "claude"),
      "claude:thread-b",
      CAPABILITY_TOOLS,
    );
    assert.notEqual(fresh.runtimeId, changed.runtimeId);
    assert.equal(
      r.view("b").invocations.length,
      1,
      "opening a new binding does not replay prior calls",
    );
  } finally {
    if (reopened) {
      r?.close();
      reopened.close();
      await rm(f.directory, { recursive: true, force: true });
    } else await f.close();
  }
});

class RegistryClient extends CodexRPC {
  replies = new Map<string, unknown>();
  override respond(id: string | number, value: unknown) {
    if (String(id).startsWith("registry-test:"))
      this.replies.set(String(id), value);
    else super.respond(id, value);
  }
}
async function until(check: () => boolean) {
  const end = Date.now() + 6000;
  while (!check()) {
    assert.ok(Date.now() < end, "Timed out waiting for runtime");
    await new Promise((r) => setTimeout(r, 10));
  }
}
test("the real Runtime links method reads and failed tool calls to bindings, and native activity stays on its original path", async () => {
  const directory = await mkdtemp(
      path.join(os.tmpdir(), "selfme-registry-runtime-"),
    ),
    rpc = new RegistryClient(process.execPath, [
      fileURLToPath(new URL("./fixtures/app-server.mjs", import.meta.url)),
    ]),
    runtime = new Runtime(new Store(path.join(directory, "state.sqlite")), {
      client: rpc,
      toolInfo: { path: process.execPath, version: "fixture" },
    });
  try {
    await runtime.connect();
    const project = await runtime.command({
        type: "project.add",
        path: directory,
      }),
      result = await runtime.command({
        type: "run.start",
        projectId: project.projectId!,
        text: "registry hold",
        commandId: randomUUID(),
      }),
      runId = result.runId!;
    await until(() => !!runtime.store.run(runId).turnId);
    const run = runtime.store.run(runId);
    const request = async (id: string, args: unknown) => {
      rpc.emit("request", {
        id,
        method: "item/tool/call",
        params: {
          threadId: run.threadId,
          turnId: run.turnId,
          tool: readTool,
          callId: id,
          arguments: args,
        },
      });
      await until(() => rpc.replies.has(id));
      return rpc.replies.get(id) as { success: boolean };
    };
    assert.equal(
      (await request("registry-test:read", { id: "requirements-clarify" }))
        .success,
      true,
    );
    const use = runtime.store.run(runId).capabilityUses![0],
      view = runtime.capabilityRegistry.view(runId);
    assert.ok(
      view.invocations.some(
        (i) => i.id === use.invocationId && i.bindingId === use.bindingId,
      ),
    );
    assert.ok(
      view.definitions.some(
        (d) =>
          d.id === use.definitionId && d.revision === use.definitionRevision,
      ),
    );
    await runtime.command({
      type: "capabilities.change",
      id: "requirements-clarify",
      action: "disable",
      expectedRevision: runtime.capabilities.snapshot().revision,
    });
    assert.equal(
      (await request("registry-test:disabled", { id: "requirements-clarify" }))
        .success,
      false,
    );
    rpc.emit("notification", {
      method: "item/completed",
      params: {
        threadId: run.threadId,
        turnId: run.turnId,
        item: {
          id: "native-read",
          type: "dynamicToolCall",
          tool: "Read",
          status: "completed",
          success: true,
          result: "fixture data",
        },
      },
    });
    assert.ok(runtime.store.items(runId).some((i) => i.id === "native-read"));
    const actual = runtime.capabilityRegistry.view(runId);
    assert.ok(
      actual.invocations.some(
        (i) =>
          i.origin === "native" &&
          i.result?.itemId === "native-read" &&
          i.status === "completed",
      ),
    );
    assert.ok(
      actual.invocations.some(
        (i) => i.origin === "selfme" && i.status === "failed",
      ),
    );
    await runtime.command({
      type: "run.pause",
      runId,
      commandId: randomUUID(),
    });
    await until(() => runtime.store.run(runId).status === "paused");
    assert.ok(
      runtime.capabilityRegistry
        .view(runId)
        .sessions.every((s) => s.state === "closed"),
    );
  } finally {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("concurrent languages retain independent method evidence with the same identity and authorization", async () => {
  const f = await fixture();
  try {
    const en = f.registry.open(
      { ...scope("en"), locale: "en" },
      "thread-en",
      CAPABILITY_TOOLS,
    );
    const zh = f.registry.open(
      { ...scope("zh"), locale: "zh-CN" },
      "thread-zh",
      CAPABILITY_TOOLS,
    );
    const id = "requirements-clarify";
    const inspect = (workId: string) => {
      const v = f.registry.view(workId);
      const d = v.definitions.find((item) => item.entryId === id)!;
      const b = v.bindings.find((item) => item.entryId === id)!;
      return {
        id: d.id,
        hash: d.contentHash,
        availability: b.availability,
        name: d.name,
      };
    };
    const left = inspect("en"),
      right = inspect("zh");
    assert.equal(left.id, right.id);
    assert.equal(left.availability, right.availability);
    assert.notEqual(left.hash, right.hash);
    assert.doesNotMatch(left.name, /\p{Script=Han}/u);
    assert.match(right.name, /\p{Script=Han}/u);
    f.registry.refresh();
    assert.deepEqual(inspect("en"), left);
    assert.deepEqual(inspect("zh"), right);
    for (const session of [en, zh]) {
      const locale = session.scope.locale!;
      const loaded = f.capabilities.load(id, undefined, locale);
      const call = f.registry.beginCall(
        session.id,
        readTool,
        "turn",
        "call-" + session.id,
        "thread-" + session.scope.workId,
        { id },
      );
      const use = f.registry.recordMethod(session.id, call, loaded);
      f.registry.completeCall(call.id, true, loaded);
      assert.equal(use.result?.hash, locale === "en" ? left.hash : right.hash);
      assert.equal(
        f.registry.assembly(session.id).methods.find((m) => m.id === id)?.name,
        loaded.name,
      );
    }
  } finally {
    await f.close();
  }
});
