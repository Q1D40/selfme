import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, appendFile } from "node:fs/promises";
import path from "node:path";

// Independent native sessions with real file checks/writes, no model or network.
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const emit = (method, params) => send({ method, params });
const threads = new Map(),
  replies = new Map();
const foreign = process.argv.includes("--expert-claude");
const workingNetwork = process.argv.includes("--expert-network");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function call(s, t, tool, args, allowFailure = false) {
  const id = randomUUID(),
    result = new Promise((resolve) => replies.set(id, resolve));
  send({
    id,
    method: "item/tool/call",
    params: { threadId: s.id, turnId: t.id, itemId: id, tool, arguments: args },
  });
  const r = await result;
  if (!r?.success && !allowFailure)
    throw Error(r?.contentItems?.[0]?.text ?? "call rejected");
  const value = JSON.parse(r.contentItems[0].text);
  return allowFailure ? { success: r.success, value } : value;
}
function item(s, t, text, extra = {}) {
  const id = randomUUID();
  emit("item/completed", {
    threadId: s.id,
    turnId: t.id,
    item: {
      id,
      type: "commandExecution",
      command: "node checks.mjs",
      cwd: s.cwd,
      status: "completed",
      exitCode: 0,
      aggregatedOutput: text,
      ...extra,
    },
  });
  return { runId: t.data.projectContext.runId, type: "item", id, quote: text };
}
function end(s, t, status = "completed", error) {
  if (s.current !== t) return;
  s.current = null;
  emit("turn/completed", {
    threadId: s.id,
    turn: {
      id: t.id,
      status,
      items: [],
      ...(error ? { error: { message: error } } : {}),
    },
  });
}
async function work(s, t) {
  const d = t.data,
    c = d.collaboration;
  if (d.goal.startsWith("native-observer")) return nativeObserver(s, t);
  if (d.goal.includes("inline-expert-fixture")) {
    const discussion = d.goal.includes("ask-experts-to-discuss");
    const resultKind = discussion ? "discussion" : "reply";
    if (c?.parentAgentId) {
      if (c.resultKind !== resultKind)
        throw Error("Expected the intended textual result kind");
      if (
        d.goal.includes("share-finding") &&
        d.execution.role.id === "research"
      ) {
        emit("item/completed", {
          threadId: s.id,
          turnId: t.id,
          item: {
            id: randomUUID(),
            type: "agentMessage",
            text: "I should inspect the notes before giving my final answer.",
          },
        });
        const root = c.tasks.find((task) => !task.parentId);
        const note = {
          to: root.id,
          kind: "finding",
          text: "内部核对：样本三暂留作对照。",
          publicUpdate: "空结果也会改变导出反馈，验证时需要单独覆盖。",
        };
        await call(s, t, "selfme_agent_message", {
          key: "empty-result",
          ...note,
        });
        await call(s, t, "selfme_agent_message", {
          key: "same-update",
          ...note,
        });
      }
      if (
        d.goal.includes("share-finding") &&
        d.execution.role.id !== "research"
      )
        await delay(450);
      emit("item/completed", {
        threadId: s.id,
        turnId: t.id,
        item: {
          id: randomUUID(),
          type: "agentMessage",
          text: `${d.execution.role.name}的独立意见。`,
        },
      });
      return end(s, t);
    }
    const pending = d.delegation.unassignedExpertIds;
    const recipients = d.delegation.addressedExperts;
    if (pending?.length && !d.goal.includes("omit-everyone")) {
      const ids = d.goal.includes("one-at-a-time")
        ? pending.slice(0, 1)
        : pending;
      const delegation = {
        basisRunRevision: d.revision,
        basisProjectRevision: d.projectContext.revision,
        tasks: ids.map((id) => ({
          key: `addressed-${id}`,
          roleId: id,
          title: recipients.find((role) => role.id === id).name,
          task: `${d.goal}。围绕你的职责分别发表独立意见。`,
          verification: "在本回合给出实际文字回复。",
          access: "read",
          resultKind,
          sources: [d.delegation.availableInputs.at(-1)],
        })),
      };
      if (d.goal.includes("share-finding")) {
        const omitted = await call(
          s,
          t,
          "selfme_agents_delegate",
          delegation,
          true,
        );
        if (
          omitted.success ||
          !JSON.stringify(omitted.value).includes("completeWithReplies")
        )
          throw Error(
            "Separate replies must declare how to conclude this turn",
          );
      }
      await call(s, t, "selfme_agents_delegate", {
        ...delegation,
        completeWithReplies: d.goal.includes("separate-only"),
      });
      if (d.goal.includes("choose-before-work")) {
        await call(s, t, "selfme_handoff", {
          basisRevision: d.revision,
          basisProjectRevision: d.projectContext.revision,
          action: "ask_user",
          summary: "需要确认优先覆盖的导出范围。",
          nextTask: null,
          question: {
            title: "这次优先核对哪种导出？",
            options: [
              {
                label: "筛选导出",
                description: "先覆盖空结果和筛选条件。",
                recommended: true,
              },
              {
                label: "全量备份",
                description: "先确认原有备份范围。",
                recommended: false,
              },
            ],
          },
        });
      }
    }
    emit("item/completed", {
      threadId: s.id,
      turnId: t.id,
      item: {
        id: randomUUID(),
        type: "agentMessage",
        text: pending?.length
          ? `请 ${recipients.map(({ name }) => (d.goal.includes("share-finding") ? `**${name}**` : `@${name}`)).join(" 和 ")} ${discussion ? "一起讨论" : "分别给出意见"}。`
          : d.goal.includes("separate-only")
            ? "此处不应该追加总控收尾。"
            : "先选一组代表数据，再分别验证筛选导出与全量备份。",
      },
    });
    return end(s, t);
  }
  if (d.goal === "expert-replies-follow-up-fixture") {
    const answers =
      d.recentRoleExchanges?.filter((entry) => /独立意见/.test(entry.reply)) ??
      [];
    emit("item/completed", {
      threadId: s.id,
      turnId: t.id,
      item: {
        id: randomUUID(),
        type: "agentMessage",
        text: answers.map(({ role, toolId }) => `${role}/${toolId}`).join("、"),
      },
    });
    return end(s, t);
  }
  if (d.goal.includes("direct-expert-fixture")) {
    const role = d.execution.role;
    if (role.id === "verification" && d.goal.includes("approval")) {
      const id = randomUUID();
      const result = new Promise((resolve) => replies.set(id, resolve));
      send({
        id,
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: s.id,
          turnId: t.id,
          itemId: randomUUID(),
          command: "node --version",
          cwd: s.cwd,
          reason: "核对本机验证工具。",
        },
      });
      await result;
    }
    emit("item/completed", {
      threadId: s.id,
      turnId: t.id,
      item: {
        id: randomUUID(),
        type: "agentMessage",
        text: `${role.name} 已核对这条消息。`,
      },
    });
    return end(s, t);
  }
  const source = {
    runId: d.projectContext.runId,
    type: "input",
    id: d.userInputs[0].id,
    quote: d.userInputs[0].text,
  };
  if (!c || !c.parentAgentId) {
    if (!c?.tasks.some((a) => a.id !== c.agentId)) {
      const tasks = [
        {
          key: "inspect-data",
          title: "核对数据与搜索",
          access: "read",
          dependsOn: [],
        },
        {
          key: "inspect-ui",
          title: "核对界面与交互",
          access: "read",
          dependsOn: [],
        },
        {
          key: "implement",
          title: "实现搜索改进",
          access: "write",
          dependsOn: ["inspect-data", "inspect-ui"],
        },
        {
          key: "verify",
          title: "核对搜索与原有行为",
          access: "read",
          dependsOn: ["implement"],
        },
      ].map((a) => ({
        ...a,
        ...(d.goal.includes("named-experts-title") && a.key === "verify"
          ? {
              title: "验收专家核对搜索与原有行为",
            }
          : d.goal.includes("named-experts")
            ? {
                roleId:
                  a.key === "implement"
                    ? "implementation"
                    : a.key === "verify"
                      ? "verification"
                      : "research",
              }
            : {}),
        task: `${a.key} ${d.goal}`,
        verification: "实际检查现有文件及行为",
        sources: [source],
      }));
      if (d.goal.includes("serial")) tasks[1].access = "write";
      const proposal = {
        basisRunRevision: d.revision,
        basisProjectRevision: d.projectContext.revision,
        tasks,
      };
      if (d.goal.includes("proposal-loop")) {
        const outcomes = [];
        for (let i = 0; i < 4; i++)
          outcomes.push(
            await call(
              s,
              t,
              "selfme_agents_delegate",
              {
                ...proposal,
                tasks: [
                  {
                    ...tasks[0],
                    key: "new-key-" + i,
                    sources: [{ ...source, quote: "fabricated" }],
                  },
                ],
              },
              true,
            ),
          );
        await writeFile(
          path.join(s.cwd, "proposal-errors.json"),
          JSON.stringify(outcomes),
        );
        return end(s, t);
      }
      if (d.goal.includes("proposal-repair")) {
        const rejected = await call(
          s,
          t,
          "selfme_agents_delegate",
          {
            ...proposal,
            tasks: [
              { ...tasks[0], sources: [{ ...source, quote: "fabricated" }] },
            ],
          },
          true,
        );
        await writeFile(
          path.join(s.cwd, "proposal-errors.json"),
          JSON.stringify(rejected),
        );
        proposal.tasks = tasks.map((task) => ({
          ...task,
          sources: [rejected.value.availableInputs.at(-1)],
        }));
      }
      await call(s, t, "selfme_agents_delegate", proposal);
      await call(s, t, "selfme_agents_delegate", proposal);
      return end(
        s,
        t,
        d.goal.includes("reject-parent") ? "failed" : "completed",
      );
    }
    item(s, t, "协作任务均已回到总控，保留失败与分歧。");
    if (d.goal.includes("named-experts"))
      emit("item/completed", {
        threadId: s.id,
        turnId: t.id,
        item: {
          id: randomUUID(),
          type: "agentMessage",
          text:
            c.tasks.find((agent) => agent.key === "verify")?.status ===
            "completed"
              ? "实现专家提交了改动。验收专家核对了实际文件和既有行为。"
              : "实现专家提交了改动。验收仍有待核对的部分。",
        },
      });
    await call(s, t, "selfme_handoff", {
      basisRevision: d.revision,
      basisProjectRevision: d.projectContext.revision,
      action: "finish",
      summary: "整体检查结束。",
      nextTask: null,
      question: null,
    });
    return end(s, t);
  }
  const a = c.tasks.find((a) => a.id === c.agentId),
    goal = d.goal;
  if (c.mailbox.length)
    await call(s, t, "selfme_agent_ack", { ids: c.mailbox.map((m) => m.id) });
  await appendFile(
    path.join(s.cwd, "timeline.jsonl"),
    JSON.stringify({
      key: a.key,
      event: "start",
      phase: c.phase,
      id: c.agentId,
      at: Date.now(),
      sandbox: t.policy,
      toolId: d.execution.toolId,
      role: c.role?.name,
    }) + "\n",
  );
  if (
    goal.includes("nested") &&
    a.key === "inspect-data" &&
    !c.tasks.some((b) => b.parentId === a.id)
  ) {
    await call(s, t, "selfme_agents_delegate", {
      basisRunRevision: d.revision,
      basisProjectRevision: d.projectContext.revision,
      tasks: [
        {
          key: "inspect-index",
          title: "核对索引边界",
          task: "inspect-index nested",
          verification: "读取真实源文件",
          access: "read",
          relation: goal.includes("handoff") ? "handoff" : "delegate",
          sources: [source],
        },
      ],
    });
    return end(s, t);
  }
  if (
    goal.includes("ask") &&
    a.key === "inspect-ui" &&
    !d.userInputs.some((i) => i.kind === "answer")
  ) {
    await call(s, t, "selfme_handoff", {
      basisRevision: d.revision,
      basisProjectRevision: d.projectContext.revision,
      action: "ask_user",
      summary: "需要确认搜索范围",
      nextTask: null,
      question: {
        title: "搜索是否包含标签？",
        options: [
          {
            label: "包含标签",
            description: "查找正文与标签",
            recommended: false,
          },
          {
            label: "仅正文",
            description: "保持当前正文范围",
            recommended: true,
          },
        ],
      },
    });
    return end(s, t);
  }
  if (goal.includes("message") && a.key === "inspect-data") {
    const target = c.tasks.find((b) => b.key === "inspect-ui");
    await call(s, t, "selfme_agent_message", {
      key: "data-finding",
      to: target.id,
      kind: "finding",
      text: "中文索引必须在编辑后刷新",
    });
  }
  if (
    (goal.includes("hold") || goal.includes("ui-watch")) &&
    a.key === "inspect-ui" &&
    c.phase === "execute"
  ) {
    item(s, t, "持有并行调查，等待干预。");
    return;
  }
  if (a.key.startsWith("inspect"))
    await delay(goal.includes("ui-watch") ? 1800 : 120);
  if (s.current !== t) return;
  let evidence;
  if (a.key === "implement" && c.phase === "execute") {
    if (
      c.dependencyResults.length !== 2 ||
      c.dependencyResults.some((d) => d.result?.outcome !== "succeeded")
    )
      throw Error("implementation lost dependency results");
    let count = 0;
    try {
      count = Number(await readFile(path.join(s.cwd, "writes.txt"), "utf8"));
    } catch {}
    await writeFile(path.join(s.cwd, "writes.txt"), String(count + 1));
    await writeFile(
      path.join(s.cwd, "search.mjs"),
      "export const normalized = true;\n",
    );
    evidence = item(s, t, "已写入搜索改进，并读取确认。 ");
  } else {
    const code = await readFile(path.join(s.cwd, "search.mjs"), "utf8");
    if (a.key === "verify" && !code.includes("true"))
      throw Error("actual file check failed");
    evidence = item(
      s,
      t,
      a.key === "verify"
        ? "已实际核对搜索实现与依赖结果。"
        : "已读取搜索实现与边界。 ",
    );
  }
  if (goal.includes("approval") && a.key === "implement") {
    const id = randomUUID(),
      result = new Promise((resolve) => replies.set(id, resolve));
    send({
      id,
      method: "item/commandExecution/requestApproval",
      params: {
        threadId: s.id,
        turnId: t.id,
        itemId: evidence.id,
        command: "node checks.mjs",
        cwd: s.cwd,
        reason: "核对本地搜索改进",
      },
    });
    await result;
  }
  if (
    goal.includes("unknown") &&
    a.key === "implement" &&
    c.phase === "execute"
  )
    return end(s, t, "failed", "执行连接中断");
  if (
    goal.includes("no-reports") ||
    (goal.includes("missing") && c.phase === "execute")
  )
    return end(s, t);
  if (goal.includes("named-experts") && a.key === "verify")
    await call(s, t, "selfme_agent_message", {
      key: "verification-result",
      to: c.parentAgentId,
      kind: "feedback",
      text: "已复验当前实现，详细依据随结果返回。",
    });
  await call(s, t, "selfme_agent_result", {
    agentId: c.agentId,
    attemptId: c.attemptId,
    outcome:
      goal.includes("partial") && a.key === "inspect-ui"
        ? "failed"
        : "succeeded",
    summary: `已核对 ${a.key}${c.phase === "reconcile" ? "，只读确认已有结果" : ""}`,
    assessments: c.criteria.map(({ agentId }) => ({
      agentId,
      verdict:
        goal.includes("partial") && a.key === "inspect-ui" ? "unmet" : "met",
      evidenceIds: [evidence.id],
      finding: evidence.quote,
      limitations: "仅覆盖当前工作区的样例文件。",
    })),
    evidence: [evidence],
  });
  await appendFile(
    path.join(s.cwd, "timeline.jsonl"),
    JSON.stringify({
      key: a.key,
      event: "end",
      phase: c.phase,
      at: Date.now(),
    }) + "\n",
  );
  end(s, t);
}
async function nativeObserver(s, t) {
  const partial = t.data.goal.includes("partial"),
    base = 1794694318000;
  const record = (entry) =>
    emit("item/completed", { threadId: s.id, turnId: t.id, item: entry });
  record({
    id: "native-observer-intro",
    type: "agentMessage",
    status: "completed",
    text: "分别核对搜索、保存和页面交互，再汇总结果。",
  });
  for (let i = 0; i < 3; i++)
    record({
      id: "native-observer-start-" + i,
      type: "subAgentActivity",
      kind: "started",
      status: "completed",
      agentThreadId: "native-child-" + i,
      ...(!(partial && i === 2)
        ? {
            agentPath:
              "/root/" + ["jokes_cold", "jokes_daily", "jokes_programmer"][i],
            startedAtMs: base + i * 200,
            completedAtMs: base + i * 200,
          }
        : {}),
    });
  const gate = path.join(
    process.env.SELFME_COLLAB_QA_DIR || s.cwd,
    partial ? "native-partial-continue" : "native-complete-continue",
  );
  const deadline = Date.now() + 30000;
  for (;;) {
    if (s.current !== t) return;
    try {
      await readFile(gate);
      break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (Date.now() > deadline)
      throw Error(
        "Native observer fixture was not released by its owned UI check",
      );
    await delay(20);
  }
  for (let i = 0; i < (partial ? 2 : 3); i++) {
    record({
      id: "native-observer-wait-" + i,
      type: "collabAgentToolCall",
      tool: "wait",
      status: "completed",
      receiverThreadIds: [],
      agentsStates: {},
      startedAtMs: base + (i + 1) * 12000 - 4000,
      completedAtMs: base + (i + 1) * 12000,
    });
    record({
      id: "native-observer-end-" + i,
      type: "subAgentActivity",
      kind: partial && i === 1 ? "failed" : "completed",
      status: "completed",
      agentThreadId: "native-child-" + i,
      startedAtMs: base + (i + 1) * 12000,
      completedAtMs: base + (i + 1) * 12000,
      ...(partial && i === 1
        ? { error: { message: "页面检查没有完成。" } }
        : {}),
    });
    if (i === 0)
      record({
        id: "native-observer-progress",
        type: "agentMessage",
        status: "completed",
        text: "第一项结果已收到，其余工作继续。",
      });
  }
  record({
    id: "native-observer-result",
    type: "agentMessage",
    status: "completed",
    text: partial
      ? "保留已完成结果，尚未确认的部分继续保持待核对。"
      : "三项工作已经完成。",
  });
  end(s, t);
}
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (!m.method) {
    replies.get(m.id)?.(m.result);
    replies.delete(m.id);
    return;
  }
  const p = m.params ?? {},
    reply = (result) => send({ id: m.id, result });
  if (m.method === "initialize")
    return reply({
      userAgent: "agents-fixture",
      platformFamily: "unix",
      platformOs: "macos",
    });
  if (m.method === "initialized") return;
  if (m.method === "account/read")
    return reply({ account: { type: "chatgpt" }, requiresOpenaiAuth: false });
  if (m.method === "config/read")
    return reply({
      config: {
        sandbox_mode: "workspace-write",
        approval_policy: "on-request",
      },
    });
  if (m.method === "configRequirements/read")
    return reply({ requirements: null });
  if (m.method === "model/list" || m.method === "mcpServerStatus/list")
    return reply({ data: [], nextCursor: null });
  if (m.method === "skills/list") return reply({ data: [] });
  if (foreign && m.method === "permissions/read")
    return reply({
      policy: {
        toolId: "claude",
        nativeMode: "default",
        readOnly: false,
        sandbox: { type: "externalSandbox" },
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
      },
      requirements: { allowedNativeModes: ["default"] },
    });
  if (m.method === "thread/start" || m.method === "thread/resume") {
    const id =
        p.threadId ?? (foreign ? "claude:agent-" : "agent-") + randomUUID(),
      s = { id, cwd: p.cwd, params: p, current: null };
    threads.set(id, s);
    return reply({
      thread: { id, turns: [], status: { type: "idle" } },
      ...(foreign
        ? {
            toolId: "claude",
            nativeMode: "default",
            readOnly: p.readOnly === true,
          }
        : {}),
      sandbox: foreign
        ? { type: "externalSandbox" }
        : {
            type: p.sandbox === "read-only" ? "readOnly" : "workspaceWrite",
            writableRoots: [p.cwd],
            networkAccess: workingNetwork,
          },
      approvalPolicy: p.approvalPolicy ?? "on-request",
      approvalsReviewer: "user",
    });
  }
  const s = threads.get(p.threadId);
  if (m.method === "turn/start") {
    const text = p.input[0].text,
      data = JSON.parse(text.slice(text.indexOf("{"))),
      t = { id: randomUUID(), data, policy: p.sandboxPolicy?.type };
    if (s.current) throw Error("same native session started twice");
    s.current = t;
    emit("turn/started", {
      threadId: s.id,
      turn: { id: t.id, status: "inProgress" },
    });
    reply({ turn: { id: t.id } });
    void work(s, t).catch((error) => end(s, t, "failed", error.message));
    return;
  }
  if (m.method === "turn/interrupt") {
    reply({});
    if (s?.current) end(s, s.current, "interrupted");
    return;
  }
  if (m.method === "turn/steer") return reply({ turnId: s?.current?.id });
  reply({});
});
