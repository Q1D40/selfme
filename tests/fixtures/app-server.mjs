import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { settingsProtocol } from "./tool-settings-protocol.mjs";
const settings = settingsProtocol();
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const requests = new Map();
const intentThreads = new Set();
let sequence = 1;
let count = 0;
let current = null;
let projectGoal = "";
let projectDirectory = "";
let threadId = "thread-test";
let interactive = null;

const emit = (method, params) => send({ method, params });

/** Deliberate live geometry fixture: public text above open activities grows. */
function readingAnchorWorkflow(turn, revision) {
  const fast = projectGoal.includes("reading-anchor-ui-fast");
  const prefix =
    "阅读位置检查：现在可以展开下面的执行记录。后台进展随后会持续增长，已打开的记录标题应保持在原位。";
  let text = prefix;
  let output = "等待后台进展…\n";
  const item = (method, value) =>
    emit(method, { threadId, turnId: turn.id, item: value });
  item("item/started", {
    id: "reading-progress",
    type: "agentMessage",
    text,
    status: "inProgress",
  });
  item("item/started", {
    id: "reading-live-command",
    type: "commandExecution",
    summary: "正在持续核对阅读位置",
    command: "node scripts/check-reading-position.mjs",
    cwd: projectDirectory,
    aggregatedOutput: output,
    status: "inProgress",
  });
  item("item/completed", {
    id: "reading-fixed-command",
    type: "commandExecution",
    summary: "固定阅读标记 · 本行不应被推走",
    command: "printf 'inspection anchor\\n'",
    cwd: projectDirectory,
    aggregatedOutput: "固定阅读标记\n",
    exitCode: 0,
    status: "completed",
  });
  let tick = 0;
  const begin = setTimeout(
    () => {
      if (current !== turn) return;
      const timer = setInterval(
        () => {
          if (current !== turn) {
            clearInterval(timer);
            return;
          }
          tick++;
          const paragraph = `\n\n后台进展 ${String(tick).padStart(2, "0")}：继续核对已有记录与当前输出。这段内容位于展开记录上方，阅读记录时不应把它推离原来的屏幕位置。`;
          const line = `核对步骤 ${tick} 已记录\n`;
          text += paragraph;
          output += line;
          emit("item/agentMessage/delta", {
            threadId,
            turnId: turn.id,
            itemId: "reading-progress",
            delta: paragraph,
          });
          emit("item/commandExecution/outputDelta", {
            threadId,
            turnId: turn.id,
            itemId: "reading-live-command",
            delta: line,
          });
          if (tick < 20) return;
          clearInterval(timer);
          item("item/completed", {
            id: "reading-progress",
            type: "agentMessage",
            text,
            status: "completed",
          });
          item("item/completed", {
            id: "reading-live-command",
            type: "commandExecution",
            summary: "阅读位置核对结束",
            command: "node scripts/check-reading-position.mjs",
            cwd: projectDirectory,
            aggregatedOutput: output,
            exitCode: 0,
            status: "completed",
          });
          handoff(turn, revision);
        },
        fast ? 15 : 900,
      );
    },
    fast ? 75 : 4000,
  );
  begin.unref();
}

function executionWorkflow(turn, revision) {
  const source =
    "export function exportNotes(notes) {\n  return JSON.stringify({ version: 1, notes }, null, 2);\n}\n";
  const command =
    "node --input-type=module <<'JS'\n" +
    "const longScriptEvidence = '" +
    "workflow-source-".repeat(30) +
    "';\n" +
    "// Write the export module, then verify the stored source.\n" +
    "process.stdout.write('TAP version 13\\nok 1 - export format\\nok 2 - source checked\\n');\nJS";
  mkdirSync(path.join(projectDirectory, "src"), { recursive: true });
  writeFileSync(
    path.join(projectDirectory, "src/lesson.ts"),
    "export const audience = 'general';\n",
  );
  emit("item/completed", {
    threadId,
    turnId: turn.id,
    item: {
      id: "workflow-intro",
      type: "agentMessage",
      text: "先核对现有教学结构，补齐导出模块和检查，再保留可直接使用的本地页面。",
    },
  });
  const startedAtMs = Date.now();
  emit("item/started", {
    threadId,
    turnId: turn.id,
    item: {
      id: "workflow-write",
      type: "commandExecution",
      command,
      cwd: projectDirectory,
      status: "inProgress",
      startedAtMs,
    },
  });
  const approval = `workflow-approval-${sequence++}`;
  requests.set(approval, (decision) => {
    emit("serverRequest/resolved", { threadId, requestId: approval });
    if (decision.decision === "decline" || decision.decision === "cancel") {
      emit("turn/completed", {
        threadId,
        turn: { ...turn, status: "interrupted", items: [] },
      });
      current = null;
      return;
    }
    writeFileSync(path.join(projectDirectory, "src/export.ts"), source);
    writeFileSync(
      path.join(projectDirectory, "src/future.txt"),
      "new future format\n",
    );
    writeFileSync(
      path.join(projectDirectory, "src/lesson.ts"),
      "export const audience = 'learners';\n",
    );
    mkdirSync(path.join(projectDirectory, "web"), { recursive: true });
    writeFileSync(
      path.join(projectDirectory, "web/index.html"),
      '<!doctype html><html><meta charset="utf-8"><title>Field Notes</title><body><h1>Field Notes</h1><input aria-label="新笔记" id="draft"><button id="add">添加笔记</button><p id="count">0 条笔记</p><script>let count=0;document.getElementById("add").onclick=()=>{count++;document.getElementById("count").textContent=count+" 条笔记";};</script></body></html>',
    );
    const completedAtMs = Date.now();
    emit("item/completed", {
      threadId,
      turnId: turn.id,
      item: {
        id: "workflow-write",
        type: "commandExecution",
        command,
        cwd: projectDirectory,
        status: "completed",
        exitCode: 0,
        startedAtMs,
        completedAtMs,
        aggregatedOutput:
          "TAP version 13\nok 1 - export format\nok 2 - source checked\n1..2\n",
      },
    });
    emit("item/completed", {
      threadId,
      turnId: turn.id,
      item: {
        id: "workflow-files",
        type: "fileChange",
        status: "completed",
        changes: [
          {
            path: "src/export.ts",
            kind: { type: "add" },
            diff: source,
          },
          {
            path: "src/lesson.ts",
            kind: { type: "update", movePath: null },
            diff: "--- a/src/lesson.ts\n+++ b/src/lesson.ts\n@@ -1 +1 @@\n-export const audience = 'general';\n+export const audience = 'learners';\n",
          },
          {
            path: "src/future.txt",
            kind: { type: "update", movePath: null },
            diff: "- unknown source format\n+ new future format\n",
          },
        ],
      },
    });
    emit("item/completed", {
      threadId,
      turnId: turn.id,
      item: {
        id: "workflow-browser",
        type: "mcpToolCall",
        server: "browser",
        tool: "inspect",
        summary: "查看交付页面",
        status: "completed",
        result: {
          content: [{ type: "text", text: "已核对页面结构与添加入口。" }],
        },
      },
    });
    const items = [
      { kind: "preview", title: "Field Notes", path: "web", url: null },
      { kind: "file", title: "导出模块", path: "src/export.ts", url: null },
    ];
    emit("item/started", {
      threadId,
      turnId: turn.id,
      item: {
        id: "workflow-present",
        type: "dynamicToolCall",
        tool: "selfme_present",
        status: "inProgress",
        arguments: { items },
      },
    });
    const present = `workflow-present-${sequence++}`;
    requests.set(present, (result) => {
      emit("item/completed", {
        threadId,
        turnId: turn.id,
        item: {
          id: "workflow-present",
          type: "dynamicToolCall",
          tool: "selfme_present",
          status: "completed",
          success: result.success,
          contentItems: result.contentItems,
        },
      });
      emit("item/started", {
        threadId,
        turnId: turn.id,
        item: {
          id: "workflow-unfinished-native",
          type: "commandExecution",
          status: "inProgress",
          command: "node server.mjs",
          summary: "原生命令尚未报告结束",
        },
      });
      handoff(turn, revision);
    });
    send({
      id: present,
      method: "item/tool/call",
      params: {
        threadId,
        turnId: turn.id,
        itemId: "workflow-present",
        callId: present,
        namespace: null,
        tool: "selfme_present",
        arguments: { items },
      },
    });
  });
  send({
    id: approval,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId,
      turnId: turn.id,
      itemId: "workflow-write",
      kind: "command",
      command,
      cwd: projectDirectory,
      reason: "新增导出模块，更新教学范围并运行本地检查。",
      availableDecisions: [
        "accept",
        "acceptForSession",
        {
          acceptWithExecpolicyAmendment: {
            execpolicy_amendment: ["node", "--input-type=module"],
          },
        },
        "decline",
        "cancel",
      ],
    },
  });
}

function finishInteractive(text) {
  const state = interactive;
  if (!state || state.finishing) return;
  state.finishing = true;
  const audience = String(text).includes("在线学习")
    ? "learners"
    : String(text).includes("培训机构")
      ? "training"
      : "teachers";
  setTimeout(() => {
    if (current?.id !== state.turn.id) return;
    const at = Date.now();
    const item = (value) =>
      emit("item/completed", { threadId, turnId: state.turn.id, item: value });
    item({
      id: "interactive-command",
      type: "commandExecution",
      command: "node --test",
      status: "completed",
      exitCode: 0,
      aggregatedOutput: "PASS lesson search\nPASS empty query\n2 checks passed",
      startedAtMs: state.startedAt,
      completedAtMs: at,
    });
    item({
      id: "interactive-files",
      type: "fileChange",
      status: "completed",
      startedAtMs: at - 100,
      completedAtMs: at,
      changes: [
        {
          path: "src/lesson.ts",
          kind: { type: "update", movePath: null },
          diff:
            "--- a/src/lesson.ts\n+++ b/src/lesson.ts\n@@ -1 +1 @@\n-export const audience = 'general';\n+export const audience = '" +
            audience +
            "';",
        },
      ],
    });
    item({
      id: "interactive-tool",
      type: "mcpToolCall",
      server: "browser",
      tool: "inspect",
      arguments: { title: "查看搜索页面" },
      status: "completed",
      startedAtMs: at - 150,
      completedAtMs: at,
    });
    item({
      id: "interactive-known-summary",
      type: "futureActivity",
      status: "completed",
      summary: "核对项目配置",
      payload: { result: "本地保存和搜索检查均已确认。" },
      startedAtMs: at - 800,
      completedAtMs: at,
    });
    item({
      id: "interactive-unknown",
      type: "futureRecord",
      status: "completed",
      payload: { result: "当前项目状态已记录。" },
      startedAtMs: at - 700,
      completedAtMs: at,
    });
    item({
      id: "interactive-result",
      type: "agentMessage",
      text: "回答已收到。本轮已完成课程搜索与本地保存检查，保留现有结果，方便继续调整。",
      questions: null,
    });
    emit("turn/completed", {
      threadId,
      turn: { ...state.turn, status: "completed", items: [] },
    });
    interactive = null;
    current = null;
  }, 2400);
}
function handoff(turn, revision, action = "finish") {
  const id = `server-${sequence++}`;
  requests.set(id, () => {
    emit("item/completed", {
      threadId,
      turnId: turn.id,
      item: {
        type: "agentMessage",
        id: `message-${turn.id}`,
        text:
          action === "continue"
            ? "第一段已经完成，继续下一段。"
            : "实际工作已经完成。",
        phase: "final_answer",
      },
    });
    emit("turn/completed", {
      threadId,
      turn: { ...turn, status: "completed", items: [] },
    });
    if (projectGoal.includes("early-completion"))
      send({ id: turn.requestId, result: { turn } });
    current = null;
  });
  send({
    id,
    method: "item/tool/call",
    params: {
      threadId,
      turnId: turn.id,
      callId: id,
      tool: "selfme_handoff",
      namespace: null,
      arguments: {
        basisRevision: revision,
        action,
        summary: "样例工作结果",
        nextTask: action === "continue" ? "完成下一段工作" : null,
        question:
          action === "ask_user"
            ? {
                title: "遇到冲突时如何保留内容？",
                options: [
                  {
                    label: "保留两份",
                    description: "保留双方内容，稍后处理。",
                    recommended: true,
                  },
                  {
                    label: "使用较新内容",
                    description: "采用较晚保存的版本。",
                    recommended: false,
                  },
                ],
              }
            : null,
      },
    },
  });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (!message.method) {
    const callback = requests.get(message.id);
    if (callback) {
      requests.delete(message.id);
      callback(message.result);
    }
    return;
  }
  settings?.record(message);
  const reply = (result) =>
    send({
      id: message.id,
      result: settings?.result(message, result) ?? result,
    });
  if (
    settings?.handle(message, reply, (messageText) =>
      send({ id: message.id, error: { code: -32000, message: messageText } }),
    )
  )
    return;
  if (message.method === "initialize")
    return reply({
      userAgent: "mock",
      codexHome: "/mock",
      platformFamily: "unix",
      platformOs: "macos",
    });
  if (message.method === "initialized") return;
  if (message.method === "account/read")
    return reply({
      account:
        process.env.SELFME_TEST_CODEX_AUTH &&
        !existsSync(process.env.SELFME_TEST_CODEX_AUTH)
          ? null
          : { type: "chatgpt" },
      requiresOpenaiAuth: true,
    });
  if (message.method === "model/list")
    return reply({ data: [], nextCursor: null });
  if (message.method === "config/read")
    return reply({
      config: { approval_policy: null, sandbox_mode: null },
      origins: {},
      layers: null,
    });
  if (message.method === "configRequirements/read")
    return reply({ requirements: null });
  if (message.method === "thread/unsubscribe") {
    intentThreads.delete(message.params.threadId);
    return reply({ status: "unsubscribed" });
  }
  if (message.method === "thread/start" && message.params.ephemeral) {
    const id = "permission-preflight-" + randomUUID();
    const instructions = message.params.developerInstructions ?? "";
    if (
      message.params.backgroundText &&
      (instructions.includes("待讨论意图理解") ||
        instructions.includes("setup 引用全部请求"))
    )
      intentThreads.add(id);
    return reply({
      thread: { id, turns: [] },
      approvalPolicy: message.params.approvalPolicy ?? "on-request",
      approvalsReviewer: message.params.approvalsReviewer ?? "user",
      sandbox:
        message.params.sandbox === "danger-full-access"
          ? { type: "dangerFullAccess" }
          : message.params.sandbox === "read-only"
            ? { type: "readOnly", networkAccess: false }
            : {
                type: "workspaceWrite",
                networkAccess: false,
                writableRoots:
                  message.params.config?.[
                    "sandbox_workspace_write.writable_roots"
                  ] ?? [],
              },
    });
  }
  if (message.method === "thread/start" || message.method === "thread/resume") {
    projectDirectory = message.params.cwd ?? projectDirectory;
    if (message.method === "thread/start") {
      threadId = "thread-test-" + sequence++;
      count = 0;
    } else threadId = message.params.threadId;
    return reply({
      approvalPolicy: message.params.approvalPolicy ?? "on-request",
      approvalsReviewer: message.params.approvalsReviewer ?? "user",
      sandbox: {
        type:
          message.params.sandbox === "danger-full-access"
            ? "dangerFullAccess"
            : message.params.sandbox === "workspace-write"
              ? "workspaceWrite"
              : "readOnly",
      },
      thread: { id: threadId, status: { type: "idle" }, turns: [] },
    });
  }
  if (message.method === "turn/steer") {
    const text = message.params.input?.[0]?.text ?? "";
    reply({ turnId: current?.id });
    if (interactive) finishInteractive(text);
    else if (
      current &&
      projectGoal === "hold 运行中发消息测试" &&
      text.includes("\n结束这项测试任务\n")
    ) {
      emit("turn/completed", {
        threadId,
        turn: { ...current, status: "completed", items: [] },
      });
      current = null;
    }
    return;
  }
  if (message.method === "turn/interrupt") {
    reply({});
    if (current)
      emit("turn/completed", {
        threadId,
        turn: { ...current, status: "interrupted", items: [] },
      });
    current = null;
    interactive = null;
    return;
  }
  if (message.method === "turn/start") {
    if (intentThreads.has(message.params.threadId)) {
      return reply({
        turn: {
          id: randomUUID(),
          status: "completed",
          items: [
            {
              id: "message-intent",
              type: "agentMessage",
              text: '{"mode":"conversation"}',
            },
          ],
        },
      });
    }
    count++;
    const raw = message.params.input[0].text;
    const data = JSON.parse(raw.slice(raw.indexOf("{")));
    projectGoal = data.goal;
    const turn = {
      id: `turn-${count}`,
      status: "inProgress",
      requestId: message.id,
    };
    current = turn;
    if (
      !projectGoal.includes("early-completion") &&
      !projectGoal.includes("lost-ack")
    )
      reply({ turn });
    emit("turn/started", { threadId, turn });
    if (projectGoal.includes("release-analysis-consent-fixture")) {
      const id = sequence++;
      requests.set(id, () => {
        if (current === turn) handoff(turn, data.revision);
      });
      send({
        id,
        method: "item/tool/call",
        params: {
          threadId,
          turnId: turn.id,
          callId: id,
          tool: "selfme_release_analysis",
          arguments: {
            action: "decompile",
            artifact: "ticket",
            select: "ticket_total",
          },
        },
      });
      return;
    }
    if (projectGoal.includes("reading-anchor-ui")) {
      readingAnchorWorkflow(turn, data.revision);
      return;
    }
    if (projectGoal.includes("work-feedback-order-ui")) {
      if (count === 1)
        emit("item/completed", {
          threadId,
          turnId: turn.id,
          item: {
            id: "old-feedback-reply",
            type: "agentMessage",
            text: "已核对最早一轮。",
          },
        });
      emit("item/completed", {
        threadId,
        turnId: turn.id,
        item: {
          id: "feedback-action-" + count,
          type: "commandExecution",
          command: "node --check notebook.js",
          status: "completed",
          exitCode: 0,
        },
      });
      return;
    }
    if (projectGoal.includes("resume-private-reply") && !data.recoveryNotice) {
      emit("item/completed", {
        threadId,
        turnId: turn.id,
        item: {
          id: "resume-check",
          type: "commandExecution",
          command: "node --check web/app.js",
          status: "completed",
          exitCode: 0,
        },
      });
      emit("item/completed", {
        threadId,
        turnId: turn.id,
        item: {
          id: "resume-internal-summary",
          type: "agentMessage",
          text: "<current_task>Verify the local page and present the result.</current_task>",
        },
      });
      emit("turn/completed", {
        threadId,
        turn: { ...turn, status: "completed", items: [] },
      });
      current = null;
      return;
    }
    if (projectGoal.includes("execution-workflow-ui") && count === 1) {
      executionWorkflow(turn, data.revision);
      return;
    }
    if (projectGoal.includes("continuation-artifacts")) {
      const first = count === 1;
      const missingSource =
        first && projectGoal.includes("missing-first-source");
      const items = [
        {
          kind: "preview",
          title: first ? "初次预览" : "核对后预览",
          path: "web",
          url: null,
        },
      ];
      const itemId = `continuation-present-${count}`;
      emit("item/completed", {
        threadId,
        turnId: turn.id,
        item: {
          id: `continuation-check-${count}`,
          type: "commandExecution",
          command: "node --test",
          status: "completed",
          exitCode: 0,
          aggregatedOutput: "ok 1 - preserved work\n",
        },
      });
      const id = `continuation-artifact-${sequence++}`;
      requests.set(id, (result) => {
        if (!result.success) throw new Error(JSON.stringify(result));
        emit("item/completed", {
          threadId,
          turnId: turn.id,
          item: {
            id: itemId,
            type: "dynamicToolCall",
            tool: "selfme_present",
            status: "completed",
            success: true,
            arguments: { items },
          },
        });
        handoff(turn, data.revision, first ? "continue" : "finish");
      });
      send({
        id,
        method: "item/tool/call",
        params: {
          threadId,
          ...(!missingSource ? { turnId: turn.id, itemId } : {}),
          callId: id,
          namespace: null,
          tool: "selfme_present",
          arguments: { items },
        },
      });
      return;
    }
    if (
      /async-message-ui|async-request-ui|blocking-input-ui/.test(projectGoal) &&
      count === 1
    ) {
      interactive = { turn, startedAt: Date.now(), finishing: false };
      const question = {
        title: "这个教育系统主要用于哪种场景？",
        options: ["学校教学", "在线学习", "培训机构"],
      };
      emit("item/completed", {
        threadId,
        turnId: turn.id,
        item: {
          id: "interactive-question-message",
          type: "agentMessage",
          text: "我会先检查项目资料，并继续处理不依赖使用场景的基础部分。",
          questions: projectGoal.includes("async-message-ui")
            ? [question]
            : null,
        },
      });
      if (!projectGoal.includes("blocking-input-ui"))
        emit("item/started", {
          threadId,
          turnId: turn.id,
          item: {
            id: "interactive-command",
            type: "commandExecution",
            command: "node --test",
            status: "inProgress",
            startedAtMs: interactive.startedAt,
          },
        });
      if (!projectGoal.includes("async-message-ui")) {
        const id = `interactive-question-${sequence++}`;
        requests.set(id, (result) => {
          emit("serverRequest/resolved", { threadId, requestId: id });
          if (Object.keys(result?.answers ?? {}).length)
            finishInteractive(JSON.stringify(result.answers));
        });
        send({
          id,
          method: "item/tool/requestUserInput",
          params: {
            threadId,
            turnId: turn.id,
            itemId: "interactive-input",
            isBlocking: projectGoal.includes("blocking-input-ui"),
            autoResolutionMs: null,
            questions: [
              {
                id: "audience",
                header: "使用场景",
                question: question.title,
                isOther: true,
                isSecret: false,
                options: question.options.map((label) => ({
                  label,
                  description: "",
                })),
              },
            ],
          },
        });
      }
      return;
    }
    if (projectGoal.includes("invalid-event")) {
      emit("turn/started", { threadId, turn: null });
      return;
    }
    if (projectGoal.includes("hold") || projectGoal.includes("lost-ack")) {
      emit("item/started", {
        threadId,
        turnId: turn.id,
        item: {
          id: `command-${count}`,
          type: "commandExecution",
          command: "holding for interruption",
          status: "inProgress",
        },
      });
      return;
    }
    if (projectGoal.includes("browser") && count === 1) {
      emit("item/started", {
        threadId,
        turnId: turn.id,
        item: {
          id: "browser-tool",
          type: "mcpToolCall",
          server: "cua_repl",
          tool: "js",
          arguments: { title: "核对本机试玩页面的实际显示" },
          status: "inProgress",
        },
      });
      const id = `browser-${sequence++}`;
      requests.set(id, (result) => {
        emit("item/completed", {
          threadId,
          turnId: turn.id,
          item: {
            id: "browser-tool",
            type: "mcpToolCall",
            server: "cua_repl",
            tool: "js",
            status: "completed",
            arguments: { title: "核对本机试玩页面的实际显示" },
          },
        });
        if (result.action === "accept") handoff(turn, data.revision);
      });
      send({
        id,
        method: "mcpServer/elicitation/request",
        params: {
          threadId,
          turnId: turn.id,
          serverName: "cua_repl",
          mode: "form",
          message: "允许工具查看本机预览页面，以核对实际显示与交互。",
          requestedSchema: {
            type: "object",
            properties: {
              access: {
                type: "string",
                title: "允许范围",
                oneOf: [
                  { const: "once", title: "仅这一次" },
                  { const: "session", title: "本次检查会话" },
                ],
              },
            },
            required: ["access"],
            additionalProperties: false,
          },
        },
      });
      return;
    }
    if (projectGoal.includes("artifacts")) {
      const id = `artifacts-${sequence++}`;
      requests.set(id, (result) => {
        if (!result.success) {
          emit("turn/completed", {
            threadId,
            turn: {
              ...turn,
              status: "failed",
              items: [],
              error: { message: JSON.stringify(result) },
            },
          });
          return;
        }
        emit("item/completed", {
          threadId,
          turnId: turn.id,
          item: {
            id: "artifact-message",
            type: "agentMessage",
            text: `成果已准备好。\n\n[查看本地说明](<${projectDirectory}/README.md>)`,
          },
        });
        handoff(turn, data.revision);
      });
      send({
        id,
        method: "item/tool/call",
        params: {
          threadId,
          turnId: turn.id,
          callId: id,
          namespace: null,
          tool: "selfme_present",
          arguments: {
            items: [
              { kind: "file", title: "运行说明", path: "README.md", url: null },
              { kind: "preview", title: "本机试玩", path: "web", url: null },
              { kind: "folder", title: "源码目录", path: ".", url: null },
            ],
          },
        },
      });
      return;
    }
    if (projectGoal.includes("approval") && count === 1) {
      const id = `approval-${sequence++}`;
      requests.set(id, (result) => {
        settings?.record({
          method: "fixture/approvalDecision",
          params: { decision: result.decision },
        });
        emit("serverRequest/resolved", {
          threadId,
          requestId: id,
        });
        if (result.decision !== "cancel") handoff(turn, data.revision);
      });
      send({
        id,
        method: "item/commandExecution/requestApproval",
        params: {
          threadId,
          turnId: turn.id,
          itemId: `command-${count}`,
          kind: "command",
          command: "node --test",
          reason:
            "需要在这次授权范围内执行项目检查。原始命令与工作目录可以展开核对。",
          cwd: "/sample",
          availableDecisions: [
            "accept",
            "acceptForSession",
            "decline",
            "cancel",
          ],
        },
      });
      return;
    }
    emit("item/completed", {
      threadId,
      turnId: turn.id,
      item: {
        id: `command-${count}`,
        type: "commandExecution",
        command: "node --test",
        aggregatedOutput: `完成第 ${count} 次检查\n`,
        exitCode: 0,
        status: "completed",
      },
    });
    handoff(
      turn,
      data.revision,
      projectGoal.includes("continue") && count === 1
        ? "continue"
        : projectGoal.includes("choice") && count === 1
          ? "ask_user"
          : "finish",
    );
  }
});
