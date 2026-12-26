import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  realpath,
  writeFile,
  readFile,
  rm,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Store } from "../packages/engine/src/store.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { roleDisplayName } from "../packages/contracts/src/agent-roles.ts";

const fixture = fileURLToPath(
  new URL("./fixtures/agent-server.mjs", import.meta.url),
);
async function setup(
  goal = "collab",
  experts?: { foreign: boolean; network?: boolean },
) {
  const root = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-agents-")),
    ),
    cwd = path.join(root, "notes"),
    db = path.join(root, "data", "state.sqlite");
  await mkdir(cwd);
  await writeFile(
    path.join(cwd, "search.mjs"),
    "export const normalized = false;\n",
  );
  const make = () =>
    new Runtime(new Store(db), {
      client: new CodexRPC(process.execPath, [
        fixture,
        ...(experts?.network ? ["--expert-network"] : []),
      ]),
      toolInfo: { path: process.execPath, version: "fixture" },
      ...(experts?.foreign
        ? {
            claudeClient: new CodexRPC(process.execPath, [
              fixture,
              "--expert-claude",
            ]),
            claudeToolInfo: { path: process.execPath, version: "fixture" },
          }
        : {}),
    });
  let runtime = make();
  if (experts?.foreign) {
    // These projects predate expert copies and already named the customized verifier in proposals.
    const catalog = runtime.store.agentRoles();
    runtime.store.putPreference("agent.roles.v1", {
      ...catalog,
      catalogVersion: 2,
      experts: catalog.experts.map(
        ({ id, name, summary, instructions, tool }) => ({
          id,
          name,
          instructions:
            id === "verification"
              ? "按原有项目的交付约定核实证据。"
              : (summary ?? instructions),
          tool: id === "verification" ? "claude" : tool,
        }),
      ),
    });
  }
  await runtime.connect();
  if (experts?.foreign) {
    await runtime.connect("claude");
    const migrated = runtime.snapshot().agentRoles!.experts;
    assert.equal(
      migrated.find((role) => role.id === "verification")?.sourceRoleId,
      "verification",
    );
    assert.ok(
      migrated.some(
        (role) => role.builtin === "verification" && role.id !== "verification",
      ),
    );
  }
  const p = await runtime.command({ type: "project.add", path: cwd });
  const r = await runtime.command({
    type: "conversation.start",
    projectId: p.projectId!,
    text: goal,
    ...(goal.includes("named-experts")
      ? { expertIds: ["research", "implementation", "verification"] }
      : {}),
    commandId: randomUUID(),
  });
  return {
    id: r.runId!,
    root,
    cwd,
    get runtime() {
      return runtime;
    },
    async reopen() {
      await runtime.close();
      runtime = make();
      await runtime.connect();
    },
    async close() {
      await runtime.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
test("an addressed expert keeps its own native CLI, pending approval and saved conversation roster", async () => {
  const f = await setup("direct-expert-fixture baseline", {
    foreign: true,
    network: true,
  });
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const conversationId = f.runtime.store.run(f.id).conversationId!;
    const before = f.runtime.store.conversation(conversationId);
    const addressed = {
      type: "conversation.message" as const,
      conversationId,
      expertRoleId: "verification",
      text: "direct-expert-fixture approval",
      commandId: randomUUID(),
    };
    await assert.rejects(f.runtime.command(addressed), /添加到当前对话/);
    await f.runtime.command({
      type: "conversation.expert",
      conversationId,
      roleId: "verification",
      action: "add",
    });
    const reply = await f.runtime.command(addressed);
    const id = reply.runId!;
    await until(f, () => f.runtime.store.run(id).prompts.length === 1);
    const opened = f.runtime.store.run(id);
    await assert.rejects(
      f.runtime.command({
        type: "conversation.expert",
        conversationId,
        roleId: "verification",
        action: "remove",
      }),
      /审批/,
    );
    assert.equal(opened.role?.id, "verification");
    assert.equal(opened.configuration?.tool, "claude");
    assert.match(opened.threadId ?? "", /^claude:/);
    assert.equal(f.runtime.store.inputs(id)[0].expertRoleId, "verification");
    assert.deepEqual(
      f.runtime.store.conversation(conversationId).permissions,
      before.permissions,
    );
    assert.equal(
      f.runtime.store.conversation(conversationId).threadId,
      before.threadId,
    );
    const queuedId = randomUUID();
    await f.runtime.command({
      type: "conversation.message.queue",
      commandId: queuedId,
      conversationId,
      afterRunId: id,
      text: "direct-expert-fixture next for SelfMe",
      draft: { text: "next for SelfMe" },
    });
    await assert.rejects(
      f.runtime.command({
        type: "conversation.message.route",
        runId: id,
        inputId: queuedId,
        action: "join",
        commandId: randomUUID(),
      }),
      /收件人/,
    );
    await f.runtime.command({
      type: "prompt.answer",
      runId: id,
      promptId: opened.prompts[0].id,
      decision: "accept",
      commandId: randomUUID(),
    });
    await until(
      f,
      () =>
        f.runtime.store.run(id).status === "completed" &&
        f.runtime.store.runsByConversation(conversationId).length === 3,
    );
    const next = f.runtime.store.runsByConversation(conversationId).at(-1)!;
    assert.equal(next.role?.name, "SelfMe");
    assert.equal(next.toolId, "codex");
    await until(f, () => f.runtime.store.run(next.id).status === "completed");
    await f.reopen();
    assert.deepEqual(f.runtime.store.conversation(conversationId).expertIds, [
      "verification",
    ]);
    await f.runtime.command({
      type: "conversation.expert",
      conversationId,
      roleId: "verification",
      action: "remove",
    });
    assert.equal(f.runtime.store.run(id).role?.name, "验收专家");
    await assert.rejects(
      f.runtime.command({ ...addressed, commandId: randomUUID() }),
      /添加到当前对话/,
    );
  } finally {
    await f.close();
  }
});
function inlineAddress(text: string, roleId: string, literal: string) {
  const start = text.indexOf(literal);
  assert.ok(start >= 0);
  return { roleId, start, end: start + literal.length };
}

test("two members from the same expert receive their own delegated turns, results and history", async () => {
  const f = await setup("direct-expert-fixture baseline", {
    foreign: true,
    network: true,
  });
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const conversationId = f.runtime.store.run(f.id).conversationId!;
    const second = "member-" + randomUUID();
    await f.runtime.command({
      type: "conversation.expert",
      conversationId,
      roleId: "verification",
      action: "add",
    });
    await f.runtime.command({
      type: "conversation.expert.add-another",
      conversationId,
      expertId: "verification",
      memberId: second,
    });
    await f.runtime.command({
      type: "conversation.expert.rename",
      conversationId,
      memberId: "verification",
      alias: "报价验收",
    });
    await f.runtime.command({
      type: "conversation.expert.rename",
      conversationId,
      memberId: second,
      alias: "签署验收",
    });
    await f.runtime.command({
      type: "conversation.role-tool",
      conversationId,
      roleId: second,
      tool: "codex",
    });
    const text =
      "inline-expert-fixture separate-only 请 @报价验收 查报价，@签署验收 查签章。";
    const roleMentions = [
      inlineAddress(text, "verification", "@报价验收"),
      inlineAddress(text, second, "@签署验收"),
    ];
    const sent = await f.runtime.command({
      type: "conversation.message",
      conversationId,
      text,
      roleMentions,
      commandId: randomUUID(),
    });
    await until(
      f,
      () => f.runtime.store.run(sent.runId!).status === "completed",
    );
    const tasks = f.runtime.collaboration
      .list(sent.runId!)
      .filter((agent) => agent.parentId);
    assert.deepEqual(
      tasks.map((task) => [
        task.role?.id,
        roleDisplayName(task.role!),
        task.role?.toolId,
        task.result?.summary,
      ]),
      [
        ["verification", "报价验收", "claude", "报价验收的独立意见。"],
        [second, "签署验收", "codex", "签署验收的独立意见。"],
      ],
    );
    assert.equal(
      new Set(
        tasks.map((task) => f.runtime.store.run(task.executionRunId).threadId),
      ).size,
      2,
    );
    await f.runtime.command({
      type: "conversation.expert.rename",
      conversationId,
      memberId: second,
      alias: "签章复核",
    });
    await f.reopen();
    const chat = f.runtime.store.conversation(conversationId);
    assert.equal(chat.expertMembers?.[second].alias, "签章复核");
    assert.equal(
      f.runtime.store
        .agentRoles()
        .experts.find((role) => role.id === "verification")?.name,
      "验收专家",
    );
    assert.deepEqual(
      f.runtime.store.inputs(sent.runId!)[0].roleMentions,
      roleMentions,
    );
    assert.equal(
      roleDisplayName(f.runtime.collaboration.get(tasks[1].id).role!),
      "签署验收",
    );
  } finally {
    await f.close();
  }
});

test("inline expert mentions persist through the queue and receive separately authored cross-CLI replies", async (t) => {
  const rpc = t.mock.method(CodexRPC.prototype, "request");
  const f = await setup("direct-expert-fixture baseline", {
    foreign: true,
    network: true,
  });
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const conversationId = f.runtime.store.run(f.id).conversationId!;
    await assert.rejects(
      f.runtime.command({
        type: "conversation.experts.add",
        conversationId,
        roleIds: ["research", "absent"],
      }),
      /不存在/,
    );
    assert.equal(
      f.runtime.store.conversation(conversationId).expertIds,
      undefined,
    );
    await f.runtime.command({
      type: "conversation.experts.add",
      conversationId,
      roleIds: ["verification", "research"],
    });
    const directText = "请 @验收专家 direct-expert-fixture approval";
    const direct = await f.runtime.command({
      type: "conversation.message",
      conversationId,
      text: directText,
      commandId: randomUUID(),
      roleMentions: [inlineAddress(directText, "verification", "@验收专家")],
    });
    await until(
      f,
      () => f.runtime.store.run(direct.runId!).prompts.length === 1,
    );
    assert.equal(f.runtime.store.run(direct.runId!).role?.id, "verification");
    const current = f.runtime.store.agentRoles();
    const customized = current.experts.find(
      (role) => role.id === "verification",
    )!;
    const revisedInstructions =
      "只读本次提交的课程说明，按教师的首次操作逐步核对。";
    await f.runtime.command({
      type: "role.save",
      expectedRevision: current.revision,
      role: {
        ...customized,
        summary: "课程说明核对。",
        instructions: revisedInstructions,
      },
    });
    const source =
      "inline-expert-fixture one-at-a-time 请 @调研专家 给出方案，@验收专家 分别说说怎么验证，最后请 @SelfMe 收尾。";
    const roleMentions = [
      inlineAddress(source, "research", "@调研专家"),
      inlineAddress(source, "verification", "@验收专家"),
      inlineAddress(source, "assistant", "@SelfMe"),
    ];
    const commandId = randomUUID();
    await f.runtime.command({
      type: "conversation.message.queue",
      conversationId,
      commandId,
      afterRunId: direct.runId!,
      text: source,
      draft: { text: source, roleMentions },
    });
    await assert.rejects(
      f.runtime.command({
        type: "conversation.message.route",
        runId: direct.runId!,
        inputId: commandId,
        action: "join",
        commandId: randomUUID(),
      }),
      /收件人/,
    );
    await f.runtime.command({
      type: "prompt.answer",
      runId: direct.runId!,
      promptId: f.runtime.store.run(direct.runId!).prompts[0].id,
      decision: "accept",
      commandId: randomUUID(),
    });
    await until(f, () => {
      const input = f.runtime.store.input(commandId);
      return !!input && f.runtime.store.run(input.runId).status === "completed";
    });
    const input = f.runtime.store.input(commandId)!;
    assert.equal(input.text, source);
    assert.deepEqual(input.roleMentions, roleMentions);
    assert.equal(f.runtime.store.run(input.runId).role?.name, "SelfMe");
    const tasks = f.runtime.collaboration
      .list(input.runId)
      .filter((agent) => agent.parentId);
    assert.deepEqual(
      tasks.map((task) => [
        task.role?.id,
        task.role?.toolId,
        task.status,
        task.result?.summary,
      ]),
      [
        ["research", "codex", "completed", "调研专家的独立意见。"],
        ["verification", "claude", "completed", "验收专家的独立意见。"],
      ],
    );
    for (const task of tasks) {
      assert.ok(task.replyItemId);
      assert.equal(
        f.runtime.store.item(task.executionRunId, task.replyItemId).text,
        task.result?.summary,
      );
    }
    // Inspect what the native sessions actually received, including the compiled context frame.
    const verification = f.runtime.store.run(direct.runId!).role!;
    const originalText = verification.instructions;
    assert.match(originalText, /按原有项目的交付约定核实证据。/);
    assert.notEqual(originalText, revisedInstructions);
    const verifierRuns = new Set<string>();
    for (const {
      arguments: [request, params],
    } of rpc.mock.calls) {
      if (request !== "turn/start") continue;
      const prompt = (params as { input: { text: string }[] }).input[0].text;
      const frame = JSON.parse(prompt.slice(prompt.indexOf("{")));
      if (frame.execution.role?.id === "verification") {
        const isOriginalTurn = frame.execution.runId === direct.runId;
        const instructions = isOriginalTurn
          ? originalText
          : revisedInstructions;
        assert.equal(frame.execution.role.instructions, instructions);
        assert.equal(frame.execution.role.workMethod, undefined);
        assert.equal(prompt.split(JSON.stringify(instructions)).length - 1, 1);
        if (!isOriginalTurn)
          assert.ok(!prompt.includes(JSON.stringify(originalText)));
        verifierRuns.add(frame.execution.runId);
      } else {
        assert.ok(
          !prompt.includes(JSON.stringify(originalText)),
          "Other participants should only receive the compact expert directory",
        );
        assert.ok(!prompt.includes(JSON.stringify(revisedInstructions)));
      }
    }
    assert.deepEqual(
      verifierRuns,
      new Set([
        direct.runId!,
        tasks.find((task) => task.role?.id === "verification")!.executionRunId,
      ]),
    );
    assert.match(f.runtime.store.run(input.runId).summary, /代表数据/);
    await f.reopen();
    assert.deepEqual(
      f.runtime.store.input(commandId)?.roleMentions,
      roleMentions,
    );
  } finally {
    await f.close();
  }
});

test("independent expert replies finish without a coordinator recap and remain available to the next turn", async () => {
  const f = await setup("direct-expert-fixture baseline", {
    foreign: true,
    network: true,
  });
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const conversationId = f.runtime.store.run(f.id).conversationId!;
    await f.runtime.command({
      type: "conversation.experts.add",
      conversationId,
      roleIds: ["research", "verification"],
    });
    const text =
      "inline-expert-fixture separate-only share-finding @调研专家 和 @验收专家 分别回答即可。";
    const result = await f.runtime.command({
      type: "conversation.message",
      conversationId,
      text,
      commandId: randomUUID(),
      roleMentions: [
        inlineAddress(text, "research", "@调研专家"),
        inlineAddress(text, "verification", "@验收专家"),
      ],
    });
    const id = result.runId!;
    await until(f, () =>
      f.runtime.collaboration
        .messages(id)
        .some((message) => !!message.publicAt),
    );
    assert.equal(f.runtime.store.run(id).status, "running");
    await until(f, () => f.runtime.store.run(id).status === "completed");
    const messages = f.runtime.collaboration.messages(id);
    assert.deepEqual(
      f.runtime.collaboration
        .delegationContext(id)
        .addressedExperts?.map((e) => e.participation),
      ["completed", "completed"],
    );
    assert.equal(messages.length, 2);
    const publicMessages = messages.filter((message) => !!message.publicAt);
    assert.deepEqual(
      publicMessages.map((message) => message.publicUpdate),
      ["空结果也会改变导出反馈，验证时需要单独覆盖。"],
    );
    assert.equal(
      f.runtime.collaboration.get(publicMessages[0].from).role?.id,
      "research",
    );
    assert.equal(f.runtime.store.run(id).summary, "");
    assert.deepEqual(
      f.runtime.store
        .items(id)
        .filter((item) => item.type === "agentMessage")
        .map((item) => item.text),
      ["请 **调研专家** 和 **验收专家** 分别给出意见。"],
    );
    await f.reopen();
    assert.deepEqual(f.runtime.collaboration.messages(id), messages);
    const next = await f.runtime.command({
      type: "conversation.message",
      conversationId,
      text: "expert-replies-follow-up-fixture",
      commandId: randomUUID(),
    });
    await until(
      f,
      () => f.runtime.store.run(next.runId!).status === "completed",
    );
    assert.equal(
      f.runtime.store.run(next.runId!).summary,
      "调研专家/codex、验收专家/claude",
    );
  } finally {
    await f.close();
  }
});

test("named experts discuss without verification files and the coordinator receives both authentic answers", async () => {
  const f = await setup("direct-expert-fixture baseline", {
    foreign: true,
    network: true,
  });
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const conversationId = f.runtime.store.run(f.id).conversationId!;
    await f.runtime.command({
      type: "conversation.experts.add",
      conversationId,
      roleIds: ["research", "verification"],
    });
    const text =
      "inline-expert-fixture ask-experts-to-discuss @调研专家 和 @验收专家 你俩一起讨论下。";
    const { runId } = await f.runtime.command({
      type: "conversation.message",
      conversationId,
      commandId: randomUUID(),
      text,
      roleMentions: [
        inlineAddress(text, "research", "@调研专家"),
        inlineAddress(text, "verification", "@验收专家"),
      ],
    });
    await until(f, () => f.runtime.store.run(runId!).status === "completed");
    const tasks = f.runtime.collaboration
      .list(runId!)
      .filter((task) => task.parentId);
    assert.equal(tasks.length, 2);
    for (const task of tasks) {
      assert.equal(task.resultKind, "discussion");
      assert.equal(task.status, "completed");
      assert.ok(task.result?.summary.endsWith("的独立意见。"));
      assert.ok(task.replyItemId && !task.result?.evidence.length);
      assert.equal(task.attempts.length, 1);
      assert.equal(task.attempts[0].report, undefined);
    }
    assert.match(f.runtime.store.run(runId!).summary, /筛选导出与全量备份/);
  } finally {
    await f.close();
  }
});

test("a coordinator cannot present a team as completed when it omitted the explicit recipients", async () => {
  const f = await setup("direct-expert-fixture baseline");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const conversationId = f.runtime.store.run(f.id).conversationId!;
    const text = "inline-expert-fixture omit-everyone @调研专家 @验收专家";
    await f.runtime.command({
      type: "conversation.experts.add",
      conversationId,
      roleIds: ["research", "verification"],
    });
    const result = await f.runtime.command({
      type: "conversation.message",
      conversationId,
      text,
      commandId: randomUUID(),
      roleMentions: [
        inlineAddress(text, "research", "@调研专家"),
        inlineAddress(text, "verification", "@验收专家"),
      ],
    });
    await until(
      f,
      () => f.runtime.store.run(result.runId!).status === "recoverable",
    );
    const run = f.runtime.store.run(result.runId!);
    assert.match(run.error ?? "", /调研专家.*验收专家/);
    assert.equal(run.expertTeam?.retried, true);
    assert.equal(f.runtime.collaboration.list(run.id).length, 0);
  } finally {
    await f.close();
  }
});

test("a coordinator's blocking decision stays visible after it proposes expert work", async () => {
  const f = await setup("direct-expert-fixture baseline");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const conversationId = f.runtime.store.run(f.id).conversationId!;
    await f.runtime.command({
      type: "conversation.experts.add",
      conversationId,
      roleIds: ["research", "verification"],
    });
    const text = "inline-expert-fixture choose-before-work @调研专家 @验收专家";
    const result = await f.runtime.command({
      type: "conversation.message",
      conversationId,
      text,
      commandId: randomUUID(),
      roleMentions: [
        inlineAddress(text, "research", "@调研专家"),
        inlineAddress(text, "verification", "@验收专家"),
      ],
    });
    const id = result.runId!;
    await until(f, () => f.runtime.store.run(id).status === "awaiting_input");
    const run = f.runtime.store.run(id);
    assert.equal(run.question?.title, "这次优先核对哪种导出？");
    assert.equal(run.userQuestions?.at(-1)?.status, "open");
    assert.ok(
      f.runtime.collaboration
        .list(id)
        .filter((agent) => agent.parentId)
        .every((agent) => !agent.attempts.length),
    );
  } finally {
    await f.close();
  }
});

test("named experts can share the default CLI and return separately attributed evidence", async () => {
  const f = await setup("collab named-experts");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const tasks = f.runtime.collaboration
      .list(f.id)
      .filter((agent) => agent.parentId);
    assert.equal(tasks.length, 4);
    assert.ok(
      tasks.every(
        (agent) =>
          agent.status === "completed" && agent.role?.toolId === "codex",
      ),
    );
    assert.ok(
      tasks.find((agent) => agent.role?.id === "verification")?.result?.evidence
        .length,
    );
    assert.equal(f.runtime.snapshot().conversations.length, 1);
    assert.equal(f.runtime.store.run(f.id).role?.id, "assistant");
  } finally {
    await f.close();
  }
});

test("a cross-CLI verifier named in the proposal still gets its own session and captured role", async () => {
  const f = await setup("collab named-experts-title message", {
    foreign: true,
    network: true,
  });
  try {
    await until(f, () =>
      f.runtime.collaboration
        .list(f.id)
        .some((agent) => agent.role?.id === "verification"),
    );
    const roles = f.runtime.snapshot().agentRoles!;
    const verification = roles.experts.find(
      (role) => role.id === "verification",
    )!;
    await f.runtime.command({
      type: "role.save",
      expectedRevision: roles.revision,
      role: {
        ...verification,
        name: "新版验收专家",
        tool: "codex",
        instructions: "只复验移动端的现有行为。",
      },
    });
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const tasks = f.runtime.collaboration
      .list(f.id)
      .filter((agent) => agent.parentId);
    assert.equal(tasks.length, 4);
    assert.ok(tasks.every((agent) => agent.status === "completed"));
    const verifier = tasks.find((agent) => agent.role?.id === "verification")!;
    const verifyRun = f.runtime.store.run(verifier.executionRunId);
    assert.equal(verifier.role?.name, "验收专家");
    assert.equal(verifyRun.role?.instructions, verification.instructions);
    assert.equal(verifyRun.role?.workMethod, undefined);
    assert.equal(verifier.role?.instructions, verification.instructions);
    assert.equal(verifyRun.configuration?.tool, "claude");
    assert.match(verifyRun.threadId ?? "", /^claude:/);
    assert.equal(verifyRun.permissionSnapshot?.policy.readOnly, true);
    assert.ok(verifier.result?.evidence.length);
    assert.ok(
      f.runtime.collaboration
        .messages(f.id)
        .some(
          (message) =>
            message.from === verifier.id &&
            message.kind === "feedback" &&
            ["delivered", "acknowledged"].includes(message.state),
        ),
    );
    assert.equal(await readFile(path.join(f.cwd, "writes.txt"), "utf8"), "1");
    assert.equal(f.runtime.store.run(f.id).toolId, "codex");
    await f.reopen();
    assert.equal(
      f.runtime
        .snapshot()
        .agentRoles?.experts.find((role) => role.id === "verification")?.name,
      "新版验收专家",
    );
    assert.equal(
      f.runtime.collaboration.get(verifier.id).role?.name,
      "验收专家",
    );
    assert.equal(
      f.runtime.store.run(verifyRun.id).role?.instructions,
      verification.instructions,
    );
    assert.equal(f.runtime.store.run(verifyRun.id).role?.workMethod, undefined);
  } finally {
    await f.close();
  }
});

test("a cross-CLI expert cannot silently lift the parent network restriction", async () => {
  const f = await setup("collab named-experts", { foreign: true });
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const verifier = f.runtime.collaboration
      .list(f.id)
      .find((agent) => agent.role?.id === "verification")!;
    assert.equal(verifier.status, "blocked");
    assert.match(verifier.reason ?? "", /网络限制/);
    assert.equal(f.runtime.store.run(verifier.executionRunId).threadId, null);
    assert.equal(verifier.attempts.length, 0);
  } finally {
    await f.close();
  }
});

test("changing the assistant tool applies to the next work in an existing conversation", async () => {
  const f = await setup("collab named-experts", {
    foreign: true,
    network: true,
  });
  try {
    const old = f.runtime.store.run(f.id);
    const roles = f.runtime.snapshot().agentRoles!;
    await f.runtime.command({
      type: "role.save",
      expectedRevision: roles.revision,
      role: { ...roles.assistant, tool: "claude" },
    });
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const previous = f.runtime.store.run(f.id);
    assert.equal(previous.toolId, "codex");
    const next = await f.runtime.command({
      type: "conversation.message",
      conversationId: old.conversationId!,
      text: "collab named-experts",
      commandId: randomUUID(),
    });
    await until(
      f,
      () => f.runtime.store.run(next.runId!).status === "completed",
    );
    assert.equal(f.runtime.store.run(next.runId!).toolId, "claude");
    assert.equal(f.runtime.store.run(f.id).threadId, previous.threadId);
    const saved = f.runtime.snapshot().conversations[0];
    assert.equal(saved.id, old.conversationId);
    assert.equal(saved.nativeSessions?.codex, previous.threadId);
    assert.match(saved.nativeSessions?.claude ?? "", /^claude:/);
  } finally {
    await f.close();
  }
});
async function until(
  f: Awaited<ReturnType<typeof setup>>,
  check: () => boolean,
) {
  const end = Date.now() + 10000;
  while (!check()) {
    if (Date.now() > end)
      throw Error(
        JSON.stringify({
          run: f.runtime.store.run(f.id),
          agents: f.runtime.collaboration.list(f.id),
          runs: f.runtime.store.runs().map((r) => ({
            id: r.id,
            agent: r.agent,
            status: r.status,
            error: r.error,
          })),
        }),
      );
    await new Promise((r) => setTimeout(r, 15));
  }
}
test("a native caller receives structured source repair and completes the corrected outer collaboration", async () => {
  const f = await setup("collab proposal-repair");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const failure = JSON.parse(
      await readFile(path.join(f.cwd, "proposal-errors.json"), "utf8"),
    );
    assert.equal(failure.success, false);
    assert.equal(failure.value.error.code, "invalid-source");
    assert.equal(failure.value.error.taskKey, "inspect-data");
    assert.equal(failure.value.retryable, true);
    assert.equal(failure.value.availableInputs[0].runId, f.id);
    assert.ok(
      f.runtime.collaboration
        .list(f.id)
        .filter((a) => a.relation !== "root")
        .every((a) => a.status === "completed"),
    );
    assert.equal(await readFile(path.join(f.cwd, "writes.txt"), "utf8"), "1");
  } finally {
    await f.close();
  }
});
test("repeated native proposals receive a durable stop and never create task sessions or duplicate writes", async () => {
  const f = await setup("collab proposal-loop");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const failures = JSON.parse(
      await readFile(path.join(f.cwd, "proposal-errors.json"), "utf8"),
    );
    assert.equal(failures.length, 4);
    assert.ok(
      failures.every(
        (failure: { success: boolean }) => failure.success === false,
      ),
    );
    assert.equal(failures[2].value.retryable, false);
    assert.equal(failures[3].value.error.code, "retry-limit");
    assert.equal(f.runtime.collaboration.list(f.id).length, 0);
    assert.equal(f.runtime.store.runs().filter((r) => r.agent).length, 0);
    await assert.rejects(readFile(path.join(f.cwd, "writes.txt")));
    await f.reopen();
    assert.equal(
      f.runtime.collaboration.delegationContext(f.id).canPropose,
      false,
    );
  } finally {
    await f.close();
  }
});
test("own agents: independent sessions, parallel investigations, dependency results, one implementation and separate verification", async () => {
  const f = await setup();
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const agents = f.runtime.collaboration.list(f.id),
      children = agents.filter((a) => a.relation !== "root");
    assert.equal(children.length, 4);
    assert.ok(children.every((a) => a.status === "completed"));
    assert.equal(
      new Set(
        children.map((a) => f.runtime.store.run(a.executionRunId).threadId),
      ).size,
      4,
    );
    assert.equal(await readFile(path.join(f.cwd, "writes.txt"), "utf8"), "1");
    const timeline = (
      await readFile(path.join(f.cwd, "timeline.jsonl"), "utf8")
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const starts = timeline.filter((x) => x.event === "start"),
      ends = timeline.filter((x) => x.event === "end");
    assert.ok(
      starts.find((x) => x.key === "inspect-ui").at <
        ends.find((x) => x.key === "inspect-data").at,
      "read tasks actually overlap",
    );
    assert.ok(
      starts.find((x) => x.key === "implement").at >=
        ends.find((x) => x.key === "inspect-ui").at,
    );
    assert.equal(starts.find((x) => x.key === "verify").sandbox, "readOnly");
    const snapshot = f.runtime.snapshot();
    assert.equal(snapshot.runs.length, 1);
    assert.equal(snapshot.agentRuns?.length, 4);
    assert.equal(snapshot.conversations.length, 1);
    assert.equal(
      f.runtime.store.runsByConversation(snapshot.conversations[0].id).length,
      1,
    );
    assert.equal(
      snapshot.conversations[0].threadId,
      f.runtime.store.run(f.id).threadId,
    );
  } finally {
    await f.close();
  }
});
test("dynamic further delegation returns to the owning agent before the coordinator", async () => {
  const f = await setup("collab nested");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const all = f.runtime.collaboration.list(f.id),
      nested = all.find((a) => a.key === "inspect-index")!;
    assert.equal(nested.status, "completed");
    assert.equal(
      all.find((a) => a.id === nested.parentId)?.key,
      "inspect-data",
    );
    assert.ok(
      all
        .filter((a) => a.relation !== "root")
        .every((a) => a.status === "completed"),
    );
  } finally {
    await f.close();
  }
});
test("a failed investigation blocks dependent writes and returns partial results without replay", async () => {
  const f = await setup("collab partial");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const all = f.runtime.collaboration.list(f.id);
    assert.equal(all.find((a) => a.key === "inspect-ui")?.status, "failed");
    assert.equal(all.find((a) => a.key === "implement")?.status, "blocked");
    await assert.rejects(readFile(path.join(f.cwd, "writes.txt")));
  } finally {
    await f.close();
  }
});
test("unsuccessful coordinator turn does not dispatch staged work", async () => {
  const f = await setup("collab reject-parent");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "failed");
    assert.ok(
      f.runtime.collaboration
        .list(f.id)
        .filter((a) => a.relation !== "root")
        .every((a) => a.status === "cancelled"),
    );
    assert.equal(f.runtime.snapshot().agentRuns?.length, 0);
  } finally {
    await f.close();
  }
});
test("whole-work pause, restart and explicit resume reconcile in-flight work and never repeat the implementation", async () => {
  const f = await setup("collab hold");
  try {
    await until(f, () =>
      f.runtime.collaboration
        .list(f.id)
        .some(
          (a) =>
            a.key === "inspect-ui" &&
            a.attempts.some((t) => t.state === "running"),
        ),
    );
    await f.runtime.command({
      type: "run.pause",
      runId: f.id,
      commandId: randomUUID(),
    });
    await until(f, () => f.runtime.store.run(f.id).status === "paused");
    assert.ok(
      !f.runtime.collaboration.list(f.id).some((a) => a.status === "running"),
    );
    await f.reopen();
    assert.equal(f.runtime.store.run(f.id).status, "paused");
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(
      !f.runtime.collaboration.list(f.id).some((a) => a.status === "running"),
    );
    await f.runtime.command({
      type: "run.resume",
      runId: f.id,
      commandId: randomUUID(),
    });
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const ui = f.runtime.collaboration
      .list(f.id)
      .find((a) => a.key === "inspect-ui")!;
    assert.equal(ui.status, "completed");
    assert.equal(ui.attempts.at(-1)?.phase, "reconcile");
    assert.equal(await readFile(path.join(f.cwd, "writes.txt"), "utf8"), "1");
  } finally {
    await f.close();
  }
});

test("overlapping write work waits for current readers instead of pretending declared file lists are isolation", async () => {
  const f = await setup("collab serial");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const events = (await readFile(path.join(f.cwd, "timeline.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const endRead = events.find(
      (e) => e.key === "inspect-data" && e.event === "end",
    );
    const startWrite = events.find(
      (e) => e.key === "inspect-ui" && e.event === "start",
    );
    assert.ok(startWrite.at >= endRead.at);
  } finally {
    await f.close();
  }
});
test("a genuine handoff transfers completion responsibility and does not rerun the former owner", async () => {
  const f = await setup("collab nested handoff");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const agents = f.runtime.collaboration.list(f.id),
      former = agents.find((a) => a.key === "inspect-data")!,
      successor = agents.find((a) => a.key === "inspect-index")!;
    assert.equal(former.attempts.length, 1);
    assert.equal(former.status, "completed");
    assert.equal(successor.relation, "handoff");
    assert.equal(successor.status, "completed");
    assert.ok(
      former.result?.evidence.every(
        (e) => e.runId === successor.executionRunId,
      ),
    );
  } finally {
    await f.close();
  }
});
test("a selected task can pause and reconcile while its peers retain their own results", async () => {
  const f = await setup("collab hold message");
  try {
    await until(f, () =>
      f.runtime.collaboration
        .messages(f.id)
        .some((m) => m.kind === "finding" && m.state === "delivered"),
    );
    const agent = f.runtime.collaboration
      .list(f.id)
      .find((a) => a.key === "inspect-ui")!;
    const c = {
      type: "agent.message" as const,
      runId: f.id,
      agentId: agent.id,
      text: "保留中文输入，核对已有结果即可",
      commandId: randomUUID(),
    };
    await f.runtime.command(c);
    await f.runtime.command(c);
    await until(f, () =>
      f.runtime.collaboration
        .messages(f.id)
        .some((m) => m.from === "user" && m.state === "delivered"),
    );
    assert.equal(
      f.runtime.collaboration
        .messages(f.id)
        .filter((m) => m.key === c.commandId).length,
      1,
    );
    await f.runtime.command({
      type: "agent.pause",
      runId: f.id,
      agentId: agent.id,
      commandId: randomUUID(),
    });
    assert.equal(f.runtime.store.run(f.id).status, "running");
    assert.equal(f.runtime.collaboration.get(agent.id).status, "paused");
    await until(
      f,
      () => f.runtime.store.run(agent.executionRunId).status === "paused",
    );
    await f.runtime.command({
      type: "agent.resume",
      runId: f.id,
      agentId: agent.id,
      commandId: randomUUID(),
    });
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    assert.equal(
      f.runtime.collaboration.list(f.id).find((a) => a.key === "inspect-data")
        ?.attempts.length,
      1,
    );
    assert.equal(
      f.runtime.collaboration.get(agent.id).attempts.at(-1)?.phase,
      "reconcile",
    );
    assert.ok(
      f.runtime.collaboration
        .messages(f.id)
        .some((m) => m.from === "user" && m.state === "acknowledged"),
    );
  } finally {
    await f.close();
  }
});
test("a delegated structured choice remains actionable and its answer returns to that task", async () => {
  const f = await setup("collab ask");
  try {
    await until(f, () =>
      f.runtime.snapshot().agentRuns!.some((r) => !!r.question),
    );
    const child = f.runtime.snapshot().agentRuns!.find((r) => !!r.question)!;
    await f.runtime.command({
      type: "run.answer",
      runId: child.id,
      questionId: child.question!.id,
      revision: child.revision,
      text: "仅正文",
      commandId: randomUUID(),
    });
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    assert.equal(f.runtime.store.inputs(child.id).at(-1)?.kind, "answer");
    assert.equal(f.runtime.collaboration.forRun(child.id)?.status, "completed");
  } finally {
    await f.close();
  }
});
test("an unknown implementation stops the family; explicit recovery reads the site and never repeats its write", async () => {
  const f = await setup("collab unknown");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "recoverable");
    assert.equal(await readFile(path.join(f.cwd, "writes.txt"), "utf8"), "1");
    await f.runtime.command({
      type: "run.resume",
      runId: f.id,
      commandId: randomUUID(),
    });
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    assert.equal(await readFile(path.join(f.cwd, "writes.txt"), "utf8"), "1");
    const writer = f.runtime.collaboration
      .list(f.id)
      .find((a) => a.key === "implement")!;
    assert.deepEqual(
      writer.attempts.map((t) => t.phase),
      ["execute", "reconcile"],
    );
  } finally {
    await f.close();
  }
});
test("a supplement received during whole-work pause stays queued without waking a child", async () => {
  const f = await setup("collab hold");
  try {
    await until(f, () =>
      f.runtime.collaboration
        .list(f.id)
        .some(
          (a) =>
            a.key === "inspect-ui" &&
            a.attempts.some((t) => t.state === "running"),
        ),
    );
    await f.runtime.command({
      type: "run.pause",
      runId: f.id,
      commandId: randomUUID(),
    });
    await until(f, () => f.runtime.store.run(f.id).status === "paused");
    const id = randomUUID();
    await f.runtime.command({
      type: "run.message",
      runId: f.id,
      text: "先保留现场，不开始新的实施",
      commandId: id,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(f.runtime.store.run(f.id).status, "paused");
    assert.equal(f.runtime.store.input(id)?.delivery, "queued");
    assert.ok(
      f.runtime.collaboration.list(f.id).every((a) => a.status !== "running"),
    );
    assert.ok(
      !f.runtime
        .snapshot()
        .agentRuns?.some((r) => ["starting", "running"].includes(r.status)),
    );
  } finally {
    await f.close();
  }
});
test("ending the paused parent settles the delegated work without discarding its records", async () => {
  const f = await setup("collab hold");
  try {
    await until(f, () =>
      f.runtime.collaboration
        .list(f.id)
        .some(
          (agent) =>
            agent.key === "inspect-ui" &&
            agent.attempts.some((attempt) => attempt.state === "running"),
        ),
    );
    await f.runtime.command({
      type: "run.pause",
      runId: f.id,
      commandId: randomUUID(),
    });
    await until(f, () => f.runtime.store.run(f.id).status === "paused");
    const paused = f.runtime.collaboration
      .list(f.id)
      .find(
        (agent) =>
          agent.relation !== "root" &&
          agent.status === "paused" &&
          agent.attempts.length > 0,
      )!;
    assert.ok(paused);
    const state = f.runtime.store.run(paused.executionRunId);
    await f.runtime.command({
      type: "run.end",
      runId: f.id,
      commandId: randomUUID(),
    });
    assert.equal(f.runtime.store.run(f.id).status, "ended");
    assert.equal(f.runtime.store.run(state.id).status, "ended");
    assert.deepEqual(
      f.runtime.collaboration.get(paused.id).attempts,
      paused.attempts,
    );
    assert.equal(f.runtime.collaboration.get(paused.id).status, "cancelled");
    await assert.rejects(
      f.runtime.command({
        type: "agent.resume",
        runId: f.id,
        agentId: paused.id,
        commandId: randomUUID(),
      }),
      /已结束/,
    );
  } finally {
    await f.close();
  }
});

test("a normally ended task missing its report is reconciled, without repeating its implementation", async () => {
  const f = await setup("collab missing");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const tasks = f.runtime.collaboration.list(f.id).filter((a) => a.parentId);
    assert.ok(tasks.every((a) => a.status === "completed"));
    assert.ok(
      tasks.every(
        (a) => a.attempts.length === 2 && a.attempts[1].phase === "reconcile",
      ),
    );
    assert.equal(await readFile(path.join(f.cwd, "writes.txt"), "utf8"), "1");
  } finally {
    await f.close();
  }
});
test("repeated absent reports exhaust the reconciliation budget and block dependent writes", async () => {
  const f = await setup("collab no-reports");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const tasks = f.runtime.collaboration.list(f.id).filter((a) => a.parentId);
    assert.ok(tasks.every((a) => a.status === "blocked"));
    assert.equal(
      tasks
        .find((a) => a.key === "inspect-ui")
        ?.attempts.filter((t) => t.phase === "reconcile").length,
      3,
    );
    await assert.rejects(readFile(path.join(f.cwd, "writes.txt")));
  } finally {
    await f.close();
  }
});

async function joinDuringCollaboration(
  runtime: Runtime,
  runId: string,
  text: string,
) {
  const conversationId = runtime.store.run(runId).conversationId!;
  const inputId = randomUUID();
  await runtime.command({
    type: "conversation.message.queue",
    commandId: inputId,
    afterRunId: runId,
    conversationId,
    text,
    draft: { text },
  });
  await runtime.command({
    type: "conversation.message.route",
    inputId,
    runId,
    action: "join",
    commandId: randomUUID(),
  });
  return inputId;
}

test("joining a waiting team invalidates unsent work before the first write", async () => {
  const f = await setup("collab named-experts");
  try {
    const { runtime, id } = f;
    const writer = () =>
      runtime.collaboration
        .list(id)
        .find((agent) => agent.key === "implement")!;
    await until(f, () => writer()?.status === "queued");
    const inputId = await joinDuringCollaboration(
      runtime,
      id,
      "Change of plan. Summarize the findings first.",
    );
    await until(f, () => runtime.store.run(id).status === "completed");
    assert.equal(writer().attempts.length, 0);
    assert.equal(runtime.store.run(id).revision, 2);
    assert.equal(runtime.store.input(inputId)?.delivery, "delivered");
    assert.equal(runtime.store.pendingRunningMessage(inputId), null);
    assert.equal(
      await readFile(path.join(f.cwd, "search.mjs"), "utf8"),
      "export const normalized = false;\n",
    );
    await assert.rejects(readFile(path.join(f.cwd, "writes.txt")), {
      code: "ENOENT",
    });
  } finally {
    await f.close();
  }
});

test("a joined instruction reaches the coordinator even when separate replies originally ended the turn", async () => {
  const f = await setup("direct-expert-fixture baseline");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const conversationId = f.runtime.store.run(f.id).conversationId!;
    await f.runtime.command({
      type: "conversation.experts.add",
      conversationId,
      roleIds: ["research", "verification"],
    });
    const text =
      "inline-expert-fixture separate-only share-finding @调研专家 和 @验收专家 分别回答即可。";
    const { runId } = await f.runtime.command({
      type: "conversation.message",
      conversationId,
      text,
      commandId: randomUUID(),
      roleMentions: [
        inlineAddress(text, "research", "@调研专家"),
        inlineAddress(text, "verification", "@验收专家"),
      ],
    });
    const id = runId!;
    await until(f, () =>
      f.runtime.collaboration
        .messages(id)
        .some((message) => !!message.publicAt),
    );
    const inputId = await joinDuringCollaboration(
      f.runtime,
      id,
      "把两种思路合并成一份建议。",
    );
    await until(f, () => f.runtime.store.run(id).status === "completed");
    for (const restart of [false, true]) {
      if (restart) await f.reopen();
      assert.equal(f.runtime.store.input(inputId)?.delivery, "delivered");
      assert.equal(f.runtime.store.pendingRunningMessage(inputId), null);
      assert.equal(f.runtime.store.run(id).revision, 2);
      assert.equal(
        f.runtime.store.inputs(id).filter((input) => input.id === inputId)
          .length,
        1,
      );
    }
  } finally {
    await f.close();
  }
});

test("restart exposes a previously stranded adjustment on a completed collaboration without replay", async () => {
  const f = await setup("collab");
  try {
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const id = randomUUID(),
      text = "只整理剩余意见";
    f.runtime.store.putPendingRunningMessage({
      id,
      text,
      draft: { text },
      afterRunId: f.id,
      state: "adjustment-waiting",
      createdAt: new Date().toISOString(),
    });
    await f.reopen();
    assert.equal(
      f.runtime.store.pendingRunningMessage(id)?.state,
      "adjustment-ended",
    );
    assert.equal(f.runtime.store.run(f.id).status, "completed");
    assert.equal(f.runtime.store.input(id), null);
    assert.equal(await readFile(path.join(f.cwd, "writes.txt"), "utf8"), "1");
  } finally {
    await f.close();
  }
});

test("directed notes appear only in the recipient's native frame and receipts match whole messages", async (t) => {
  const rpc = t.mock.method(CodexRPC.prototype, "request");
  const f = await setup("collab named-experts");
  try {
    const target = () =>
      f.runtime.collaboration.list(f.id).find((a) => a.key === "implement");
    await until(f, () => target()?.status === "queued");
    const id = target()!.id;
    const marker = randomUUID();
    const notes = Array.from(
      { length: 14 },
      (_, index) =>
        marker +
        index +
        (index === 0 || index === 13 ? "花".repeat(10000) + "🌼" : ""),
    );
    await Promise.all(
      notes.map((text) =>
        f.runtime.command({
          type: "agent.message",
          agentId: id,
          runId: f.id,
          text,
          commandId: randomUUID(),
        }),
      ),
    );
    await until(f, () => f.runtime.store.run(f.id).status === "completed");
    const mail = f.runtime.collaboration
      .messages(f.id)
      .filter((m) => m.from === "user");
    assert.deepEqual(
      mail.map((m) => m.text),
      notes,
    );
    const recipients: string[] = [];
    const interjections: string[] = [];
    for (const {
      arguments: [method, params],
    } of rpc.mock.calls) {
      if (method === "turn/steer") {
        const { input, clientUserMessageId, expectedTurnId } = params as {
          input: { text: string }[];
          clientUserMessageId: string;
          expectedTurnId: string;
        };
        if (input[0].text.includes(marker)) {
          assert.equal(expectedTurnId, target()!.attempts[0].turnId);
          assert.ok(input[0].text.includes(notes[0]));
          interjections.push(clientUserMessageId);
        }
        continue;
      }
      if (method !== "turn/start") continue;
      const text = (params as { input: { text: string }[] }).input[0].text;
      const frame = JSON.parse(text.slice(text.indexOf("{")));
      if (frame.collaboration?.agentId !== id) {
        assert.ok(
          !text.includes(marker),
          "unrelated task or coordinator received a directed note",
        );
        continue;
      }
      recipients.push(frame.collaboration.agentId);
      assert.equal(frame.collaboration.olderUndelivered, 1);
      assert.deepEqual(
        frame.collaboration.mailbox.map((m: { text: string }) => m.text),
        notes.slice(1),
      );
      assert.ok(!text.includes(notes[0]));
    }
    assert.deepEqual(recipients, [id]);
    // A later pump may deliver the omitted note via a separate native interjection.
    assert.deepEqual(
      interjections,
      mail[0].state === "queued" ? [] : [mail[0].id],
    );
    assert.equal(
      mail[0].deliveredTurnId,
      interjections.length ? target()!.attempts[0].turnId : undefined,
    );
    assert.ok(
      mail
        .slice(1)
        .every(
          (m) =>
            m.state === "acknowledged" &&
            m.deliveredTurnId === target()!.attempts[0].turnId,
        ),
    );
  } finally {
    await f.close();
  }
});

test("an independent queued request keeps the active plan intact and starts exactly once after delivery", async () => {
  const f = await setup("collab named-experts");
  try {
    const { runtime, id } = f;
    const conversationId = runtime.store.run(id).conversationId!;
    await until(f, () =>
      runtime.collaboration
        .list(id)
        .some((a) => a.key === "implement" && a.status === "queued"),
    );
    const text = "direct-expert-fixture baseline";
    const commandId = randomUUID();
    await runtime.command({
      type: "conversation.message.queue",
      conversationId,
      afterRunId: id,
      commandId,
      text,
      draft: { text },
    });
    await until(f, () =>
      runtime.store
        .runsByConversation(conversationId)
        .some(
          (r) => r.id !== id && r.goal === text && r.status === "completed",
        ),
    );
    assert.equal(runtime.store.run(id).revision, 1);
    assert.equal(runtime.store.run(id).status, "completed");
    assert.equal(await readFile(path.join(f.cwd, "writes.txt"), "utf8"), "1");
    assert.equal(
      runtime.store
        .runsByConversation(conversationId)
        .filter((r) => r.goal === text).length,
      1,
    );
  } finally {
    await f.close();
  }
});
