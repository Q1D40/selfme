import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  realpath,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Store } from "../packages/engine/src/store.ts";
import { CapabilityService } from "../packages/engine/src/capabilities.ts";
import { CapabilityRegistry } from "../packages/engine/src/capability-registry.ts";
import { CAPABILITY_TOOLS } from "../packages/engine/src/codex/capability-tools.ts";
import {
  codexSkillInventory,
  nativeMcpNames,
} from "../packages/engine/src/native-capabilities.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";

const body =
  "---\nname: shared-review\ndescription: Review the actual project\n---\nRead the sources and verify concrete behavior.\n";
async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "selfme-assembly-")),
    store = new Store(path.join(directory, "state.sqlite")),
    capabilities = new CapabilityService(store),
    registry = new CapabilityRegistry(store, capabilities);
  return {
    directory,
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
async function shared(capabilities: CapabilityService, directory: string) {
  const root = path.join(directory, "plugin"),
    method = path.join(root, "review"),
    manifest = path.join(root, "selfme-plugin.json"),
    file = path.join(method, "SKILL.md");
  await mkdir(method, { recursive: true });
  await writeFile(file, body);
  await writeFile(
    manifest,
    JSON.stringify({ schema: 1, version: "1.0", skills: ["review"] }),
  );
  const plugin = capabilities.add(
      {
        section: "plugins",
        name: "Team methods",
        summary: "",
        source: { kind: "directory", location: root },
      },
      capabilities.snapshot().revision,
    ),
    standalone = capabilities.add(
      {
        section: "skills",
        name: "Standalone review",
        summary: "Same method, standalone entry",
        source: { kind: "directory", location: method },
      },
      capabilities.snapshot().revision,
    );
  return {
    root,
    method,
    manifest,
    file: await realpath(file),
    plugin,
    child: plugin + ":0",
    standalone,
  };
}
const open = (f: Awaited<ReturnType<typeof fixture>>, work = "work") =>
  f.registry.open(
    {
      kind: "run",
      workId: work,
      toolId: "codex",
      cwd: f.directory,
      projectId: "project",
      conversationId: work,
    },
    "thread:" + work,
    CAPABILITY_TOOLS,
  );

test("same source, contents and reader boundary get one discovery entry while aliases and independent enable choices survive", async () => {
  const f = await fixture();
  try {
    const x = await shared(f.capabilities, f.directory),
      s = open(f),
      plan = f.registry.assembly(s.id),
      group = plan.choices.find((c) =>
        c.aliases.some((a) => a.id === x.child),
      )!;
    assert.deepEqual(
      new Set(group.aliases.map((a) => a.id)),
      new Set([x.child, x.standalone]),
    );
    assert.equal(group.reason, "same-source-method");
    assert.equal(
      plan.methods.filter((m) =>
        m.selection.aliases.some((a) => a.id === x.child),
      ).length,
      1,
    );
    assert.equal(
      f.capabilities
        .snapshot()
        .entries.filter((e) => e.id === x.child || e.id === x.standalone)
        .length,
      2,
    );
    assert.equal(
      f.capabilities.instructions(plan).split(group.id).length - 1,
      1,
    );
    const found = f.registry.assembly(s.id, "shared-review");
    assert.ok(
      found.methods.some((m) => m.id === group.id),
      "querying a secondary alias still finds the group",
    );
    const old = f.registry.recordAssembly(s.id, plan, "catalog");
    assert.equal(f.registry.recordAssembly(s.id, plan, "catalog").id, old.id);
    f.capabilities.change(
      group.id,
      "disable",
      f.capabilities.snapshot().revision,
    );
    const next = f.registry.assembly(s.id),
      remaining = next.choices.find((c) =>
        c.aliases.some((a) => a.id === x.child || a.id === x.standalone),
      )!;
    assert.notEqual(remaining.id, group.id);
    assert.equal(remaining.aliases.length, 1);
    assert.throws(() => f.capabilities.load(group.id), /未启用/);
    assert.equal(f.capabilities.load(remaining.id).content, body);
    assert.deepEqual(
      f.registry.view("work").assemblies.find((a) => a.id === old.id),
      old,
      "later enable changes do not rewrite selection evidence",
    );
    const legacy = path.join(f.directory, "legacy-method");
    await mkdir(legacy);
    await writeFile(path.join(legacy, "SELFME.md"), "Local host guidance.");
    const id = f.capabilities.add(
      {
        section: "enhancements",
        name: "Legacy method",
        summary: "Local host guidance",
        source: { kind: "directory", location: legacy },
      },
      f.capabilities.snapshot().revision,
    );
    assert.equal(
      f.capabilities.instructions().split(id).length - 1,
      1,
      "compatible older methods also pass through the single assembly path",
    );
  } finally {
    await f.close();
  }
});

test("equal names or equal bytes cannot merge different sources; extra declared resources keep reader contracts separate", async () => {
  const f = await fixture();
  try {
    const x = await shared(f.capabilities, f.directory),
      copy = path.join(f.directory, "copy");
    await mkdir(copy);
    await writeFile(path.join(copy, "SKILL.md"), body);
    const copied = f.capabilities.add(
      {
        section: "skills",
        name: "Standalone review",
        summary: "Same bytes in a different directory",
        source: { kind: "directory", location: copy },
      },
      f.capabilities.snapshot().revision,
    );
    let plan = f.capabilities.assemble();
    assert.ok(
      !plan.choices
        .find((c) => c.aliases.some((a) => a.id === x.child))!
        .aliases.some((a) => a.id === copied),
    );
    await writeFile(
      path.join(x.root, "guide.md"),
      "A declared package resource.",
    );
    await writeFile(
      x.manifest,
      JSON.stringify({
        schema: 1,
        version: "1.0",
        skills: ["review"],
        resources: ["guide.md"],
      }),
    );
    plan = f.capabilities.assemble();
    assert.equal(plan.choices.find((c) => c.id === x.child)!.aliases.length, 1);
    assert.equal(
      plan.choices.find((c) => c.id === x.standalone)!.aliases.length,
      1,
    );
    assert.match(
      f.capabilities.load(x.child, "../guide.md").content,
      /package resource/,
    );
    assert.throws(
      () => f.capabilities.load(x.standalone, "../guide.md"),
      /目录/,
    );
  } finally {
    await f.close();
  }
});

test("native discovery reuses only a shared method file in the same work, keeps the full reader, and records actual execution separately", async () => {
  const f = await fixture();
  try {
    const x = await shared(f.capabilities, f.directory),
      a = open(f, "a"),
      b = open(f, "b"),
      skill = {
        name: "shared-review",
        description: "Native method",
        path: x.file,
        enabled: true,
        cwd: f.directory,
      };
    f.registry.observeSkills(a.id, [skill], a.configurationRevision);
    const plan = f.registry.assembly(a.id),
      choice = plan.choices.find((c) =>
        c.aliases.some((z) => z.id === x.child),
      )!;
    assert.equal(choice.provider, "native");
    assert.ok(choice.nativeBindingId);
    assert.equal(
      f.registry
        .assembly(b.id)
        .choices.find((c) => c.aliases.some((z) => z.id === x.child))!.provider,
      "selfme",
    );
    assert.equal(
      f.registry.view("a").invocations.length,
      0,
      "discovery is not a native invocation",
    );
    let call = f.registry.beginCall(
      a.id,
      "selfme_capability_read",
      "turn",
      "read-1",
      "thread:a",
      { id: x.child },
    );
    call = f.registry.selectForCall(call, x.child, "method-read").invocation;
    const loaded = f.capabilities.load(x.child),
      use = f.registry.recordMethod(a.id, call, loaded);
    f.registry.completeCall(call.id, true, loaded);
    assert.equal(loaded.content, body);
    assert.equal(use.origin, "selfme");
    assert.ok(use.selectionId);
    assert.equal(
      f.capabilities.load(x.child).content,
      body,
      "an explicit re-read after context compaction still gets the entire method",
    );
    f.registry.observeSkills(
      a.id,
      [{ ...skill, enabled: false }],
      a.configurationRevision,
    );
    assert.equal(
      f.registry
        .assembly(a.id)
        .choices.find((c) => c.aliases.some((z) => z.id === x.child))!.provider,
      "selfme",
    );
    assert.equal(f.capabilities.load(x.child).content, body);
    f.registry.observeSkills(
      a.id,
      [{ ...skill, path: path.join(f.directory, "never-opened", "SKILL.md") }],
      a.configurationRevision,
    );
    assert.equal(
      f.registry
        .assembly(a.id)
        .choices.find((c) => c.aliases.some((z) => z.id === x.child))!.provider,
      "selfme",
    );
    assert.ok(
      !f.registry
        .view("a")
        .definitions.find(
          (d) =>
            d.source === "native" &&
            d.name === "shared-review" &&
            !d.methodSourceHash,
        )?.contentHash,
    );
  } finally {
    await f.close();
  }
});

test("resource scope, native invalidations and file revisions prevent stale native reuse", async () => {
  const f = await fixture();
  try {
    const x = await shared(f.capabilities, f.directory),
      s = open(f),
      skill = {
        name: "shared-review",
        description: "",
        path: x.file,
        enabled: true,
        cwd: f.directory,
      };
    f.registry.observeSkills(s.id, [skill], s.configurationRevision);
    f.registry.observeSkills(
      s.id,
      [{ ...skill, cwd: "/another-project" }],
      s.configurationRevision,
    );
    assert.equal(
      f.registry
        .assembly(s.id)
        .choices.find((c) => c.aliases.some((a) => a.id === x.child))!.provider,
      "native",
      "foreign metadata never replaces this work's inventory",
    );
    f.registry.invalidateSkills("codex");
    f.registry.observeSkills(s.id, [skill], s.configurationRevision, 0);
    assert.equal(
      f.registry
        .assembly(s.id)
        .choices.find((c) => c.aliases.some((a) => a.id === x.child))!.provider,
      "selfme",
    );
    const generation = f.registry.current("run", "work")!.skillRevision!;
    f.registry.observeSkills(
      s.id,
      [skill],
      s.configurationRevision,
      generation,
    );
    assert.equal(
      f.registry
        .assembly(s.id)
        .choices.find((c) => c.aliases.some((a) => a.id === x.child))!.provider,
      "native",
    );
    await writeFile(x.file, body + "New project constraint.\n");
    assert.equal(
      f.registry
        .assembly(s.id)
        .choices.find((c) => c.aliases.some((a) => a.id === x.child))!.provider,
      "selfme",
      "a native snapshot does not prove it saw the new file version",
    );
    assert.match(
      f.capabilities.load(x.child).content,
      /New project constraint/,
    );
    await writeFile(path.join(x.root, "guide.md"), "Additional scope");
    await writeFile(
      x.manifest,
      JSON.stringify({
        schema: 1,
        skills: ["review"],
        resources: ["guide.md"],
      }),
    );
    f.registry.observeSkills(
      s.id,
      [skill],
      s.configurationRevision,
      generation,
    );
    const scoped = f.registry.assembly(s.id);
    assert.equal(
      scoped.choices.find((c) => c.id === x.child)!.provider,
      "selfme",
      "native skill metadata cannot prove access to a SelfMe-specific external resource contract",
    );
    assert.equal(
      scoped.choices.find((c) => c.id === x.standalone)!.provider,
      "native",
    );
  } finally {
    await f.close();
  }
});

test("public discovery validates cwd and metadata without reading files or credential fields", () => {
  const cwd = path.resolve("/fixture/project"),
    file = path.join(cwd, "SKILL.md");
  let credentialReads = 0;
  const server = {
      get headers() {
        credentialReads++;
        throw Error("do not inspect credentials");
      },
    },
    config = {
      mcp_servers: { existing: server },
      "mcp_servers.second.enabled": true,
    };
  assert.deepEqual(nativeMcpNames(config), ["existing", "second"]);
  assert.equal(credentialReads, 0);
  assert.equal(
    codexSkillInventory({ data: [{ cwd: "/different", skills: [] }] }, cwd),
    null,
  );
  assert.equal(codexSkillInventory({}, cwd), null);
  const values = codexSkillInventory(
    {
      data: [
        {
          cwd,
          skills: [
            {
              name: "local",
              description: "method",
              path: pathToFileURL(file).href,
              enabled: true,
              apiKey: "private",
            },
            { name: "relative", path: "SKILL.md", enabled: true },
            {
              name: "remote",
              path: "https://example.com/SKILL.md",
              enabled: true,
            },
            { name: "false-string", path: file, enabled: "false" },
          ],
        },
      ],
    },
    cwd,
  )!;
  assert.equal(values.length, 1);
  assert.equal(values[0].path, file);
  assert.ok(!JSON.stringify(values).includes("private"));
});

test("known native names block only our injection, including retired transports; account-unknown connections never merge by URL", async () => {
  const f = await fixture();
  try {
    const add = (section: "mcp" | "connectors") =>
        f.capabilities.add(
          {
            section,
            name: section,
            summary: "",
            source: {
              kind: "http",
              location: "https://fixture.invalid/mcp?token=fixture-secret",
            },
          },
          f.capabilities.snapshot().revision,
        ),
      id = add("connectors"),
      other = add("mcp"),
      name = "selfme_" + id.replaceAll("-", "_");
    f.capabilities.change(id, "enable", f.capabilities.snapshot().revision);
    f.capabilities.change(other, "enable", f.capabilities.snapshot().revision);
    assert.equal(Object.keys(f.capabilities.mcpConfig()).length, 2);
    const plan = f.capabilities.assemble({ reservedMcpNames: [name] }),
      config = f.capabilities.mcpConfig([name]);
    assert.ok(plan.conflicts.some((c) => c.id === id));
    assert.ok(!Object.hasOwn(config, "mcp_servers." + name));
    assert.equal(Object.keys(config).length, 1);
    const s = f.registry.open(
      { kind: "run", workId: "collision", toolId: "codex", cwd: f.directory },
      "thread",
      CAPABILITY_TOOLS,
      { reservedMcpNames: [name] },
    );
    const native = { name, source: "user", tools: { read: {} } };
    f.registry.observeMcp(s.id, [native], s.configurationRevision);
    const view = f.registry.view("collision"),
      owned = view.bindings.find((b) => b.entryId === id)!;
    assert.equal(owned.availability, "unavailable");
    assert.equal(owned.reason, "native-server-name-conflict");
    assert.ok(
      view.definitions.some((d) => d.owner === "cli" && d.name === "read"),
    );
    f.capabilities.observeMcp([native], { excludedNames: [name] });
    assert.equal(f.capabilities.availability(id).available, false);
    f.capabilities.change(
      id,
      "remove-custom",
      f.capabilities.snapshot().revision,
    );
    assert.ok(
      !Object.hasOwn(f.capabilities.mcpConfig([name]), "mcp_servers." + name),
      "a retired disabled overlay must not disable a user-owned server",
    );
    assert.ok(
      !JSON.stringify(
        f.registry.recordAssembly(s.id, plan, "thread-instructions"),
      ).includes("fixture-secret"),
    );
  } finally {
    await f.close();
  }
});

class AssemblyClient extends CodexRPC {
  replies = new Map<string, unknown>();
  starts: Array<Record<string, any>> = [];
  skillPath = "";
  reserved = "";
  cwd = "";
  unsupported = false;
  override respond(id: string | number, value: unknown) {
    if (String(id).startsWith("assembly-test:"))
      this.replies.set(String(id), value);
    else super.respond(id, value);
  }
  override async request<T = unknown>(
    method: string,
    params: unknown,
    timeout?: number,
  ): Promise<T> {
    if (method === "skills/list") {
      if (this.unsupported) throw Error("skills discovery unavailable");
      const cwd = (params as { cwds: string[] }).cwds[0];
      return {
        data: [
          {
            cwd,
            skills: [
              {
                name: "shared-review",
                description: "Native method",
                path: this.skillPath,
                enabled: true,
              },
            ],
            errors: [],
          },
        ],
      } as T;
    }
    if (method === "thread/start" || method === "thread/resume")
      this.starts.push(structuredClone(params as Record<string, any>));
    if (method === "mcpServerStatus/list")
      return {
        data: this.reserved
          ? [{ name: this.reserved, source: "user", tools: { read: {} } }]
          : [],
        nextCursor: null,
      } as T;
    const result = await super.request<Record<string, any>>(
      method,
      params,
      timeout,
    );
    if (method === "config/read" && this.reserved)
      result.config = {
        ...result.config,
        mcp_servers: {
          [this.reserved]: {
            url: "https://native.invalid/mcp",
            headers: { authorization: "native-secret" },
          },
        },
      };
    return result as T;
  }
}
async function until(check: () => boolean) {
  const end = Date.now() + 6000;
  while (!check()) {
    assert.ok(Date.now() < end, "runtime did not reach expected state");
    await new Promise((r) => setTimeout(r, 10));
  }
}
test("real Runtime uses the assembly in thread instructions and catalog calls, preserves native names, and always returns complete explicit reads", async () => {
  const directory = await mkdtemp(
      path.join(os.tmpdir(), "selfme-assembly-runtime-"),
    ),
    rpc = new AssemblyClient(process.execPath, [
      fileURLToPath(new URL("./fixtures/app-server.mjs", import.meta.url)),
    ]),
    runtime = new Runtime(new Store(path.join(directory, "state.sqlite")), {
      client: rpc,
      toolInfo: { path: process.execPath, version: "fixture" },
    });
  try {
    const x = await shared(runtime.capabilities, directory);
    rpc.skillPath = x.file;
    const connector = runtime.capabilities.add(
      {
        section: "connectors",
        name: "Declared service",
        summary: "",
        source: { kind: "http", location: "https://selfme.invalid/mcp" },
      },
      runtime.capabilities.snapshot().revision,
    );
    runtime.capabilities.change(
      connector,
      "enable",
      runtime.capabilities.snapshot().revision,
    );
    rpc.reserved = "selfme_" + connector.replaceAll("-", "_");
    await runtime.connect();
    const project = await runtime.command({
        type: "project.add",
        path: directory,
      }),
      started = await runtime.command({
        type: "run.start",
        projectId: project.projectId!,
        text: "assembly hold",
        commandId: randomUUID(),
      }),
      runId = started.runId!;
    await until(
      () =>
        !!runtime.store.run(runId).turnId &&
        runtime.capabilityRegistry.current("run", runId)?.skillInventory ===
          "observed",
    );
    const run = runtime.store.run(runId),
      session = runtime.capabilityRegistry.current("run", runId)!;
    const actualStart = rpc.starts.find((p) => Array.isArray(p.dynamicTools));
    assert.ok(actualStart);
    assert.ok(
      !Object.hasOwn(actualStart.config, "mcp_servers." + rpc.reserved),
    );
    assert.ok(
      actualStart.dynamicTools.some(
        (t: { name: string }) => t.name === "selfme_context_read",
      ),
    );
    const original = runtime.capabilityRegistry
      .view(runId)
      .assemblies.find((a) => a.stage === "thread-instructions")!;
    assert.ok(original.conflicts.some((c) => c.id === connector));
    assert.equal(
      original.choices.find((c) => c.aliases.some((a) => a.id === x.child))!
        .aliases.length,
      2,
    );
    assert.equal(runtime.capabilities.availability(connector).available, false);
    const request = async (id: string, tool: string, args: unknown) => {
      rpc.emit("request", {
        id,
        method: "item/tool/call",
        params: {
          threadId: run.threadId,
          turnId: run.turnId,
          tool,
          callId: id,
          arguments: args,
        },
      });
      await until(() => rpc.replies.has(id));
      const reply = rpc.replies.get(id) as {
        success: boolean;
        contentItems: Array<{ text: string }>;
      };
      assert.equal(reply.success, true);
      return JSON.parse(reply.contentItems[0].text);
    };
    const catalog = await request(
      "assembly-test:catalog",
      "selfme_capabilities",
      { query: "shared-review" },
    );
    assert.equal(catalog.length, 1);
    assert.equal(catalog[0].native.name, "shared-review");
    assert.equal(catalog[0].aliases.length, 2);
    const first = await request(
        "assembly-test:read1",
        "selfme_capability_read",
        { id: x.child },
      ),
      second = await request("assembly-test:read2", "selfme_capability_read", {
        id: x.child,
      });
    assert.equal(first.content, body);
    assert.equal(second.content, body);
    // Discovery and the fixture's native execution arrive independently; do not race the event stream.
    await until(() =>
      runtime.capabilityRegistry
        .view(runId)
        .invocations.some((i) => i.origin === "native"),
    );
    const v = runtime.capabilityRegistry.view(runId);
    assert.ok(
      v.invocations
        .filter((i) => i.origin === "selfme")
        .every((i) => i.selectionId),
    );
    assert.equal(v.invocations.filter((i) => i.kind === "method").length, 2);
    assert.equal(
      v.invocations.filter((i) => i.origin === "native").length,
      1,
      "only the fixture's actual native command is an execution, not the discovered skill",
    );
    rpc.unsupported = true;
    rpc.emit("notification", { method: "skills/changed", params: {} });
    await until(
      () =>
        runtime.capabilityRegistry.current("run", runId)?.skillRevision === 1,
    );
    const fallback = await request(
      "assembly-test:fallback",
      "selfme_capabilities",
      { query: "shared-review" },
    );
    assert.equal(fallback.length, 1);
    assert.equal(fallback[0].native, undefined);
    assert.equal(runtime.store.run(runId).status, "running");
    assert.ok(session.id);
    assert.equal(await readFile(x.file, "utf8"), body);
  } finally {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
});
