import test from "node:test";
import assert from "node:assert/strict";
import {
  approvalContext,
  approvalGroups,
  approvalScopePaths,
  promptApprovalContext,
} from "../packages/contracts/src/approval-context.ts";
import {
  AGENT_TOOL_IDS,
  agentToolName,
} from "../packages/contracts/src/ui-services.ts";
import type { PendingPrompt } from "../packages/contracts/src/contracts.ts";
import { buildPrompt } from "../packages/engine/src/prompts.ts";

const choices: PendingPrompt["choices"] = [
  { key: "once", kind: "once", label: "仅本次", detail: "" },
  { key: "save", kind: "persistent", label: "以后允许此域名", detail: "" },
  { key: "no", kind: "decline", label: "不允许", detail: "" },
];
const prompt = (
  id: string,
  changes: Partial<PendingPrompt> = {},
): PendingPrompt => ({
  id,
  turnId: "turn",
  revision: 1,
  kind: "command",
  title: "允许读取这个网页？",
  detail: "",
  source: "Qwen Code",
  operation: {
    kind: "web-read",
    name: "WebFetch",
    targets: ["https://example.org/page?q=exact"],
  },
  choices,
  ...changes,
});

test("owned browser approval is identified across CLIs without treating browser interaction as a batchable read", () => {
  for (const tool of AGENT_TOOL_IDS)
    for (const name of [
      "selfme_browser",
      "mcp__selfme__selfme_browser",
      "selfme__selfme_browser",
      "selfme_1ac920fe345dc678__selfme_browser",
    ]) {
      const params = {
        nativeCall: {
          _meta: { [tool]: { toolName: name } },
          rawInput: { operation: "open", url: "https://example.org" },
        },
        availableDecisions: ["accept", "decline"],
      };
      const p = buildPrompt(
        { id: "native-browser", method: "item/tool/requestApproval", params },
        { revision: 1, turnId: "turn", toolId: tool } as any,
      )!;
      assert.equal(p.title, "允许使用浏览器？");
      assert.equal(p.operation?.kind, "tool");
      assert.equal(p.summary, "https://example.org");
      assert.deepEqual(p.operation?.targets, ["https://example.org"]);
      assert.equal(approvalGroups([p, p]).length, 2);
    }
});

test("all CLI structured native inputs expose exact URLs and commands without changing the offered decisions", () => {
  for (const tool of AGENT_TOOL_IDS) {
    const params = {
      nativeCall: {
        kind: "fetch",
        title: "Read page",
        _meta: { [tool]: { toolName: "WebFetch" } },
        rawInput: { url: "https://example.org/a?q=1#part" },
      },
    };
    assert.deepEqual(approvalContext(params).operation, {
      kind: "web-read",
      name: "WebFetch",
      targets: ["https://example.org/a?q=1#part"],
    });
    assert.equal(
      approvalContext({
        nativeCall: {
          kind: "execute",
          rawInput: { command: "node -e 'writeFile()'" },
        },
      }).command,
      "node -e 'writeFile()'",
    );
    const run = { revision: 1, turnId: "turn", toolId: tool } as any;
    const offered = [
      "accept",
      {
        nativeApproval: {
          id: "native-exact-scope",
          label: "exact",
          detail: "",
          kind: "persistent",
        },
      },
      "decline",
    ];
    const built = buildPrompt(
      {
        id: "request",
        method: "item/tool/requestApproval",
        params: { ...params, availableDecisions: offered },
      },
      run,
    )!;
    assert.equal(built.source, agentToolName(tool));
    assert.equal(built.operation?.kind, "web-read");
    assert.equal(built.choices?.[1].nativeOptionId, "native-exact-scope");
    assert.equal(built.choices?.length, offered.length);
    const file = buildPrompt(
      { id: "file", method: "item/fileChange/requestApproval", params: {} },
      run,
    )!;
    assert.equal(
      file.summary,
      `${agentToolName(tool)} 需要获得本次文件修改许可。`,
    );
  }
});
test("old native JSON and Claude tool context stay readable; untyped fetch titles cannot masquerade as known reads", () => {
  const legacy = prompt("old", {
    operation: undefined,
    detail: JSON.stringify({
      kind: "fetch",
      _meta: { qwen: { toolName: "WebFetch" } },
      rawInput: { url: "https://example.org/" },
    }),
  });
  assert.equal(promptApprovalContext(legacy).operation?.kind, "web-read");
  assert.equal(
    approvalContext({
      nativeTool: { name: "WebFetch", input: { url: "https://example.org/" } },
    }).operation?.kind,
    "web-read",
  );
  assert.equal(
    approvalContext({
      nativeCall: {
        kind: "fetch",
        title: "WebFetch",
        rawInput: { url: "https://example.org/" },
      },
    }).operation,
    undefined,
  );
  assert.equal(
    approvalContext({
      nativeCall: { name: "WebFetch", rawInput: { url: "file:///secret" } },
    }).operation?.kind,
    "tool",
  );
  for (const rawInput of [
    { urls: ["https://example.org/", "file:///secret"] },
    { url: "https://example.org/", method: "POST", body: "data" },
    {
      url: "https://example.org/",
      headers: { Authorization: "fake-test-token" },
    },
  ])
    assert.equal(
      approvalContext({ nativeCall: { name: "WebFetch", rawInput } }).operation
        ?.kind,
      "tool",
      "hidden payloads and incomplete target lists cannot enter a read batch",
    );
  assert.equal(approvalContext({ detail: "not JSON" }).operation, undefined);
});
test("finite read batches preserve exact once scopes and separate providers, turns, revisions and unrecognized operations", () => {
  const a = prompt("a"),
    b = prompt("b");
  assert.deepEqual(approvalGroups([a, b]), [[a, b]]);
  const others = [
    prompt("provider", { source: "Claude Code" }),
    prompt("turn", { turnId: "next" }),
    prompt("revision", { revision: 2 }),
    prompt("command", {
      operation: { kind: "command", name: "Bash", targets: [] },
    }),
    prompt("unknown", { operation: undefined }),
    prompt("persistent-only", {
      choices: choices!.filter((c) => c.kind !== "once"),
    }),
  ];
  assert.equal(approvalGroups([a, ...others]).length, 7);
  const many = Array.from({ length: 19 }, (_, i) => prompt(String(i)));
  assert.deepEqual(
    approvalGroups(many).map((g) => g.length),
    [8, 8, 3],
  );
  assert.equal(
    a.choices![1].kind,
    "persistent",
    "grouping never mutates or applies native grants",
  );
});

test("native tool envelopes preserve the inner browser target without changing permission scope or ids", () => {
  const value = approvalContext({
    nativeCall: {
      name: "selfme__selfme_browser",
      rawInput: {
        variant: "UseTool",
        tool_name: "selfme__selfme_browser",
        tool_input: { operation: "open", url: "https://example.org/exact" },
      },
    },
  });
  assert.deepEqual(value.operation, {
    kind: "tool",
    name: "selfme_browser",
    targets: ["https://example.org/exact"],
  });
});

test("structured native edit diffs identify the file separately from the native decision", () => {
  const nativeCall = {
    title: "Edit",
    content: [
      {
        type: "diff",
        path: "./report.md",
        oldText: "pending",
        newText: "ready",
      },
      {
        type: "content",
        content: {
          type: "text",
          text: "Requesting approval to Editing report.md",
        },
      },
    ],
  };
  assert.deepEqual(
    approvalContext({ nativeCall, toolName: "Edit" }).operation,
    {
      kind: "file",
      name: "Edit",
      targets: ["./report.md"],
    },
  );
  assert.deepEqual(
    approvalContext({ nativeCall, toolName: "Unknown" }).operation,
    {
      kind: "tool",
      name: "Unknown",
      targets: [],
    },
  );
});

test("assignment scope checks all path hints independently of the native command or label", () => {
  assert.deepEqual(
    approvalScopePaths({
      cwd: "copy",
      command: "ignore",
      grantRoot: "root",
      nativeCall: {
        title: "ignore this",
        args: { Path: "one" },
        locations: [{ path: "two" }],
        rawInput: { file_path: "three" },
        content: [{ type: "diff", path: "four" }],
      },
    }).sort(),
    ["copy", "four", "one", "root", "three", "two"],
  );
});
