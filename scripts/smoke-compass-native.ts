import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import {
  AGENT_TOOL_IDS,
  type AgentToolId,
} from "../packages/contracts/src/ui-services.ts";
import type { AppLocale } from "../packages/contracts/src/language.ts";

const tool = (process.argv.find((v) => v.startsWith("--tool="))?.slice(7) ??
  "codex") as AgentToolId;
assert.ok(AGENT_TOOL_IDS.includes(tool));
const locale: AppLocale = process.argv.includes("--locale=en") ? "en" : "zh-CN";
const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-compass-native-")),
  ),
  store = new Store(path.join(root, "state.sqlite"));
store.putPreference("agent.default", tool);
const batchSize = Number(
  process.argv.find((v) => v.startsWith("--batch="))?.slice(8) ??
    (process.argv.includes("--full-batch") ? 32 : 8),
);
assert.ok(Number.isSafeInteger(batchSize) && batchSize >= 1 && batchSize <= 32);
const runtime = new Runtime(store, {
  workspaceRoot: path.join(root, "workspaces"),
  compassPolicy: {
    idleMs: 0,
    cooldownMs: 0,
    batchSize,
    lowWater: 4,
    capacity: Math.max(16, batchSize + 16),
  },
});
const started = Date.now();
try {
  await runtime.connect(tool);
  await runtime.compass.tick();
  assert.equal(runtime.compass.current(), null);
  const first = await runtime.command({
    type: "compass.claim",
    locale,
    commandId: randomUUID(),
  });
  assert.equal(first.compassQuote?.source, "bundled");
  await runtime.compass.tick();
  const end = Date.now() + 150000;
  while (runtime.compass.current()) {
    assert.ok(Date.now() < end, "Compass generation did not settle.");
    await new Promise((r) => setTimeout(r, 200));
  }
  const result = store.db
    .prepare(
      "SELECT kind,data FROM events WHERE kind IN ('compass.batch.completed','compass.batch.deferred') ORDER BY sequence DESC LIMIT 1",
    )
    .get();
  assert.equal(
    result?.kind,
    "compass.batch.completed",
    result?.data ? String(result.data) : "No generation receipt.",
  );
  const receipt = JSON.parse(String(result.data));
  assert.ok(receipt.count > 0 && receipt.count <= batchSize);
  const request = {
      type: "compass.claim" as const,
      locale,
      commandId: randomUUID(),
    },
    next = await runtime.command(request);
  assert.equal(next.compassQuote?.source, "generated");
  assert.equal(next.compassQuote?.language, locale);
  const left = runtime.compass.inspect(locale).remaining;
  assert.deepEqual(
    (await runtime.command(request)).compassQuote,
    next.compassQuote,
  );
  assert.equal(runtime.compass.inspect(locale).remaining, left);
  assert.equal(store.runs().length, 0);
  assert.equal(store.conversations().length, 0);
  assert.equal(store.projects().length, 0);
  if (process.env.SELFME_REVIEW_DIR) {
    await mkdir(process.env.SELFME_REVIEW_DIR, { recursive: true });
    const saved = store.preference("compass.reserves.v1") as {
      pools: Record<AppLocale, { remaining: unknown[] }>;
    };
    await writeFile(
      path.join(
        process.env.SELFME_REVIEW_DIR,
        `generated-${tool}-${locale}.json`,
      ),
      JSON.stringify(
        {
          receipt,
          displayed: next.compassQuote,
          remaining: saved.pools[locale].remaining,
        },
        null,
        2,
      ),
    );
  }
  console.log(
    JSON.stringify({
      nativeCompass: true,
      tool,
      locale,
      model: receipt.model,
      count: receipt.count,
      elapsedMs: Date.now() - started,
      unusedGenerationCalls: 0,
      generatedDisplay: true,
      persistedClaim: true,
      userConversations: 0,
      projectInputs: 0,
    }),
  );
} finally {
  await runtime.close();
  await rm(root, { recursive: true, force: true });
}
