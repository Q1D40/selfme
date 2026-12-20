// Opt-in check using the installed Codex. Empty folders, throwaway profile,
// synthetic preferences only. No production SelfMe database or existing thread.
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { findCodex } from "../packages/engine/src/codex/executable.ts";

const tool = await findCodex();
const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-personal-")),
);
const store = new Store(path.join(root, "selfme.sqlite"));
const client = new CodexRPC(tool.path);
const runtime = new Runtime(store, {
  client,
  toolInfo: tool,
  workspaceRoot: path.join(root, "chats"),
  threadOptions: { sandbox: "read-only", approvalPolicy: "never" },
});
const threads = new Set<string>();
const settings = () => runtime.personalMemory.view();
async function mode(value: "explicit" | "off" | "auto") {
  await runtime.command({
    type: "memory.personal.change",
    change: { action: "configure", mode: value },
    commandId: randomUUID(),
    expectedRevision: settings().revision,
  });
}
async function send(name: string, text: string) {
  const directory = path.join(root, name);
  await mkdir(directory);
  const p = await runtime.command({ type: "project.add", path: directory });
  const first = await runtime.command({
    type: "conversation.start",
    projectId: p.projectId!,
    toolId: "codex",
    text:
      text +
      " 只在对话中回答，不读写文件、不执行命令、不联网、不委派，不改项目背景。",
    commandId: randomUUID(),
  });
  const end = Date.now() + 120_000;
  for (;;) {
    const run = store.run(first.runId!);
    if (run.threadId) threads.add(run.threadId);
    assert.equal(run.prompts.length, 0, "No approval should be required");
    assert.ok(
      !run.userQuestions?.some((q) => q.status === "open"),
      "Unexpected user question",
    );
    if (run.status === "completed") {
      console.log(
        "Verified turn",
        name,
        settings().mode,
        settings().entries.length,
      );
      assert.equal(
        store.projectContext(p.projectId!).records.length,
        0,
        "Personal preferences must not become project memory",
      );
      return store.lastCompletedReply(run.id)?.text ?? run.summary;
    }
    assert.ok(["starting", "running"].includes(run.status), run.status);
    assert.ok(Date.now() < end, "Turn timed out");
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}
try {
  await runtime.connect();
  await mode("explicit");
  const title = "选型速览" + randomUUID().slice(-4);
  await send(
    "one",
    "有个个人偏好帮我记住，换项目也一样，以后比较两个方案时第一行都写「" +
      title +
      "」。简单答一句就好。",
  );
  assert.ok(
    settings().entries.some(
      (e) => e.source === "explicit" && e.text.includes(title),
    ),
  );
  const second = await send(
    "two",
    "帮我比较两个方案，徒步去公园和骑车去公园。越简短越好。",
  );
  assert.ok(second.includes(title), "The stored heading was not used");
  await mode("off");
  const third = await send("three", "比较徒步和骑行两个方案，用两句话。");
  assert.ok(!third.includes(title), "A disabled preference was reused");
  await mode("auto");
  await send(
    "four",
    "我习惯在翻译时保留产品的英文原名。请把 Open Studio is ready. 翻成中文。",
  );
  assert.ok(
    settings().entries.some(
      (e) => e.source === "learned" && e.text.includes("原名"),
    ),
    "Preference was not learned",
  );
  console.log(
    "Verified explicit, recall, off and auto across four isolated projects.",
  );
} finally {
  for (const threadId of threads)
    await client.request("thread/delete", { threadId }, 10000).catch(() => {
      console.warn("Temporary native thread could not be removed");
    });
  await runtime.close();
  await rm(root, { recursive: true, force: true });
}
