import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentCollaboration } from "../apps/studio/src/AgentCollaboration.tsx";
import { Markdown } from "../apps/studio/src/components.tsx";
import { delegatedReplyItems } from "../apps/studio/src/conversation-activity-model.ts";
import type { WorkItem } from "../packages/contracts/src/contracts.ts";
import type {
  AgentMessage,
  HarnessAgent,
} from "../packages/contracts/src/collaboration.ts";
import {
  agentRoles,
  resolveAgentRole,
} from "../packages/contracts/src/agent-roles.ts";
import {
  collaborationOverview,
  openQuestions,
  proposedChanges,
  taskExchange,
  taskOutcome,
  visibleMessages,
} from "../apps/studio/src/collaboration-review.ts";
import { testRun } from "./fixtures/tasks.ts";
import { collaborationProgress } from "../packages/contracts/src/collaboration.ts";

test("role mentions in assistant Markdown share the composer highlight and preserve literal code and links", () => {
  const markup = renderToStaticMarkup(
    createElement(Markdown, {
      text: "请 **@调研专家** 和 @Verification expert 看 `@调研专家`，或参考 [@调研专家](https://example.com)。邮箱 notes@Verification expert。",
      mentionRoles: [
        { id: "research", name: "调研专家" },
        { id: "verification", name: "验收专家" },
      ],
    }),
  );
  assert.match(
    markup,
    /<strong><mark class="inline-role-mention" data-role-mention="research">@调研专家<\/mark><\/strong>/,
  );
  assert.match(
    markup,
    /<mark class="inline-role-mention" data-role-mention="verification">@Verification expert<\/mark>/,
  );
  assert.match(markup, /<code>@调研专家<\/code>/);
  assert.match(markup, /<a[^>]*>@调研专家<\/a>/);
  assert.equal(markup.match(/data-role-mention=/g)?.length, 2);
});

test("assistant bold names and assignment labels highlight only known participants", () => {
  const research = { id: "research", name: "调研专家" };
  const verification = { id: "verification", name: "验收专家" };
  const markup = renderToStaticMarkup(
    createElement(Markdown, {
      text: "- **调研专家**：检查场景。\n- 调研专家：比较两个方案。\n- **验收专家**尚未参加。\n- `调研专家：`是示例。",
      mentionRoles: [research, verification],
      mentionParticipants: [research],
    }),
  );
  assert.equal(markup.match(/data-role-mention="research"/g)?.length, 2);
  assert.match(markup, /<strong>验收专家<\/strong>/);
  assert.match(markup, /<code>调研专家：<\/code>/);
});

test("delegated history shows the chosen output and preserves a direct source without repeating progress commentary", () => {
  const item = (id: string, turnId: string, text: string): WorkItem => ({
    runId: "child",
    id,
    turnId,
    type: "agentMessage",
    status: "completed",
    text,
    command: null,
    cwd: "/project",
    exitCode: null,
    details: "{}",
    createdAt: new Date().toISOString(),
    totalLength: text.length,
    truncated: false,
  });
  const items = [
    item("progress", "first", "Let me inspect."),
    item("draft", "first", "此前草案"),
    item("result", "second", "最终观点"),
  ];
  assert.deepEqual(
    delegatedReplyItems(items, undefined, "second").map(({ id }) => id),
    ["result"],
  );
  assert.deepEqual(
    delegatedReplyItems(items, "result", undefined, "progress").map(
      ({ id }) => id,
    ),
    ["progress", "result"],
  );
  assert.deepEqual(delegatedReplyItems(items), []);
});

function delegation() {
  const owner = testRun({ status: "running", conversationId: "chat" });
  const makeTask = (
    key: string,
    title: string,
    status: HarnessAgent["status"],
    dependsOn: string[] = [],
  ): HarnessAgent => ({
    id: key,
    key,
    title,
    status,
    dependsOn,
    task: title,
    verification: "Check results",
    parentId: key === "owner" ? null : "owner",
    rootRunId: owner.id,
    executionRunId: key === "owner" ? owner.id : "run-" + key,
    relation: key === "owner" ? "root" : "delegate",
    access: "read",
    phase: "execute",
    revision: 1,
    parentRevision: 1,
    sources: [],
    attempts: [],
    createdAt: owner.createdAt,
    updatedAt: owner.updatedAt,
    proposalTurnId: owner.turnId!,
    proposalHash: key,
    basis: {
      runRevision: 1,
      projectRevision: 1,
      projectId: owner.projectId,
      conversationId: owner.conversationId!,
      cwd: "/project",
      executionEpoch: 0,
      toolId: "codex",
      configurationHash: "config",
      permissionHash: "policy",
      capabilityRevision: 1,
    },
  });
  const active = [
    makeTask("search", "核对数据与搜索", "running"),
    makeTask("sort", "核对排序", "running"),
  ];
  owner.collaboration = {
    rootAgentId: "owner",
    messages: [],
    paused: false,
    agents: [
      makeTask("owner", "协调", "waiting"),
      ...active,
      makeTask("summary", "汇总", "queued", ["search", "sort"]),
    ],
  };
  const agentRuns = active.map(({ id, executionRunId, access }) =>
    testRun({
      id: executionRunId,
      agent: { id, rootRunId: owner.id, access },
      status: "running",
      conversationId: owner.conversationId,
      projectId: owner.projectId,
    }),
  );
  return { owner, agentRuns };
}

test("a late handoff stays under its parent and the assistant is never counted as another expert", () => {
  const { owner, agentRuns } = delegation();
  const view = owner.collaboration!;
  const [root, first] = view.agents;
  const roles = agentRoles(null);
  root.role = resolveAgentRole(roles.assistant, "codex");
  const expert = resolveAgentRole(roles.experts[0], "codex");
  const successor: HarnessAgent = {
    ...first,
    id: "child",
    key: "child",
    executionRunId: "child-run",
    title: "补查缺失记录",
    parentId: first.id,
    relation: "handoff",
    role: expert,
    status: "failed",
    reason: "没有完整记录",
    result: {
      agentId: "child",
      attemptId: "last",
      outcome: "failed",
      summary: "没有完整记录",
      evidence: [],
    },
  };
  view.agents.push(successor);
  const state = collaborationOverview(view);
  assert.deepEqual(
    state.tasks.map((t) => t.id),
    ["search", "child", "sort", "summary"],
  );
  assert.equal(state.depth.get("child"), 1);
  assert.equal(state.jobs.length, 3);
  assert.deepEqual([...state.experts], [expert.id]);
  assert.deepEqual(state.nestedIssues, [successor]);
  assert.equal(state.done.length, 0);
  const html = renderToStaticMarkup(
    createElement(AgentCollaboration, {
      owner,
      executions: agentRuns,
      busy: false,
      readOnly: false,
      onCommand: async () => {},
      renderExecution: () => null,
    }),
  );
  assert.match(html, /补查缺失记录/);
  assert.ok(html.indexOf("核对数据与搜索") < html.indexOf("补查缺失记录"));
  assert.ok(html.indexOf("补查缺失记录") < html.indexOf("核对排序"));
  root.role = expert;
  assert.deepEqual([...collaborationOverview(view).experts], [expert.id]);
});

test("publishing a progress note does not imply delivery or agreement on a quoted finding", () => {
  const message: AgentMessage = {
    id: "m",
    key: "m",
    rootRunId: "run",
    from: "sort",
    to: "owner",
    intendedRecipientId: "search",
    responseTo: {
      agentId: "search",
      messageId: "finding",
      quote: "缺少基准",
      decision: "unresolved",
    },
    kind: "feedback",
    text: "暂时无法复核",
    basisRevision: 2,
    state: "recorded",
    createdAt: "2026-01-01T00:00:00Z",
  };
  const pending: AgentMessage = {
    ...message,
    state: "queued",
    publicUpdate: "复核中",
    publicAt: message.createdAt,
  };
  const visible = visibleMessages([
    pending,
    { ...message, state: "cancelled" },
    { ...message, state: "queued" },
  ]);
  assert.deepEqual(visible, [pending]);
  assert.deepEqual(taskExchange("sort", visible), [pending]);
  assert.deepEqual(taskExchange("search", visible), []);
  assert.deepEqual(taskExchange("owner", visible), []);
  assert.deepEqual(openQuestions(visible), []);
  assert.deepEqual(taskExchange("search", [message]), [message]);
  const resolved: AgentMessage = {
    ...message,
    id: "resolution",
    responseTo: { ...message.responseTo!, decision: "changed" },
  };
  assert.deepEqual(
    openQuestions([
      message,
      { ...resolved, basisRevision: 3 },
      {
        ...resolved,
        responseTo: { ...resolved.responseTo!, quote: "数据完整" },
      },
    ]),
    [message],
  );
  assert.deepEqual(openQuestions([message, resolved]), []);
});

test("conflict links resolve the latest recorded change at the exact working path and disappear during recovery", () => {
  const {
    owner,
    agentRuns: [run],
  } = delegation();
  const task = owner.collaboration!.agents[1];
  task.workspace = {
    root: "C:/jobs",
    rootIdentity: "r",
    workingIdentity: "w",
    directoryIdentity: "d",
    directory: "C:/jobs/t",
    fingerprint: "f",
    omitted: 0,
    priorDeliveries: [],
    status: "conflict",
  };
  task.outputFiles = ["one/note.txt", "two/note.txt", "missing/note.txt"];
  const change = (id: string, paths: string[]): WorkItem => ({
    id,
    runId: run.id,
    turnId: "turn",
    type: "fileChange",
    status: "completed",
    command: null,
    cwd: "C:/jobs/t/working",
    text: "",
    exitCode: null,
    totalLength: 0,
    truncated: false,
    createdAt: owner.createdAt,
    details: JSON.stringify({
      changes: paths.map((path) => ({
        kind: { type: "update" },
        path,
        diff: "@@ -1 +1 @@\n-old\n+new",
      })),
    }),
  });
  const one = String.raw`C:\jobs\t\working\one\note.txt`;
  run.items = [
    change("both", [one, "two/note.txt"]),
    change("new", [one]),
    change("unrelated", ["C:/jobs/other/working/missing/note.txt"]),
  ];
  const links = proposedChanges(task, run);
  assert.equal(links.get("one/note.txt")?.id, "new");
  assert.equal(links.get("two/note.txt")?.id, "both");
  assert.ok(!links.has("missing/note.txt"));
  task.workspace.status = "recoveryRequired";
  assert.equal(taskOutcome(task), "recoveryRequired");
  assert.equal(proposedChanges(task, run).size, 0);
});

test("collaboration is one optional disclosure, with task controls instead of a required role setup", () => {
  const { owner, agentRuns } = delegation();
  const markup = renderToStaticMarkup(
    createElement(AgentCollaboration, {
      owner,
      executions: agentRuns,
      busy: false,
      readOnly: false,
      onCommand: async () => {},
      renderExecution: () => null,
    }),
  );
  assert.match(markup, /2 项工作进行中/);
  assert.match(markup, /核对数据与搜索/);
  assert.match(markup, /等待前置工作/);
  assert.match(markup, /aria-label="补充这项工作"/);
  assert.match(markup, /aria-label="暂停这项工作"/);
  assert.doesNotMatch(markup, /配置智能体|选择角色|拓扑/);
});
test("delegated permission choices are rendered outside the collapsed task process", () => {
  const { owner, agentRuns } = delegation(),
    child = agentRuns[0];
  child.prompts = [
    {
      id: "approval",
      title: "核对搜索改进",
      kind: "command",
      detail: "node checks.mjs",
      summary: "运行检查",
      turnId: child.turnId!,
      revision: child.revision,
      choices: [
        {
          key: "accept",
          kind: "once",
          label: "仅本次",
          detail: "只允许本次检查",
        },
        { key: "decline", kind: "decline", label: "不允许", detail: "不运行" },
      ],
    },
  ];
  const markup = renderToStaticMarkup(
    createElement(AgentCollaboration, {
      owner,
      executions: agentRuns,
      busy: false,
      readOnly: false,
      onCommand: async () => {},
      renderExecution: () => null,
    }),
  );
  assert.match(markup, /等待许可/);
  const request = markup.indexOf('class="agent-task-request"');
  assert.ok(request > markup.indexOf("</details>"));
  assert.match(markup.slice(request), /许可范围|仅本次/);
  assert.match(markup.slice(request), /核对搜索改进/);
  assert.match(markup, /1 项待你确认 · 另有 1 项工作进行中/);
});
test("the public work state stops spinning when only a delegated permission remains", () => {
  const { owner, agentRuns } = delegation(),
    child = agentRuns[0];
  agentRuns[1].status = "completed";
  owner.collaboration!.agents.find(
    (a) => a.executionRunId === agentRuns[1].id,
  )!.status = "completed";
  child.prompts = [
    {
      id: "approval",
      kind: "command",
      title: "运行检查",
      detail: "node check.mjs",
      turnId: child.turnId!,
      revision: child.revision,
    },
  ];
  const progress = collaborationProgress(
    owner.collaboration!,
    agentRuns,
    owner,
  );
  assert.equal(progress.state, "input");
  assert.equal(progress.working, 0);
});

function renderDelegation({ owner, agentRuns }: ReturnType<typeof delegation>) {
  return renderToStaticMarkup(
    createElement(AgentCollaboration, {
      owner,
      executions: agentRuns,
      busy: false,
      readOnly: false,
      onCommand: async () => {},
      renderExecution: () => null,
    }),
  );
}
test("an uncertain member offers only valid resumption and a single explanation of the pause", () => {
  const d = delegation();
  const v = d.owner.collaboration!;
  const a = v.agents[1];
  v.agents = [v.agents[0], a];
  a.status = "uncertain";
  a.phase = "reconcile";
  a.reason = "已有改动保留，接续先核对在途结果。";
  d.agentRuns[0].status = "recoverable";
  d.owner.status = "recoverable";
  const html = renderDelegation(d);
  assert.doesNotMatch(html, /暂停这项工作/);
  assert.match(
    html,
    /<button[^>]*disabled[^>]*接续这项工作[^>]*请先接续整体工作/,
  );
  assert.match(html, /已有改动保留/);
  assert.doesNotMatch(html, /先核对已有现场/);
  d.owner.status = "running";
  assert.match(
    renderDelegation(d),
    /<button(?![^>]*disabled)[^>]*接续这项工作/,
  );
  d.agentRuns[0].status = "pausing";
  assert.match(renderDelegation(d), /<button[^>]*disabled[^>]*接续这项工作/);
});
test("receipt summary keeps an undelivered supplement visible after a later read receipt", () => {
  const d = delegation(),
    v = d.owner.collaboration!,
    a = v.agents[1];
  const message: AgentMessage = {
    id: "one",
    rootRunId: d.owner.id,
    key: "one",
    from: "user",
    to: a.id,
    kind: "instruction",
    text: "follow-up",
    basisRevision: 1,
    state: "queued",
    createdAt: d.owner.createdAt,
  };
  v.messages = [
    message,
    { ...message, id: "two", key: "two", state: "acknowledged" },
  ];
  assert.match(renderDelegation(d), /1 条补充等待送达/);
  a.status = "completed";
  assert.match(renderDelegation(d), /1 条补充未送达/);
  assert.doesNotMatch(renderDelegation(d), /补充已读|等待接入/);
  message.state = "cancelled";
  assert.match(renderDelegation(d), /补充已读/);
});
test("prerequisites already visible do not need an empty disclosure and replies count as replies", () => {
  const d = delegation(),
    v = d.owner.collaboration!;
  const html = renderDelegation(d);
  const row = html.split('data-agent-id="summary"')[1];
  assert.match(row, /等待 核对数据与搜索、核对排序/);
  assert.doesNotMatch(row, /查看过程/);
  v.agents = v.agents.slice(0, 3);
  for (const t of v.agents.slice(1)) {
    t.status = "completed";
    t.resultKind = "reply";
  }
  for (const r of d.agentRuns) r.status = "completed";
  assert.match(renderDelegation(d), /已收到 2 份答复/);
});
