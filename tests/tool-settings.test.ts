import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, chmod, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Store } from "../packages/engine/src/store.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { windowsCliEnvironment } from "../packages/engine/src/acp/environment.ts";
import { windowsNpmLauncher } from "../packages/engine/src/cli-process.ts";
import {
  codexSearchDirectories,
  findCodex,
} from "../packages/engine/src/codex/executable.ts";
import {
  ToolSettingsService,
  configurationThread,
  configurationValues,
  configurationTurn,
} from "../packages/engine/src/tool-settings.ts";
import { rendererCommandSchema } from "../packages/contracts/src/contracts.ts";
import { createToolSettingsClient } from "../packages/contracts/src/tool-settings-client.ts";
import { inheritedToolDefaults } from "../packages/contracts/src/ui-services.ts";

const fixture = fileURLToPath(
  new URL("./fixtures/app-server.mjs", import.meta.url),
);
const models = [
  {
    model: "provider/model-2.4",
    displayName: "Model 2.4",
    isDefault: true,
    supportedReasoningEfforts: [
      { reasoningEffort: "low" },
      { reasoningEffort: "high" },
      { reasoningEffort: "ultra" },
    ],
    serviceTiers: [{ id: "priority", name: "Fast" }],
  },
  {
    model: "provider/model-mini",
    displayName: "Mini",
    supportedReasoningEfforts: [{ reasoningEffort: "low" }],
    additionalSpeedTiers: ["fast"],
  },
];
class SettingsRPC extends CodexRPC {
  calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  config: Record<string, unknown> = {
    model: "provider/model-2.4",
    model_provider: "relay",
    model_reasoning_effort: "low",
    service_tier: "default",
  };
  listed: unknown[] = structuredClone(models);
  failList = false;
  turnHook: (() => Promise<void>) | null = null;
  constructor() {
    super(process.execPath, [fixture]);
  }
  override async request<T = unknown>(
    method: string,
    raw: unknown,
    timeout?: number,
  ): Promise<T> {
    const params = raw as Record<string, unknown>;
    this.calls.push({ method, params: structuredClone(params) });
    if (method === "model/list") {
      if (this.failList) throw new Error("模型目录暂时不可用");
      return { data: this.listed, nextCursor: null } as T;
    }
    if (method === "config/read")
      return {
        config: {
          ...this.config,
          approval_policy: "on-request",
          sandbox_mode: "workspace-write",
        },
      } as T;
    if (method === "turn/start" && this.turnHook) {
      const hook = this.turnHook;
      this.turnHook = null;
      await hook();
    }
    const result = await super.request<T>(method, raw, timeout);
    if (method === "thread/start" || method === "thread/resume")
      return {
        ...result,
        model: params.model ?? this.config.model ?? "native-implicit",
        modelProvider: this.config.model_provider,
        reasoningEffort:
          (params.config as Record<string, unknown>)?.model_reasoning_effort ??
          this.config.model_reasoning_effort ??
          "low",
        serviceTier: params.serviceTier ?? this.config.service_tier ?? null,
      } as T;
    return result;
  }
}
const tool = { path: process.execPath, version: "fixture" };
async function setup() {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "selfme-settings-test-"),
  );
  const rpc = new SettingsRPC(),
    store = new Store(path.join(directory, "data.sqlite"));
  const runtime = new Runtime(store, { client: rpc, toolInfo: tool });
  await runtime.connect();
  const project = await runtime.command({
    type: "project.add",
    path: directory,
  });
  return {
    runtime,
    rpc,
    directory,
    store,
    projectId: project.projectId!,
    async close() {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
async function until(runtime: Runtime, id: string, status: string) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const r = runtime.snapshot().runs.find((r) => r.id === id)!;
    if (r.status === status) return r;
    if (Date.now() > deadline) throw new Error(`${r.status}: ${r.error}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
test("native model metadata supplies versioned IDs, exact efforts and real service-tier values", async () => {
  const store = new Store(":memory:"),
    rpc = new SettingsRPC(),
    s = new ToolSettingsService(store, () => {});
  try {
    await s.refresh(rpc);
    const view = s.read();
    assert.equal(view.modelStatus, "ready");
    assert.deepEqual(
      view.models.map((m) => m.value),
      models.map((m) => m.model),
    );
    assert.equal(view.models[0].efforts!.at(-1)!.value, "ultra");
    assert.equal(view.models[0].speeds!.at(-1)!.value, "priority");
    assert.equal(view.models[1].speeds!.at(-1)!.value, "priority");
    assert.equal(view.effective!.provider, "relay");
    assert.ok(
      rpc.calls.every(
        (c) =>
          !["turn/start", "config/value/write", "config/batchWrite"].includes(
            c.method,
          ),
      ),
    );
  } finally {
    store.close();
  }
});
test("an active legacy preference survives a failed catalogue without making old IDs selectable", async () => {
  const store = new Store(":memory:"),
    rpc = new SettingsRPC();
  const activeModel = "relay/private-2.7";
  const nativeModel = "relay/native-default";
  const saved = {
    mode: "auto",
    path: "",
    defaults: { ...inheritedToolDefaults(), model: activeModel },
    customModels: [activeModel, "relay/previous-model"],
  };
  store.putPreference("tool-settings.v1", saved);
  const s = new ToolSettingsService(store, () => {});
  try {
    await rpc.connect();
    rpc.config.model = nativeModel;
    s.connection("ready", tool);
    await s.refresh(rpc);
    rpc.failList = true;
    await assert.rejects(s.refresh(rpc), /目录/);
    const view = s.read();
    assert.equal(view.status, "ready");
    assert.equal(view.effective?.model, nativeModel);
    assert.deepEqual(
      view.models.map((m) => m.value),
      models.map((m) => m.model),
    );
    assert.deepEqual(view.defaults, saved.defaults);
    assert.deepEqual(store.preference("tool-settings.v1"), saved);
    const resolved = await s.resolve(rpc, tool, "/project");
    assert.equal(resolved.effective.model, activeModel);
    assert.equal(resolved.effective.provider, "relay");
    s.save(inheritedToolDefaults());
    assert.equal(
      (await s.resolve(rpc, tool, "/project")).effective.model,
      nativeModel,
    );
    assert.throws(() => s.save(saved.defaults), /不在 CLI 的模型列表/);
  } finally {
    await rpc.close();
    store.close();
  }
});
test("save rejects unlisted models and undeclared parameters atomically", async () => {
  const store = new Store(":memory:"),
    rpc = new SettingsRPC(),
    s = new ToolSettingsService(store, () => {});
  try {
    await s.refresh(rpc);
    const original = s.read().defaults;
    assert.throws(
      () =>
        s.save({ model: models[1].model, effort: "high", speed: "inherit" }),
      /推理强度/,
    );
    assert.throws(
      () =>
        s.save({ model: models[0].model, effort: "inherit", speed: "turbo" }),
      /速度/,
    );
    assert.throws(
      () => s.save({ ...inheritedToolDefaults(), model: "unlisted-model" }),
      /不在 CLI 的模型列表/,
    );
    assert.deepEqual(s.read().defaults, original);
    assert.throws(() =>
      s.save({ model: "bad model", effort: "inherit", speed: "inherit" }),
    );
    s.save({ model: models[0].model, effort: "ultra", speed: "priority" });
    assert.deepEqual(
      new ToolSettingsService(store, () => {}).read().defaults,
      s.read().defaults,
    );
  } finally {
    store.close();
  }
});
test("refresh preserves explicit choices when a model disappears and prevents unsupported new executions", async () => {
  const store = new Store(":memory:"),
    rpc = new SettingsRPC(),
    s = new ToolSettingsService(store, () => {});
  try {
    await s.refresh(rpc);
    s.save({ model: models[0].model, effort: "high", speed: "priority" });
    rpc.listed = [];
    await s.refresh(rpc);
    assert.equal(s.read().defaults.effort, "high");
    assert.deepEqual(s.read().models, []);
    assert.equal(s.read().defaults.model, models[0].model);
    await assert.rejects(s.resolve(rpc, tool, "/project"), /推理强度/);
    s.save({ model: models[0].model, effort: "inherit", speed: "inherit" });
    assert.equal(
      (await s.resolve(rpc, tool, "/project")).effective.model,
      models[0].model,
    );
  } finally {
    store.close();
  }
});
test("implicit native defaults are resolved by the CLI without guessing the provider or starting inference", async () => {
  const store = new Store(":memory:"),
    rpc = new SettingsRPC(),
    s = new ToolSettingsService(store, () => {});
  try {
    delete rpc.config.model;
    await rpc.connect();
    const r = await s.resolve(rpc, tool, "/project");
    assert.equal(r.effective.model, "native-implicit");
    assert.equal(r.effective.provider, "relay");
    assert.ok(
      rpc.calls.some(
        (c) => c.method === "thread/start" && c.params.ephemeral === true,
      ),
    );
    assert.ok(rpc.calls.some((c) => c.method === "thread/unsubscribe"));
    assert.ok(rpc.calls.every((c) => c.method !== "turn/start"));
    assert.deepEqual(
      configurationValues({
        ...r,
        effective: { model: "native-implicit", effort: null },
      }),
      {},
    );
  } finally {
    await rpc.close();
    store.close();
  }
});
test("catalogue paging filters hidden/invalid entries and accepts new native effort and tier IDs", async () => {
  const store = new Store(":memory:"),
    s = new ToolSettingsService(store, () => {}),
    calls: string[] = [];
  const rpc = {
    async request<T>(method: string, raw: unknown): Promise<T> {
      const p = raw as Record<string, unknown>;
      calls.push(method);
      if (method === "config/read")
        return { config: { model: "model-next" } } as T;
      return (
        p.cursor
          ? {
              data: [
                {
                  model: "model-next",
                  supportedReasoningEfforts: [{ reasoningEffort: "deep" }],
                  serviceTiers: [{ id: "tier-next", name: "Next tier" }],
                },
              ],
              nextCursor: null,
            }
          : {
              data: [{ model: "hidden", hidden: true }, { wrong: "invalid" }],
              nextCursor: "page-2",
            }
      ) as T;
    },
  };
  try {
    await s.refresh(rpc);
    assert.equal(calls.filter((c) => c === "model/list").length, 2);
    assert.deepEqual(
      s.read().models.map((m) => m.value),
      ["model-next"],
    );
    s.save({ model: "model-next", effort: "deep", speed: "tier-next" });
  } finally {
    store.close();
  }
});
test("repeated pagination fails visibly instead of looping and refreshes coalesce", async () => {
  const store = new Store(":memory:"),
    s = new ToolSettingsService(store, () => {});
  let count = 0;
  const rpc = {
    async request<T>(): Promise<T> {
      count++;
      await new Promise((r) => setTimeout(r, 5));
      return { data: [], nextCursor: "repeat" } as T;
    },
  };
  try {
    const results = await Promise.allSettled([s.refresh(rpc), s.refresh(rpc)]);
    assert.ok(results.every((r) => r.status === "rejected"));
    assert.equal(count, 3);
    assert.equal(s.read().modelStatus, "failed");
  } finally {
    store.close();
  }
});
test("a late catalogue from a replaced connection cannot overwrite the new provider", async () => {
  const store = new Store(":memory:"),
    s = new ToolSettingsService(store, () => {});
  let release!: (v: unknown) => void;
  const old = {
    async request<T>(method: string): Promise<T> {
      if (method === "model/list")
        return (await new Promise<unknown>((r) => (release = r))) as T;
      return { config: { model: "old" } } as T;
    },
  };
  try {
    const pending = s.refresh(old);
    while (!release) await Promise.resolve();
    s.invalidate();
    await s.refresh(new SettingsRPC());
    release({ data: [{ model: "old" }], nextCursor: null });
    await pending;
    assert.equal(s.read().effective!.model, models[0].model);
    assert.ok(!s.read().models.some((m) => m.value === "old"));
  } finally {
    store.close();
  }
});
test("real Runtime sends selected model/effort/tier, retains a running work and applies later settings in the same conversation", async () => {
  const f = await setup();
  try {
    const selected = {
      model: models[0].model,
      effort: "high",
      speed: "priority",
    };
    await f.runtime.command({
      type: "tool.defaults",
      id: "codex",
      defaults: selected,
    });
    f.rpc.turnHook = async () => {
      await f.runtime.command({
        type: "tool.defaults",
        id: "codex",
        defaults: inheritedToolDefaults(),
      });
    };
    const started = await f.runtime.command({
      type: "run.start",
      projectId: f.projectId,
      text: "continue",
      commandId: randomUUID(),
    });
    const run = await until(f.runtime, started.runId!, "completed");
    assert.deepEqual(run.configuration!.requested, selected);
    const captured = f.rpc.calls.filter((c) => c.method === "turn/start");
    assert.equal(captured.length, 2);
    for (const c of captured) {
      assert.equal(c.params.model, selected.model);
      assert.equal(c.params.effort, "high");
      assert.equal(c.params.serviceTier, "priority");
    }
    const second = await f.runtime.command({
      type: "conversation.message",
      conversationId: run.conversationId!,
      text: "ordinary",
      commandId: randomUUID(),
    });
    const next = await until(f.runtime, second.runId!, "completed");
    assert.equal(next.threadId, run.threadId);
    const later = f.rpc.calls
      .filter((c) => c.method === "turn/start")
      .at(-1)!.params;
    assert.equal(later.model, models[0].model);
    assert.equal(later.effort, "low");
    assert.equal(later.serviceTier, "default");
    assert.deepEqual(next.configuration!.requested, inheritedToolDefaults());
    assert.ok(
      f.rpc.calls.every(
        (c) => !["config/value/write", "config/batchWrite"].includes(c.method),
      ),
    );
  } finally {
    await f.close();
  }
});
test("Runtime propagates the same captured configuration through automatic continuation turns", async () => {
  const f = await setup();
  try {
    await f.runtime.command({
      type: "tool.defaults",
      id: "codex",
      defaults: { model: models[1].model, effort: "low", speed: "priority" },
    });
    const s = await f.runtime.command({
      type: "run.start",
      projectId: f.projectId,
      text: "continue",
      commandId: randomUUID(),
    });
    const r = await until(f.runtime, s.runId!, "completed");
    assert.equal(r.continuationCount, 1);
    const turns = f.rpc.calls.filter((c) => c.method === "turn/start");
    assert.equal(turns.length, 2);
    for (const c of turns) {
      assert.equal(c.params.model, models[1].model);
      assert.equal(c.params.serviceTier, "priority");
    }
  } finally {
    await f.close();
  }
});
test("unsupported tools never configure successfully and command validation rejects unsafe paths/values", async () => {
  const f = await setup();
  try {
    for (const type of [
      "tool.detect",
      "tool.models.refresh",
      "tool.defaults",
    ]) {
      await assert.rejects(
        f.runtime.command({
          type,
          id: "future-tool",
          ...(type === "tool.defaults"
            ? { defaults: inheritedToolDefaults() }
            : {}),
        }),
        /开发中/,
      );
    }
    await assert.rejects(
      f.runtime.command({
        type: "tool.detect",
        id: "codex",
        path: "relative/codex",
      }),
      /绝对路径/,
    );
    assert.equal(
      rendererCommandSchema.safeParse({
        type: "tool.defaults",
        id: "codex",
        defaults: { model: "a\nb", effort: "inherit", speed: "inherit" },
      }).success,
      false,
    );
    assert.equal(
      rendererCommandSchema.safeParse({
        type: "tool.defaults",
        id: "codex",
        defaults: {
          model: "a",
          effort: "inherit",
          speed: "inherit",
          apiKey: "secret",
        },
      }).success,
      false,
    );
  } finally {
    await f.close();
  }
});
test("Windows CLI lookup preserves Path and adds the standard npm and Node folders", () => {
  const environment = windowsCliEnvironment({
    Path: '"C:\\Program Files\\nodejs";C:\\Tools',
    AppData: "C:\\Users\\Test User\\AppData\\Roaming",
    ProgramFiles: "C:\\Program Files",
    LocalAppData: "C:\\Users\\Test User\\AppData\\Local",
    TEMP: "C:\\Temp",
  });
  assert.equal(environment.Path, undefined);
  assert.equal(environment.TEMP, "C:\\Temp");
  assert.deepEqual(environment.PATH?.split(";"), [
    "C:\\Program Files\\nodejs",
    "C:\\Tools",
    "C:\\Users\\Test User\\AppData\\Roaming\\npm",
    "C:\\Users\\Test User\\AppData\\Local\\Microsoft\\WinGet\\Links",
  ]);
});

test("Windows npm launchers retain their installed target and Node arguments", () => {
  const prefix = "C:\\Users\\Test & User\\AppData\\Roaming\\npm";
  const targets = [
    ["mcode", "@minimax-ai\\code\\cli.js"],
    ["dsh", "@deepseek-ai\\dsh\\lib\\bin.js"],
  ];
  const head = '@ECHO off\r\nSET dp0=%~dp0\r\nSET "_prog=node"\r\n';
  for (const [name, target] of targets) {
    const bin = "node_modules\\" + target;
    assert.deepEqual(
      windowsNpmLauncher(
        prefix + "\\" + name + ".cmd",
        head +
          'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\' +
          bin +
          '" %*\r\n',
      ),
      { file: prefix + "\\" + bin, nodeFlags: [] },
    );
  }
  assert.deepEqual(
    windowsNpmLauncher(
      prefix + "\\native.cmd",
      head + '"%dp0%\\node_modules\\test\\cli.exe" %*\r\n',
    ),
    { file: prefix + "\\node_modules\\test\\cli.exe", nodeFlags: undefined },
  );
  assert.equal(
    windowsNpmLauncher(prefix + "\\custom.cmd", "@echo off\r\necho test"),
    undefined,
  );
});

test("Windows Codex discovery checks the standalone install even with a stale PATH", () => {
  const home = "C:\\Users\\Test User";
  const localAppData = `${home}\\AppData\\Local`;
  const installerDirectory = `${localAppData}\\Programs\\OpenAI\\Codex\\bin`;

  assert.deepEqual(
    codexSearchDirectories(
      "win32",
      { Path: "C:\\Tools;relative", LOCALAPPDATA: localAppData },
      home,
    ),
    ["C:\\Tools", installerDirectory, `${home}\\.local\\bin`],
  );
  assert.equal(
    codexSearchDirectories(
      "win32",
      { CODEX_INSTALL_DIR: "D:\\CLI Tools\\Codex", LOCALAPPDATA: localAppData },
      home,
    )[0],
    "D:\\CLI Tools\\Codex",
  );
});

test("manual executable detection checks actual versions and failed candidates preserve the saved working choice", async () => {
  if (process.platform === "win32") return;
  const f = await setup();
  try {
    const wrapper = path.join(f.directory, "codex with spaces");
    await writeFile(wrapper, "#!/bin/sh\nprintf 'codex-cli 3.2.1\\n'\n");
    await chmod(wrapper, 0o700);
    assert.equal((await findCodex(wrapper)).version, "3.2.1");
    await f.runtime.command({
      type: "tool.detect",
      id: "codex",
      path: wrapper,
    });
    assert.equal(f.runtime.toolSettings.read().mode, "manual");
    assert.equal(f.runtime.toolSettings.executable(), wrapper);
    await assert.rejects(
      f.runtime.command({
        type: "tool.detect",
        id: "codex",
        path: path.join(f.directory, "missing"),
      }),
      /未找到/,
    );
    assert.equal(f.runtime.toolSettings.executable(), wrapper);
    assert.equal(f.runtime.snapshot().tool.status, "ready");
    const stored = new ToolSettingsService(f.store, () => {});
    assert.equal(stored.executable(), wrapper);
    await writeFile(wrapper, "#!/bin/sh\nprintf 'not a codex CLI\\n'\n");
    await assert.rejects(findCodex(wrapper), /没有返回/);
  } finally {
    await f.close();
  }
});
test("changing executable paths cannot interrupt a running work or bypass its pending requests", async () => {
  if (process.platform === "win32") return;
  const f = await setup();
  try {
    const started = await f.runtime.command({
      type: "run.start",
      projectId: f.projectId,
      text: "hold",
      commandId: randomUUID(),
    });
    await until(f.runtime, started.runId!, "running");
    const wrapper = path.join(f.directory, "other-codex");
    await writeFile(wrapper, "#!/bin/sh\nprintf 'codex-cli 3.2.1\\n'\n");
    await chmod(wrapper, 0o700);
    await assert.rejects(
      f.runtime.command({ type: "tool.detect", id: "codex", path: wrapper }),
      /当前有任务/,
    );
    assert.equal(f.runtime.snapshot().tool.status, "ready");
    assert.equal(f.runtime.store.run(started.runId!).status, "running");
  } finally {
    await f.close();
  }
});
test("preload cache preserves snapshot semantics and exposes real failures instead of local success", async () => {
  const f = await setup();
  try {
    const client = createToolSettingsClient(async (c) => {
      try {
        return { ok: true, value: await f.runtime.command(c) };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    });
    client.accept(f.runtime.snapshot());
    let changed = 0;
    const off = client.service.onChange(() => changed++);
    const copy = client.service.read("codex");
    copy.defaults.model = "mutated";
    assert.equal(client.service.read("codex").defaults.model, "inherit");
    assert.equal(client.service.read("antigravity").status, "unconfigured");
    assert.equal(client.service.read("dsh").status, "unconfigured");
    assert.equal(client.service.read("qwen").status, "unconfigured");
    assert.equal(
      (
        await client.service.saveDefaults("codex", {
          model: models[0].model,
          effort: "high",
          speed: "priority",
        })
      ).ok,
      true,
    );
    assert.equal(client.service.read("codex").defaults.effort, "high");
    assert.equal((await client.service.refreshModels("future-tool")).ok, false);
    assert.ok(changed > 0);
    off();
  } finally {
    await f.close();
  }
});
test("tool settings persist in the SelfMe database and leave unrelated preferences untouched", async () => {
  const f = await setup();
  const database = path.join(f.directory, "data.sqlite");
  try {
    f.store.putPreference("other", { keep: true });
    await f.runtime.command({
      type: "tool.defaults",
      id: "codex",
      defaults: {
        model: models[1].model,
        effort: "inherit",
        speed: "inherit",
      },
    });
    assert.deepEqual(f.store.preference("other"), { keep: true });
    assert.ok((await readFile(database)).byteLength > 0);
    assert.deepEqual(configurationThread(undefined), {});
    const c = await f.runtime.toolSettings.resolve(f.rpc, tool, f.directory);
    assert.equal(configurationTurn(c).model, models[1].model);
  } finally {
    await f.close();
  }
});
test("a disconnect during catalogue loading cannot return a successful connection with a null native client", async () => {
  class DroppedRPC extends SettingsRPC {
    override async request<T = unknown>(
      method: string,
      raw: unknown,
      timeout?: number,
    ): Promise<T> {
      if (method === "model/list") {
        this.emit(
          "disconnected",
          new Error("connection dropped during metadata"),
        );
        throw new Error("metadata interrupted");
      }
      return super.request<T>(method, raw, timeout);
    }
  }
  const runtime = new Runtime(new Store(":memory:"), {
    client: new DroppedRPC(),
    toolInfo: tool,
  });
  try {
    await assert.rejects(runtime.connect(), /connection dropped/);
    assert.equal(runtime.snapshot().tool.status, "unavailable");
  } finally {
    await runtime.close();
  }
});
test("a native model mismatch stops the work before any inference turn", async () => {
  const f = await setup();
  const original = f.rpc.request.bind(f.rpc);
  f.rpc.request = async <T = unknown>(
    method: string,
    raw: unknown,
    timeout?: number,
  ): Promise<T> => {
    const result = await original<T>(method, raw, timeout);
    return method === "thread/start" &&
      !(raw as { ephemeral?: boolean }).ephemeral
      ? ({ ...result, model: "unexpected-fallback" } as T)
      : result;
  };
  try {
    await f.runtime.command({
      type: "tool.defaults",
      id: "codex",
      defaults: { model: models[0].model, effort: "high", speed: "priority" },
    });
    const started = await f.runtime.command({
      type: "run.start",
      projectId: f.projectId,
      text: "ordinary",
      commandId: randomUUID(),
    });
    const r = await until(f.runtime, started.runId!, "failed");
    assert.match(r.error!, /模型.*不一致/);
    assert.ok(f.rpc.calls.every((c) => c.method !== "turn/start"));
  } finally {
    await f.close();
  }
});
test("out-of-order IPC replies cannot replace a newer tool settings revision", async () => {
  const f = await setup();
  try {
    const c = createToolSettingsClient(async () => ({
      ok: true,
      value: { snapshot: f.runtime.snapshot() },
    }));
    const old = f.runtime.snapshot();
    c.accept(old);
    await f.runtime.command({
      type: "tool.defaults",
      id: "codex",
      defaults: { model: models[1].model, effort: "low", speed: "priority" },
    });
    c.accept(f.runtime.snapshot());
    c.accept(old);
    assert.equal(c.service.read("codex").defaults.model, models[1].model);
  } finally {
    await f.close();
  }
});

test("aliases share capabilities, native descriptions survive and unrelated tools never get Codex speed mappings", async () => {
  const store = new Store(":memory:"),
    rpc = new SettingsRPC();
  const s = new ToolSettingsService(store, () => {}, "claude");
  try {
    rpc.config.model = "opus";
    rpc.listed = [
      {
        model: "claude-opus",
        aliases: ["opus"],
        supportedReasoningEfforts: [
          { reasoningEffort: "high", description: "Native effort meaning" },
        ],
        serviceTiers: [
          { id: "fast", name: "Fast", description: "Native quota" },
        ],
      },
      { model: "without-speed", additionalSpeedTiers: ["fast"] },
    ];
    await s.refresh(rpc);
    assert.equal(s.read().models.length, 2);
    assert.equal(
      s.read().models[0].efforts![0].description,
      "Native effort meaning",
    );
    assert.equal(s.read().models[0].speeds![1].description, "Native quota");
    assert.equal(s.read().models[1].speeds, undefined);
    s.save({ model: "inherit", effort: "high", speed: "fast" });
    s.save({ model: "opus", effort: "high", speed: "fast" });
    assert.equal(s.read().models.length, 2);
    const c = await s.resolve(rpc, tool, "/project");
    assert.equal(c.effective.model, "claude-opus");
    assert.equal(
      rpc.calls.findLast((c) => c.method === "config/read")!.params.model,
      "opus",
    );
  } finally {
    store.close();
  }
});

test("selecting a different Codex model resolves its native defaults without borrowing the prior model or starting inference", async () => {
  const store = new Store(":memory:"),
    calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const s = new ToolSettingsService(store, () => {});
  const rpc = {
    async request<T>(method: string, raw: unknown): Promise<T> {
      calls.push({ method, params: raw as Record<string, unknown> });
      if (method === "model/list") return { data: models } as T;
      if (method === "config/read")
        return {
          config: {
            model: models[0].model,
            model_provider: "relay",
            model_reasoning_effort: "high",
            service_tier: "priority",
          },
        } as T;
      if (method === "thread/start")
        return {
          thread: { id: "metadata-only" },
          model: models[1].model,
          modelProvider: "relay",
          reasoningEffort: "low",
          serviceTier: null,
        } as T;
      return {} as T;
    },
  };
  try {
    await s.refresh(rpc);
    s.save({ model: models[1].model, effort: "inherit", speed: "inherit" });
    const c = await s.resolve(rpc, tool, "/project");
    assert.equal(c.effective.effort, "low");
    assert.equal(c.effective.speed, null);
    assert.deepEqual(configurationThread(c), {
      model: models[1].model,
      modelProvider: "relay",
    });
    assert.deepEqual(configurationTurn(c), {
      model: models[1].model,
      effort: "low",
    });
    assert.ok(calls.some((c) => c.method === "thread/unsubscribe"));
    assert.ok(calls.every((c) => c.method !== "turn/start"));
  } finally {
    store.close();
  }
});

test("unknown native effort and speed stay absent on the wire, including custom models", () => {
  const c = {
    tool: "claude" as const,
    path: "",
    version: "",
    requested: inheritedToolDefaults(),
    effective: {
      model: "custom",
      provider: "claude",
      effort: null,
      speed: null,
    },
  };
  assert.deepEqual(configurationThread(c), {
    model: "custom",
    modelProvider: "claude",
  });
  assert.deepEqual(configurationValues(c), {});
  assert.deepEqual(configurationTurn(c), { model: "custom" });
});
