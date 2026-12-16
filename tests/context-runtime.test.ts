import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, readFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";

test("production runtime preserves constraints and semantic checkpoints across native compaction, then actually sends deltas", async () => {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-context-runtime-")),
  );
  const client = new CodexRPC(process.execPath, [
    fileURLToPath(new URL("./fixtures/context-server.mjs", import.meta.url)),
  ]);
  const runtime = new Runtime(new Store(path.join(root, "state.sqlite")), {
    client,
    toolInfo: { path: process.execPath, version: "fixture" },
    contextPolicy: { checkpointSources: 1 },
  });
  try {
    await runtime.connect();
    const observedStatuses: string[] = [];
    client.on("notification", (message) => {
      if (message.params.item?.id !== "native-compaction") return;
      const activity = runtime
        .snapshot()
        .runs.flatMap((run) => run.items)
        .find((item) => item.id === "native-compaction");
      if (activity) observedStatuses.push(activity.status);
    });
    const p = await runtime.command({ type: "project.add", path: root });
    const result = await runtime.command({
      type: "run.start",
      projectId: p.projectId!,
      text: "保留原有格式，只核对现状。",
      commandId: randomUUID(),
    });
    let id = result.runId!;
    const conversationId = runtime.store.run(id).conversationId!;
    const until = async () => {
      const end = Date.now() + 10000;
      for (;;) {
        const run = runtime.store.run(id);
        if (run.status === "completed") return;
        assert.ok(
          !["failed", "recoverable", "paused"].includes(run.status),
          JSON.stringify({ status: run.status, error: run.error }),
        );
        assert.ok(Date.now() < end, "context runtime did not finish");
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    await until();
    const first = runtime.store.run(id);
    const thread = first.threadId;
    assert.deepEqual(observedStatuses, [
      "inProgress",
      "completed",
      "completed",
    ]);
    const summaries = runtime.store
      .items(id)
      .filter(
        (item) => JSON.parse(item.details).source === "selfme.checkpoint",
      );
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].turnId, first.turnId);
    assert.equal(JSON.parse(summaries[0].details).kind, "semantic");
    assert.equal(runtime.store.item(id, "failed-compaction").status, "failed");
    assert.equal(
      runtime.store.item(id, "unconfirmed-compaction").status,
      "unknown",
    );
    id = (
      await runtime.command({
        type: "conversation.message",
        conversationId,
        text: "继续只读核对。",
        commandId: randomUUID(),
      })
    ).runId!;
    await until();
    id = (
      await runtime.command({
        type: "conversation.message",
        conversationId,
        text: "再确认原有格式。",
        commandId: randomUUID(),
      })
    ).runId!;
    await until();
    const frames = (
      await readFile(path.join(root, "context-frames.jsonl"), "utf8")
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(frames.length, 3);
    assert.equal(frames[1].contextContinuity.mode, "rehydrate");
    assert.equal(frames[1].contextContinuity.summary.kind, "semantic");
    assert.equal(frames[1].projectContext.snapshots[0].body, "保留原有格式。");
    assert.equal(frames[2].projectContext.mode, "delta");
    assert.equal(frames[2].projectContext.snapshots.length, 0);
    assert.equal(frames[2].projectContext.retainedRefs.length, 1);
    assert.equal(runtime.store.run(id).threadId, thread);
    assert.equal(runtime.snapshot().conversations.length, 1);
    assert.equal(runtime.store.runs().filter((r) => r.agent).length, 0);
    assert.equal(
      runtime.store.db
        .prepare(
          "SELECT count(*) AS n FROM events WHERE kind='context.native.compacted'",
        )
        .get()!.n,
      1,
    );
    const relay = (turnId: string | null, itemId: string) =>
      client.emit("notification", {
        method: "agent/contextCompacted",
        params: { threadId: thread, turnId, id: itemId },
      });
    relay(first.turnId, "unconfirmed-compaction");
    relay(first.turnId, "unconfirmed-compaction");
    relay(runtime.store.run(id).turnId, "native-compaction");
    relay("native-maintenance-turn", "thread-maintenance");
    relay("native-maintenance-turn", "thread-maintenance");
    relay(null, "thread-only-compaction");
    assert.equal(
      runtime.store.item(first.id, "unconfirmed-compaction").status,
      "completed",
    );
    assert.equal(
      runtime.store
        .items(first.id)
        .filter((item) => item.id === "native-compaction").length,
      1,
    );
    assert.ok(
      runtime.store
        .items(id)
        .every(
          (item) =>
            !["native-compaction", "unconfirmed-compaction"].includes(item.id),
        ),
    );
    assert.ok(
      runtime
        .snapshot()
        .runs.flatMap((run) => run.items)
        .every(
          (item) =>
            !["thread-maintenance", "thread-only-compaction"].includes(item.id),
        ),
    );
    assert.equal(
      runtime.store.db
        .prepare(
          "SELECT count(*) AS n FROM events WHERE kind='context.native.compacted'",
        )
        .get()!.n,
      4,
    );
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
