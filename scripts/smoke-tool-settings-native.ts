import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { findCodex } from "../packages/engine/src/codex/executable.ts";
import {
  ToolSettingsService,
  configurationThread,
  configurationValues,
} from "../packages/engine/src/tool-settings.ts";
import {
  findToolModel,
  resolveToolEffort,
  resolveToolSpeed,
} from "../packages/contracts/src/tool-model-options.ts";
import { inheritedToolDefaults } from "../packages/contracts/src/ui-services.ts";

/** Native metadata acceptance only: no inference turn, credential export or CLI config write. */
const directory = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-settings-native-")),
);
const configurationFile = path.join(
  process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"),
  "config.toml",
);
async function fingerprint() {
  return createHash("sha256")
    .update(
      await readFile(configurationFile).catch(() => Buffer.from("missing")),
    )
    .digest("hex");
}
const before = await fingerprint(),
  tool = await findCodex(),
  client = new CodexRPC(tool.path),
  store = new Store(path.join(directory, "settings.sqlite"));
const settings = new ToolSettingsService(store, () => {});
let opened: string[] = [];
try {
  await client.connect();
  await settings.refresh(client);
  assert.equal(settings.read().modelStatus, "ready");
  const { models, effective } = settings.read();
  const choice =
    findToolModel(models, effective?.model) ??
    models.find((m) => m.source === "catalog");
  assert.ok(choice, "CLI 未返回可验证的模型目录。");
  const overrides = settings.forRole(choice.value, {
    effort: choice.efforts?.find((e) => e.value === "high")?.value,
    speed: resolveToolSpeed(choice, "priority"),
  });
  for (const selected of [overrides, inheritedToolDefaults()]) {
    const config = await settings.resolve(client, tool, directory, selected);
    assert.deepEqual(config.requested, selected);
    const actual = await client.request<{
      thread: { id: string };
      model: string;
      reasoningEffort: string | null;
      serviceTier: string | null;
    }>(
      "thread/start",
      {
        cwd: directory,
        ephemeral: true,
        ...configurationThread(config),
        allowProviderModelFallback: false,
        config: configurationValues(config),
      },
      12000,
    );
    opened.push(actual.thread.id);
    const actualModel = findToolModel(models, actual.model);
    assert.equal(
      actualModel?.value ?? actual.model,
      findToolModel(models, config.effective.model)?.value ??
        config.effective.model,
    );
    if (config.effective.effort)
      assert.equal(
        resolveToolEffort(actualModel, actual.reasoningEffort) ??
          actual.reasoningEffort,
        config.effective.effort,
      );
    if (config.effective.speed)
      assert.equal(
        resolveToolSpeed(actualModel, actual.serviceTier) ?? actual.serviceTier,
        config.effective.speed,
      );
    await client.request(
      "thread/unsubscribe",
      { threadId: actual.thread.id },
      5000,
    );
    opened = opened.filter((id) => id !== actual.thread.id);
  }
  assert.equal(await fingerprint(), before, "CLI 全局配置发生了变化。");
  console.log(
    JSON.stringify({
      nativeSettings: true,
      codexVersion: tool.version,
      catalogModels: settings.read().models.length,
      parametersAccepted: true,
      followCliAccepted: true,
      modelTurns: 0,
      globalConfigUnchanged: true,
    }),
  );
} finally {
  for (const id of opened)
    await client
      .request("thread/unsubscribe", { threadId: id }, 5000)
      .catch(() => {});
  await client.close();
  store.close();
  await rm(directory, { recursive: true, force: true });
}
