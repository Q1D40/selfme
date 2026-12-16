import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentCollaboration } from "../apps/studio/src/AgentCollaboration.tsx";
import { Markdown } from "../apps/studio/src/components.tsx";
import { delegatedReplyItems } from "../apps/studio/src/conversation-activity-model.ts";
import type { WorkItem } from "../packages/contracts/src/contracts.ts";
import type { HarnessAgent } from "../packages/contracts/src/collaboration.ts";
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
