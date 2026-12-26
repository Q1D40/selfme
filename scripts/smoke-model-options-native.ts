import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { ClaudeClient } from "../packages/engine/src/claude/client.ts";
import { AntigravityClient } from "../packages/engine/src/antigravity/client.ts";
import { GrokClient } from "../packages/engine/src/grok/client.ts";
import { QwenClient } from "../packages/engine/src/qwen/client.ts";
import { KimiClient } from "../packages/engine/src/kimi/client.ts";
import { MiniMaxClient } from "../packages/engine/src/minimax/client.ts";
import { DshClient } from "../packages/engine/src/dsh/client.ts";
import { findCodex } from "../packages/engine/src/codex/executable.ts";
import { findClaude } from "../packages/engine/src/claude/executable.ts";
import { findAntigravity } from "../packages/engine/src/antigravity/executable.ts";
import { findGrok } from "../packages/engine/src/grok/executable.ts";
import { findQwen } from "../packages/engine/src/qwen/executable.ts";
import { findKimi } from "../packages/engine/src/kimi/executable.ts";
import { findMiniMax } from "../packages/engine/src/minimax/executable.ts";
import { findDsh } from "../packages/engine/src/dsh/executable.ts";
import {
  ToolSettingsService,
  configurationThread,
  configurationTurn,
} from "../packages/engine/src/tool-settings.ts";
import {
  findToolModel,
  resolveToolSpeed,
  resolveToolEffort,
} from "../packages/contracts/src/tool-model-options.ts";
import {
  AGENT_TOOL_IDS,
  type AgentToolId,
  type ToolModelChoice,
  type ExecutionConfiguration,
} from "../packages/contracts/src/ui-services.ts";
import type { AgentClient } from "../packages/engine/src/agent-client.ts";
import { safeNativeMessage } from "../packages/engine/src/acp/errors.ts";

// Public native interfaces only. No prompts, native settings-file reads, fingerprints,
// credential inspection, global writes, or attachment to a user's running session.
const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-model-options-")),
);
const store = new Store(path.join(root, "selfme.sqlite"));
const factories: Record<
  AgentToolId,
  {
    find: () => Promise<{ path: string; version: string }>;
    create: (exe: string) => AgentClient;
  }
> = {
  codex: { find: findCodex, create: (exe) => new CodexRPC(exe) },
  claude: {
    find: findClaude,
    create: (exe) => new ClaudeClient(exe, { store }),
  },
  antigravity: {
    find: findAntigravity,
    create: (exe) =>
      new AntigravityClient(exe, { store, managedWorkspaceRoot: root }),
  },
  grok: { find: findGrok, create: (exe) => new GrokClient(exe, { store }) },
  qwen: { find: findQwen, create: (exe) => new QwenClient(exe, { store }) },
  kimi: { find: findKimi, create: (exe) => new KimiClient(exe, { store }) },
  minimax: {
    find: findMiniMax,
    create: (exe) => new MiniMaxClient(exe, { store }),
  },
  dsh: { find: findDsh, create: (exe) => new DshClient(exe, { store }) },
};
// Observe only the three model fields returned by the same native requests
// used by the service. A separate config/read could refer to a different cwd.
function observeDefaults(client: AgentClient) {
  let raw: ExecutionConfiguration["effective"] | undefined;
  return {
    async request<T>(method: string, params: unknown, timeout?: number) {
      const result = await client.request<T>(method, params, timeout);
      if (method === "config/read" || method === "thread/start") {
        const record = result as Record<string, unknown>;
        const config =
          method === "config/read"
            ? ((record.config ?? {}) as Record<string, unknown>)
            : record;
        const field = (key: string) =>
          typeof config[key] === "string" ? config[key] : undefined;
        raw = {
          model: field("model"),
          effort: field(
            method === "config/read"
              ? "model_reasoning_effort"
              : "reasoningEffort",
          ),
          speed: field(
            method === "config/read" ? "service_tier" : "serviceTier",
          ),
        };
      }
      return result;
    },
    verify(
      models: ToolModelChoice[],
      effective?: ExecutionConfiguration["effective"],
    ) {
      assert.ok(raw && effective, "Missing native configuration");
      const model = findToolModel(models, raw.model);
      if (model)
        assert.equal(
          findToolModel(models, effective.model)?.value,
          model.value,
        );
      const speed = resolveToolSpeed(model, raw.speed);
      const effort = resolveToolEffort(model, raw.effort);
      if (speed)
        assert.equal(
          effective.speed,
          speed,
          "Native speed was not resolved to the catalog ID",
        );
      if (effort)
        assert.equal(
          effective.effort,
          effort,
          "Native effort was not resolved to the catalog ID",
        );
      raw = undefined;
      return { model: !!model, effort: !!effort, speed: !!speed };
    },
  };
}

function verifyCatalog(
  settings: ToolSettingsService,
  models: ToolModelChoice[],
) {
  for (const model of models) {
    for (const { value } of model.efforts ?? [])
      assert.equal(resolveToolEffort(model, value), value);
    for (const { value } of model.speeds ?? [])
      assert.equal(resolveToolSpeed(model, value), value);
    // A saved Fast ID must resolve against this model alone. When both
    // spellings exist they are distinct choices and the exact ID must win.
    const ids = model.speeds?.map((option) => option.value) ?? [];
    for (const [speed, alias] of [
      ["fast", "priority"],
      ["priority", "fast"],
    ]) {
      const canonical = ids.includes(speed)
        ? speed
        : ids.includes(alias)
          ? alias
          : undefined;
      assert.equal(resolveToolSpeed(model, speed), canonical);
      assert.equal(
        settings.forRole(model.value, { speed }).speed,
        canonical ?? "inherit",
      );
    }
  }
}

let passed = 0;
const selectedTool = process.argv
  .find((v) => v.startsWith("--tool="))
  ?.slice(7);
const ids = AGENT_TOOL_IDS.filter((id) => !selectedTool || id === selectedTool);
assert.ok(ids.length, "Unknown tool");
try {
  for (const id of ids) {
    let client: AgentClient | undefined;
    try {
      const tool = await factories[id].find();
      client = factories[id].create(tool.path);
      await client.connect();
      const settings = new ToolSettingsService(store, () => {}, id);
      const probe = observeDefaults(client);
      await settings.refresh(probe);
      const view = settings.read();
      assert.ok(view.models.length, `${id}: no native models`);
      assert.ok(
        view.models.every(
          (m) =>
            !m.speeds?.length || m.speeds.some((s) => s.value !== "default"),
        ),
      );
      verifyCatalog(settings, view.models);
      const catalogDefaults = probe.verify(view.models, view.effective);
      const inherited = await settings.resolve(
        probe,
        tool,
        root,
        settings.forRole(),
      );
      assert.deepEqual(inherited.requested, {
        model: "inherit",
        effort: "inherit",
        speed: "inherit",
      });
      const projectDefaults = probe.verify(view.models, inherited.effective);
      assert.equal(
        configurationThread(inherited).serviceTier,
        inherited.effective.speed ?? undefined,
      );
      assert.equal(
        configurationTurn(inherited).serviceTier,
        inherited.effective.speed ?? undefined,
      );
      assert.equal(
        configurationTurn(inherited).effort,
        inherited.effective.effort ?? undefined,
      );
      const current = findToolModel(view.models, view.effective?.model);
      const selected =
        view.models.find(
          (m) => m.source === "catalog" && m.value !== current?.value,
        ) ??
        current ??
        view.models[0];
      const resolved = await settings.resolve(
        client,
        tool,
        root,
        settings.forRole(selected.value),
      );
      assert.equal(resolved.effective.model, selected.value);
      // Resolve the same model with role options without mutating the CLI catalog.
      const effort = selected.efforts?.find(
        (o) => o.value !== "inherit",
      )?.value;
      const speed = selected.speeds?.find(
        (o) => o.value !== "default" && o.value !== "inherit",
      )?.value;
      const scoped = await settings.resolve(
        client,
        tool,
        root,
        settings.forRole(selected.value, { effort, speed }),
      );
      assert.equal(scoped.requested.model, selected.value);
      assert.equal(scoped.effective.model, resolved.effective.model);
      assert.deepEqual(settings.read().effective, view.effective);
      assert.deepEqual(settings.forRole(), {
        model: "inherit",
        effort: "inherit",
        speed: "inherit",
      });
      const roleRequest = configurationTurn(scoped);
      if (effort) assert.equal(roleRequest.effort, effort);
      if (speed) {
        assert.equal(configurationThread(scoped).serviceTier, speed);
        assert.equal(roleRequest.serviceTier, speed);
      }
      const wire = configurationThread(resolved),
        turn = configurationTurn(resolved);
      if (!resolved.effective.speed) {
        assert.ok(!("serviceTier" in wire));
        assert.ok(!("serviceTier" in turn));
      }
      if (!resolved.effective.effort) assert.ok(!("effort" in turn));
      console.log(
        JSON.stringify({
          tool: id,
          version: tool.version,
          models: view.models.length,
          selected: selected.label,
          effort: resolved.effective.effort,
          speed: resolved.effective.speed,
          roleOptions: { effort, speed },
          matchedDefaults: {
            catalog: catalogDefaults,
            project: projectDefaults,
          },
          passed: true,
          alternateSelected: selected.value !== current?.value,
        }),
      );
      passed++;
    } catch (e) {
      console.error(
        JSON.stringify({
          tool: id,
          passed: false,
          error: safeNativeMessage(e instanceof Error ? e.message : String(e)),
        }),
      );
      process.exitCode = 1;
    } finally {
      await client?.close();
    }
  }
  console.log(
    JSON.stringify({
      nativeMetadataChecks: passed,
      total: ids.length,
      inferenceTasks: 0,
    }),
  );
} finally {
  store.close();
  await rm(root, { recursive: true, force: true });
}
