import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { Store, type NativeItem } from "../packages/engine/src/store.ts";
import { AcpConnection } from "../packages/engine/src/acp/connection.ts";
import { AntigravityClient } from "../packages/engine/src/antigravity/client.ts";
import { AntigravityConnection } from "../packages/engine/src/antigravity/connection.ts";
import { GrokClient } from "../packages/engine/src/grok/client.ts";
import { GrokConnection } from "../packages/engine/src/grok/connection.ts";
import { KimiClient } from "../packages/engine/src/kimi/client.ts";
import { KimiConnection } from "../packages/engine/src/kimi/connection.ts";
import { MiniMaxClient } from "../packages/engine/src/minimax/client.ts";
import { MiniMaxConnection } from "../packages/engine/src/minimax/connection.ts";
import { QwenClient } from "../packages/engine/src/qwen/client.ts";
import { QwenConnection } from "../packages/engine/src/qwen/connection.ts";

for (const [tool, Client, Connection] of [
  ["antigravity", AntigravityClient, AntigravityConnection],
  ["grok", GrokClient, GrokConnection],
  ["kimi", KimiClient, KimiConnection],
  ["minimax", MiniMaxClient, MiniMaxConnection],
  ["qwen", QwenClient, QwenConnection],
] as const) {
  test(`${tool} requests ACP compaction and projects only its owned task's explicit lifecycle`, async () => {
    const cwd = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-acp-compact-")),
    );
    const store = new Store(":memory:");
    let transport: AcpConnection;
    let sessionCapabilities: unknown;
    const client = new Client(process.execPath, {
      store,
      connection: (file, args, dir) => {
        transport = new Connection(
          file,
          [
            path.resolve(`tests/fixtures/${tool}-acp-protocol.mjs`),
            ...args,
            "--fixture-store",
            path.join(cwd, "native"),
          ],
          dir,
        );
        const request = transport.request.bind(transport);
        transport.request = <T>(
          method: string,
          params: unknown,
          timeout?: number,
        ) => {
          if (method === "initialize")
            sessionCapabilities = (
              params as { clientCapabilities: { session: unknown } }
            ).clientCapabilities.session;
          return request<T>(method, params, timeout);
        };
        return transport;
      },
    });
    try {
      const events: Array<{
        threadId: string;
        turnId: string;
        item: NativeItem;
      }> = [];
      client.on("notification", (n) => {
        if (n.params.item?.type === "contextCompaction") events.push(n.params);
      });
      await client.connect();
      const { thread } = await client.request<{ thread: { id: string } }>(
        "thread/start",
        { cwd },
      );
      const { turn } = await client.request<{ turn: { id: string } }>(
        "turn/start",
        {
          threadId: thread.id,
          input: [{ type: "text", text: "[HOLD]" }],
        },
      );
      assert.deepEqual(sessionCapabilities, { compaction: {} });
      const id = thread.id.slice(thread.id.indexOf(":") + 1);
      const signal = (update: Record<string, unknown>, sessionId = id) =>
        transport.emit("notification", {
          method: "session/update",
          params: { sessionId, update },
        });
      const update = (compactionId: string, status: string, sessionId = id) =>
        signal(
          { sessionUpdate: "compaction_update", compactionId, status },
          sessionId,
        );
      const chunk = {
        sessionUpdate: "compaction_summary_chunk",
        compactionId: "a",
        content: { type: "text", text: "private summary" },
      };
      update("child", "completed", "unowned-session");
      signal({ sessionUpdate: "usage_update", used: 0, size: 200000 });
      signal(chunk);
      update("a", "in_progress");
      signal(chunk);
      update("a", "completed");
      update("a", "completed");
      signal(chunk);
      update("b", "failed");
      update("c", "cancelled");
      update("d", "_vendor_event");
      assert.deepEqual(
        events.map((e) => [e.item.id, e.item.status]),
        [
          ["acp-compaction:a", "inProgress"],
          ["acp-compaction:a", "completed"],
          ["acp-compaction:b", "failed"],
          ["acp-compaction:c", "interrupted"],
        ],
      );
      assert.ok(
        events.every((e) => e.turnId === turn.id && e.threadId === thread.id),
      );
      assert.ok(!JSON.stringify(events).includes("private summary"));
    } finally {
      await client.close();
      store.close();
      await rm(cwd, { recursive: true, force: true });
    }
  });
}
