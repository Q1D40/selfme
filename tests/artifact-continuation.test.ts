import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import type { Artifact } from "../packages/contracts/src/contracts.ts";

const fixture = fileURLToPath(
  new URL("./fixtures/app-server.mjs", import.meta.url),
);
const receipts = (artifacts: Artifact[] | undefined) =>
  artifacts?.map(({ previewService: _, ...artifact }) => artifact);

async function completed(runtime: Runtime, id: string) {
  const deadline = Date.now() + 4000;
  for (;;) {
    const run = runtime.snapshot().runs.find((value) => value.id === id)!;
    if (run.status === "completed") return run;
    assert.ok(Date.now() < deadline, `work failed to complete: ${run.status}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

for (const missingFirstSource of [false, true]) {
  test(`重复登记跨内部回合保留首次${missingFirstSource ? "未知" : "明确"}来源，重开及新工作保持独立`, async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "selfme-artifact-continuation-"),
    );
    const database = path.join(directory, "state.sqlite");
    const runtime = new Runtime(new Store(database), {
      client: new CodexRPC(process.execPath, [fixture]),
      toolInfo: { path: process.execPath, version: "fixture" },
    });
    let reopened: Runtime | undefined;
    try {
      await mkdir(path.join(directory, "web"));
      await writeFile(
        path.join(directory, "web/index.html"),
        "<!doctype html><h1>continued preview</h1>",
      );
      await runtime.connect();
      const project = await runtime.command({
        type: "project.add",
        path: directory,
      });
      const start = await runtime.command({
        type: "conversation.start",
        projectId: project.projectId!,
        text:
          "continuation-artifacts" +
          (missingFirstSource ? " missing-first-source" : ""),
        commandId: randomUUID(),
      });
      const first = await completed(runtime, start.runId!);
      assert.equal(first.continuationCount, 1);
      assert.equal(first.artifacts?.length, 1);
      const receipt = first.artifacts![0];
      assert.equal(receipt.title, "核对后预览");
      assert.equal(
        receipt.sourceItemId,
        missingFirstSource ? undefined : "continuation-present-1",
      );
      assert.equal(
        receipt.sourceTurnId,
        missingFirstSource ? undefined : "turn-1",
      );
      assert.equal(first.turnId, "turn-2");
      assert.equal(
        first.items.filter(
          (item) =>
            item.type === "dynamicToolCall" &&
            item.details.includes("selfme_present"),
        ).length,
        2,
      );

      const next = await runtime.command({
        type: "conversation.message",
        conversationId: first.conversationId!,
        text: "continuation-artifacts",
        commandId: randomUUID(),
      });
      const second = await completed(runtime, next.runId!);
      assert.notEqual(second.id, first.id);
      assert.equal(second.conversationId, first.conversationId);
      assert.equal(second.artifacts?.length, 1);
      assert.notEqual(second.artifacts![0].id, receipt.id);
      assert.equal(second.artifacts![0].sourceItemId, "continuation-present-3");
      assert.equal(second.artifacts![0].sourceTurnId, "turn-3");
      assert.deepEqual(
        receipts(
          runtime.snapshot().runs.find((run) => run.id === first.id)?.artifacts,
        ),
        receipts(first.artifacts),
      );

      await runtime.close();
      reopened = new Runtime(new Store(database));
      const restored = reopened.snapshot().runs;
      assert.deepEqual(
        receipts(restored.find((run) => run.id === first.id)?.artifacts),
        receipts(first.artifacts),
      );
      assert.equal(
        restored.find((run) => run.id === first.id)?.artifacts?.[0]
          .previewService?.state,
        "stopped",
      );
      assert.equal(
        restored.find((run) => run.id === second.id)?.artifacts?.[0].id,
        second.artifacts![0].id,
      );
    } finally {
      await reopened?.close();
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
