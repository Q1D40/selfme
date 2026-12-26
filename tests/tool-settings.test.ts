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
import type { RoleTuning } from "../packages/contracts/src/agent-roles.ts";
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
async function configureAssistant(
  runtime: Runtime,
  model?: string,
  tuning?: RoleTuning,
) {
  const { assistant, revision } = runtime.snapshot().agentRoles!;
  await runtime.command({
    type: "role.save",
    expectedRevision: revision,
    role: { ...assistant, tool: "codex", model, tuning },
  });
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
test("legacy preferences cannot override the native model or make old IDs selectable after a failed refresh", async () => {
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
    assert.ok(!("defaults" in view));
    assert.deepEqual(store.preference("tool-settings.v1"), saved);
    const resolved = await s.resolve(rpc, tool, "/project", s.forRole());
    assert.deepEqual(resolved.requested, inheritedToolDefaults());
    assert.equal(resolved.effective.model, nativeModel);
    assert.equal(resolved.effective.provider, "relay");
    assert.throws(
      () => s.validateSelection(activeModel),
      /不在 CLI 的模型列表/,
    );
    assert.throws(() => s.forRole(activeModel), /未列出/);
  } finally {
    await rpc.close();
    store.close();
  }
});
test("role selection rejects unlisted models and undeclared parameters without mutating tool settings", async () => {
  const store = new Store(":memory:"),
    rpc = new SettingsRPC(),
    s = new ToolSettingsService(store, () => {});
  try {
    await s.refresh(rpc);
    const original = s.read();
    assert.throws(
      () => s.validateSelection(models[1].model, { effort: "high" }),
      /推理强度/,
    );
    assert.throws(
      () => s.validateSelection(models[0].model, { speed: "turbo" }),
      /速度/,
    );
    assert.throws(
      () => s.validateSelection("unlisted-model"),
      /不在 CLI 的模型列表/,
    );
    assert.throws(() => s.validateSelection("bad model"));
    s.validateSelection(models[0].model, {
      effort: "ultra",
      speed: "priority",
    });
    assert.deepEqual(s.read(), original);
    assert.deepEqual(s.forRole(), inheritedToolDefaults());
  } finally {
    store.close();
  }
});
test("rejected role changes preserve the last working selection and revision across scopes", async () => {
  const f = await setup();
  try {
    await configureAssistant(f.runtime, models[0].model, { effort: "high" });
    const before = f.store.agentRoles();
    await assert.rejects(
      configureAssistant(f.runtime, models[1].model, { effort: "high" }),
      /未声明支持该推理强度/,
    );
    await assert.rejects(
      f.runtime.command({
        type: "role.expert-default",
        expectedRevision: before.revision,
        tool: "codex",
        model: "unlisted-model",
      }),
      /不在 CLI 的模型列表/,
    );
    assert.deepEqual(f.store.agentRoles(), before);
    await configureAssistant(f.runtime);
    const { assistant } = f.store.agentRoles();
    assert.equal(assistant.model, undefined);
    assert.equal(assistant.tuning, undefined);
    assert.equal(
      f.runtime.toolSettings.read().effective?.model,
      models[0].model,
    );
  } finally {
    await f.close();
  }
});

test("a role drops only incompatible tuning and refuses unlisted pins without changing the native model", async () => {
  const store = new Store(":memory:"),
    rpc = new SettingsRPC(),
    s = new ToolSettingsService(store, () => {});
  try {
    await s.refresh(rpc);
    const native = s.read().effective;
    const other = s.forRole(models[1].model, {
      effort: "high",
      speed: "priority",
    });
    assert.deepEqual(other, {
      model: models[1].model,
      effort: "inherit",
      speed: "priority",
    });
    assert.deepEqual(s.read().effective, native);
    rpc.listed = [models[0]];
    await s.refresh(rpc);
    assert.throws(() => s.forRole(models[1].model), /模型未列出/);
    assert.deepEqual(s.forRole(), inheritedToolDefaults());
  } finally {
    store.close();
  }
});

test("concurrent role overrides reach the native thread and turn without changing the shared CLI defaults", async () => {
  const store = new Store(":memory:"),
    rpc = new SettingsRPC(),
    s = new ToolSettingsService(store, () => {});
  try {
    await rpc.connect();
    await s.refresh(rpc);
    const native = s.read().effective;
    const [assistant, expert] = await Promise.all([
      s.resolve(
        rpc,
        tool,
        "/project",
        s.forRole(undefined, { effort: "ultra", speed: "priority" }),
      ),
      s.resolve(
        rpc,
        tool,
        "/project",
        s.forRole(models[1].model, { effort: "low", speed: "default" }),
      ),
    ]);
    assert.deepEqual(assistant.requested, {
      model: "inherit",
      effort: "ultra",
      speed: "priority",
    });
    assert.deepEqual(configurationTurn(assistant), {
      model: models[0].model,
      effort: "ultra",
      serviceTier: "priority",
    });
    assert.deepEqual(configurationThread(expert), {
      model: models[1].model,
      modelProvider: "relay",
      serviceTier: "default",
    });
    assert.deepEqual(configurationValues(expert), {
      model_reasoning_effort: "low",
    });
    assert.deepEqual(configurationTurn(expert), {
      model: models[1].model,
      effort: "low",
      serviceTier: "default",
    });
    const probe = rpc.calls.find(
      (call) => call.method === "thread/start",
    )!.params;
    assert.equal(probe.ephemeral, true);
    assert.equal(probe.serviceTier, "default");
    assert.deepEqual(probe.config, { model_reasoning_effort: "low" });
    const inherited = s.forRole();
    inherited.effort = "low";
    assert.deepEqual(s.read().effective, native);
    assert.deepEqual(s.forRole(), inheritedToolDefaults());
    assert.deepEqual(s.forRole(undefined, { speed: "default" }), {
      ...inheritedToolDefaults(),
      speed: "default",
    });
    assert.deepEqual(s.forRole(models[1].model, { effort: "ultra" }), {
      model: models[1].model,
      effort: "inherit",
      speed: "inherit",
    });
  } finally {
    await rpc.close();
    store.close();
  }
});

test("refresh cannot rewrite a captured role and prevents unsupported new executions when the model disappears", async () => {
  const store = new Store(":memory:"),
    rpc = new SettingsRPC(),
    s = new ToolSettingsService(store, () => {});
  try {
    await s.refresh(rpc);
    const captured = s.forRole(models[0].model, {
      effort: "high",
      speed: "priority",
    });
    rpc.listed = [];
    await s.refresh(rpc);
    assert.deepEqual(s.read().models, []);
    assert.equal(captured.effort, "high");
    assert.equal(captured.model, models[0].model);
    assert.throws(() => s.forRole(models[0].model), /未列出/);
    await assert.rejects(
      s.resolve(rpc, tool, "/project", captured),
      /推理强度/,
    );
    assert.equal(
      (await s.resolve(rpc, tool, "/project", s.forRole())).effective.model,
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
    const r = await s.resolve(rpc, tool, "/project", s.forRole());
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
                  supportedReasoningEfforts: [
                    { reasoningEffort: "deep" },
                    { reasoningEffort: "persistent" },
                    { reasoningEffort: "level_2", displayName: "Level II" },
                  ],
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
    assert.deepEqual(
      s.read().models[0].efforts?.map(({ value, label }) => [value, label]),
      [
        ["deep", "Deep"],
        ["persistent", "Persistent"],
        ["level_2", "Level II"],
      ],
    );
    s.validateSelection("model-next", { effort: "deep", speed: "tier-next" });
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
    await configureAssistant(f.runtime, selected.model, {
      effort: selected.effort,
      speed: selected.speed,
    });
    f.rpc.turnHook = async () => {
      await configureAssistant(f.runtime);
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
    await configureAssistant(f.runtime, models[1].model, {
      effort: "low",
      speed: "priority",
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
    for (const type of ["tool.detect", "tool.models.refresh"]) {
      await assert.rejects(
        f.runtime.command({ type, id: "future-tool" }),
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
        defaults: inheritedToolDefaults(),
      }).success,
      false,
    );
    const role = {
      type: "role.expert-default",
      expectedRevision: 0,
      tool: "codex",
    };
    assert.equal(rendererCommandSchema.safeParse(role).success, true);
    assert.equal(
      rendererCommandSchema.safeParse({ ...role, model: "a\nb" }).success,
      false,
    );
    assert.equal(
      rendererCommandSchema.safeParse({
        ...role,
        tuning: { effort: "high", apiKey: "secret" },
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
    copy.models.length = 0;
    assert.equal(client.service.read("codex").models.length, models.length);
    assert.ok(!("saveDefaults" in client.service));
    assert.equal(client.service.read("antigravity").status, "unconfigured");
    assert.equal(client.service.read("dsh").status, "unconfigured");
    assert.equal(client.service.read("qwen").status, "unconfigured");
    f.rpc.listed = [models[1]];
    assert.equal((await client.service.refreshModels("codex")).ok, true);
    assert.deepEqual(
      client.service.read("codex").models.map((x) => x.value),
      [models[1].model],
    );
    assert.equal((await client.service.refreshModels("future-tool")).ok, false);
    assert.ok(changed > 0);
    off();
  } finally {
    await f.close();
  }
});
test("assistant settings persist in the role database and leave unrelated preferences untouched", async () => {
  const f = await setup();
  const database = path.join(f.directory, "data.sqlite");
  try {
    f.store.putPreference("other", { keep: true });
    await configureAssistant(f.runtime, models[1].model, { effort: "low" });
    const { assistant } = f.store.agentRoles();
    assert.equal(assistant.model, models[1].model);
    assert.deepEqual(assistant.tuning, { effort: "low" });
    assert.deepEqual(f.store.preference("other"), { keep: true });
    assert.ok((await readFile(database)).byteLength > 0);
    assert.deepEqual(configurationThread(undefined), {});
    const settings = f.runtime.toolSettings;
    const c = await settings.resolve(
      f.rpc,
      tool,
      f.directory,
      settings.forRole(assistant.model, assistant.tuning),
    );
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
test("a native receipt using the other Fast spelling stays canonical through every turn", async () => {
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
      ? ({ ...result, reasoningEffort: "HIGH", serviceTier: "fast" } as T)
      : result;
  };
  try {
    await configureAssistant(f.runtime, models[0].model, {
      effort: "high",
      speed: "priority",
    });
    const started = await f.runtime.command({
      type: "run.start",
      projectId: f.projectId,
      text: "continue",
      commandId: randomUUID(),
    });
    const run = await until(f.runtime, started.runId!, "completed");
    assert.equal(run.configuration?.effective.speed, "priority");
    assert.equal(run.configuration?.effective.effort, "high");
    const turns = f.rpc.calls.filter((c) => c.method === "turn/start");
    assert.equal(turns.length, 2);
    for (const { params } of turns) {
      assert.equal(params.serviceTier, "priority");
      assert.equal(params.effort, "high");
    }
  } finally {
    await f.close();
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
    await configureAssistant(f.runtime, models[0].model, {
      effort: "high",
      speed: "priority",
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
    f.rpc.listed = [models[1]];
    await f.runtime.command({ type: "tool.models.refresh", id: "codex" });
    c.accept(f.runtime.snapshot());
    c.accept(old);
    assert.deepEqual(
      c.service.read("codex").models.map((x) => x.value),
      [models[1].model],
    );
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
    const tuning = { effort: "high", speed: "fast" };
    s.validateSelection(undefined, tuning);
    s.validateSelection("opus", tuning);
    assert.equal(s.read().models.length, 2);
    const c = await s.resolve(rpc, tool, "/project", s.forRole("opus", tuning));
    assert.equal(c.effective.model, "claude-opus");
    assert.equal(
      rpc.calls.findLast((c) => c.method === "config/read")!.params.model,
      "claude-opus",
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
    const c = await s.resolve(
      rpc,
      tool,
      "/project",
      s.forRole(models[1].model),
    );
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

test("native Fast round trips through refresh, workspace defaults and receipts without pinning the role", async () => {
  const store = new Store(":memory:"),
    rpc = new SettingsRPC(),
    s = new ToolSettingsService(store, () => {});
  try {
    rpc.listed = [{ ...models[0], aliases: ["native"] }];
    rpc.config.service_tier = "fast";
    rpc.config.model_reasoning_effort = "HIGH";
    await s.refresh(rpc);
    const view = s.read();
    assert.equal(view.effective?.speed, "priority");
    assert.equal(view.effective?.effort, "high");
    const run = await s.resolveForRole(rpc, tool, "/project");
    assert.deepEqual(run.requested, inheritedToolDefaults());
    assert.equal(configurationThread(run).serviceTier, "priority");
    assert.equal(configurationTurn(run).serviceTier, "priority");
    assert.equal(configurationValues(run).model_reasoning_effort, "high");
    assert.ok(s.matches(models[0].model, "speed", "fast", "priority"));
    assert.ok(s.matches(models[0].model, "model", "native", models[0].model));
    assert.ok(!s.matches(models[0].model, "speed", null, "priority"));
    assert.ok(!s.matches(models[0].model, "speed", "unlisted", "unknown"));
    assert.ok(!s.matches(models[0].model, "effort", "high", "ultra"));
    rpc.config.service_tier = "priority";
    rpc.config.model_reasoning_effort = "low";
    rpc.listed = [
      { ...models[0], serviceTiers: [{ id: "fast", name: "Fast" }] },
    ];
    rpc.failList = true;
    await assert.rejects(s.refresh(rpc));
    assert.deepEqual(s.read().effective, view.effective);
    assert.deepEqual(s.read().models, view.models);
    rpc.failList = false;
    await s.refresh(rpc);
    assert.equal(s.read().effective?.speed, "fast");
    assert.equal(s.read().effective?.effort, "low");
    const pinned = await s.resolveForRole(
      rpc,
      tool,
      "/project",
      models[0].model,
      { speed: "priority" },
    );
    assert.equal(pinned.requested.speed, "fast");
    assert.equal(configurationTurn(pinned).serviceTier, "fast");
  } finally {
    store.close();
  }
});
test("automatic models reconcile role options against the project model even when global capabilities differ", async () => {
  const store = new Store(":memory:"),
    rpc = new SettingsRPC(),
    s = new ToolSettingsService(store, () => {});
  try {
    rpc.listed = [
      models[0],
      {
        model: "limited",
        supportedReasoningEfforts: [{ reasoningEffort: "low" }],
      },
    ];
    const tuning = { speed: "fast", effort: "high" };
    await s.refresh(rpc);
    rpc.config.model = "limited";
    rpc.config.service_tier = null;
    const limited = await s.resolveForRole(
      rpc,
      tool,
      "/project",
      undefined,
      tuning,
    );
    assert.deepEqual(limited.requested, inheritedToolDefaults());
    assert.deepEqual(configurationTurn(limited), {
      model: "limited",
      effort: "low",
    });
    await s.refresh(rpc);
    rpc.config.model = models[0].model;
    const full = await s.resolveForRole(
      rpc,
      tool,
      "/project",
      undefined,
      tuning,
    );
    assert.deepEqual(full.requested, {
      model: "inherit",
      effort: "high",
      speed: "priority",
    });
    assert.deepEqual(configurationTurn(full), {
      model: models[0].model,
      effort: "high",
      serviceTier: "priority",
    });
    assert.deepEqual(tuning, { speed: "fast", effort: "high" });
  } finally {
    store.close();
  }
});
test("catalog options ignore reserved, malformed and duplicate entries without dropping supported values", async () => {
  const store = new Store(":memory:"),
    rpc = new SettingsRPC(),
    s = new ToolSettingsService(store, () => {});
  try {
    rpc.listed = [
      { model: "inherit" },
      {
        model: "one",
        displayName: null,
        supportedReasoningEfforts: [
          null,
          {},
          { reasoningEffort: "inherit" },
          { reasoningEffort: "X".repeat(81) },
          { reasoningEffort: "persistent", displayName: "persistent" },
          { reasoningEffort: "persistent" },
        ],
        serviceTiers: [
          { id: "priority", name: "Fast" },
          { id: "priority", name: "duplicate" },
          null,
          { id: "inherit" },
          { id: "default" },
        ],
      },
      {
        model: "two",
        serviceTiers: [{ id: "default", name: "Standard" }],
        additionalSpeedTiers: ["fast"],
      },
      { model: "three", supportsSpeed: false, additionalSpeedTiers: ["fast"] },
    ];
    await s.refresh(rpc);
    const choices = s.read().models;
    assert.deepEqual(
      choices.map((m) => m.value),
      ["one", "two", "three"],
    );
    assert.deepEqual(
      choices[0].efforts?.map((e) => [e.value, e.label]),
      [["persistent", "Persistent"]],
    );
    for (const m of choices.slice(0, 2))
      assert.deepEqual(
        m.speeds?.map((x) => x.value),
        ["default", "priority"],
      );
    assert.equal(choices[2].speeds, undefined);
  } finally {
    store.close();
  }
});
