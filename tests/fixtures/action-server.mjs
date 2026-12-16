import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";

// Deterministic native transport. Only this fixture's owned cwd is changed;
// the commands and test output below actually execute, without a model call.
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const emit = (method, params) => send({ method, params });
const replies = new Map();
let cwd = "",
  threadId = "",
  current = null,
  sequence = 0;
async function call(turn, tool, args) {
  const id = "call-" + randomUUID();
  const response = new Promise((resolve) => replies.set(id, resolve));
  send({
    id,
    method: "item/tool/call",
    params: { threadId, turnId: turn.id, itemId: id, tool, arguments: args },
  });
  const value = await response;
  if (!value?.success)
    throw Error(value?.contentItems?.[0]?.text ?? "tool rejected");
  return JSON.parse(value.contentItems[0].text);
}
function item(turn, value) {
  emit("item/completed", { threadId, turnId: turn.id, item: value });
}
function command(turn, name, script) {
  let output,
    exitCode = 0;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  try {
    output = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    exitCode = error.status ?? 1;
    output = String(error.stdout || error.stderr || error.message);
  }
  const id = name + "-" + turn.id;
  item(turn, {
    id,
    type: "commandExecution",
    command:
      process.execPath + " --input-type=module -e " + JSON.stringify(script),
    cwd,
    status: exitCode ? "failed" : "completed",
    exitCode,
    aggregatedOutput: output,
  });
  return {
    id,
    quote: output.trim().slice(0, 800) || script.slice(0, 100),
    exitCode,
  };
}
async function finish(turn, data, summary) {
  await call(turn, "selfme_handoff", {
    basisRevision: data.revision,
    basisProjectRevision: data.projectContext.revision,
    action: "finish",
    summary,
    nextTask: null,
    question: null,
  });
  if (current !== turn) return;
  item(turn, {
    id: "message-" + turn.id,
    type: "agentMessage",
    text: summary,
    phase: "final_answer",
    status: "completed",
  });
  current = null;
  emit("turn/completed", {
    threadId,
    turn: { ...turn, status: "completed", items: [] },
  });
  turn.reply?.();
}
async function work(turn, data) {
  const runId = data.projectContext.runId,
    assignment = data.outerAssignment;
  if (data.goal === "ordinary") return finish(turn, data, "普通问题直接回答。");
  if (!assignment) {
    if (
      data.goal.includes("context-change") &&
      data.projectContext.revision === 0
    ) {
      await call(turn, "selfme_context_propose", {
        basisRunRevision: data.revision,
        basisProjectRevision: 0,
        decision: null,
        updates: [
          {
            targetId: null,
            targetVersion: null,
            kind: "decision",
            scope: "project",
            topic: "本地搜索范围",
            body: "保持数据本地，仅优化当前搜索。",
            source: {
              runId,
              type: "input",
              id: data.userInputs.at(-1).id,
              quote: data.userInputs.at(-1).text,
            },
          },
        ],
      });
    }
    const catalog = await call(turn, "selfme_capabilities", { query: "" });
    if (catalog.length)
      await call(turn, "selfme_capability_read", { id: catalog[0].id });
    const observed = command(
      turn,
      "investigate",
      "import fs from 'node:fs'; console.log(fs.readFileSync('search.mjs','utf8'));",
    );
    const proposal = {
      key: "local-search-index",
      ...(data.goal.includes("context-change") &&
      data.outerActions.find((a) => a.canRebase)
        ? {
            replacesActionId: data.outerActions.find((a) => a.canRebase)
              .actionId,
          }
        : {}),
      basisRunRevision: data.revision,
      basisProjectRevision: data.projectContext.revision,
      objective: "保持笔记本地搜索语义，避免每次查询重复规范化所有正文。",
      task: "缓存同一笔记集合的规范化搜索文本，保留空词、大小写及结果顺序语义。只修改当前项目，不联网或发布。",
      verification:
        "运行现有搜索语义测试和归一化次数测试，核对执行次数仍为一次。",
      sources: [
        {
          runId,
          type: "input",
          id: data.userInputs.at(-1).id,
          quote: data.userInputs.at(-1).text,
        },
        { runId, type: "item", id: observed.id, quote: observed.quote },
      ],
    };
    if (
      !data.goal.includes("context-change") &&
      data.outerActions.some(
        (a) => a.status === "stale" || a.status === "blocked",
      )
    )
      return finish(turn, data, "旧建议已失效，未按旧范围实施。");
    const accepted = await call(turn, "selfme_action_propose", proposal);
    const duplicate = await call(turn, "selfme_action_propose", proposal);
    if (accepted.actionId !== duplicate.actionId || !duplicate.duplicate)
      throw Error("duplicate acceptance failed");
    return finish(turn, data, "已核对本地实现，后续委派由核心衔接。");
  }
  let evidence;
  if (assignment.phase === "execute") {
    evidence = command(
      turn,
      "implement",
      `import fs from 'node:fs'; const file='executions.txt'; const n=Number(fs.existsSync(file)?fs.readFileSync(file,'utf8'):0)+1; fs.writeFileSync(file,String(n)); fs.writeFileSync('search.mjs', ${JSON.stringify("const cache = new WeakMap(); export function search(notes, query) { const q = query.toLowerCase(); return notes.filter(note => { const text=note.text; let c=cache.get(note); if(!c || c.text!==text) { c={text,value:text.toLowerCase()}; cache.set(note,c); } return c.value.includes(q); }); }\n")}); console.log('implementation recorded: '+n);`,
    );
    if (data.goal.includes("hold-execute")) return;
    if (data.goal.includes("run-fails")) {
      current = null;
      emit("turn/completed", {
        threadId,
        turn: {
          ...turn,
          status: "failed",
          error: { message: "fixture lost result" },
          items: [],
        },
      });
      return;
    }
    if (data.goal.includes("missing-report"))
      return finish(turn, data, "尚未形成结构化结果。");
  } else {
    evidence = command(
      turn,
      "check",
      "import {execFileSync} from 'node:child_process'; process.stdout.write(execFileSync(process.execPath,['--test','search.test.mjs'],{encoding:'utf8'}));",
    );
    if (data.goal.includes("hold-verify") && assignment.phase === "verify")
      return;
    if (data.goal.includes("no-check-report"))
      return finish(turn, data, "暂未形成可采用的核对报告。");
  }
  await call(turn, "selfme_action_result", {
    actionId: assignment.actionId,
    dispatchId: assignment.dispatchId,
    outcome: evidence.exitCode === 0 ? "succeeded" : "failed",
    summary:
      assignment.phase === "execute"
        ? "本地索引实现已写入；等待另外核对。"
        : evidence.exitCode
          ? "搜索核对失败。"
          : "语义与重复执行检查实际通过。",
    evidence: [{ runId, type: "item", id: evidence.id, quote: evidence.quote }],
  });
  return finish(
    turn,
    data,
    assignment.phase === "execute"
      ? "实施已结束，等待核对。"
      : "实际核对已结束。",
  );
}
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (!message.method) {
    const resolve = replies.get(message.id);
    replies.delete(message.id);
    resolve?.(message.result);
    return;
  }
  const p = message.params ?? {},
    reply = (result) => send({ id: message.id, result });
  if (message.method === "initialize")
    return reply({
      userAgent: "outer-loop-fixture",
      codexHome: "/unused",
      platformFamily: "unix",
      platformOs: "macos",
    });
  if (message.method === "initialized") return;
  if (message.method === "account/read")
    return reply({ account: { type: "chatgpt" }, requiresOpenaiAuth: false });
  if (message.method === "config/read")
    return reply({
      config: {
        sandbox_mode: "workspace-write",
        approval_policy: "on-request",
      },
    });
  if (message.method === "model/list")
    return reply({ data: [], nextCursor: null });
  if (message.method === "configRequirements/read")
    return reply({ requirements: null });
  if (message.method === "mcpServerStatus/list")
    return reply({ data: [], nextCursor: null });
  if (message.method === "skills/list")
    return reply({ data: [{ cwd, skills: [], errors: [] }] });
  if (message.method === "thread/start" || message.method === "thread/resume") {
    cwd = p.cwd;
    threadId = p.threadId ?? "outer-" + randomUUID();
    return reply({
      thread: { id: threadId, turns: [], status: { type: "idle" } },
      sandbox: {
        type: p.sandbox === "read-only" ? "readOnly" : "workspaceWrite",
        writableRoots: [cwd],
        networkAccess: false,
      },
      approvalPolicy: p.approvalPolicy ?? "on-request",
      approvalsReviewer: "user",
    });
  }
  if (message.method === "turn/start") {
    const data = JSON.parse(
      p.input[0].text.slice(p.input[0].text.indexOf("{")),
    );
    if (
      data.outerAssignment?.phase === "reconcile" &&
      p.sandboxPolicy?.type !== "readOnly"
    ) {
      send({
        id: message.id,
        error: {
          code: -32000,
          message: "Recovery must use the native read-only policy",
        },
      });
      return;
    }
    const turn = { id: "outer-turn-" + ++sequence, status: "inProgress" };
    current = turn;
    emit("turn/started", { threadId, turn });
    if (data.goal.includes("early-ack")) turn.reply = () => reply({ turn });
    else reply({ turn });
    void work(turn, data).catch((error) => {
      if (current !== turn) return;
      current = null;
      emit("turn/completed", {
        threadId,
        turn: {
          ...turn,
          status: "failed",
          error: { message: error.message },
          items: [],
        },
      });
    });
    return;
  }
  if (message.method === "turn/interrupt") {
    const turn = current;
    current = null;
    reply({});
    if (turn)
      emit("turn/completed", {
        threadId,
        turn: { ...turn, status: "interrupted", items: [] },
      });
    return;
  }
  if (message.method === "turn/steer") return reply({ turnId: current?.id });
  reply({});
});
