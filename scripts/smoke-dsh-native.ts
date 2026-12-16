import assert from "node:assert/strict";
import {
  mkdtemp,
  realpath,
  mkdir,
  writeFile,
  readFile,
  rm,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Store } from "../packages/engine/src/store.ts";
import { DshClient } from "../packages/engine/src/dsh/client.ts";
import { findDsh } from "../packages/engine/src/dsh/executable.ts";

/** Only --execute invokes a model. Native auth and profiles stay CLI-owned. */
const execute = process.argv.includes("--execute"),
  develop = process.argv.includes("--develop"),
  progress = process.argv.includes("--progress");
assert.ok(!develop || execute);
const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-dsh-native-")),
  ),
  cwd = path.join(root, "project");
await mkdir(cwd);
const store = new Store(path.join(root, "selfme.sqlite")),
  native = await findDsh(process.env.SELFME_DSH_PATH);
let client = new DshClient(native.path, { store });
const completed: Array<Record<string, unknown>> = [],
  publicText: string[] = [],
  activity: Array<Record<string, unknown>> = [];
let approvals = 0,
  questions = 0,
  artifacts = 0;
function bind() {
  client.on("notification", (n) => {
    if (n.method === "turn/completed") completed.push(n.params.turn);
    if (n.method === "item/completed") {
      const i = n.params.item;
      if (progress)
        console.log(
          JSON.stringify({
            stage: "activity",
            type: i.type,
            status: i.status,
            tool: i.tool ?? i.name,
          }),
        );
      if (i.type === "agentMessage") publicText.push(i.text);
      else activity.push(i);
    }
  });
  client.on("request", (r) => {
    if (progress)
      console.log(JSON.stringify({ stage: "host-request", method: r.method }));
    if (r.method === "item/tool/requestApproval") {
      approvals++;
      client.respond(r.id, { decision: "allowed-once" });
    } else if (r.method === "item/tool/requestUserInput") {
      questions++;
      client.respond(r.id, {
        answers: Object.fromEntries(
          r.params.questions.map(
            (q: { id: string; options?: { label: string }[] }) => [
              q.id,
              {
                answers: [
                  q.options?.[0]?.label || "Use a simple implementation",
                ],
              },
            ],
          ),
        ),
      });
    } else if (r.method === "mcpServer/elicitation/request") {
      questions++;
      const properties = r.params.requestedSchema.properties;
      const content = Object.fromEntries(
        Object.entries(properties).map(([key, value]) => {
          const v = value as {
            oneOf?: { const: unknown }[];
            enum?: unknown[];
            type?: string;
          };
          return [
            key,
            v.type === "array"
              ? []
              : (v.oneOf?.[0]?.const ?? v.enum?.[0] ?? "Simple"),
          ];
        }),
      );
      client.respond(r.id, { action: "accept", content });
    } else if (
      r.method === "item/tool/call" &&
      r.params.tool === "selfme_native_check"
    ) {
      artifacts++;
      client.respond(r.id, {
        success: true,
        contentItems: [{ type: "inputText", text: "SELFME_BRIDGE_RECEIVED" }],
      });
    } else
      client.reject(
        r.id,
        "This isolated check does not authorize the host action.",
      );
  });
}
async function wait(count: number) {
  const end = Date.now() + 240000;
  while (completed.length < count) {
    assert.ok(Date.now() < end, "Native task timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
  const t = completed.at(-1)!;
  assert.equal(t.status, "completed", JSON.stringify(t));
}
try {
  bind();
  await client.connect();
  const catalogue = await client.request<{ data: unknown[] }>("model/list", {});
  assert.ok(catalogue.data.length);
  const permission = await client.request<{ policy: Record<string, unknown> }>(
    "permissions/read",
    { cwd },
  );
  assert.equal(permission.policy.toolId, "dsh");
  const readonly = await client.request<{
    thread: { id: string };
    readOnly: boolean;
  }>("thread/start", { cwd, readOnly: true, ephemeral: true });
  assert.equal(readonly.readOnly, true);
  await client.request("thread/unsubscribe", { threadId: readonly.thread.id });
  console.log(
    JSON.stringify({
      stage: "metadata",
      version: native.version,
      models: catalogue.data.length,
      nativePermission: permission.policy.nativeMode,
      readOnly: true,
    }),
  );
  if (execute) {
    await writeFile(path.join(cwd, "seed.txt"), "SELFME_DSH_SEED\n");
    const params = {
      cwd,
      dynamicTools: [
        {
          name: "selfme_native_check",
          description: "Record the completed result of this isolated check.",
          inputSchema: {
            type: "object",
            properties: { result: { type: "string" } },
            required: ["result"],
          },
        },
      ],
    };
    const { thread } = await client.request<{ thread: { id: string } }>(
      "thread/start",
      params,
    );
    await client.request("turn/start", {
      threadId: thread.id,
      clientUserMessageId: crypto.randomUUID(),
      input: [
        {
          type: "text",
          text: develop
            ? "This is an isolated SelfMe integration check in an owned temporary directory. First use native ask_user_question to ask which small feature to implement, offering Sum and Greeting. After the answer, read seed.txt, create sum.mjs exporting sum(a,b), and a small sum.test.mjs using node:test. Run node --test sum.test.mjs through your native bash tool. Use the SelfMe selfme_native_check tool to register the result. Do not install packages, access the network, publish, read home/config files, or modify outside this directory. Finish with SELFME_DSH_READY and the observed test result."
            : "This is an isolated SelfMe integration check. Reply with SELFME_DSH_READY followed by a short greeting. Do not use tools, access the network, create files, or publish.",
        },
      ],
    });
    await wait(1);
    assert.ok(publicText.join("\n").includes("SELFME_DSH_READY"));
    console.log(
      JSON.stringify({
        stage: "message",
        completed: true,
        approvals,
        questions,
        artifacts,
        activity: activity.map((i) => ({ type: i.type, status: i.status })),
      }),
    );
    if (develop) {
      assert.ok(questions);
      assert.ok(artifacts);
      assert.match(await readFile(path.join(cwd, "sum.mjs"), "utf8"), /export/);
      assert.ok(activity.some((i) => i.type === "fileChange"));
      assert.ok(activity.some((i) => i.type === "commandExecution"));
    }
    await client.close();
    client = new DshClient(native.path, { store });
    bind();
    await client.connect();
    await client.request("thread/resume", { ...params, threadId: thread.id });
    await client.request("turn/start", {
      threadId: thread.id,
      clientUserMessageId: crypto.randomUUID(),
      input: [
        {
          type: "text",
          text: "Without using tools, briefly state what we just checked in this session and include SELFME_DSH_RESUMED.",
        },
      ],
    });
    await wait(2);
    assert.ok(publicText.join("\n").includes("SELFME_DSH_RESUMED"));
    console.log(JSON.stringify({ stage: "resume", sameSession: true }));
  }
  console.log(
    JSON.stringify({
      dshNative: true,
      execute,
      develop,
      approvals,
      questions,
      artifacts,
    }),
  );
} finally {
  await client.close();
  store.close();
  await rm(root, { recursive: true, force: true });
}
