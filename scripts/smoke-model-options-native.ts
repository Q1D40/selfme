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
import { MiniMaxRequestError } from "../packages/engine/src/minimax/errors.ts";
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
import { findToolModel } from "../packages/contracts/src/tool-model-options.ts";
import {
  AGENT_TOOL_IDS,
  type AgentToolId,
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
let passed = 0;
const selectedTool = process.argv
  .find((v) => v.startsWith("--tool="))
  ?.slice(7);
const ids = AGENT_TOOL_IDS.filter((id) => !selectedTool || id === selectedTool);
assert.ok(ids.length, "Unknown tool");
try {
  for (const id of ids) {
    const tool = await factories[id].find();
    const client = factories[id].create(tool.path);
    try {
      await client.connect();
      const settings = new ToolSettingsService(store, () => {}, id);
      await settings.refresh(client);
      const view = settings.read();
      assert.ok(view.models.length, `${id}: no native models`);
      assert.ok(
        view.models.every(
          (m) =>
            !m.speeds?.length || m.speeds.some((s) => s.value !== "default"),
        ),
      );
      const current = findToolModel(view.models, view.effective?.model);
      let selected =
        view.models.find(
          (m) => m.source === "catalog" && m.value !== current?.value,
        ) ??
        current ??
        view.models[0];
      settings.save({
        model: selected.value,
        effort: "inherit",
        speed: "inherit",
      });
      let resolved;
      let alternateRejected = false;
      try {
        resolved = await settings.resolve(client, tool, root);
      } catch (error) {
        // MiniMax 0.7.7 can advertise a variant its own setter rejects. Verify
        // that the adapter surfaces that refusal, then explicitly select the
        // known native default for this check; the product never substitutes it.
        if (
          !(error instanceof MiniMaxRequestError) ||
          !/Invalid model reasoning/.test(error.message) ||
          !current
        )
          throw error;
        assert.equal(settings.read().defaults.model, selected.value);
        alternateRejected = true;
        selected = current;
        settings.save({
          model: selected.value,
          effort: "inherit",
          speed: "inherit",
        });
        resolved = await settings.resolve(client, tool, root);
      }
      assert.equal(resolved.effective.model, selected.value);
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
          passed: true,
          ...(alternateRejected ? { alternateRejectedByNative: true } : {}),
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
      await client.close();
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
