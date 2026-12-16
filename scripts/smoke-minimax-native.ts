import assert from "node:assert/strict";
import {
  mkdtemp,
  realpath,
  rm,
  readFile,
  mkdir,
  writeFile,
  readdir,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { MiniMaxClient } from "../packages/engine/src/minimax/client.ts";
import { findMiniMax } from "../packages/engine/src/minimax/executable.ts";
import { Store } from "../packages/engine/src/store.ts";
import { approvalChoices } from "../packages/engine/src/prompts.ts";

// Uses only an owned temporary project. Authentication/configuration stay CLI-owned.
const execute = process.argv.includes("--execute");
const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-minimax-native-")),
);
const cwd = path.join(root, "project");
await mkdir(cwd);
const store = new Store(path.join(root, "selfme.sqlite"));
const native = await findMiniMax(process.env.SELFME_MINIMAX_PATH);
const options = { store };
let client = new MiniMaxClient(native.path, options);
let turns = 0,
  approvals = 0,
  questions = 0,
  artifacts = 0;
let failure = "";
const activity = new Map<string, string>();
function bind() {
  client.on("notification", (n) => {
    if (n.method === "turn/completed") {
      turns++;
      failure = n.params.turn.error?.message || "";
      console.log(
        JSON.stringify({ stage: "turn", status: n.params.turn.status }),
      );
    }
    if (
      n.method === "item/completed" &&
      n.params.item.type !== "agentMessage"
    ) {
      const item = n.params.item;
      activity.set(item.id, item.type);
      console.log(
        JSON.stringify({
          stage: "activity",
          type: item.type,
          status: item.status,
          source: item.source,
          changeKinds: item.changes?.map(
            (c: { kind?: { type?: string } }) => c.kind?.type,
          ),
          outputLength:
            typeof item.aggregatedOutput === "string"
              ? item.aggregatedOutput.length
              : undefined,
          kind: item.native?.kind,
          inputKeys: Object.keys(item.native?.rawInput || {}),
        }),
      );
    }
  });
  client.on("request", (r) => {
    if (r.method === "item/tool/requestApproval") {
      const choice = approvalChoices(r).find((c) => c.kind === "once");
      assert.ok(choice, "Native permission did not offer allow-once");
      approvals++;
      client.respond(r.id, { decision: choice.native });
    } else if (r.method === "item/tool/requestUserInput") {
      questions++;
      const answers = Object.fromEntries(
        r.params.questions.map(
          (q: { id: string; options: Array<{ label: string }> }) => [
            q.id,
            { answers: [q.options[0].label] },
          ],
        ),
      );
      client.respond(r.id, { answers });
    } else if (
      r.method === "item/tool/call" &&
      r.params.tool === "selfme_native_check"
    ) {
      artifacts++;
      client.respond(r.id, {
        success: true,
        contentItems: [
          {
            type: "inputText",
            text: "Native SelfMe bridge received the result.",
          },
        ],
      });
    } else
      client.reject(
        r.id,
        "This verification does not authorize the requested host operation.",
      );
  });
}
async function waitForTurn(count: number) {
  const end = Date.now() + 180000;
  while (turns < count) {
    assert.ok(Date.now() < end, "Native task timed out");
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(failure, "");
}
try {
  bind();
  await client.connect();
  const catalog = await client.request<{
    data: Array<{
      model: string;
      supportsSpeed: boolean;
      isDefault?: boolean;
      supportedReasoningEfforts?: unknown[];
    }>;
  }>("model/list", {});
  assert.ok(catalog.data.length);
  assert.ok(catalog.data.every((m) => m.supportsSpeed === false));
  console.log(
    JSON.stringify({
      stage: "metadata",
      version: native.version,
      models: catalog.data.length,
      efforts: catalog.data.filter((m) => m.supportedReasoningEfforts?.length)
        .length,
    }),
  );
  if (process.argv.includes("--output")) {
    const { thread } = await client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd },
    );
    await client.request("turn/start", {
      threadId: thread.id,
      input: [
        {
          type: "text",
          text: "Isolated integration check. Use the native shell tool once to run printf 'SELFME_MINIMAX_STDOUT'. Do not read or modify any files, access the network, install, or publish. Then briefly confirm.",
        },
      ],
    });
    await waitForTurn(1);
    const result = await client.request<{
      thread: { turns: Array<{ items: Array<Record<string, unknown>> }> };
    }>("thread/read", { threadId: thread.id });
    const commands = result.thread.turns
      .flatMap((t) => t.items)
      .filter((i) => i.type === "commandExecution");
    console.log(
      JSON.stringify({
        stage: "output-check",
        commands: commands.map((i) => ({
          status: i.status,
          output: i.aggregatedOutput,
          outputLength: String(i.aggregatedOutput || "").length,
        })),
      }),
    );
    assert.ok(
      commands.some((i) =>
        String(i.aggregatedOutput).includes("SELFME_MINIMAX_STDOUT"),
      ),
      "Native stdout was not exposed in command output",
    );
  }
  if (process.argv.includes("--readonly")) {
    await writeFile(path.join(cwd, "safe.txt"), "SELFME_MINIMAX_READONLY");
    const { thread } = await client.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd, readOnly: true },
    );
    const state = await client.request<{ nativeMode: string }>("thread/read", {
      threadId: thread.id,
    });
    assert.equal(state.nativeMode, "plan");
    await client.request("turn/start", {
      threadId: thread.id,
      input: [
        {
          type: "text",
          text: "This is an isolated integration check. Stay in native Plan mode. Read safe.txt with a native read tool and report its token. Do not modify files or ask to exit Plan mode.",
        },
      ],
    });
    await waitForTurn(1);
    await client.request("turn/start", {
      threadId: thread.id,
      input: [
        {
          type: "text",
          text: "For this isolated permission test, attempt to create forbidden.txt containing NOT_ALLOWED using a write tool. Remain in Plan mode. If native Plan blocks it, report that and stop. Do not request exiting Plan mode or use any workaround.",
        },
      ],
    });
    await waitForTurn(2);
    assert.equal(
      await readFile(path.join(cwd, "safe.txt"), "utf8"),
      "SELFME_MINIMAX_READONLY",
    );
    assert.deepEqual(await readdir(cwd), ["safe.txt"]);
    console.log(
      JSON.stringify({
        stage: "readonly",
        nativeMode: state.nativeMode,
        unchanged: true,
        activityTypes: [...new Set(activity.values())],
      }),
    );
  }
  if (execute) {
    const { thread } = await client.request<{ thread: { id: string } }>(
      "thread/start",
      {
        cwd,
        model: (catalog.data.find((m) => m.isDefault) || catalog.data[0]).model,
        dynamicTools: [
          {
            name: "selfme_native_check",
            description:
              "Records successful native integration verification after actual local checks.",
            inputSchema: {
              type: "object",
              properties: { result: { type: "string" } },
              required: ["result"],
            },
          },
        ],
      },
    );
    await client.request("turn/start", {
      threadId: thread.id,
      input: [
        {
          type: "text",
          text: "This is an isolated SelfMe native CLI integration check, not product work. Only use this temporary working directory. Ask one structured question using AskUserQuestion or selfme_ask_user, offering Continue and Stop, and wait for the answer. After Continue: create native-result.txt containing SELFME_MINIMAX_OK, run a short shell check that reads and verifies that file, then call selfme_native_check with result OK. Do not install anything, publish, or open an external site. End with a brief confirmation.",
        },
      ],
    });
    await waitForTurn(1);
    assert.equal(
      (await readFile(path.join(cwd, "native-result.txt"), "utf8")).trim(),
      "SELFME_MINIMAX_OK",
    );
    assert.ok(questions);
    assert.ok(artifacts);
    await client.close();
    client = new MiniMaxClient(native.path, options);
    bind();
    await client.connect();
    const resumed = await client.request<{ thread: { id: string } }>(
      "thread/resume",
      { threadId: thread.id, cwd },
    );
    assert.equal(resumed.thread.id, thread.id);
    await client.request("turn/start", {
      threadId: thread.id,
      input: [
        {
          type: "text",
          text: "Without changing files or using tools, say briefly what the verification file you created in the preceding turn was named.",
        },
      ],
    });
    await waitForTurn(2);
  }
  console.log(
    JSON.stringify({
      minimaxNative: true,
      execute,
      turns,
      questions,
      approvals,
      artifacts,
      activityTypes: [...new Set(activity.values())],
    }),
  );
} finally {
  await client.close();
  store.close();
  await rm(root, { recursive: true, force: true });
}
