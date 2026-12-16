import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { CapabilityService } from "../packages/engine/src/capabilities.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { Store } from "../packages/engine/src/store.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Resources } from "../packages/engine/src/resources.ts";
import { resourceAssetFormat } from "../packages/contracts/src/resource-preview.ts";
import { capabilityCatalog } from "../packages/contracts/src/capability-catalog.ts";
async function fixture() {
  const dir = await mkdtemp(
    path.join(tmpdir(), "selfme-capability-realization-"),
  );
  const store = new Store(path.join(dir, "state.sqlite"));
  return {
    dir,
    store,
    close: async () => {
      store.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
test("the approved catalogue ships six complete manifests, all declared method resources and all platform logos", async () => {
  const f = await fixture();
  try {
    const service = new CapabilityService(f.store),
      s = service.snapshot();
    const skills = s.entries.filter((e) => e.section === "skills");
    const plugins = s.entries.filter((e) => e.section === "plugins");
    assert.equal(plugins.length, 6);
    const connectors = s.entries.filter((e) => e.section === "connectors");
    assert.deepEqual(
      connectors.map((e) => e.id),
      ["github", "tencent-docs"],
    );
    const index = JSON.parse(
      await readFile("resources/capabilities/catalog-index.json", "utf8"),
    );
    assert.deepEqual(
      [index.skills, index.plugins, index.connectors],
      [skills.length, plugins.length, connectors.length],
      "the packaged index must agree with the catalogue shown in the app",
    );
    assert.deepEqual((await readdir("resources/images/connectors")).sort(), [
      "github.png",
      "sources.json",
      "tencent-docs.png",
    ]);
    for (const entry of s.entries) {
      for (const r of entry.displayResources || [])
        if (typeof r !== "string" && r.path) {
          const asset = resourceAssetFormat(r.path);
          if (/\.zip$/i.test(r.path)) {
            const { source } = service.locateResource(entry.id, r.path);
            const view = await new Resources().resolve(
              path.dirname(source),
              source,
              undefined,
              { selectedFile: source },
            );
            assert.ok(
              view?.kind === "archive" &&
                view.entryCount > 0 &&
                !view.previewError,
            );
            continue;
          }
          if (asset) {
            const { source } = service.locateResource(entry.id, r.path);
            const view = await new Resources().resolve(
              path.dirname(source),
              source,
              undefined,
              { selectedFile: source },
            );
            assert.ok(view?.kind === "asset");
            assert.deepEqual([view.format, view.mime], asset);
            assert.equal(view.previewError, undefined);
            const bytes = await readFile(view.path);
            assert.equal(view.size, bytes.length);
            if (view.format === "pdf")
              assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
            if (view.format === "word")
              assert.equal(bytes.readUInt32LE(), 0x04034b50);
            continue;
          }
          const resource = service.readResource(entry.id, r.path);
          assert.equal(
            resource.content,
            await readFile(resource.source, "utf8"),
          );
          assert.equal(
            resource.sha256,
            createHash("sha256").update(resource.content).digest("hex"),
          );
          assert.ok(resource.content.length > 10);
        }
      if (entry.logo)
        assert.ok(
          (await readFile(path.join("resources", entry.logo))).length > 0,
        );
      if (entry.section === "skills") {
        assert.equal(service.load(entry.id).version, entry.version);
        const template = service.load(entry.id, "task-check.md");
        assert.match(template.content, /验证|核对/);
      }
    }
    for (const plugin of plugins) {
      assert.equal(plugin.availability.available, true);
      const manifest = JSON.parse(
        service.readResource(
          plugin.id,
          plugin
            .displayResources!.filter((r) => typeof r !== "string")
            .find((r) => r.path?.endsWith("selfme-plugin.json"))!.path!,
        ).content,
      );
      assert.equal(manifest.version, plugin.version);
      assert.equal(manifest.skills.length, plugin.components!.length);
      assert.deepEqual(
        new Set(manifest.skills.map((p: string) => path.basename(p))),
        new Set(plugin.components),
      );
      service.change(plugin.id, "remove", service.snapshot().revision);
      assert.ok(
        service.list().every((e) => !plugin.components!.includes(e.id)),
      );
      service.readResource(
        plugin.id,
        `resources/capabilities/plugins/${plugin.id}/selfme-plugin.json`,
      );
      service.change(plugin.id, "install", service.snapshot().revision);
    }
    assert.equal(
      new Set(capabilityCatalog.map((e) => e.id)).size,
      capabilityCatalog.length,
    );
  } finally {
    await f.close();
  }
});
test("resource inspection is an IPC contract with declared-path and size boundaries, independent of enable state", async () => {
  const f = await fixture();
  let runtime: Runtime | undefined;
  try {
    runtime = new Runtime(f.store);
    const result = await runtime.command({
      type: "capabilities.resource",
      id: "requirements-clarify",
      resource: "resources/capabilities/skills/requirements-clarify/SKILL.md",
    });
    assert.match(result.capabilityResource!.content, /必要选择/);
    const sequence = runtime.snapshot().sequence;
    await assert.rejects(
      runtime.command({
        type: "capabilities.resource",
        id: "requirements-clarify",
        resource: "../../private.key",
      }),
      /声明/,
    );
    assert.equal(runtime.snapshot().sequence, sequence);
    const folder = path.join(f.dir, "method");
    await mkdir(folder);
    await writeFile(
      path.join(folder, "SKILL.md"),
      "---\nname: local\ndescription: local task\n---\nlocal",
    );
    const id = runtime.capabilities.add(
      {
        section: "skills",
        name: "Local",
        summary: "",
        source: { kind: "directory", location: folder },
      },
      runtime.capabilities.snapshot().revision,
    );
    await writeFile(path.join(f.dir, "secret.md"), "not declared");
    await symlink(
      path.join(f.dir, "secret.md"),
      path.join(folder, "outside.md"),
    );
    assert.throws(() => runtime!.capabilities.load(id, "outside.md"), /目录/);
    assert.throws(
      () => runtime!.capabilities.readResource(id, "outside.md"),
      /声明/,
    );
    await writeFile(
      path.join(folder, "SKILL.md"),
      Buffer.from([0xff, 0, 0x41]),
    );
    const preview = await runtime.command({
      type: "capabilities.resource",
      id,
      resource: "SKILL.md",
    });
    assert.equal(preview.resource?.kind, "file");
    assert.equal(preview.resource?.title, "SKILL.md");
    assert.equal(preview.capabilityResource, undefined);
    await writeFile(path.join(folder, "SKILL.md"), "x".repeat(128 * 1024 + 1));
    assert.throws(
      () => runtime!.capabilities.readResource(id, "SKILL.md"),
      /大小限制/,
    );
  } finally {
    if (runtime) {
      await runtime.close();
      await rm(f.dir, { recursive: true, force: true });
    } else await f.close();
  }
});
test("the earlier package choices migrate once without re-enabling methods previously disabled by a parent", async () => {
  const f = await fixture();
  try {
    f.store.putPreference("capabilities", {
      schema: 1,
      revision: 9,
      installed: [
        "product-methods",
        "research",
        "design-studio",
        "web-delivery",
        "quality-delivery",
        "product-improvement",
        "software-engineering",
        "documents",
      ],
      disabled: [
        "research",
        "product-improvement",
        "documents",
        "requirements-clarify",
      ],
      custom: [],
      observations: {},
    });
    const service = new CapabilityService(f.store),
      s = service.snapshot();
    assert.equal(s.revision, 10);
    assert.equal(s.installed.length, 6);
    for (const id of [
      "source-research",
      "comparison-research",
      "product-experience",
      "interface-review",
      "technical-writing",
      "spreadsheet-analysis",
      "requirements-clarify",
    ])
      assert.equal(service.availability(id).available, false, id);
    assert.equal(service.availability("bug-diagnosis").available, true);
    assert.equal(service.availability("architecture-design").available, true);
    const reopened = new CapabilityService(f.store);
    assert.deepEqual(reopened.snapshot(), s);
    assert.ok(
      !s.installed.includes("research") &&
        !s.installed.includes("product-improvement"),
    );
  } finally {
    await f.close();
  }
});
test("a rich local plugin exposes its actual methods and resources; removal preserves the source files", async () => {
  const f = await fixture();
  try {
    const base = path.join(f.dir, "plugin"),
      method = path.join(base, "skills", "review");
    await mkdir(method, { recursive: true });
    await writeFile(
      path.join(method, "SKILL.md"),
      '---\nname: review-local\ndescription: "Review actual behavior"\n---\nUse ../../guide.md when needed.',
    );
    await writeFile(
      path.join(base, "guide.md"),
      "# Local guide\nCheck real results.",
    );
    const archiveBytes = await readFile(
      "resources/capabilities/workbench-samples/rea/Leafnote-1.4.0.zip",
    );
    await writeFile(path.join(base, "review-materials.zip"), archiveBytes);
    await writeFile(
      path.join(base, "selfme-plugin.json"),
      JSON.stringify({
        schema: 1,
        id: "local",
        name: "Review",
        version: "2.4.1",
        publisher: "My team",
        skills: ["skills/review"],
        resources: ["guide.md", "review-materials.zip"],
        tools: [],
      }),
    );
    const c = new CapabilityService(f.store),
      id = c.add(
        {
          section: "plugins",
          name: "Review package",
          summary: "",
          source: { kind: "directory", location: base },
        },
        c.snapshot().revision,
      );
    const plugin = c.get(id),
      child = c.get(id + ":0");
    assert.equal(plugin.version, "2.4.1");
    assert.equal(child.name, "review-local");
    assert.equal(child.summary, "Review actual behavior");
    assert.equal(c.list().filter((e) => e.id === child.id).length, 1);
    assert.match(c.readResource(id, "guide.md").content, /real results/);
    assert.match(c.readResource(child.id, "SKILL.md").content, /guide.md/);
    assert.match(c.load(child.id, "../../guide.md").content, /real results/);
    const archive = c.load(child.id, "../../review-materials.zip");
    assert.equal(archive.mime, "application/zip");
    assert.equal(
      archive.sha256,
      createHash("sha256").update(archiveBytes).digest("hex"),
    );
    assert.deepEqual(await readFile(archive.localFile!), archiveBytes);
    c.change(id, "disable", c.snapshot().revision);
    assert.equal(c.availability(child.id).available, false);
    assert.throws(() => c.load(child.id), /未启用/);
    c.change(id, "enable", c.snapshot().revision);
    assert.equal(c.list().find((e) => e.id === child.id)!.available, true);
    c.change(id, "remove-custom", c.snapshot().revision);
    assert.ok(
      !c.snapshot().entries.some((e) => e.id === id || e.id === child.id),
    );
    assert.match(
      await readFile(path.join(base, "guide.md"), "utf8"),
      /real results/,
    );
  } finally {
    await f.close();
  }
});
test("plugin validation rejects escaped resources and invalid methods before changing installation state", async () => {
  const f = await fixture();
  try {
    const base = path.join(f.dir, "plugin");
    await mkdir(base);
    await writeFile(path.join(f.dir, "private.md"), "private");
    await writeFile(
      path.join(base, "selfme-plugin.json"),
      JSON.stringify({ schema: 1, skills: [], resources: ["../private.md"] }),
    );
    const c = new CapabilityService(f.store),
      before = c.snapshot();
    assert.throws(
      () =>
        c.add(
          {
            section: "plugins",
            name: "Escaped",
            summary: "",
            source: { kind: "directory", location: base },
          },
          before.revision,
        ),
      /目录/,
    );
    assert.deepEqual(c.snapshot(), before);
    await mkdir(path.join(base, "skill"));
    await writeFile(path.join(base, "skill/SKILL.md"), "not a valid skill");
    await writeFile(
      path.join(base, "selfme-plugin.json"),
      JSON.stringify({ schema: 1, skills: ["skill"] }),
    );
    assert.throws(
      () =>
        c.add(
          {
            section: "plugins",
            name: "Invalid",
            summary: "",
            source: { kind: "directory", location: base },
          },
          before.revision,
        ),
      /名称与用途/,
    );
    assert.deepEqual(c.snapshot(), before);
  } finally {
    await f.close();
  }
});
test("a custom connector contributes only its owned per-thread service and derives availability from tools", async () => {
  const f = await fixture();
  try {
    const c = new CapabilityService(f.store),
      id = c.add(
        {
          section: "connectors",
          name: "My service",
          summary: "",
          source: { kind: "http", location: "http://127.0.0.1:54321/mcp" },
        },
        c.snapshot().revision,
      );
    assert.equal(c.availability(id).available, false);
    const key = "mcp_servers.selfme_" + id.replaceAll("-", "_");
    assert.equal((c.mcpConfig()[key] as { enabled: boolean }).enabled, false);
    c.change(id, "enable", c.snapshot().revision);
    c.observeMcp([
      { name: key.slice("mcp_servers.".length), tools: { read_note: {} } },
    ]);
    assert.equal(c.availability(id).available, true);
    const reopened = new CapabilityService(f.store);
    assert.equal(reopened.availability(id).available, false);
    c.change(id, "remove-custom", c.snapshot().revision);
    assert.equal((c.mcpConfig()[key] as { enabled: boolean }).enabled, false);
  } finally {
    await f.close();
  }
});

async function connectorFixture() {
  const f = await fixture();
  const runtime = new Runtime(f.store);
  const requests: string[] = [];
  let mode: "ready" | "unauthorized" | "empty" = "ready";
  let beforeList: (() => Promise<void>) | undefined;
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") return response.writeHead(405).end();
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part);
    const input = JSON.parse(Buffer.concat(parts).toString());
    requests.push(input.method);
    if (mode === "unauthorized") return response.writeHead(401).end();
    if (input.id === undefined) return response.writeHead(202).end();
    if (input.method === "tools/list") await beforeList?.();
    const result =
      input.method === "initialize"
        ? {
            protocolVersion: input.params.protocolVersion,
            serverInfo: { name: "isolated-test", version: "1.0.0" },
            capabilities: { tools: {} },
          }
        : {
            tools:
              mode === "empty"
                ? []
                : [{ name: "read_note", inputSchema: { type: "object" } }],
          };
    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: input.id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  const id = runtime.capabilities.add(
    {
      section: "connectors",
      name: "Isolated service",
      summary: "",
      source: { kind: "http", location: `http://127.0.0.1:${port}/mcp` },
    },
    runtime.capabilities.snapshot().revision,
  );
  return {
    ...f,
    runtime,
    id,
    requests,
    setMode(value: typeof mode) {
      mode = value;
    },
    pauseList(fn: () => Promise<void>) {
      beforeList = fn;
    },
    action(action: "connect" | "disconnect") {
      return runtime.command({
        type: "capabilities.change",
        id,
        action,
        expectedRevision: runtime.capabilities.snapshot().revision,
      });
    },
    async close() {
      await runtime.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(f.dir, { recursive: true, force: true });
    },
  };
}

test("settings can list one connector with any of eight CLI preferences and start no model sessions", async () => {
  const f = await connectorFixture();
  try {
    const tools = [
      "codex",
      "claude",
      "antigravity",
      "grok",
      "qwen",
      "kimi",
      "minimax",
      "dsh",
    ];
    for (const tool of tools) {
      f.store.putPreference("agent.default", tool);
      await f.action("connect");
      assert.equal(f.runtime.capabilities.availability(f.id).available, true);
      assert.equal(f.runtime.snapshot().runs.length, 0);
      assert.equal(f.runtime.snapshot().conversations.length, 0);
      const probe = f.runtime.capabilityRegistry.view();
      assert.ok(
        probe.sessions.some(
          (s) =>
            s.scope.kind === "probe" &&
            s.scope.toolId === tool &&
            s.state === "closed",
        ),
      );
      assert.ok(
        probe.bindings.some(
          (b) => b.entryId === f.id && b.lastObservation?.available === true,
        ),
      );
      assert.ok(probe.bindings.every((b) => b.availability === "expired"));
      await f.action("disconnect");
      assert.equal(f.runtime.capabilities.availability(f.id).available, false);
    }
    assert.equal(
      f.requests.filter((m) => m === "tools/list").length,
      tools.length,
    );
    assert.ok(!f.requests.includes("tools/call"));
  } finally {
    await f.close();
  }
});

test("an empty or unauthorized service stays disabled, and an old result cannot re-enable a disconnected service", async () => {
  const f = await connectorFixture();
  let resume = () => {};
  try {
    f.setMode("empty");
    await assert.rejects(f.action("connect"), /未提供可调用的工具/);
    f.setMode("unauthorized");
    assert.deepEqual((await f.action("connect")).connectorCheck, {
      state: "authorization",
    });
    assert.ok(f.runtime.capabilities.snapshot().disabled.includes(f.id));
    assert.equal(f.runtime.capabilities.availability(f.id).available, false);
    f.setMode("ready");
    const pending = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const started = new Promise<void>((resolve) => {
      f.pauseList(async () => {
        resolve();
        await pending;
      });
    });
    const connecting = f.action("connect");
    await started;
    await f.action("disconnect");
    resume();
    await assert.rejects(connecting, /能力配置已有变化/);
    assert.ok(f.runtime.capabilities.snapshot().disabled.includes(f.id));
    assert.equal(f.runtime.capabilities.availability(f.id).available, false);
  } finally {
    resume();
    await f.close();
  }
});

test("Codex releases its earlier connector set before continuing the same native conversation", async () => {
  const f = await fixture();
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  class TracedCodex extends CodexRPC {
    override request<T = unknown>(
      method: string,
      params: unknown,
      timeoutMs?: number,
    ) {
      calls.push({ method, params: params as Record<string, unknown> });
      return super.request<T>(method, params, timeoutMs);
    }
  }
  const rpc = new TracedCodex(process.execPath, [
    fileURLToPath(new URL("./fixtures/app-server.mjs", import.meta.url)),
  ]);
  const runtime = new Runtime(f.store, {
    client: rpc,
    toolInfo: { path: process.execPath, version: "fixture" },
  });
  async function finished(id: string) {
    const deadline = Date.now() + 6000;
    for (;;) {
      const run = f.store.run(id);
      if (run.status === "completed") return run;
      assert.ok(
        !["failed", "recoverable", "paused"].includes(run.status),
        run.error ?? run.status,
      );
      assert.ok(Date.now() < deadline, "Fixture turn did not complete");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  try {
    const c = runtime.capabilities;
    const id = c.add(
      {
        section: "connectors",
        name: "Test MCP",
        summary: "",
        source: { kind: "http", location: "http://fixture.invalid/mcp" },
      },
      c.snapshot().revision,
    );
    c.change(id, "enable", c.snapshot().revision);
    const server = "selfme_" + id.replaceAll("-", "_");
    assert.equal(
      (c.mcpConfig()["mcp_servers." + server] as { enabled: boolean }).enabled,
      false,
    );
    c.observeMcp([{ name: server, tools: { read_note: {} } }]);
    assert.equal(
      (c.mcpConfig()["mcp_servers." + server] as { enabled: boolean }).enabled,
      true,
    );
    const project = await runtime.command({ type: "project.add", path: f.dir });
    const first = await runtime.command({
      type: "run.start",
      projectId: project.projectId!,
      text: "Fixture connector turn",
      commandId: crypto.randomUUID(),
    });
    const previous = await finished(first.runId!);
    assert.ok(previous.threadId);
    const baseline = calls.length;
    await runtime.command({
      type: "capabilities.change",
      id,
      action: "disconnect",
      expectedRevision: c.snapshot().revision,
    });
    const followup = await runtime.command({
      type: "conversation.message",
      conversationId: previous.conversationId!,
      text: "Fixture turn after disconnect",
      commandId: crypto.randomUUID(),
    });
    await finished(followup.runId!);
    const relevant = calls
      .slice(baseline)
      .filter(
        (call) =>
          call.params.threadId === previous.threadId &&
          (call.method === "thread/unsubscribe" ||
            call.method === "thread/resume"),
      );
    assert.deepEqual(
      relevant.map((call) => call.method),
      ["thread/unsubscribe", "thread/resume"],
    );
    const config = relevant[1].params.config as Record<
      string,
      { enabled: boolean }
    >;
    assert.equal(
      config["mcp_servers.selfme_" + id.replaceAll("-", "_")]?.enabled,
      false,
    );
  } finally {
    await runtime.close();
    await rm(f.dir, { recursive: true, force: true });
  }
});
