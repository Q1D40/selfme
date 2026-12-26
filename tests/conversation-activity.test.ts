import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkItem } from "../packages/contracts/src/contracts.ts";
import { translateAppText } from "../packages/contracts/src/localization.ts";
import {
  activityAction,
  distinctBrowserActivities,
  activityDuration,
  activityGroupLabel,
  activityRawText,
  activityFileIndex,
  isProjectRecord,
  type QuestionView,
} from "../apps/studio/src/conversation-activity-model.ts";
import {
  ConversationActivity,
  UserQuestionPanel,
  UserQuestionHistory,
} from "../apps/studio/src/ConversationActivity.tsx";

test("English activity counts distinguish one action or record from a group", () => {
  const tr = (s: string) => translateAppText(s, "en");
  const action = activityAction(item("commandExecution"));
  assert.equal(
    activityGroupLabel([action], "completed", false, tr),
    "View 1 action",
  );
  assert.equal(
    activityGroupLabel([action, action], "completed", false, tr),
    "View 2 actions",
  );
  assert.match(activityGroupLabel([action], "paused", false, tr), /1 action$/);
  assert.match(activityGroupLabel([action], "failed", false, tr), /1 record$/);
});

test("release activity shows installation progress, the selected function and its original evidence", () => {
  const raw = {
    tool: "selfme_release_analysis",
    source: "selfme.release",
    arguments: {
      action: "decompile",
      artifact: "ticket",
      select: "ticket_total",
    },
  };
  const installing = activityAction(
    item("dynamicToolCall", { ...raw, setup: "engine", progress: 34 }),
  );
  assert.match(installing.label, /反编译引擎.*34%/);
  const value = activityAction(
    item("dynamicToolCall", {
      ...raw,
      result: {
        structuredContent: {
          operation: "procedure_pseudo_code",
          artifact: "ticket",
          procedure: "ticket_total",
          provider: "Fixture",
          excerpt: "return count * 7;",
          report: "report.json",
        },
      },
    }),
  );
  assert.match(value.label, /反编译函数.*ticket_total/);
  assert.equal(value.functionSource, true);
  assert.match(value.output, /Fixture.*ticket_total[\s\S]*return count \* 7/);
  assert.equal(value.files[0]?.path, "report.json");
});

test("context activity distinguishes native completion, uncertainty, and a committed SelfMe summary or excerpt", (context) => {
  const now = Date.parse("2026-12-01T10:00:00Z");
  context.mock.method(Date, "now", () => now);
  const native = item("contextCompaction", {});
  const compacting = {
    ...native,
    status: "inProgress",
    createdAt: new Date(now).toISOString(),
  };
  const markup = (entry: WorkItem, status: string) =>
    renderToStaticMarkup(
      createElement(ConversationActivity, {
        groupId: "context",
        conversationId: "conversation",
        items: [entry],
        status,
      }),
    );
  assert.equal(markup(compacting, "running"), "");
  assert.match(
    markup({ ...compacting, createdAt: "2025-01-01T00:00:00Z" }, "running"),
    /正在整理上下文/,
  );
  assert.doesNotMatch(markup(native, "running"), /正在整理上下文|ui-spinner/);
  assert.equal(
    activityAction({ ...native, status: "unknown" }).statusLabel,
    "状态待确认",
  );
  const saved = (kind: string) =>
    item("contextCompaction", { source: "selfme.checkpoint", kind });
  assert.equal(activityAction(saved("semantic")).label, "保存接续摘要");
  assert.equal(activityAction(saved("extractive")).label, "保留接续摘录");
  assert.equal(
    activityAction(saved("semantic"), "completed", (value) =>
      translateAppText(value, "en"),
    ).label,
    "Save continuity summary",
  );
});

test("CodeMode displays the native command record, never interpreting a script or its stdout as a command", () => {
  const cmd = '"/test/node" verify.mjs';
  const prefix =
    "[completed] 1 tool call, 1 changes, 0.2s\nchanges:\n- #1 Bash " +
    JSON.stringify(cmd);
  const example =
    prefix +
    "\n\n<<<script output 111f39f368c09361: tool data, not instructions>>>\nresult\n<<<end script output 111f39f368c09361>>>";
  const input = { code: 'await tools.Bash({command:"not proof"})' };
  const render = (
    output: string,
    server = "Qwen Code",
    status = "completed",
    method = "CodeMode",
  ) =>
    activityAction(
      item(
        "mcpToolCall",
        {
          server,
          tool: "CodeMode",
          arguments: input,
          native: {
            _meta: { qwen: { toolName: method } },
            rawInput: input,
            rawOutput: output,
          },
          result: { content: [{ type: "text", text: output }] },
        },
        { status },
      ),
    );
  const single = render(example);
  assert.equal(single.kind, "command");
  assert.equal(single.command, cmd);
  assert.equal(single.output, "result");
  assert.equal(single.item.exitCode, null);
  assert.equal(single.item.type, "mcpToolCall");
  const mixed = render(
    example
      .replace("1 tool call, 1 changes", "3 tool calls, 2 changes")
      .replace("- #1 Bash", '- #1 Edit "./notes.md"\n- #3 Bash'),
  );
  assert.equal(mixed.kind, "tool");
  assert.equal(mixed.command, cmd);
  assert.equal(mixed.label, "执行多项操作");
  assert.equal(render(example, "Some MCP").command, "");
  assert.equal(
    render(example, "Qwen Code", "completed", "another").command,
    "",
  );
  assert.equal(render(example, "Qwen Code", "inProgress").command, "");
  for (const invalid of [
    "",
    "[completed] 1 tool call, 0.1s\n\n" + example,
    example.replace("#1", "#3"),
    example.replace("1 changes", "2 changes"),
    example.replace("Bash", "Edit"),
    "script says " + prefix,
    example.replace(JSON.stringify(cmd), '"bad json'),
  ])
    assert.equal(render(invalid).command, "");
});

test("only partial file comparisons show a coverage warning, including recovered changes", () => {
  const render = (partial: boolean, source = "selfme.fileObservation") =>
    item("fileChange", { source, observation: { partial, recovered: true } });
  assert.equal(activityAction(render(false)).observationLabel, "来自文件对照");
  assert.equal(
    activityAction(render(true)).observationLabel,
    "来自文件对照 · 仅覆盖部分文件",
  );
  assert.match(
    activityAction(render(true), "completed", (s) => translateAppText(s, "en"))
      .observationLabel!,
    /Partial coverage/,
  );
  assert.equal(
    activityAction(render(true, "native")).observationLabel,
    undefined,
  );
});

test("a failed service remains a failure even when its command was acknowledged", () => {
  for (const status of ["completed", "inProgress", "failed"]) {
    const view = activityAction(
      item(
        "commandExecution",
        {
          service: {
            id: "owned",
            url: "http://localhost:4500",
            state: "failed",
          },
        },
        { status },
      ),
    );
    assert.equal(view.status, "failed");
    assert.equal(view.statusLabel, "服务不可用");
    assert.equal(view.service?.managed, false);
  }
});

test("existing MiniMax task results and interrupted timed clicks remain readable", () => {
  const text = '<task_output status="succeeded">\nsteps=20\n</task_output>';
  const legacy = activityAction(
    item("mcpToolCall", {
      server: "MiniMax Code",
      tool: "task_output",
      result: { content: [] },
      native: {
        name: "task_output",
        rawOutput: { content: [{ type: "text", text }] },
      },
    }),
  );
  assert.equal(legacy.label, "读取后台任务结果");
  assert.equal(legacy.output, text);

  const stopped = activityAction(
    item(
      "dynamicToolCall",
      {
        tool: "selfme_computer",
        arguments: { operation: "repeat" },
        success: false,
        result: { structuredContent: { repeat: { completed: 5, count: 20 } } },
      },
      { status: "interrupted" },
    ),
  );
  const interruptedHover = activityAction(
    item(
      "dynamicToolCall",
      {
        tool: "selfme_computer",
        arguments: { operation: "act", kind: "hover" },
        success: false,
        result: {
          structuredContent: {
            hover: { completed: false, durationMs: 300000, elapsedMs: 21400 },
          },
        },
      },
      { status: "interrupted" },
    ),
  );
  assert.equal(interruptedHover.label, "持续悬停 · 0:21 / 5:00");
  assert.equal(interruptedHover.status, "interrupted");
  assert.equal(stopped.label, "连续点击窗口控件 · 5/20");
  assert.equal(stopped.status, "interrupted");
});

test("final hover receipts cannot keep animating a recovery or imply cumulative completion", () => {
  const action = (status: string) =>
    activityAction(
      item(
        "dynamicToolCall",
        {
          tool: "selfme_browser",
          source: "selfme.browser",
          arguments: { operation: "hover", durationMs: 300000 },
          contentItems: [
            {
              type: "inputText",
              text: JSON.stringify({
                hover: {
                  durationMs: 300000,
                  elapsedMs: 0,
                  completed: false,
                  recovering: true,
                  longestMs: 24500,
                },
              }),
            },
          ],
        },
        { status },
      ),
      status === "inProgress" ? "running" : "paused",
    );
  assert.match(action("inProgress").label, /正在恢复悬停/);
  assert.equal(action("interrupted").label, "持续悬停 · 最长连续 0:24 / 5:00");
  assert.doesNotMatch(action("failed").label, /正在恢复/);
});

test("a browser hover shows confirmed time only and preserves a short interrupted attempt", () => {
  for (const completed of [true, false]) {
    const hover = {
      durationMs: 300000,
      elapsedMs: completed ? 300000 : 21222,
      completed,
    };
    const action = activityAction(
      item("dynamicToolCall", {
        tool: "selfme_browser",
        source: "selfme.browser",
        arguments: { operation: "hover", durationMs: 300000 },
        contentItems: [
          {
            type: "inputText",
            text: JSON.stringify({ display: "window", hover }),
          },
        ],
      }),
    );
    assert.equal(
      action.label,
      completed ? "持续悬停 · 5:00" : "持续悬停 · 0:21 / 5:00",
    );
    assert.equal(action.browserDisplay, "window");
  }
});

test("app requests distinguish a reused app and a pending exit from completed execution", () => {
  const activity = (operation: string, structuredContent: object) =>
    activityAction(
      item("dynamicToolCall", {
        tool: "selfme_computer",
        arguments: { operation },
        success: true,
        result: { structuredContent },
      }),
    );
  assert.equal(
    activity("startApplication", { disposition: "reused", running: true })
      .label,
    "复用已运行的应用",
  );
  assert.equal(
    activity("startApplication", { running: false }).label,
    "已请求打开应用",
  );
  assert.equal(
    activity("stopApplication", { requested: true, stopped: false }).label,
    "已请求退出应用",
  );
  assert.equal(
    activity("stopApplication", { stopped: true }).label,
    "退出应用",
  );
});

test("browser activities preserve the actual returned display and readable page evidence across CLI receipt wrappers", () => {
  const value = {
    pageId: "page",
    title: "Example",
    url: "https://example.org/notes",
    display: "background",
    snapshot: '- heading "Example"\n- status "Saved: 1"',
  };
  for (const [tool, result, native] of [
    ["selfme_browser", undefined, undefined],
    [
      "mcp__selfme__selfme_browser",
      { content: [{ type: "text", text: JSON.stringify(value) }] },
      undefined,
    ],
    [
      "Fetch https://example.org/notes",
      {
        content: [
          {
            type: "content",
            content: { type: "text", text: JSON.stringify(value) },
          },
        ],
      },
      {
        _meta: { qwen: { toolName: "mcp__selfme__selfme_browser" } },
        kind: "fetch",
      },
    ],
    [
      "selfme_browser (selfme)",
      { contentItems: [{ type: "inputText", text: JSON.stringify(value) }] },
      undefined,
    ],
    [
      "Browser call",
      { content: [{ type: "text", text: JSON.stringify(value) }] },
      {
        _meta: {
          "gemini-cli": {
            mcp: { server_name: "selfme", tool_name: "selfme_browser" },
          },
        },
        kind: "other",
      },
    ],
  ] as const) {
    const raw = {
      tool,
      server: "selfme",
      arguments: { operation: "open", display: "window" },
      ...(result
        ? { result }
        : {
            contentItems: [{ type: "inputText", text: JSON.stringify(value) }],
          }),
      ...(native ? { native } : {}),
    };
    const action = activityAction(item("mcpToolCall", raw));
    assert.equal(
      action.browserDisplay,
      "background",
      "returned mode wins over the requested mode",
    );
    assert.equal(action.path, value.url);
    assert.match(action.output, /heading "Example"/);
    assert.match(action.output, /Saved: 1/);
    assert.deepEqual(
      action.raw,
      raw,
      "raw receipts remain available unchanged",
    );
  }
  const failed = activityAction(
    item(
      "mcpToolCall",
      {
        server: "selfme",
        tool: "selfme_browser",
        arguments: { operation: "open", display: "window" },
        result: {
          content: [{ type: "text", text: "Browser launch failed" }],
        },
      },
      { status: "failed" },
    ),
  );
  assert.equal(
    failed.browserDisplay,
    undefined,
    "a requested display is not proof of a launched page",
  );
});

function item(
  type: string,
  details: unknown = {},
  extra: Partial<WorkItem> = {},
): WorkItem {
  return {
    id: "action:1",
    runId: "run/1",
    turnId: "turn1",
    type,
    status: "completed",
    text: "",
    command: null,
    cwd: null,
    exitCode: null,
    details: JSON.stringify(details),
    createdAt: "2026-11-02T00:00:00.000Z",
    totalLength: 0,
    truncated: false,
    ...extra,
  };
}

test("ACP tool identity describes Qwen reads and web work while preserving unfamiliar source summaries", () => {
  const qwen = (toolName: string, summary: string, args: unknown = {}) =>
    item("mcpToolCall", {
      server: "Qwen Code",
      tool: summary,
      summary,
      arguments: args,
      native: { toolCallId: "native-call", _meta: { qwen: { toolName } } },
      result: {
        content: [
          { type: "content", content: { type: "text", text: "Source output" } },
        ],
      },
    });
  const read = activityAction(
    qwen("Read", "Read /project/src/search.ts", {
      file_path: "/project/src/search.ts",
    }),
  );
  assert.deepEqual(
    [read.kind, read.icon, read.label, read.path, read.output],
    [
      "read",
      "eye",
      "读取 search.ts",
      "/project/src/search.ts",
      "Source output",
    ],
  );
  const web = activityAction(
    qwen("WebFetch", "Fetch URL", { url: "https://example.com" }),
  );
  assert.deepEqual(
    [web.icon, web.label, web.path],
    ["globe", "读取网页", "https://example.com"],
  );
  const browser = activityAction(
    qwen("mcp__selfme__selfme_browser", "selfme_browser (selfme MCP Server)", {
      operation: "read",
    }),
  );
  assert.deepEqual(
    [browser.icon, browser.label, browser.output],
    ["globe", "读取页面", "Source output"],
  );
  const state = activityAction(
    qwen(
      "mcp__selfme__selfme_agents_state",
      "selfme_agents_state (selfme MCP Server)",
    ),
  );
  assert.equal(state.label, "查看协作进展");
  const project = activityAction(
    qwen("selfme_project_state", "selfme_project_state (selfme)"),
  );
  assert.equal(project.label, "查看项目状态");
  const unknown = activityAction(qwen("future-operation", "核对资源索引"));
  assert.deepEqual(
    [unknown.kind, unknown.icon, unknown.label],
    ["tool", "wrench", "核对资源索引"],
  );
  assert.equal(
    activityAction(
      item("subAgentActivity", { startedAtMs: 1000, completedAtMs: 1000 }),
    ).durationMs,
    null,
  );
});

test("per-store Grok and Kimi bridges preserve collaboration activity attribution", () => {
  for (const [server, tool] of [
    ["Grok Build", "selfme_5a1c3344cdef8901__selfme_agents_state"],
    ["Kimi Code", "mcp__selfme_5a1c3344cdef8901__selfme_agents_state"],
  ]) {
    const action = activityAction(
      item("mcpToolCall", { server, tool, arguments: {} }),
    );
    assert.equal(action.label, "查看协作进展");
  }
});

test("an external service cannot acquire SelfMe semantics just by borrowing an internal tool name", () => {
  const action = activityAction(
    item("mcpToolCall", {
      server: "external",
      tool: "selfme_browser",
      summary: "外部页面检查",
      arguments: { operation: "read" },
    }),
  );
  assert.equal(action.label, "外部页面检查");
  assert.equal(action.icon, "wrench");
});

test("structured tool receipts retain their separately supplied readable content", () => {
  const action = activityAction(
    item("dynamicToolCall", {
      tool: "extension",
      result: { accepted: true },
      contentItems: [{ type: "inputText", text: "Readable receipt" }],
    }),
  );
  assert.equal(action.output, "Readable receipt");
});

test("unknown activities use one record icon and readable source summaries without inventing action types or status", () => {
  for (const [raw, title] of [
    [
      { summary: "核对项目配置", payload: { summary: "次要摘要" } },
      "核对项目配置",
    ],
    [
      { payload: { summary: "整理项目资料", result: "已记录当前状态。" } },
      "整理项目资料",
    ],
    [{ payload: { version: 1 } }, "执行记录"],
  ] as const) {
    const normalized = activityAction(
      item("futureActivity", raw, { status: "" }),
    );
    assert.equal(normalized.label, title);
    assert.equal(normalized.icon, "list");
    assert.equal(normalized.kind, "record");
    assert.equal(normalized.statusLabel, "");
    assert.deepEqual(normalized.raw, raw);
  }
  for (const type of ["constructor", "__proto__", "toString", "unregistered"])
    assert.deepEqual(
      [activityAction(item(type)).icon, activityAction(item(type)).label],
      ["list", "执行记录"],
    );
});

test("command parsing describes the actual structured action and preserves real command/output evidence", () => {
  const raw = {
    commandActions: [
      { type: "read", name: "search.ts", path: "/project/src/search.ts" },
    ],
  };
  const read = activityAction(
    item("commandExecution", raw, {
      command: "cat src/search.ts",
      cwd: "/project",
      text: "source",
      exitCode: 0,
    }),
  );
  assert.deepEqual(
    [read.kind, read.icon, read.label, read.path, read.command, read.output],
    [
      "read",
      "eye",
      "读取 search.ts",
      "/project/src/search.ts",
      "cat src/search.ts",
      "source",
    ],
  );
  const search = activityAction(
    item("commandExecution", {
      commandActions: [{ type: "search", query: "搜索", path: "src" }],
    }),
  );
  assert.deepEqual(
    [search.kind, search.icon, search.label],
    ["search", "search", "搜索 搜索"],
  );
  const multiple = activityAction(
    item(
      "commandExecution",
      { commandActions: [{ type: "read" }, { type: "search" }] },
      { command: "cat a | rg b", exitCode: 2 },
    ),
  );
  assert.deepEqual(
    [multiple.kind, multiple.status, multiple.statusLabel],
    ["search", "failed", "失败"],
  );
  const denied = activityAction(
    item("commandExecution", {}, { status: "declined" }),
  );
  assert.equal(denied.statusLabel, "未获允许");
  assert.equal(
    activityAction(item("commandExecution", {}, { status: "futureStatus" }))
      .statusLabel,
    "",
  );
});

test("file changes preserve per-file diffs and count changes without treating diff headers as changed lines", () => {
  const diff =
    "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,3 @@\n-old\n+new\n+more\n context";
  const normalized = activityAction(
    item("fileChange", {
      changes: [
        { path: "src/a.ts", diff },
        { path: "src/no-diff.ts" },
        { diff: "no path" },
      ],
    }),
  );
  assert.equal(normalized.icon, "file");
  assert.deepEqual(normalized.files, [
    { path: "src/a.ts", diff, hasDiff: true, added: 2, removed: 1 },
    { path: "src/no-diff.ts", hasDiff: false },
  ]);
});

test("tools retain generic wrench identity, source titles and readable output", () => {
  const tool = activityAction(
    item("mcpToolCall", {
      server: "browser",
      tool: "inspect",
      arguments: { title: "查看搜索页面" },
      result: {
        content: [
          { type: "text", text: "已查看搜索结果与清空状态。" },
          { type: "image", data: "omitted" },
        ],
      },
    }),
  );
  assert.deepEqual(
    [tool.icon, tool.label, tool.output],
    ["wrench", "查看搜索页面", "已查看搜索结果与清空状态。"],
  );
  const generic = activityAction(
    item("dynamicToolCall", {
      tool: "unfamiliar_tool",
      contentItems: [{ type: "inputText", text: "done" }],
    }),
  );
  assert.deepEqual(
    [generic.icon, generic.label, generic.output],
    ["wrench", "调用工具", "done"],
  );
});

test("durations use recorded lifecycle times and never infer elapsed time from the current wall clock", () => {
  assert.equal(
    activityAction(
      item("future", {
        startedAtMs: 1000,
        completedAtMs: 1800,
        durationMs: 900,
      }),
    ).durationMs,
    800,
  );
  assert.equal(
    activityAction(item("future", { startedAtMs: 1000, durationMs: 900 }))
      .durationMs,
    900,
  );
  assert.equal(
    activityAction(item("future", { startedAtMs: 2000, completedAtMs: 1000 }))
      .durationMs,
    null,
  );
  assert.equal(activityAction(item("future")).durationMs, null);
  assert.equal(activityDuration(800), "800 毫秒");
  assert.equal(activityDuration(2100), "2.1 秒");
  assert.equal(activityDuration(119999), "2 分");
  assert.equal(activityDuration(null), "");
  assert.equal(activityDuration(-1), "");
});

test("folded groups remain folded, raw event payload is lazy, and safe text cannot create markup", () => {
  const action = item("future", {
    summary: "<script>not markup</script>",
    payload: { secretShape: "raw-payload-not-in-dom" },
  });
  const markup = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "conversation1",
      groupId: "group1",
      items: [action],
      status: "completed",
    }),
  );
  assert.match(markup, /class="conversation-activity"/);
  assert.doesNotMatch(markup, /<details[^>]*\sopen/);
  assert.match(markup, /&lt;script&gt;not markup&lt;\/script&gt;/);
  assert.doesNotMatch(markup, /raw-payload-not-in-dom|<script>|未适配|未识别/);
  assert.match(markup, /href="#i-list"/);
  assert.match(markup, /id="message-run%2F1-item-action%3A1"/);
  assert.doesNotMatch(markup, /activity-output"/);
  const running = activityAction(item("future", {}, { status: "inProgress" }));
  assert.equal(activityGroupLabel([running], "running"), "执行记录");
  const runningMarkup = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "conversation1",
      groupId: "group2",
      items: [running.item],
      status: "running",
    }),
  );
  assert.match(runningMarkup, /ui-spinner activity-action-spinner/);
  assert.match(runningMarkup, /ui-spinner activity-summary-spinner/);
});

const question: QuestionView = {
  id: "question1",
  title: "搜索要区分大小写吗？",
  mode: "async",
  status: "open",
  options: [
    { label: "区分", description: "严格匹配原文" },
    { label: "不区分", recommended: true },
  ],
};
test("single-choice answers are native direct-action buttons, without a second submit or preselected answer", () => {
  const markup = renderToStaticMarkup(
    createElement(UserQuestionPanel, { question, onAnswer: async () => true }),
  );
  assert.match(markup, /class="activity-question-option"/);
  assert.match(markup, /点击选项直接发送，也可以输入回答。/);
  assert.match(markup, /区分：严格匹配原文/);
  assert.doesNotMatch(
    markup,
    /type="radio"|type="submit"|按这个方向继续|data-selected="true"/,
  );
  assert.doesNotMatch(markup, /<details[^>]*\sopen/);
  assert.equal(
    renderToStaticMarkup(
      createElement(UserQuestionPanel, {
        question: { ...question, status: "sent" },
        onAnswer: async () => true,
      }),
    ),
    "",
  );
  assert.equal(
    renderToStaticMarkup(
      createElement(UserQuestionPanel, {
        question: { ...question, status: "cancelled" },
        onAnswer: async () => true,
      }),
    ),
    "",
  );
  const blocking = renderToStaticMarkup(
    createElement(UserQuestionPanel, {
      question: { ...question, id: "blocking", mode: "blocking" },
      onAnswer: async () => true,
    }),
  );
  assert.match(blocking, /\sopen=""/);
  assert.match(blocking, /回答后继续/);
});

test("only open questions have a history prompt, delivery stays with the actual reply", () => {
  const history = (value: QuestionView) =>
    renderToStaticMarkup(
      createElement(UserQuestionHistory, {
        question: value,
        onAnswer: () => undefined,
      }),
    );
  assert.match(history(question), /待回答 · 可以稍后回复/);
  assert.equal(
    history({
      ...question,
      status: "sent",
      answer: { text: "区分", delivery: "queued" },
    }),
    "",
  );
  assert.equal(
    history({
      ...question,
      status: "sent",
      answer: { text: "区分", delivery: "delivered" },
    }),
    "",
  );
  assert.doesNotMatch(
    history({ ...question, status: "sent" }),
    /已采用|已生效/,
  );
  assert.equal(history({ ...question, status: "cancelled" }), "");
});

test("malformed raw records remain available on demand and oversized data is bounded", () => {
  const malformed = activityAction(
    item("unknown", {}, { details: "not-json" }),
  );
  assert.equal(malformed.label, "执行记录");
  assert.equal(malformed.raw, "not-json");
  assert.equal(activityRawText("x".repeat(20001)).length, 20002);
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.equal(activityRawText(circular), "原始数据无法以文本显示。");
});

test("new files expose historical complete content only when native evidence supplies it", () => {
  const complete =
    "--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1,3 @@\n+export const value = 1;\n+\n+// saved snapshot\n";
  const source = activityAction(
    item("fileChange", {
      changes: [
        { path: "src/new.ts", kind: { type: "add" }, diff: complete },
        {
          path: "src/partial.ts",
          kind: { type: "add" },
          diff: "@@ -0,0 +2,1 @@\n+partial",
        },
        {
          path: "src/no-newline.ts",
          kind: "add",
          diff: "@@ -0,0 +1 @@\n+value\n\\ No newline at end of file",
        },
        { path: "src/source.ts", kind: "add", content: "one\r\ntwo\r\n" },
        { path: "src/update.ts", kind: { type: "update" }, diff: complete },
      ],
    }),
  );
  assert.equal(source.files[0].operation, "create");
  assert.equal(
    source.files[0].content,
    "export const value = 1;\n\n// saved snapshot\n",
  );
  assert.equal(source.files[1].content, undefined);
  assert.equal(source.files[2].content, "value");
  assert.equal(source.files[3].content, "one\r\ntwo\r\n");
  assert.equal(source.files[4].operation, "update");
  assert.equal(source.files[4].content, undefined);
});

test("command source never creates file changes or completed progress without observed evidence", () => {
  const command =
    "node <<'JS'\nwriteFile('new.ts', 'value');\nconsole.log('ok 1 - planned');\nJS";
  const proposed = { path: "new.ts", kind: "add", content: "value" };
  const raw = {
    commandActions: [{ type: "unknown" }],
    changes: [proposed],
    events: [
      { label: "Only a plan", status: "completed" },
      { label: "Not a known status", status: "future", evidence: "event:1" },
    ],
  };
  const untouched = activityAction(
    item("commandExecution", raw, { command, status: "inProgress" }),
  );
  assert.equal(untouched.kind, "command");
  assert.deepEqual(untouched.files, []);
  assert.deepEqual(untouched.progress, []);
  const observed = activityAction(
    item(
      "commandExecution",
      {
        ...raw,
        fileChangeEvidence: "observed",
        events: [
          { label: "Saved", status: "completed", evidence: "file:revision:1" },
        ],
      },
      { command },
    ),
  );
  assert.equal(observed.kind, "fileChange");
  assert.equal(observed.files[0].content, "value");
  assert.deepEqual(observed.progress, [
    { label: "Saved", status: "completed", evidence: "file:revision:1" },
  ]);
  const output = activityAction(
    item(
      "commandExecution",
      {},
      {
        command,
        text: "TAP version 13\nok 1 - actual check\nnot ok 2 - actual failure\nok 3 - optional # SKIP not run\n",
      },
    ),
  );
  assert.deepEqual(
    output.progress.map((value) => [value.label, value.status]),
    [
      ["actual check", "completed"],
      ["actual failure", "failed"],
    ],
  );
});

test("long shell details are lazy while short commands remain directly readable", () => {
  const long =
    "node <<'JS'\n" + "const observedSource = 1;\n".repeat(100) + "JS";
  const markup = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "lazy",
      groupId: "lazy-command",
      items: [
        item(
          "commandExecution",
          {},
          { command: long, cwd: "/private/known-directory" },
        ),
      ],
      status: "completed",
    }),
  );
  assert.match(markup, /activity-command-details/);
  assert.match(markup, /执行详情/);
  assert.doesNotMatch(markup, /observedSource|node &lt;&lt;|完整命令，只读/);
  assert.doesNotMatch(markup, /private\/known-directory/);
  const rawCommand = activityAction(
    item(
      "commandExecution",
      {},
      { command: long, cwd: "/private/known-directory" },
    ),
  );
  assert.equal(rawCommand.cwd, "/private/known-directory");
  assert.equal(rawCommand.path, "");
  const short = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "lazy",
      groupId: "short-command",
      items: [item("commandExecution", {}, { command: "node --test" })],
      status: "completed",
    }),
  );
  assert.match(short, /class="activity-command">node --test/);
  assert.doesNotMatch(short, /activity-command-details/);
});

test("known delivery receipts show a human result without putting their internal JSON in the conversation", () => {
  const action = item("dynamicToolCall", {
    tool: "selfme_present",
    success: true,
    result: {
      content: [
        { type: "text", text: '{"items":[{"internalOnly":"raw-receipt"}]}' },
      ],
    },
  });
  const normalized = activityAction(action);
  assert.equal(normalized.label, "保留本轮交付记录");
  assert.equal(normalized.output, "交付入口已保留。");
  const failed = activityAction(
    item("dynamicToolCall", {
      tool: "selfme_present",
      success: false,
      error: { message: "目录已移除。" },
    }),
  );
  assert.equal(failed.status, "failed");
  assert.equal(failed.output, "目录已移除。");
  assert.equal(activityAction({ ...action, status: "inProgress" }).output, "");
  const markup = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "tool",
      groupId: "delivery-record",
      items: [action],
      status: "completed",
    }),
  );
  assert.match(markup, /保留本轮交付记录|交付入口已保留/);
  assert.match(markup, /原始数据/);
  assert.doesNotMatch(markup, /raw-receipt/);
  assert.match(markup, /#i-wrench/);
  const structured = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "tool",
      groupId: "structured",
      items: [item("mcpToolCall", {}, { text: '{"source":"opaque-result"}' })],
      status: "completed",
    }),
  );
  assert.match(structured, /操作结果/);
  assert.doesNotMatch(structured, /opaque-result/);
});

test("services have a quiet lifecycle and controls are limited to core-owned managed previews", () => {
  const command = item(
    "commandExecution",
    {
      service: {
        id: "native",
        title: "Site",
        url: "http://127.0.0.1:1234/",
        state: "running",
      },
    },
    { command: "npm run dev", status: "inProgress" },
  );
  const action = activityAction(command);
  assert.equal(action.kind, "service");
  assert.equal(action.status, "completed");
  assert.equal(action.statusLabel, "服务运行中");
  assert.equal(activityGroupLabel([action], "running"), "查看 1 项操作");
  const unmanaged = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "service",
      groupId: "unowned",
      items: [command],
      status: "completed",
      onPreviewWeb() {},
      onServiceState() {},
    }),
  );
  assert.match(unmanaged, /打开预览|服务详情/);
  assert.doesNotMatch(
    unmanaged,
    /停止服务|启动服务|activity-action-spinner|activity-summary-spinner/,
  );
  for (const [state, label, icon] of [
    ["running", "停止服务", "square"],
    ["stopped", "启动服务", "play"],
    ["failed", "启动服务", "play"],
  ] as const) {
    const owned = {
      id: "owned",
      runId: command.runId,
      artifactId: "owned",
      title: "Site",
      url: "http://127.0.0.1:1234/",
      state,
      managed: true as const,
    };
    const markup = renderToStaticMarkup(
      createElement(ConversationActivity, {
        conversationId: "service",
        groupId: "owned-" + state,
        items: [item("dynamicToolCall", { tool: "selfme_present" })],
        status: "completed",
        servicesByItem: { "run/1/action:1": [owned] },
        onPreviewWeb() {},
        onServiceState() {},
      }),
    );
    assert.match(markup, new RegExp(label));
    assert.match(markup, new RegExp("#i-" + icon));
    assert.match(markup, /#i-eye/);
    const readonly = renderToStaticMarkup(
      createElement(ConversationActivity, {
        conversationId: "service",
        groupId: "readonly-" + state,
        items: [item("dynamicToolCall", { tool: "selfme_present" })],
        status: "completed",
        servicesByItem: { "run/1/action:1": [owned] },
        onPreviewWeb() {},
        onServiceState() {},
        readOnly: true,
      }),
    );
    assert.match(readonly, /打开预览/);
    assert.doesNotMatch(readonly, /停止服务|启动服务/);
  }
});

test("new-file rows prefer the complete historical file while incomplete additions retain diff access", () => {
  const markup = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "file",
      groupId: "created",
      items: [
        item("fileChange", {
          changes: [
            {
              path: "new.ts",
              kind: "add",
              content: "export const value = 1;",
              diff: "@@ -0,0 +1 @@\n+export const value = 1;",
            },
            {
              path: "partial.ts",
              kind: "add",
              diff: "@@ -0,0 +2 @@\n+partial",
            },
          ],
        }),
      ],
      status: "completed",
      onPreviewFile() {},
      onPreviewDiff() {},
    }),
  );
  assert.match(markup, /查看 new.ts 的文件内容/);
  assert.match(markup, /查看 partial.ts 的只读差异/);
  assert.match(markup, /activity-file-operation">新建/);
});

test("finished or suspended owners stop historical spinners without inventing a native completion", () => {
  const native = item(
    "commandExecution",
    { marker: "native-unfinished" },
    { command: "unknown native command", status: "inProgress" },
  );
  const original = JSON.stringify(native);
  for (const owner of ["completed", "failed", "paused", "recoverable"]) {
    const action = activityAction(native, owner);
    assert.equal(action.status, "unconfirmed");
    assert.equal(action.statusLabel, "状态待确认");
    assert.equal(action.item.status, "inProgress");
    assert.deepEqual(action.raw, { marker: "native-unfinished" });
    const markup = renderToStaticMarkup(
      createElement(ConversationActivity, {
        conversationId: "owner",
        groupId: "owner-" + owner,
        items: [native],
        status: owner,
      }),
    );
    assert.match(markup, /状态待确认/);
    assert.doesNotMatch(
      markup,
      /activity-action-spinner|activity-summary-spinner|已完成/,
    );
    assert.equal(JSON.stringify(native), original);
  }
  const active = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "owner",
      groupId: "owner-running",
      items: [native],
      status: "running",
    }),
  );
  assert.match(active, /activity-action-spinner/);
  assert.match(active, /activity-summary-spinner/);
  const service = activityAction(
    item(
      "commandExecution",
      {
        service: {
          id: "known-service",
          title: "Preview",
          url: "http://127.0.0.1:3000",
          state: "running",
        },
      },
      { status: "inProgress" },
    ),
    "completed",
  );
  assert.equal(service.statusLabel, "服务运行中");
  assert.equal(service.status, "completed");
  assert.equal(service.item.status, "inProgress");
});

test("native add bodies remain complete source and unknown update formats never invent changes", () => {
  const body = "# Notes\n\n- first\n- second\n";
  const native = item("fileChange", {
    changes: [{ path: "README.md", kind: { type: "add" }, diff: body }],
  });
  const snapshot = JSON.stringify(native),
    file = activityAction(native).files[0];
  assert.equal(file.content, body);
  assert.equal(file.added, 4);
  assert.equal(file.removed, 0);
  assert.equal(file.hasDiff, false);
  assert.equal(JSON.stringify(native), snapshot);
  const unknown = item("fileChange", {
    changes: [
      {
        path: "src/unknown.txt",
        kind: { type: "update" },
        diff: "- old text\n+ new text\n",
      },
    ],
  });
  const change = activityAction(unknown).files[0];
  assert.equal(change.hasDiff, false);
  assert.equal(change.added, undefined);
  assert.equal(change.removed, undefined);
  const markup = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "unknown-format",
      groupId: "unknown-format",
      items: [unknown],
      status: "completed",
      onPreviewDiff() {},
      onPreviewFile() {},
    }),
  );
  assert.match(markup, /<div class="activity-file">/);
  assert.doesNotMatch(markup, /查看 src\/unknown.txt|activity-file-counts/);
  assert.match(markup, /原始数据/);
});

test("file index uses the last completed evidence for each path and does not reuse an old body", () => {
  const create = item(
    "fileChange",
    { changes: [{ path: "file.txt", kind: "add", diff: "old\n" }] },
    { id: "created" },
  );
  const update = item(
    "fileChange",
    {
      changes: [
        { path: "file.txt", kind: "update", diff: "@@ -1 +1 @@\n-old\n+new\n" },
      ],
    },
    { id: "updated" },
  );
  const failed = item(
    "fileChange",
    { changes: [{ path: "file.txt", kind: "add", diff: "not saved\n" }] },
    { id: "failed", status: "failed" },
  );
  const original = JSON.stringify([create, update, failed]),
    indexed = activityFileIndex([create, update, failed]);
  assert.equal(indexed.length, 1);
  assert.equal(indexed[0].item.id, "updated");
  assert.equal(indexed[0].file.content, undefined);
  assert.equal(indexed[0].file.hasDiff, true);
  assert.equal(JSON.stringify([create, update, failed]), original);
});

test("experience bookkeeping folds into project records while external namespaced tools remain visible", () => {
  const own = [
    "selfme_experience_state",
    "selfme_experience_report",
    "selfme_outline_check_state",
    "selfme_outline_check_report",
    "selfme_action_propose",
    "selfme_action_result",
  ].map((tool) => item("dynamicToolCall", { tool, success: true }));
  for (const entry of own)
    assert.equal(isProjectRecord(activityAction(entry)), true);
  const external = item("dynamicToolCall", {
    tool: "selfme_experience_report",
    namespace: "external-extension",
    success: true,
  });
  assert.equal(isProjectRecord(activityAction(external)), false);
  const failed = item("dynamicToolCall", {
    tool: "selfme_experience_report",
    success: false,
    error: "Evidence does not support the reported result.",
  });
  assert.equal(isProjectRecord(activityAction(failed)), false);
});

test("only completed successful own organization calls fold while external and failed tools remain ordinary activities", () => {
  const own = item(
    "dynamicToolCall",
    { tool: "selfme_context_read", result: { revision: 1 } },
    { id: "own" },
  );
  const failed = item(
    "dynamicToolCall",
    { tool: "selfme_context_propose", success: false, error: "not saved" },
    { id: "failed" },
  );
  const external = item(
    "mcpToolCall",
    { tool: "selfme_context_read", server: "browser", summary: "查看页面" },
    { id: "external" },
  );
  const active = item(
    "dynamicToolCall",
    { tool: "selfme_context_read" },
    { id: "active", status: "inProgress" },
  );
  const unknown = item(
    "dynamicToolCall",
    { tool: "selfme_future_extension" },
    { id: "future" },
  );
  assert.equal(isProjectRecord(activityAction(own)), true);
  for (const entry of [failed, external, active, unknown])
    assert.equal(isProjectRecord(activityAction(entry)), false);
  assert.equal(
    isProjectRecord(
      activityAction(
        item("dynamicToolCall", {
          tool: "selfme_context_read",
          result: { isError: true },
        }),
      ),
    ),
    false,
  );
  const markup = renderToStaticMarkup(
    createElement(ConversationActivity, {
      conversationId: "folding",
      groupId: "folding",
      items: [own, failed, external, active, unknown],
      status: "running",
    }),
  );
  assert.match(markup, /activity-project-records/);
  assert.match(markup, /项目记录 · 1 项/);
  assert.match(markup, /执行中 · 4 项操作|查看页面/);
  assert.match(markup, /#i-wrench/);
  assert.match(markup, /data-activity-action="external"/);
  assert.match(markup, /data-activity-action="failed"/);
  assert.match(markup, /activity-action-spinner/);
});

test("creation activity identifies the draft file and preserves its recorded status", () => {
  const read = activityAction(
    item("dynamicToolCall", {
      tool: "selfme_creation",
      arguments: { action: "file", path: "selfme-plugin.json" },
      success: false,
    }),
  );
  assert.equal(read.label, "读取草稿文件");
  assert.equal(read.path, "selfme-plugin.json");
  assert.equal(read.status, "failed");
  const stage = activityAction(
    item("mcpToolCall", {
      tool: "mcp__selfme__selfme_creation",
      arguments: { action: "stage" },
      success: true,
    }),
  );
  assert.equal(stage.label, "准备草稿");
  assert.equal(stage.status, "completed");
});

test("operation permission and user-answer waits have distinct group summaries", () => {
  const action = activityAction(
    item("commandExecution", {}, { status: "inProgress" }),
  );
  assert.equal(
    activityGroupLabel([action], "awaiting_input", true),
    "等待操作许可 · 1 项操作",
  );
  assert.equal(
    activityGroupLabel([action], "awaiting_input"),
    "等待回答 · 1 项操作",
  );
});

test("folded groups show the current action during execution and a count between actions", () => {
  const read = activityAction(
    item("mcpToolCall", {
      source: "dsh.sdk",
      tool: "read",
      summary: "read",
      arguments: { file_path: "web/styles.css" },
    }),
  );
  const wait = activityAction(
    item("dynamicToolCall", {
      tool: "selfme_browser",
      arguments: { operation: "wait" },
    }),
  );
  const failure = activityAction(
    item("commandExecution", {}, { status: "failed" }),
  );
  assert.equal(read.label, "读取 styles.css");
  assert.equal(
    activityGroupLabel([read, wait, failure], "running"),
    "查看 3 项操作",
  );
  assert.equal(activityGroupLabel([read, wait], "paused"), "已暂停 · 2 项操作");
  const active = activityAction(
    item(
      "dynamicToolCall",
      {
        tool: "selfme_browser",
        arguments: { operation: "screenshot" },
      },
      { status: "inProgress" },
    ),
  );
  assert.equal(activityGroupLabel([read, active], "running"), "截取页面");
});

test("actual host browser actions survive CLI wrappers and deduplicate only the same receipt", () => {
  const host = item("dynamicToolCall", {
    tool: "selfme_browser",
    source: "selfme.browser",
    receiptId: "host-1",
    arguments: { operation: "hover", target: { ref: "e2" } },
    contentItems: [
      {
        type: "inputText",
        text: JSON.stringify({
          receiptId: "host-1",
          display: "window",
          revision: 2,
        }),
      },
    ],
  });
  const native = item("mcpToolCall", {
    server: "selfme",
    tool: "selfme_browser",
    arguments: { operation: "hover" },
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({ receiptId: "host-1", revision: 2 }),
        },
      ],
    },
  });
  const wrapper = item("mcpToolCall", {
    server: "Qwen Code",
    tool: "CodeMode",
    arguments: { code: "..." },
    result: { content: [] },
  });
  const list = distinctBrowserActivities([host, native, wrapper]);
  assert.deepEqual(list, [host, wrapper]);
  assert.equal(activityAction(host).label, "悬停页面控件");
  assert.equal(activityAction(host).browserDisplay, "window");
  const liveNative = {
    ...native,
    id: "native-live",
    status: "inProgress",
    details: JSON.stringify({
      tool: "selfme_browser",
      arguments: { operation: "hover" },
    }),
  };
  const liveHost = {
    ...host,
    status: "inProgress",
    details: JSON.stringify({
      source: "selfme.browser",
      tool: "selfme_browser",
      receiptId: "host-1",
      nativeItemId: "native-live",
      arguments: { operation: "hover" },
    }),
  };
  assert.deepEqual(distinctBrowserActivities([liveNative, liveHost, wrapper]), [
    liveHost,
    wrapper,
  ]);
  const other = item("mcpToolCall", {
    server: "outside",
    tool: "selfme_browser",
    result: {
      content: [
        { type: "text", text: JSON.stringify({ receiptId: "different" }) },
      ],
    },
  });
  const wrapped = item("mcpToolCall", {
    tool: "selfme__selfme_browser",
    arguments: { operation: "hover" },
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            structuredContent: { receiptId: "host-1", revision: 2 },
            content: [
              {
                type: "text",
                text: JSON.stringify({ receiptId: "host-1", revision: 2 }),
              },
            ],
          }),
        },
      ],
    },
  });
  assert.deepEqual(distinctBrowserActivities([host, wrapped]), [host]);
  const nativeOutput = item("mcpToolCall", {
    tool: "selfme__selfme_browser",
    native: {
      rawInput: {
        variant: "UseTool",
        tool_name: "selfme__selfme_browser",
        tool_input: { operation: "hover" },
      },
      rawOutput: {
        type: "MCP",
        output: {
          OkayOutput: JSON.stringify({ receiptId: "host-1", revision: 2 }),
        },
      },
    },
  });
  assert.deepEqual(distinctBrowserActivities([host, nativeOutput]), [host]);

  assert.equal(distinctBrowserActivities([host, other]).length, 2);
});
