import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AntigravityClient } from "../packages/engine/src/antigravity/client.ts";
import { AntigravityConnection } from "../packages/engine/src/antigravity/connection.ts";
import { findAntigravity } from "../packages/engine/src/antigravity/executable.ts";
import { Store } from "../packages/engine/src/store.ts";
import type {
  Notification,
  ServerRequest,
} from "../packages/engine/src/codex/rpc.ts";

const execute = process.argv.includes("--execute");
const profileOnly = process.argv.includes("--isolated-profile");
const model = process.argv.find((arg) => arg.startsWith("--model="))?.slice(8);
const effort = process.argv
  .find((arg) => arg.startsWith("--effort="))
  ?.slice(9);
assert.ok(
  execute || (!model && !effort),
  "Model test selection requires --execute",
);
const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-antigravity-native-")),
);
const cwd = path.join(root, randomUUID());
const profile = path.join(root, "native-profile");
await Promise.all([mkdir(cwd), mkdir(profile)]);
const store = new Store(path.join(root, "selfme.sqlite"));
let client: AntigravityClient | undefined;
try {
  const { path: executable, version } = await findAntigravity(
    process.env.SELFME_ANTIGRAVITY_PATH,
  );
  client = new AntigravityClient(executable, {
    store,
    managedWorkspaceRoot: root,
    ...(profileOnly
      ? {
          connection: (exe: string, args: string[], directory: string) =>
            new AntigravityConnection(
              exe,
              [
                ...args,
                "--gemini-dir",
                profile,
                "--app-data-dir",
                "antigravity-selfme-smoke",
                "--disable-telemetry",
                "--log-file",
                path.join(root, "acp.log"),
              ],
              directory,
            ),
        }
      : {}),
  });
  const notifications: Notification[] = [];
  client.on("notification", (event: Notification) => notifications.push(event));
  client.on("request", (request: ServerRequest) =>
    client!.reject(
      request.id,
      "The native smoke does not authorize external actions.",
    ),
  );
  await client.connect();
  const { data: models } = await client.request<{
    data: Array<{ model: string }>;
  }>("model/list", {});
  assert.ok(models.length);
  const { requirements } = await client.request<{
    requirements: { allowedNativeModes: string[] };
  }>("permissions/read", { cwd });
  assert.ok(requirements.allowedNativeModes.includes("default"));
  const options = {
    cwd,
    nativePermissionMode: "plan",
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    dynamicTools: [
      {
        name: "selfme_compatibility_probe",
        description: "A no-op smoke tool. Do not use.",
        inputSchema: { type: "object", properties: {} },
      },
    ],
  };
  const first = await client.request<{
    thread: { id: string };
    nativeMode: string;
  }>("thread/start", options);
  assert.equal(first.nativeMode, "plan");
  if (execute) {
    const turn = await client.request<{ turn: { id: string } }>("turn/start", {
      threadId: first.thread.id,
      nativePermissionMode: "default",
      input: [
        {
          type: "text",
          text: "Reply with exactly SELFME_AGY_OK. Do not use tools or modify files.",
        },
      ],
    });
    const deadline = Date.now() + 60_000;
    let completed: Notification | undefined;
    while (Date.now() < deadline) {
      completed = notifications.find(
        (event) =>
          event.method === "turn/completed" &&
          (event.params.turn as { id?: string })?.id === turn.turn.id,
      );
      if (completed) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(
      completed,
      "Antigravity CLI timed out before finishing. Latest events: " +
        notifications
          .slice(-8)
          .map((event) => event.method)
          .join(", "),
    );
    const result = completed.params.turn as {
      status: string;
      error?: { message: string };
    };
    assert.equal(
      result.status,
      "completed",
      result.error?.message ?? "Antigravity CLI did not finish the model turn.",
    );
    const reply = notifications
      .filter((event) => event.method === "item/agentMessage/delta")
      .map((event) => event.params.delta)
      .join("");
    assert.match(reply, /SELFME_AGY_OK/);
  }
  await client.request("thread/unsubscribe", { threadId: first.thread.id });
  const resumed = await client.request<typeof first>("thread/resume", {
    ...options,
    threadId: first.thread.id,
  });
  assert.equal(resumed.thread.id, first.thread.id);
  console.log(
    JSON.stringify({
      version,
      models: models.length,
      modes: requirements.allowedNativeModes,
      toolBridge: true,
      resumed: true,
      nativeTurn: execute,
    }),
  );
} finally {
  await client?.close();
  store.close();
  await rm(root, { recursive: true, force: true });
}
