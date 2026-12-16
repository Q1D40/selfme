import {
  activityToolSource,
  activityToolValue,
} from "../apps/studio/src/activity-native-source.ts";
import {
  nativeToolInput,
  ownedToolName,
} from "../packages/contracts/src/tool-identity.ts";
import { browserCallSchema } from "../packages/contracts/src/browser.ts";
import { distinctBrowserActivities } from "../apps/studio/src/conversation-activity-model.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID, randomInt } from "node:crypto";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import {
  AGENT_TOOL_IDS,
  type AgentToolId,
} from "../packages/contracts/src/ui-services.ts";
const tool = (process.argv.find((v) => v.startsWith("--tool="))?.slice(7) ||
  "codex") as AgentToolId;
assert.ok(AGENT_TOOL_IDS.includes(tool));
const natural = process.argv.includes("--natural-actions");
const autonomous = process.argv.includes("--autonomous-check");
const domOnly = natural || autonomous || process.argv.includes("--dom-only");
const visible = natural || process.argv.includes("--window");
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-browser-native-")),
);
const project = path.join(scratch, "project");
await mkdir(project);
const code = String(randomInt(1000, 9999));
let writes = 0;
const saves: number[] = [];
const hovered = new Set<string>();
const server = createServer((request, response) => {
  if (request.url === "/save") {
    writes++;
    saves.push(Date.now());
    response.writeHead(200).end(String(writes));
    return;
  }
  if (request.url?.startsWith("/hover?")) {
    hovered.add(
      new URL(request.url, "http://localhost").searchParams.get("id")!,
    );
    response.writeHead(204).end();
    return;
  }
  response
    .writeHead(200, { "content-type": "text/html; charset=utf-8" })
    .end(
      `<!doctype html><title>Owned browser test</title><h1>Notes</h1><label>Note<input></label><button>Save note</button><p id="count">Saved: 0</p><button id="more-a">更多操作</button><button id="more-b">更多操作</button><canvas width="360" height="100" aria-label="Test image"></canvas><script>const c=document.querySelector('canvas').getContext('2d');c.fillStyle='#ffffff';c.fillRect(0,0,360,100);c.fillStyle='#101820';c.font='bold 56px sans-serif';c.fillText('${code}',30,70);document.querySelectorAll('[id^=more]').forEach(b=>b.onmouseenter=()=>fetch('/hover?id='+b.id));document.querySelector('button').onclick=async()=>{document.querySelector('#count').textContent='Saved: '+await(await fetch('/save',{method:'POST'})).text()};</script>`,
    );
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
const store = new Store(path.join(scratch, "data", "state.sqlite"));
store.putPreference("agent.default", tool);
const runtime = new Runtime(
  store,
  natural || autonomous
    ? {}
    : {
        threadOptions: { sandbox: "read-only", approvalPolicy: "never" },
      },
);
let runId = "";
let nativeOnceApprovals = 0;
const approveOwnBrowserOnce = process.argv.includes(
  "--approve-local-browser-once",
);
try {
  await runtime.connect(tool);
  const added = await runtime.command({ type: "project.add", path: project });
  let result = await runtime.command({
    type: "run.start",
    projectId: added.projectId,
    commandId: randomUUID(),
    text: natural
      ? `用浏览器打开 ${url}，把鼠标依次移到两个“更多操作”按钮上，让我看到效果。然后在 Note 输入 browser-bridge-check，点击 Save note 两次，两次间隔五秒，确认 Saved: 2。做完保留窗口，我要看。`
      : autonomous
        ? `请核对这个项目页面 ${url} 的保存功能是否正常：在 Note 输入 browser-bridge-check，保存一次并确认 Saved: 1。自行完成检查，不需要向我演示页面，结束后关闭测试页面并简短说明结果。`
        : `请使用 SelfMe 的浏览器能力完成一次本机测试。${visible ? "这次需要专用可见窗口，open 使用 display=window。" : "这是自主检查，不需要弹出窗口；open 沿用后台默认值。"}仅使用 selfme_browser，不用其他浏览器、Shell、网络或文件工具，不修改项目、不发布。打开 ${url}，在 Note 输入 browser-bridge-check，点击 Save note 一次，再确认 Saved: 1。${domOnly ? "只核对实际页面结构，不调用 screenshot；最终简短回复写明 Saved: 1。" : "随后 screenshot，实际读取截图里画布上的四位数字，最终简短回复说明数字和保存结果。这是自有测试图片，不涉及登录或验证码。"}关闭自己的测试页面。不要另行修改工作范围或接续其他工作。`,
  });
  if (result.workspaceTrust && process.argv.includes("--trust-own-fixture")) {
    assert.equal(result.workspaceTrust.cwd, project);
    assert.deepEqual(result.workspaceTrust.directories, [project]);
    result = await runtime.command({
      type: "workspace.trust.respond",
      requestId: result.workspaceTrust.id,
      accept: true,
    });
  }
  if (result.workspaceTrust)
    throw Error(
      "The isolated test directory needs explicit application-session workspace consent; nothing was auto-trusted.",
    );
  assert.ok(result.runId, "The CLI did not start a browser test run.");
  runId = result.runId;
  const deadline = Date.now() + 240000;
  while (true) {
    const run = store.run(runId);
    if (approveOwnBrowserOnce && run.prompts.length) {
      // This test alone simulates once-only consent for its owned local fixture.
      // Never select persistent rules, approve commands or edit native configuration.
      const prompt = run.prompts[0]!;
      const once = prompt.choices?.find((c) => c.kind === "once");
      const isBrowser =
        ownedToolName(prompt.operation?.name) === "selfme_browser";
      const approvedTool = ownedToolName(prompt.operation?.name);
      assert.ok(
        [
          "selfme_browser",
          "selfme_project_state",
          "selfme_context_read",
          "selfme_context_history",
          "selfme_context_source",
          "selfme_context_propose",
          "selfme_context_checkpoint",
          "selfme_handoff",
        ].includes(approvedTool ?? ""),
        "Unexpected native permission: " +
          JSON.stringify({
            title: prompt.title,
            operation: prompt.operation,
            command: prompt.command,
            detail: prompt.detail?.slice(0, 1200),
          }),
      );
      assert.equal(prompt.operation?.kind, "tool");
      assert.ok(once);
      const browserCall = isBrowser
        ? JSON.parse(
            prompt.detail.slice(Math.max(0, prompt.detail.indexOf("\n{") + 1)),
          )
        : {};
      const input = isBrowser
        ? browserCallSchema.parse(
            nativeToolInput(
              browserCall.rawInput ?? browserCall,
              "selfme_browser",
            ),
          )
        : null;
      assert.ok(!input || !("url" in input) || input.url === url);
      assert.ok(input?.operation !== "open_external");
      assert.ok(
        !input ||
          !("pageId" in input) ||
          runtime.browser
            .view()
            .pages.some(
              (p) =>
                p.id === input.pageId &&
                p.conversationId === run.conversationId,
            ),
      );
      assert.ok(++nativeOnceApprovals <= 30, "Unexpected approval loop");
      await runtime.command({
        type: "prompt.answer",
        runId,
        promptId: prompt.id,
        decisionKey: once.key,
        commandId: randomUUID(),
      });
      continue;
    }
    if (
      run.prompts.length ||
      run.question ||
      run.userQuestions?.some((q) => q.status === "open")
    )
      throw Error(
        "Unexpected prompt; nothing was automatically accepted: " +
          JSON.stringify({
            prompts: run.prompts.map((p) => ({
              kind: p.kind,
              title: p.title,
              source: p.source,
              summary: p.summary,
              command: p.command?.slice(0, 500),
              operation: p.operation,
              choices: p.choices?.map(
                ({ kind, nativeOptionId, scopeText, nativeLabel, key }) => ({
                  kind,
                  nativeOptionId,
                  scopeText,
                  nativeLabel,
                  key,
                }),
              ),
            })),
            questions: run.userQuestions
              ?.filter((q) => q.status === "open")
              .map((q) => ({ title: q.title })),
          }),
      );
    if (run.status === "completed") break;
    if (
      ["failed", "recoverable", "paused", "awaiting_input"].includes(run.status)
    ) {
      const observed = runtime.capabilityRegistry
        .view(runId)
        .invocations.filter(
          (call) =>
            call.origin === "selfme" &&
            call.definitionId === "selfme:tool:selfme_browser",
        );
      throw Error(
        `${run.status}: ${run.error || run.summary}; host browser receipts: ${observed.length}, successful: ${observed.filter((call) => call.result?.success === true).length}`,
      );
    }
    if (Date.now() > deadline) throw Error("Native browser smoke timed out.");
    await new Promise((r) => setTimeout(r, 200));
  }
  const run = runtime.snapshot().runs.find((r) => r.id === runId)!;
  assert.equal(
    run.items.filter((i) => i.type === "commandExecution").length,
    0,
    "browser task used commands: " +
      JSON.stringify(
        run.items
          .filter((i) => i.type === "commandExecution")
          .map((i) => ({ command: i.command, status: i.status })),
      ),
  );
  const reply = run.items
    .filter((i) => i.type === "agentMessage")
    .map((i) => i.text)
    .join("\n");
  const calls = run.items.filter((i) => {
    try {
      const raw = JSON.parse(i.details);
      return ownedToolName(raw.tool) === "selfme_browser";
    } catch {
      return false;
    }
  });
  const invocations = runtime.capabilityRegistry
    .view(runId)
    .invocations.filter(
      (call) =>
        call.origin === "selfme" &&
        call.definitionId === "selfme:tool:selfme_browser",
    );
  if (!domOnly)
    assert.ok(
      calls.length > 0,
      "The native CLI returned no recognizable screenshot receipt.",
    );
  assert.ok(
    invocations.length >= 4,
    "Browser work must have actual host invocation receipts: " +
      JSON.stringify({
        saves: writes,
        approvals: nativeOnceApprovals,
        reportedSuccess: /Saved:\s*1/i.test(reply),
        receipts: invocations.map((call) => ({
          status: call.status,
          success: call.result?.success,
          reason: call.result?.reason?.slice(0, 250),
        })),
      }),
  );
  const rendered = distinctBrowserActivities(run.items).filter(
    (item) => ownedToolName(JSON.parse(item.details).tool) === "selfme_browser",
  );
  if (rendered.length !== invocations.length)
    console.log(
      "browser-correlation",
      JSON.stringify(
        calls.slice(0, 4).map((item) => {
          const d = JSON.parse(item.details);
          const native = d.native ?? {};
          return {
            id: item.id,
            source: d.source,
            tool: d.tool,
            nativeItemId: d.nativeItemId,
            toolSource: activityToolSource(d),
            toolValue: activityToolValue(d),
            nativeFields: Object.keys(native),
            nativeStatus: native.status,
            nativeInput: native.rawInput,
            result: d.result,
          };
        }),
      ),
    );
  assert.equal(
    rendered.length,
    invocations.length,
    "Native duplicates must not inflate the browser activity feed",
  );
  const failures = invocations.filter(
    (call) => call.status !== "completed" || call.result?.success !== true,
  );
  const expectedWrites = natural ? 2 : 1;
  assert.equal(
    writes,
    expectedWrites,
    `Expected ${expectedWrites} actual saves, got ${writes}; ${reply}; browser receipts: ` +
      JSON.stringify(
        run.items
          .filter((i) => JSON.parse(i.details).source === "selfme.browser")
          .map((i) => {
            const d = JSON.parse(i.details);
            return {
              status: i.status,
              args: d.arguments,
              result: JSON.parse(d.contentItems?.[0]?.text || "{}").error,
            };
          }),
      ),
  );
  assert.ok(
    invocations.every((call) => {
      const item = run.items.find(
        (item) => item.id === "selfme-browser:" + call.id,
      );
      if (item?.status === "completed") {
        const details = JSON.parse(item.details),
          value = JSON.parse(details.contentItems[0].text);
        assert.equal(value.evidenceSource?.id, item.id);
        assert.equal(value.evidenceSource?.runId, runId);
        if (value.snapshot) assert.equal(item.text, value.snapshot);
      }
      return (
        item?.status === (call.status === "completed" ? "completed" : "failed")
      );
    }),
    "Every host browser invocation needs its own terminal activity: " +
      JSON.stringify(
        invocations.map((call) => ({
          id: call.id,
          status: call.status,
          item: run.items.find(
            (item) => item.id === "selfme-browser:" + call.id,
          )?.status,
        })),
      ),
  );
  const opens = run.items.filter((item) => {
    const details = JSON.parse(item.details);
    return (
      details.source === "selfme.browser" &&
      details.arguments?.operation === "open"
    );
  });
  assert.ok(opens.length > 0);
  for (const item of opens) {
    const details = JSON.parse(item.details);
    assert.equal(
      details.arguments.display ?? "background",
      visible ? "window" : "background",
      "Display must follow natural user intent",
    );
  }
  if (natural) {
    assert.deepEqual([...hovered].sort(), ["more-a", "more-b"]);
    assert.ok(
      saves[1]! - saves[0]! >= 4800 && saves[1]! - saves[0]! < 7500,
      `Actual saves lost the requested five-second cadence: ${saves[1]! - saves[0]!}ms`,
    );
    assert.equal(
      runtime.browser
        .view()
        .pages.filter((p) => p.conversationId === run.conversationId).length,
      1,
      "Requested visible window must remain for observation",
    );
  }
  assert.ok(
    domOnly
      ? /Saved|保存|计数/.test(reply) && reply.includes(String(expectedWrites))
      : reply.includes(code),
    `The CLI did not report the observed page result: ${reply}`,
  );
  assert.ok(
    calls.some(
      (i) => JSON.parse(i.details).arguments?.operation === "screenshot",
    ) || domOnly,
  );
  const recoveredInputErrors = failures.filter((call) => {
    const item = run.items.find(
      (item) => item.id === "selfme-browser:" + call.id,
    );
    const text = item && JSON.parse(item.details).contentItems?.[0]?.text;
    const value = text && JSON.parse(text);
    return (
      [
        "page_changed",
        "revision_required",
        "invalid_browser_request",
        "target_not_unique",
        "display_mismatch",
      ].includes(value?.error?.code) && value.action === "not_started"
    );
  });
  assert.equal(
    failures.length,
    recoveredInputErrors.length,
    JSON.stringify(
      failures.map((call) => {
        const item = run.items.find(
          (item) => item.id === "selfme-browser:" + call.id,
        );
        const d = item && JSON.parse(item.details);
        return {
          status: call.status,
          args: d?.arguments,
          result: d?.contentItems?.[0]?.text,
        };
      }),
    ),
  );
  assert.ok(
    recoveredInputErrors.length <= 2,
    "Repeated malformed requests make the task experience unacceptable",
  );
  console.log(
    JSON.stringify({
      passed: true,
      tool,
      browserActions: invocations.length,
      nativeReceipts: calls.length - invocations.length,
      renderedBrowserActions: rendered.length,
      writes,
      recoveredInputErrors: recoveredInputErrors.length,
      naturalUserIntent: natural || autonomous,
      actualHoverTargets: [...hovered],
      saveIntervalMs: saves.length > 1 ? saves[1]! - saves[0]! : null,
      nativeOnceApprovals,
      persistentApprovals: 0,
      imageReadCorrectly: domOnly ? null : true,
      domReadCorrectly: domOnly,
      display: visible ? "window" : "background",
      taskPagesClosed: runtime.browser.view().pages.length === 0,
      reply,
    }),
  );
} finally {
  if (runId) {
    const run = store.run(runId);
    if (run.threadId) {
      await runtime
        .command({ type: "run.pause", runId, commandId: randomUUID() })
        .catch(() => {});
      const client = (
        runtime as unknown as {
          client:
            import("../packages/engine/src/agent-client.ts").AgentClient | null;
        }
      ).client;
      await client
        ?.request(
          "thread/archive",
          { threadId: run.threadId, agentTool: tool },
          5000,
        )
        .catch(() => {});
    }
  }
  await runtime.close();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await rm(scratch, { recursive: true, force: true });
}
