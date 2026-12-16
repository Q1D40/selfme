import { test } from "node:test";
import assert from "node:assert/strict";
import { projectAccessDefaults } from "../packages/engine/src/codex/access.ts";
import {
  approvalChoices,
  buildPrompt,
  validatePromptContent,
} from "../packages/engine/src/prompts.ts";
import { formFields } from "../packages/contracts/src/elicitation.ts";
import { activityFor } from "../packages/engine/src/progress.ts";
import type { Run, WorkItem } from "../packages/contracts/src/contracts.ts";

const run: Run = {
  id: "run",
  projectId: "project",
  goal: "目标",
  revision: 1,
  status: "running",
  threadId: "thread",
  turnId: "turn",
  createdAt: "2026-10-27T00:00:00.000Z",
  updatedAt: "2026-10-27T00:00:02.000Z",
  summary: "",
  error: null,
  continuationCount: 0,
  emptyContinuations: 0,
  question: null,
  prompts: [],
  handoff: null,
};
test("delegated writers cannot broaden their effective approval mode from a native dialog", () => {
  const parent: Run = {
    ...run,
    permissionSnapshot: {
      selection: "full-access",
      policy: {
        sandbox: { type: "externalSandbox" },
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
      },
    },
  };
  const writer: Run = {
    ...parent,
    agent: { id: "writer", rootRunId: parent.id, access: "write" },
  };
  for (const [source, optionIds] of [
    ["Qwen Code", ["default", "acceptEdits", "yolo", "plan"]],
    ["Grok Build", ["allow-once", "allow-edits-session", "reject-once"]],
  ] as const) {
    const request = {
      id: 1,
      method: "item/tool/requestApproval",
      params: {
        source,
        availableDecisions: optionIds.map((id) => ({
          nativeApproval: {
            id,
            label: id,
            detail: id,
            kind: id === optionIds.at(-1) ? "decline" : "once",
          },
        })),
      },
    };
    assert.equal(
      buildPrompt(request, parent)?.choices?.length,
      optionIds.length,
    );
    assert.deepEqual(
      buildPrompt(request, writer)?.choices?.map((choice) => choice.key),
      ["0", String(optionIds.length - 1)],
    );
  }
});
test("只填补缺省权限，保留用户显式只读、审批策略及命名权限配置", () => {
  assert.deepEqual(
    projectAccessDefaults({ sandbox_mode: null, approval_policy: null }),
    { sandbox: "workspace-write", approvalPolicy: "on-request" },
  );
  assert.deepEqual(
    projectAccessDefaults({
      sandbox_mode: "read-only",
      approval_policy: "never",
    }),
    {},
  );
  assert.deepEqual(
    projectAccessDefaults({
      default_permissions: "my-profile",
      approval_policy: "on-request",
    }),
    {},
  );
  assert.deepEqual(
    projectAccessDefaults({
      sandbox_mode: "workspace-write",
      approval_policy: { granular: { sandbox_approval: false } },
    }),
    {},
  );
});
test("授权描述保留完整命令与原因，选项只能来自原生请求", () => {
  const amendment = {
    acceptWithExecpolicyAmendment: { execpolicy_amendment: ["npm", "test"] },
  };
  const request = {
    id: 1,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "thread",
      turnId: "turn",
      command: "npm test " + "long-argument ".repeat(100),
      cwd: "/project",
      reason: "运行项目测试以核对变化。",
      availableDecisions: ["accept", amendment, "decline"],
    },
  };
  const prompt = buildPrompt(request, run)!;
  assert.equal(prompt.command, request.params.command);
  assert.equal(prompt.summary, request.params.reason);
  assert.equal(prompt.choices?.[1].label, "记住此命令规则");
  assert.deepEqual(approvalChoices(request)[1].native, amendment);
  assert.equal(prompt.options?.includes("acceptForSession"), false);
});
test("浏览器请求显示操作目的，保留带名称的标准枚举选项", () => {
  const schema = {
    type: "object",
    properties: {
      access: {
        type: "string",
        title: "范围",
        oneOf: [
          { const: "once", title: "仅这一次" },
          { const: "session", title: "本次会话" },
        ],
      },
    },
    required: ["access"],
    additionalProperties: false,
  };
  const item = {
    details: JSON.stringify({
      server: "cua_repl",
      arguments: { title: "核对本机页面显示" },
    }),
  } as WorkItem;
  const prompt = buildPrompt(
    {
      id: 1,
      method: "mcpServer/elicitation/request",
      params: {
        threadId: "thread",
        turnId: "turn",
        mode: "form",
        serverName: "cua_repl",
        message: "请求界面访问许可",
        requestedSchema: schema,
      },
    },
    run,
    item,
  )!;
  assert.equal(prompt.title, "界面操作需要你确认");
  assert.equal(prompt.summary, "核对本机页面显示");
  assert.equal(formFields(schema)?.[0].options?.[0].label, "仅这一次");
  assert.doesNotThrow(() => validatePromptContent(schema, { access: "once" }));
  assert.throws(
    () => validatePromptContent(schema, { access: "all" }),
    /不符合/,
  );
  assert.throws(() => validatePromptContent(schema, {}), /不符合/);
});
test("无法呈现的复杂表单与原生身份验证不能伪装成已确认", () => {
  assert.equal(
    formFields({
      type: "object",
      properties: { nested: { type: "object", properties: {} } },
    }),
    null,
  );
  assert.equal(
    buildPrompt(
      {
        id: 1,
        method: "mcpServer/elicitation/request",
        params: {
          serverName: "example",
          mode: "openai/userVerification",
          challenge: "opaque",
        },
      },
      run,
    ),
    null,
  );
});
test("等待状态来自原生事件与请求，暂停后不再显示工具仍在工作", () => {
  const item = {
    type: "mcpToolCall",
    createdAt: run.createdAt,
    details: JSON.stringify({
      server: "cua_repl",
      arguments: { title: "核对页面" },
    }),
  } as WorkItem;
  assert.equal(activityFor(run, item, run.updatedAt).label, "核对页面");
  assert.equal(
    activityFor({ ...run, status: "paused" }, item, run.updatedAt).label,
    "工作已停下",
  );
  const prompt = buildPrompt(
    {
      id: 1,
      method: "item/commandExecution/requestApproval",
      params: { command: "npm test" },
    },
    run,
  )!;
  assert.match(
    activityFor({ ...run, prompts: [prompt] }, item, run.updatedAt).label,
    /等待你/,
  );
});
