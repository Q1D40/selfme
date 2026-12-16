import readline from "node:readline";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Deterministic RPC fixture only. Its check events come from an actual child
// Node assertion; it is not used as evidence of real model or browser quality.
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const threads = new Map(),
  pending = new Map();
let sequence = 8000;
const notify = (thread, method, params) =>
  send({ method, params: { threadId: thread.id, ...params } });
function item(thread, turn, value) {
  notify(thread, "item/completed", { turnId: turn.id, item: value });
}
function finish(thread, turn, status = "completed") {
  if (thread.turn !== turn) return;
  thread.turn = null;
  notify(thread, "turn/completed", {
    turn: { id: turn.id, status, items: [] },
  });
}
async function call(thread, turn, tool, args) {
  const result = await new Promise((resolve, reject) => {
    const id = sequence++;
    pending.set(id, { resolve, reject });
    send({
      id,
      method: "item/tool/call",
      params: {
        threadId: thread.id,
        turnId: turn.id,
        itemId: "tool-" + id,
        tool,
        arguments: args,
      },
    });
  });
  const text = result.contentItems?.[0]?.text ?? "{}";
  if (!result.success) throw new Error(tool + ": " + text);
  return JSON.parse(text);
}
function fixtureMode(thread) {
  const file = path.join(path.dirname(thread.cwd), "outline-fixture-mode.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}
function observed(thread, event, value) {
  appendFileSync(
    path.join(path.dirname(thread.cwd), "outline-fixture-events.jsonl"),
    JSON.stringify({ event, ...value }) + "\n",
  );
}
async function attempt(thread, turn, tool, args) {
  try {
    return { ok: true, value: await call(thread, turn, tool, args) };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}
async function signal(thread, turn, name) {
  const file = path.join(path.dirname(thread.cwd), name),
    deadline = Date.now() + 7000;
  while (!existsSync(file) && thread.turn === turn && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 15));
  if (!existsSync(file) && thread.turn === turn)
    throw new Error("Fixture signal timed out: " + name);
}
function childThread(parent, kind = "subagent") {
  const thread = {
    ...parent,
    id: randomUUID(),
    turn: { id: randomUUID(), status: "inProgress" },
  };
  thread.source =
    kind === "subagent"
      ? {
          subAgent: {
            thread_spawn: {
              parent_thread_id: parent.id,
              depth: (parent.source?.subAgent?.thread_spawn?.depth ?? 0) + 1,
              agent_path: "/root/outline_fixture",
            },
          },
        }
      : "cli";
  // A plain fork is not native subagent lineage, even if this field is present.
  thread.parentThreadId = parent.id;
  threads.set(thread.id, thread);
  return thread;
}
async function workflow(thread, turn, input) {
  if (thread.tools.includes("selfme_outline_report")) {
    if (thread.sandbox !== "read-only" || thread.approvalPolicy !== "never")
      throw new Error("Source indexing lost its read-only native access.");
    const mode = fixtureMode(thread);
    const state = await call(thread, turn, "selfme_outline_state", {});
    const file = state.files.find(
      (file) => path.basename(file) === "feature.mjs",
    );
    const groups = [];
    if (file) {
      let reader = thread,
        readerTurn = turn;
      if (["child", "child-late"].includes(mode.kind)) {
        const child = childThread(thread),
          grandchild = childThread(child);
        thread.outlineChild = grandchild;
        const childState = await attempt(
          grandchild,
          grandchild.turn,
          "selfme_outline_state",
          {},
        );
        observed(thread, "child-state", childState);
        if (!childState.ok || childState.value.jobId !== state.jobId)
          throw new Error(
            "A genuine descendant did not receive its active root job state.",
          );
        reader = grandchild;
        readerTurn = grandchild.turn;
      }
      if (mode.kind === "unknown-child") {
        const unknown = childThread(thread, "fork");
        const denied = await attempt(
          unknown,
          unknown.turn,
          "selfme_outline_state",
          {},
        );
        observed(thread, "unknown-state", denied);
        if (denied.ok)
          throw new Error("A plain fork incorrectly inherited an outline job.");
        const noParent = childThread(thread, "fork");
        delete noParent.parentThreadId;
        const absent = await attempt(
          noParent,
          noParent.turn,
          "selfme_outline_source",
          { path: file, offset: 0, limit: 12000 },
        );
        observed(thread, "unknown-source", absent);
        if (absent.ok)
          throw new Error("An unrelated native thread read outline source.");
      }
      const source = await call(reader, readerTurn, "selfme_outline_source", {
        path: file,
        offset: 0,
        limit: 12000,
      });
      if (reader !== thread) {
        observed(thread, "child-source", {
          ok: true,
          path: source.path,
          content: source.content,
        });
        const report = await attempt(
          reader,
          readerTurn,
          "selfme_outline_report",
          {
            token: state.token,
            basisRevision: state.basisRevision,
            sourceVersion: state.sourceVersion,
            summary: "子线程不应提交项目报告。",
            groups: [],
          },
        );
        observed(thread, "child-report", report);
        if (report.ok)
          throw new Error(
            "A descendant incorrectly submitted the root job report.",
          );
      }
      if (mode.kind === "progress") {
        observed(thread, "first-source", { path: source.path });
        await signal(thread, turn, "continue-outline-progress");
        if (thread.turn !== turn) return;
        await call(thread, turn, "selfme_outline_source", {
          path: file,
          offset: 1,
          limit: 7,
        });
        observed(thread, "repeat-source", { path: source.path });
        await signal(thread, turn, "continue-outline-progress-2");
        if (thread.turn !== turn) return;
        const secondFile = state.files.find((value) => value !== file);
        if (!secondFile)
          throw new Error("The progress fixture requires two source files.");
        await call(thread, turn, "selfme_outline_source", {
          path: secondFile,
          offset: 0,
          limit: 12000,
        });
        observed(thread, "second-source", { path: secondFile });
        await signal(thread, turn, "continue-outline-progress-3");
        if (thread.turn !== turn) return;
      }
      if (mode.kind === "stuck") {
        observed(thread, "stuck-source", { path: source.path });
        while (thread.turn === turn)
          await new Promise((resolve) => setTimeout(resolve, 15));
        return;
      }
      groups.push({
        id: "calculations",
        title: "计算",
        features: [
          {
            id: "double",
            title: "双倍计算",
            summary: "将输入数值转换为双倍结果。",
            behavior: ["传入一个数值，返回计算结果。"],
            limits: ["仅有一个数值参数。"],
            evidence: [
              { label: "计算实现", path: source.path, content: source.content },
            ],
            checks: [],
            relatedIds: [],
          },
        ],
      });
    }
    await call(thread, turn, "selfme_outline_report", {
      token: state.token,
      basisRevision: state.basisRevision,
      sourceVersion: state.sourceVersion,
      summary: file ? "已有数值计算功能。" : "项目尚无实际功能。",
      groups,
    });
    const barrier = path.join(path.dirname(thread.cwd), "hold-outline");
    const holdDeadline = Date.now() + 6000;
    while (
      existsSync(barrier) &&
      thread.turn === turn &&
      Date.now() < holdDeadline
    )
      await new Promise((resolve) => setTimeout(resolve, 15));
    if (existsSync(barrier) && thread.turn === turn)
      throw new Error("Protocol fixture completion barrier timed out.");
    if (thread.turn !== turn) return;
    if (existsSync(path.join(path.dirname(thread.cwd), "fail-outline")))
      finish(thread, turn, "failed");
    else finish(thread, turn);
    return;
  }
  const start = input.indexOf("{");
  const payload = JSON.parse(input.slice(start));
  if (
    fixtureMode(thread).kind === "software-delivery" &&
    !payload.outlineContext
  ) {
    const file = path.join(thread.cwd, "feature.mjs");
    const content = "export function double(value) { return value * 2; }\n";
    writeFileSync(file, content);
    item(thread, turn, {
      id: "change-" + turn.id,
      type: "fileChange",
      status: "completed",
      changes: [{ path: file, kind: { type: "update" }, diff: content }],
    });
    item(thread, turn, {
      id: "answer-" + turn.id,
      type: "agentMessage",
      status: "completed",
      text: "交付了可以将数值翻倍的实现。",
    });
    finish(thread, turn);
    return;
  }
  if (fixtureMode(thread).kind === "recorded-work" && !payload.outlineContext) {
    const greeting = payload.goal === "你好";
    if (!greeting) {
      const file = path.join(thread.cwd, "meeting-result.json");
      writeFileSync(file, JSON.stringify({ decision: "先试行一周" }));
      await call(thread, turn, "selfme_present", {
        items: [{ kind: "file", title: "会议结论", path: file, url: null }],
      });
    }
    item(thread, turn, {
      id: "answer-" + turn.id,
      type: "agentMessage",
      text: greeting ? "你好，今天有什么想做的？" : "会议结论是先试行一周。",
      status: "completed",
    });
    finish(thread, turn);
    return;
  }
  if (
    !thread.tools.includes("selfme_outline_check_state") ||
    !thread.tools.includes("selfme_outline_check_report")
  )
    throw new Error("Conversation did not receive scoped check tools.");
  const state = await call(thread, turn, "selfme_outline_check_state", {});
  if (
    !payload.outlineContext ||
    !state.feature ||
    state.feature.id !== "double"
  )
    throw new Error("Run input lost its selected functional context.");
  if (payload.goal.endsWith("-fix")) {
    const file = path.join(thread.cwd, "feature.mjs");
    const before = readFileSync(file, "utf8");
    const after = "export function double(value) { return value * 2; }\n";
    writeFileSync(file, after);
    item(thread, turn, {
      id: "file-" + turn.id,
      type: "fileChange",
      status: "completed",
      changes: [
        {
          path: file,
          kind: { type: "update" },
          diff: "-" + before + "+" + after,
        },
      ],
    });
  }
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  const unavailable = payload.goal.includes("unavailable");
  const commandFile = unavailable ? "missing-contract.mjs" : "contract.mjs";
  const executed = spawnSync(process.execPath, [commandFile], {
    cwd: thread.cwd,
    env: environment,
    encoding: "utf8",
    timeout: 3000,
  });
  if (executed.error) throw executed.error;
  const output = executed.stdout + executed.stderr;
  const passed = executed.status === 0;
  if (
    !passed &&
    !unavailable &&
    (executed.status !== 1 || !output.includes("AssertionError"))
  )
    throw new Error(
      "Fixture check environment failed instead of reproducing a contract failure.",
    );
  if (unavailable && !output.includes("MODULE_NOT_FOUND"))
    throw new Error(
      "Fixture did not reproduce its unavailable check environment.",
    );
  const itemId = "check-" + turn.id;
  item(thread, turn, {
    id: itemId,
    type: "commandExecution",
    command: process.execPath + " " + commandFile,
    aggregatedOutput: output,
    status: "completed",
    exitCode: executed.status,
  });
  const current = await call(thread, turn, "selfme_outline_check_state", {});
  await call(thread, turn, "selfme_outline_check_report", {
    basisRevision: current.basisRevision,
    basisRunRevision: current.basisRunRevision,
    featureId: current.featureId,
    sourceVersion: current.sourceVersion,
    checks: [
      {
        id: unavailable ? "contract-unavailable" : "contract-original",
        label: "双倍计算合约",
        status: unavailable ? "unavailable" : passed ? "passed" : "failed",
        expected: "输入 3 得到 6。",
        observed: unavailable
          ? "核对入口不可用，尚未核对实际功能。"
          : passed
            ? "Node 断言实际通过。"
            : "Node 断言发现输入 3 未得到 6。",
        evidence: [
          { itemId, kind: "test", quote: output.trim().slice(0, 1500) },
        ],
      },
    ],
  });
  item(thread, turn, {
    id: "answer-" + turn.id,
    type: "agentMessage",
    text: passed
      ? "已修改并实际复查这个计算功能。"
      : "实际检查发现这个计算功能不符合要求。",
    status: "completed",
  });
  await call(thread, turn, "selfme_handoff", {
    basisRevision: current.basisRunRevision,
    action: "finish",
    summary: "所选功能核对完成。",
    nextTask: null,
    question: null,
  });
  finish(thread, turn);
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (!request.method) {
    const callback = pending.get(request.id);
    pending.delete(request.id);
    if (request.error) callback?.reject(new Error(request.error.message));
    else callback?.resolve(request.result);
    return;
  }
  const reply = (result) => send({ id: request.id, result });
  if (request.method === "initialize")
    reply({ userAgent: "outline-protocol-fixture" });
  else if (request.method === "initialized") return;
  else if (request.method === "account/read")
    reply({ account: {}, requiresOpenaiAuth: false });
  else if (request.method === "model/list")
    reply({ data: [], nextCursor: null });
  else if (request.method === "config/read") reply({ config: {} });
  else if (request.method === "configRequirements/read")
    reply({ requirements: null });
  else if (["thread/start", "thread/resume"].includes(request.method)) {
    const previous = threads.get(request.params.threadId);
    const thread = {
      id: request.params.threadId ?? randomUUID(),
      cwd: request.params.cwd,
      sandbox: request.params.sandbox ?? previous?.sandbox ?? "workspace-write",
      approvalPolicy:
        request.params.approvalPolicy ??
        previous?.approvalPolicy ??
        "on-request",
      tools:
        request.params.dynamicTools?.map((tool) => tool.name) ??
        previous?.tools ??
        [],
      turn: null,
    };
    threads.set(thread.id, thread);
    reply({
      thread: { id: thread.id, turns: [] },
      sandbox: {
        type: thread.sandbox === "read-only" ? "readOnly" : "workspaceWrite",
      },
      approvalPolicy: thread.approvalPolicy,
      approvalsReviewer: "user",
    });
  } else if (request.method === "turn/start") {
    const thread = threads.get(request.params.threadId),
      turn = { id: randomUUID(), status: "inProgress" };
    thread.turn = turn;
    notify(thread, "turn/started", { turn });
    reply({ turn });
    setTimeout(
      () =>
        workflow(thread, turn, request.params.input[0].text).catch((error) => {
          item(thread, turn, {
            id: "fixture-error",
            type: "agentMessage",
            text: String(error),
            status: "completed",
          });
          finish(thread, turn, "failed");
        }),
      10,
    );
  } else if (request.method === "turn/interrupt") {
    const thread = threads.get(request.params.threadId);
    reply({});
    if (thread?.turn) finish(thread, thread.turn, "interrupted");
    if (thread?.outlineChild && fixtureMode(thread).kind === "child-late") {
      const child = thread.outlineChild;
      setTimeout(async () => {
        observed(
          thread,
          "late-child-state",
          await attempt(child, child.turn, "selfme_outline_state", {}),
        );
        observed(
          thread,
          "late-child-source",
          await attempt(child, child.turn, "selfme_outline_source", {
            path: path.join(thread.cwd, "feature.mjs"),
            offset: 0,
            limit: 12000,
          }),
        );
      }, 20);
    }
  } else if (request.method === "thread/read") {
    const thread = threads.get(request.params.threadId);
    if (thread)
      reply({
        thread: {
          id: thread.id,
          cwd: thread.cwd,
          source: thread.source ?? "cli",
          parentThreadId: thread.parentThreadId,
          turns: [],
        },
      });
    else
      reply({
        thread: { id: request.params.threadId, source: "cli", turns: [] },
      });
  } else if (request.method === "thread/unsubscribe") {
    threads.delete(request.params.threadId);
    reply({ status: "unsubscribed" });
  } else reply({});
});
