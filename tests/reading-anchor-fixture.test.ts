import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";

test("live reading fixture streams public growth above stable action identities, then completes normally", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "selfme-reading-core-"));
  const runtime = new Runtime(
    new Store(path.join(directory, "selfme.sqlite")),
    {
      client: new CodexRPC(process.execPath, [
        fileURLToPath(new URL("./fixtures/app-server.mjs", import.meta.url)),
      ]),
      toolInfo: { path: process.execPath, version: "fixture" },
    },
  );
  try {
    await runtime.connect();
    const project = await runtime.command({
      type: "project.add",
      path: directory,
    });
    const result = await runtime.command({
      type: "conversation.start",
      projectId: project.projectId!,
      text: "reading-anchor-ui-fast",
      commandId: randomUUID(),
    });
    let sawPartial = false,
      sawConcurrentActions = false;
    const deadline = Date.now() + 4000;
    for (;;) {
      const run = runtime.snapshot().runs.find((r) => r.id === result.runId)!;
      const progress = run.items.find((i) => i.id === "reading-progress");
      if (
        progress &&
        progress.text.includes("后台进展 01") &&
        !progress.text.includes("后台进展 20")
      )
        sawPartial = true;
      if (
        run.items.some(
          (i) => i.id === "reading-live-command" && i.status === "inProgress",
        ) &&
        run.items.some(
          (i) => i.id === "reading-fixed-command" && i.status === "completed",
        )
      )
        sawConcurrentActions = true;
      if (run.status === "completed") {
        assert.equal(sawPartial, true);
        assert.equal(sawConcurrentActions, true);
        assert.match(progress!.text, /后台进展 20/);
        const command = run.items.find((i) => i.id === "reading-live-command")!;
        assert.equal(command.status, "completed");
        assert.equal(command.exitCode, 0);
        assert.match(command.text, /核对步骤 20/);
        assert.equal(
          new Set(run.items.map((i) => i.id)).size,
          run.items.length,
        );
        assert.equal(run.continuationCount, 0);
        break;
      }
      assert.ok(Date.now() < deadline, `Fixture did not finish: ${run.status}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  } finally {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
});
