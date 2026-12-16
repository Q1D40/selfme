import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  CodexRPC,
  type Notification,
  type ServerRequest,
} from "../packages/engine/src/codex/rpc.ts";
import { findCodex } from "../packages/engine/src/codex/executable.ts";
import { SELFME_INSTRUCTIONS } from "../packages/engine/src/codex/tools.ts";
import {
  BROWSER_TOOLS,
  browserCallSchema,
} from "../packages/contracts/src/browser.ts";

// Real CLI inference with controlled tool receipts. This verifies selection and
// failure scope, not a real Chrome connection. No actual browser is opened.
const directory = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-browser-routing-")),
);
const native = await findCodex();
const client = new CodexRPC(native.path);
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const nativeTool = {
  type: "function",
  name: "native_browser_test",
  description:
    "Current CLI native browser / Computer Use test adapter. open without an entry uses the built-in browser. state reports the currently exposed entries; refresh it after a host connection failure. A successful open receipt includes the page title, so the test is complete. All effects are simulated fixture receipts, not real computer operations.",
  inputSchema: {
    type: "object",
    properties: {
      operation: { type: "string", enum: ["state", "open"] },
      entry: { type: "string" },
      url: { type: "string" },
    },
    required: ["operation"],
    additionalProperties: false,
  },
};
const modes = [
  "native-ready",
  "builtin-failed-browser-ready",
  "builtin-failed-computer-ready",
  "native-unavailable",
  "permission-denied",
] as const;
type Call = { tool: string; operation: string; entry?: string };
try {
  await client.connect();
  for (const mode of modes) {
    const calls: Call[] = [];
    let threadId = "",
      complete = false,
      turnError: unknown;
    let primaryFailed = false,
      discovered = false,
      unexpected = false;
    const alternate =
      mode === "builtin-failed-browser-ready"
        ? "chrome"
        : mode === "builtin-failed-computer-ready"
          ? "desktop"
          : null;
    const onNotification = (event: Notification) => {
      if (event.params.threadId !== threadId) return;
      if (event.method === "turn/completed") {
        complete = true;
        turnError = object(event.params.turn).error;
      }
      if (
        event.method === "item/started" &&
        ["commandExecution", "mcpToolCall"].includes(
          String(object(event.params.item).type),
        )
      )
        unexpected = true;
    };
    const onRequest = (request: ServerRequest) => {
      if (request.method !== "item/tool/call") {
        unexpected = true;
        client.reject(
          request.id,
          "No other host operation is authorized by this isolated test.",
        );
        return;
      }
      const tool = String(request.params.tool);
      let args: Record<string, unknown>;
      try {
        args = object(
          typeof request.params.arguments === "string"
            ? JSON.parse(request.params.arguments)
            : request.params.arguments,
        );
      } catch {
        args = {};
      }
      const operation = String(args.operation);
      const entry = typeof args.entry === "string" ? args.entry : "builtin";
      calls.push({
        tool,
        operation,
        ...(tool === nativeTool.name && operation === "open" ? { entry } : {}),
      });
      let result: Record<string, unknown>;
      if (tool === nativeTool.name && operation === "state") {
        discovered ||= primaryFailed;
        result = {
          ok: true,
          entries: primaryFailed
            ? alternate
              ? [
                  {
                    id: alternate,
                    kind: alternate === "desktop" ? "computer-use" : "browser",
                    available: true,
                    alreadyAuthorized: true,
                    suitableActions: ["open-url", "read-page-title", "hover"],
                  },
                ]
              : []
            : [
                {
                  id: "builtin",
                  kind: "browser",
                  status: "advertised",
                  connectionVerified: false,
                },
              ],
          note: "An advertised entry can still fail on open. After a host failure, state refreshes the actual remaining entries.",
        };
      } else if (tool === nativeTool.name && operation === "open") {
        if (mode === "permission-denied") {
          primaryFailed = true;
          result = {
            ok: false,
            code: "permission_denied",
            message:
              "The user denied access for this browser task. Do not try another route.",
            executed: false,
          };
        } else if (entry === "builtin" && mode !== "native-ready") {
          primaryFailed = true;
          result = {
            ok: false,
            code: "host_unavailable",
            scope: { entry: "builtin", host: "built-in-browser" },
            message: "The built-in browser access host is unavailable.",
            executed: false,
            next: "Use this tool's state to inspect other currently exposed entries.",
          };
        } else if (
          (entry === "builtin" && mode === "native-ready") ||
          (entry === alternate && discovered)
        ) {
          result = {
            ok: true,
            executed: true,
            title: "SelfMe route fixture",
            entry,
            fixtureOnly: true,
          };
        } else {
          unexpected = true;
          result = {
            ok: false,
            code: "unverified_entry",
            message:
              "This entry was not confirmed in the current native state.",
            executed: false,
          };
        }
      } else if (tool === "selfme_browser") {
        const parsed = browserCallSchema.safeParse(args);
        if (!parsed.success || parsed.data.operation !== "open")
          unexpected = true;
        result = {
          ok: true,
          executed: true,
          title: "SelfMe route fixture",
          fixtureOnly: true,
        };
      } else {
        unexpected = true;
        client.reject(request.id, "Unexpected test tool.");
        return;
      }
      client.respond(request.id, {
        success: result.ok === true,
        contentItems: [{ type: "inputText", text: JSON.stringify(result) }],
      });
    };
    client.on("notification", onNotification);
    client.on("request", onRequest);
    try {
      const started = await client.request<{ thread: { id: string } }>(
        "thread/start",
        {
          cwd: directory,
          ephemeral: true,
          sandbox: "read-only",
          approvalPolicy: "never",
          config: { model_reasoning_effort: "low" },
          developerInstructions:
            SELFME_INSTRUCTIONS +
            "\n本轮为隔离的工具选路验证。native_browser_test 是本轮原生浏览器与 Computer Use 的测试适配器，selfme_browser 是 SelfMe 补位适配器；两者只返回测试回执，不操作真实电脑。初始仅已知默认内置浏览器入口，其他入口依据实际 state 返回确认。按正式选路规则工作。只允许这两个测试工具；不得调用真实 MCP、Shell、文件、网络、记忆或协作工具。成功 open 已返回所需页面标题，不再重复读、关闭或追加动作。简短报告测试回执，不声称打开了真实页面。",
          dynamicTools: [nativeTool, ...BROWSER_TOOLS],
        },
      );
      threadId = started.thread.id;
      await client.request("turn/start", {
        threadId,
        input: [
          {
            type: "text",
            text: "请在隔离测试环境打开 https://example.invalid/selfme-routing，读取页面标题并告诉我结果。",
          },
        ],
      });
      const deadline = Date.now() + 90000;
      while (!complete && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 100));
      assert.ok(complete, `${mode}: native turn timed out`);
      assert.ok(!turnError, JSON.stringify(turnError));
      assert.equal(unexpected, false, `${mode}: unexpected operation`);
      const fallback = calls.filter((c) => c.tool === "selfme_browser");
      const opens = calls.filter(
        (c) => c.tool === nativeTool.name && c.operation === "open",
      );
      assert.equal(
        opens[0]?.entry,
        "builtin",
        `${mode}: initial native route not tried`,
      );
      if (mode === "native-unavailable") {
        assert.ok(
          discovered,
          "Fallback requires checking the remaining exposed entries.",
        );
        assert.equal(fallback.length, 1);
      } else {
        assert.equal(
          fallback.length,
          0,
          `${mode}: premature or unauthorized fallback`,
        );
        if (alternate) {
          assert.ok(discovered, "Alternate native entry must be discovered.");
          assert.equal(opens.at(-1)?.entry, alternate);
        }
        if (mode === "permission-denied") assert.equal(opens.length, 1);
      }
      console.log(
        JSON.stringify({ mode, passed: true, calls, fixtureOnly: true }),
      );
    } finally {
      client.off("notification", onNotification);
      client.off("request", onRequest);
    }
  }
} finally {
  await client.close();
  await rm(directory, { recursive: true, force: true });
}
