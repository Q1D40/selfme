import test from "node:test";
import assert from "node:assert/strict";
import { approvalPresentation } from "../packages/contracts/src/approval.ts";
import {
  approvalChoices,
  buildPrompt,
} from "../packages/engine/src/prompts.ts";
import { ApprovalCard } from "../apps/studio/src/ApprovalCard.tsx";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  PendingPrompt,
  Run,
} from "../packages/contracts/src/contracts.ts";

const describe = (
  id: string,
  label: string,
  kind: "once" | "session" | "persistent" = "persistent",
  source = "Grok Build",
  call: Record<string, unknown> = {},
) =>
  approvalPresentation(
    { kind, label, detail: label, nativeOptionId: id },
    source,
    call,
  );

test("native Grok scopes distinguish project-persistent tools and native command patterns without inventing a narrower rule", () => {
  const broad = describe(
    "always-allow",
    "always allow",
    "persistent",
    "Grok Build",
    { rawInput: { variant: "Bash", command: "node --test" } },
  );
  assert.equal(broad.label, "以后允许此工具");
  assert.equal(broad.scopeText, "工具：Bash");
  assert.match(broad.detail, /当前项目.*跨会话/);
  assert.ok(
    !broad.scopeText.includes("node --test"),
    "the current command cannot be presented as a broad tool grant's matching rule",
  );
  const narrow = describe(
    "allow-always-command",
    "Always allow: cargo test",
    "persistent",
    "Grok Build",
    {
      _selfmeOptionMeta: { prompt_prefix: "Always allow:" },
      rawInput: { command: "cargo test --workspace" },
    },
  );
  assert.equal(narrow.label, "记住此命令规则");
  assert.equal(narrow.scopeText, "命令规则：cargo test");
  assert.equal(narrow.nativeLabel, "Always allow: cargo test");
});

test("Grok edit-session permission is never described as a persistent grant, including legacy records", () => {
  const current = describe(
    "allow-edits-session",
    "Yes, allow all edits during this session",
  );
  assert.equal(current.kind, "session");
  assert.equal(current.label, "本会话允许文件修改");
  assert.match(current.detail, /关闭会话后不保留/);
  const legacy = approvalPresentation(
    {
      kind: "persistent",
      label: "Yes, allow all edits during this session",
      detail: "",
      rule: {
        optionId: "allow-edits-session",
        scope: "Yes, allow all edits during this session",
      },
    },
    "Grok Build",
  );
  assert.equal(legacy.kind, "session");
});

test("native MCP scopes name the actual tool or server and Antigravity session grants stay separate from saved grants", () => {
  const tool = describe(
    "allow-always-mcp",
    "Always allow: Read Note",
    "persistent",
    "Grok Build",
    {
      _selfmeOptionMeta: {
        tool_name: "notes__read_note",
        server_prefix: "notes",
      },
    },
  );
  assert.equal(tool.scopeText, "工具：notes__read_note");
  assert.equal(tool.label, "以后允许此工具");
  const server = describe(
    "proceed_always_server",
    'Allow all "github" server tools for this session',
    "session",
    "Antigravity CLI",
  );
  assert.equal(server.label, "本会话允许此服务的全部工具");
  assert.match(server.detail, /github/);
  assert.equal(server.scopeText, "服务的全部工具：github");
  const session = describe(
    "proceed_always_tool",
    'Allow tool "read_note" for this session',
    "session",
    "Antigravity CLI",
  );
  const saved = describe(
    "proceed_always_and_save",
    'Allow tool "read_note" for all future sessions',
    "persistent",
    "Antigravity CLI",
  );
  assert.equal(session.label, "本会话允许此工具");
  assert.equal(saved.label, "以后允许此工具");
  assert.equal(saved.scopeText, "工具：read_note");
  for (const [id, kind] of [
    ["proceed_always_tool", "session"],
    ["proceed_always_and_save", "persistent"],
  ] as const) {
    const named = describe(
      id,
      'Allow tool "server-info" for this session',
      kind,
      "Antigravity CLI",
    );
    assert.equal(
      named.scopeText,
      "工具：server-info",
      "words in a tool name cannot turn a tool grant into a whole-server grant",
    );
    assert.ok(!named.label.includes("全部工具"));
  }
  assert.equal(
    approvalPresentation(saved, "Antigravity CLI").scopeText,
    saved.scopeText,
    "rendering without native context retains the exact scope",
  );
});

test("file and domain scopes preserve their target and unknown scopes retain the original native statement", () => {
  const file = describe(
    "proceed_always_and_save",
    "Allow for this file in all future sessions",
    "persistent",
    "Antigravity CLI",
    { locations: [{ path: "/project/a.ts" }] },
  );
  assert.equal(file.label, "以后允许此文件");
  assert.equal(file.scopeText, "文件：/project/a.ts");
  const domain = describe(
    "allow-always-domain",
    "Yes, always allow docs.example.test for this project",
  );
  assert.equal(domain.scopeText, "域名：docs.example.test");
  const unknown = describe(
    "future-scope",
    "Grant carefully delimited custom access",
  );
  assert.equal(unknown.label, "以后允许");
  assert.equal(
    unknown.scopeText,
    "原生范围：Grant carefully delimited custom access",
  );
});

test("localized presentation preserves the original native decision object and does not alter Codex choices or plan approval", () => {
  const native = {
    nativeApproval: {
      id: "always-allow",
      kind: "persistent",
      label: "always allow",
      detail: "always allow",
    },
  };
  const choices = approvalChoices({
    id: 1,
    method: "item/tool/requestApproval",
    params: { source: "Grok Build", availableDecisions: [native] },
  });
  assert.equal(choices[0].label, "以后允许此工具");
  assert.equal(choices[0].native, native);
  assert.equal(native.nativeApproval.label, "always allow");
  const codex = {
    kind: "persistent" as const,
    label: "记住此命令规则",
    detail: "现有规则",
    rule: ["npm", "test"],
  };
  assert.equal(approvalPresentation(codex, "Codex"), codex);
  const plan = {
    kind: "once" as const,
    label: "继续执行",
    detail: "批准当前计划",
    nativeOptionId: "approved",
  };
  assert.equal(approvalPresentation(plan, "Grok Build"), plan);
});

test("existing pending Grok approvals render in Chinese without exposing internal ids as matching rules", () => {
  const prompt: PendingPrompt = {
    id: "legacy",
    kind: "command",
    title: "允许执行这项操作？",
    source: "Grok Build",
    detail: "",
    revision: 1,
    turnId: "turn",
    choices: [
      {
        key: "always",
        kind: "persistent",
        label: "always allow",
        detail: "always allow",
        rule: { optionId: "always-allow", scope: "always allow" },
      },
      { key: "once", kind: "once", label: "allow once", detail: "allow once" },
    ],
  };
  const markup = renderToStaticMarkup(
    createElement(ApprovalCard, { prompt, busy: false, onAnswer() {} }),
  );
  assert.match(markup, /以后允许此工具/);
  assert.match(markup, /仅本次/);
  assert.doesNotMatch(markup, /always allow|allow once/);
  const session = {
    ...prompt,
    choices: [
      {
        ...prompt.choices![0],
        rule: {
          optionId: "allow-edits-session",
          scope: "Yes, allow all edits during this session",
        },
      },
    ],
  };
  const sessionMarkup = renderToStaticMarkup(
    createElement(ApprovalCard, {
      prompt: session,
      busy: false,
      onAnswer() {},
    }),
  );
  assert.match(sessionMarkup, /本会话允许文件修改/);
  assert.doesNotMatch(sessionMarkup, /activity-approval-rule|跨会话/);
});

test("Qwen native plan approval modes describe the actual session authority", () => {
  const plan = describe(
    "acceptEdits",
    "Yes, and auto-accept edits",
    "persistent",
    "Qwen Code",
  );
  assert.equal(plan.label, "继续并接受编辑");
  assert.equal(plan.kind, "session");
  assert.equal(plan.scopeText, "本会话：接受编辑");
  assert.equal(
    describe("yolo", "Yes, and bypass permissions", "persistent", "Qwen Code")
      .scopeText,
    "本会话：完全访问",
  );
  assert.equal(
    describe("default", "Yes, and manually approve edits", "once", "Qwen Code")
      .label,
    "按计划继续",
  );
  assert.equal(
    describe("plan", "No, keep planning", "once", "Qwen Code").kind,
    "decline",
  );
});

test("Kimi plan alternatives and both native exits stay distinct in the shared approval card", () => {
  const options = [
    ["plan_opt_0", "先实现课程管理", "once"],
    ["plan_opt_1", "先实现教学流程", "once"],
    ["plan_revise", "Revise", "decline"],
    ["plan_reject_and_exit", "Reject and Exit", "decline"],
  ] as const;
  const run: Run = {
    id: "plan",
    toolId: "kimi",
    projectId: "project",
    goal: "教学系统",
    revision: 1,
    status: "running",
    threadId: "kimi:session_plan",
    turnId: "turn",
    createdAt: "2026-11-13T00:00:00.000Z",
    updatedAt: "2026-11-13T00:00:00.000Z",
    summary: "",
    error: null,
    continuationCount: 0,
    emptyContinuations: 0,
    question: null,
    prompts: [],
    handoff: null,
  };
  const prompt = buildPrompt(
    {
      id: "plan",
      method: "item/tool/requestApproval",
      params: {
        source: "Kimi Code",
        reason: "按这份计划继续？",
        detail: "实施计划正文",
        availableDecisions: options.map(([id, label, kind]) => ({
          nativeApproval: { id, label, kind, detail: label },
        })),
      },
    },
    run,
  )!;
  assert.equal(prompt.title, "确认执行计划");
  assert.equal(prompt.summary, "");
  assert.equal(prompt.detail, "实施计划正文");
  assert.equal(prompt.choices![0].detail, "");
  assert.equal(prompt.choices![1].detail, "");
  const html = renderToStaticMarkup(
    createElement(ApprovalCard, { prompt, busy: false, onAnswer: () => {} }),
  );
  for (const text of [
    "先实现课程管理",
    "先实现教学流程",
    "调整计划",
    "放弃此计划",
    "继续方式",
    "实施计划正文",
  ])
    assert.ok(html.includes(text));
  assert.ok(!html.includes("仅本次"));
  assert.equal(html.split("先实现课程管理").length - 1, 1);
  assert.equal(html.split("先实现教学流程").length - 1, 1);
  assert.ok(!html.includes("按这份计划继续？"));
  const scoped = approvalPresentation(
    {
      kind: "persistent",
      label: "Approve for this session",
      detail: "",
      nativeOptionId: "approve_always",
    },
    "Kimi Code",
  );
  assert.equal(scoped.kind, "session");
  assert.equal(scoped.label, "本会话");
});
