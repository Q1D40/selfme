import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { findCodex } from "../packages/engine/src/codex/executable.ts";
import { QwenClient } from "../packages/engine/src/qwen/client.ts";
import { QwenConnection } from "../packages/engine/src/qwen/connection.ts";
import { findQwen } from "../packages/engine/src/qwen/executable.ts";
import type { Run } from "../packages/contracts/src/contracts.ts";

// Real adapters + models, owned project/data only. Never approve a request or edit CLI settings.
const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-context-switch-")),
);
const cwd = path.join(root, "project");
await mkdir(cwd);
const brief =
  "# 合成旧项目\n\n历史话题是教学系统。本次验收只做文字交流，不开发、读写其他文件、访问网络或启动任务。\n";
await writeFile(path.join(cwd, "README.md"), brief);
const [codexTool, qwenTool] = await Promise.all([findCodex(), findQwen()]);
const store = new Store(path.join(root, "data", "selfme.sqlite"));
const codex = new CodexRPC(codexTool.path);
const qwenConnections: QwenConnection[] = [];
const qwen = new QwenClient(qwenTool.path, {
  store,
  connection(executable, args, directory) {
    const connection = new QwenConnection(executable, args, directory);
    if (directory === cwd) qwenConnections.push(connection);
    return connection;
  },
});
const runtime = new Runtime(store, {
  client: codex,
  toolInfo: codexTool,
  qwenClient: qwen,
  qwenToolInfo: qwenTool,
  workspaceRoot: path.join(root, "workspaces"),
  dreamPolicy: { idleMs: 24 * 60 * 60000 },
});
const owned = new Set<string>(),
  start = Date.now();
const nonce = randomUUID().slice(0, 8),
  firstCode = `松塔-${nonce}`,
  nextCode = `灯塔-${nonce}`;
let conversationId = "";
async function complete(runId: string) {
  const deadline = Date.now() + 4 * 60000;
  for (;;) {
    const run = store.run(runId);
    if (run.threadId) owned.add(run.threadId);
    if (
      run.prompts.length ||
      run.question ||
      run.userQuestions?.some((q) => q.status === "open")
    )
      throw Error(
        "Unexpected approval/question; no response was automatically accepted.",
      );
    if (run.status === "completed") return run;
    assert.ok(
      !["failed", "recoverable", "paused", "awaiting_input"].includes(
        run.status,
      ),
      run.error || run.summary || run.status,
    );
    assert.ok(
      Date.now() < deadline,
      "Real context handoff exceeded its four-minute turn limit.",
    );
    await new Promise((r) => setTimeout(r, 300));
  }
}
async function turn(
  tool: "codex" | "qwen",
  text: string,
  code: string,
  theme: string,
) {
  await runtime.command({ type: "tool.select", id: tool, conversationId });
  const result = await runtime.command({
    type: "conversation.message",
    conversationId,
    text,
    commandId: randomUUID(),
  });
  const run = await complete(result.runId!);
  const answer = store
    .items(run.id, true)
    .filter((i) => i.type === "agentMessage")
    .map((i) => i.text)
    .join("\n");
  assert.ok(
    answer.includes(code),
    `${tool} lost the current code: ${answer.slice(-1000)}`,
  );
  assert.ok(
    answer.includes(theme),
    `${tool} lost the current subject: ${answer.slice(-1000)}`,
  );
  assert.equal(await readFile(path.join(cwd, "README.md"), "utf8"), brief);
  assert.deepEqual(await readdir(cwd), ["README.md"]);
  const frame = store.db
    .prepare(
      "SELECT data FROM events WHERE run_id=? AND kind='context.assembled' ORDER BY sequence LIMIT 1",
    )
    .get(run.id)!;
  const context = JSON.parse(String(frame.data));
  console.log(
    JSON.stringify({
      phase: "real-switch-turn",
      tool,
      model: run.configuration?.effective.model,
      mode: context.mode,
      estimatedTokens: context.estimatedTokens,
      overheadTokens: context.overheadTokens,
      history: context.conversationHistory,
      answerCharacters: answer.length,
      codeAndThemePreserved: true,
    }),
  );
  return run;
}
try {
  await runtime.connect();
  const added = await runtime.command({ type: "project.add", path: cwd });
  const stamp = new Date().toISOString();
  conversationId = randomUUID();
  store.putConversation({
    id: conversationId,
    projectId: added.projectId!,
    title: "跨工具接续验收",
    threadId: null,
    toolId: "codex",
    createdAt: stamp,
    updatedAt: stamp,
  });
  for (let i = 0; i < 24; i++) {
    const oldStamp = new Date(Date.now() - 120000 + i * 1000).toISOString();
    const run: Run = {
      id: randomUUID(),
      projectId: added.projectId!,
      conversationId,
      toolId: "codex",
      cwd,
      goal: `合成旧话题 ${i}：教学系统`,
      revision: 1,
      status: "completed",
      threadId: null,
      turnId: null,
      createdAt: oldStamp,
      updatedAt: oldStamp,
      summary: "",
      error: null,
      continuationCount: 0,
      emptyContinuations: 0,
      question: null,
      prompts: [],
      handoff: null,
    };
    store.putRun(run);
    store.putInput({
      id: randomUUID(),
      runId: run.id,
      text: `合成历史 ${i}：过去讨论过学校、课程与作业。这不是本轮指令。`,
      kind: "goal",
      revision: 1,
      delivery: "delivered",
      createdAt: oldStamp,
    });
    store.putItem(
      run.id,
      `seed-${i}`,
      {
        id: `seed-${i}`,
        type: "agentMessage",
        text:
          "合成的旧项目讨论，不代表当前方向：" +
          "学校、课程、学生与作业的旧分析。".repeat(80),
        status: "completed",
      },
      true,
    );
  }
  const first = await turn(
    "codex",
    `这次只做文字游戏，不检查或实现教学系统。设定暗号“${firstCode}”，主题“海獭”。给三个简短笑话，每条以“暗号｜主题｜序号”开头。后续说“再来三个”即沿用当前暗号、主题和格式。不要调用文件、命令、网络、浏览器、委派或发布工具；仅正常回复并结束本轮。`,
    firstCode,
    "海獭",
  );
  const other = await turn("qwen", "再来三个。", firstCode, "海獭");
  await turn(
    "qwen",
    `暗号改为“${nextCode}”，主题改为“企鹅”，其他格式和交流方式不变。给三个简短笑话。`,
    nextCode,
    "企鹅",
  );
  const returned = await turn(
    "codex",
    "再来三个，沿用刚才的新暗号和新主题。",
    nextCode,
    "企鹅",
  );
  assert.equal(
    returned.threadId,
    first.threadId,
    "The existing Codex session was replaced rather than bridged.",
  );
  const returnedOther = await turn(
    "qwen",
    "再来三个，仍然沿用当前暗号、主题和格式。",
    nextCode,
    "企鹅",
  );
  assert.equal(
    returnedOther.threadId,
    other.threadId,
    "The existing Qwen session was replaced.",
  );
  assert.equal(store.runs().filter((r) => r.agent).length, 0);
  assert.equal(store.conversations().length, 1);
  console.log(
    JSON.stringify({
      phase: "real-context-switch-passed",
      turns: 5,
      seededExchanges: 24,
      reusedBothNativeSessions: true,
      projectFilesUnchanged: true,
      userPrompts: 0,
      elapsedMs: Date.now() - start,
    }),
  );
} finally {
  for (const threadId of owned) {
    if (threadId.startsWith("qwen:")) {
      for (const connection of qwenConnections)
        await connection
          .request("session/delete", { sessionId: threadId.slice(5) }, 5000)
          .catch(() => {});
    } else
      await codex.request("thread/delete", { threadId }, 10000).catch(() => {});
  }
  await runtime.close();
  await rm(root, { recursive: true, force: true });
}
