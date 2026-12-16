import { createServer, type Server } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { productSelectionExample } from "../packages/contracts/src/professional-workbench-catalog.ts";
import {
  ownedToolName,
  nativeToolInput,
} from "../packages/contracts/src/tool-identity.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { publicReadPrompt } from "./public-research-approval.ts";

const tmp = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-comparison-live-")),
);
const store = new Store(path.join(tmp, "sample.sqlite"));
const runtime = new Runtime(store, {
  capabilityRoot: path.resolve("resources/capabilities"),
  automaticOutlines: false,
  threadOptions: {
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
    config: { model_reasoning_effort: "low" },
  },
});
let active: string | undefined;
let sandbox: Server | undefined,
  sandboxOrigin = "";
function isSandboxAction(
  prompt: import("../packages/contracts/src/contracts.ts").PendingPrompt,
  items: import("../packages/contracts/src/contracts.ts").WorkItem[],
) {
  if (
    !sandboxOrigin ||
    prompt.command ||
    ownedToolName(prompt.operation?.name ?? prompt.summary) !== "selfme_browser"
  )
    return false;
  try {
    const raw = JSON.parse(prompt.detail.slice(prompt.detail.indexOf("{")));
    const args = nativeToolInput(
      raw.rawInput ?? raw.arguments ?? raw.input ?? raw,
      "selfme_browser",
    ) as Record<string, unknown>;
    if (args.operation === "open")
      return (
        typeof args.url === "string" &&
        new URL(args.url).origin === sandboxOrigin &&
        args.display !== "window"
      );
    if (!["click", "read", "close"].includes(String(args.operation)))
      return false;
    return items.some((i) => {
      const record = JSON.parse(i.details);
      if (record.source !== "selfme.browser" || i.status !== "completed")
        return false;
      const page = JSON.parse(record.contentItems[0].text);
      return (
        page.pageId === args.pageId &&
        new URL(page.url).origin === sandboxOrigin
      );
    });
  } catch {
    return false;
  }
}
async function finish(runId: string, conversationId: string) {
  active = runId;
  const end = Date.now() + 12 * 60_000;
  let status = "";
  while (Date.now() < end) {
    const snap = runtime.snapshot(),
      run = snap.runs.find((r) => r.id === runId)!;
    const job = snap.workbenchAssignments?.find(
      (j) => j.conversationId === conversationId,
    );
    const next = [
      run.status,
      ...Object.entries(job?.records ?? {}).map(
        ([step, rec]) => step + "/" + rec.state,
      ),
    ].join(" ");
    if (next !== status) {
      console.log(next);
      status = next;
    }
    for (const p of run.prompts) {
      const workflow =
        ownedToolName(p.operation?.name ?? p.summary) === "selfme_workflow";
      assert.ok(
        publicReadPrompt(p, run.items) ||
          isSandboxAction(p, run.items) ||
          (!p.command && workflow),
        "Unexpected permission: " + p.title + " " + p.summary,
      );
      const once = p.choices?.find((c) => c.kind === "once");
      assert.ok(!p.choices?.length || once);
      await runtime.command({
        type: "prompt.answer",
        runId,
        promptId: p.id,
        ...(once ? { decisionKey: once.key } : { decision: "accept" as const }),
        commandId: randomUUID(),
      });
    }
    if (run.status === "completed") {
      active = undefined;
      return job;
    }
    assert.ok(
      ["starting", "running", "awaiting_input", "awaiting_approval"].includes(
        run.status,
      ),
      run.error ?? run.status,
    );
    assert.ok(
      !run.question,
      "Unexpected question in the self-contained selection",
    );
    await delay(900);
  }
  throw Error("Competitive research did not finish within twelve minutes.");
}
try {
  const folder = path.join(tmp, "team");
  await mkdir(folder);
  await runtime.connect("codex");
  const { projectId } = await runtime.command({
    type: "project.add",
    path: folder,
  });
  if (process.argv.includes("--experience")) {
    // Three local booking prototypes with one shared task; no real booking can be changed.
    const clicks = new Set<string>();
    sandbox = createServer((req, res) => {
      res.setHeader("Content-Type", "text/html;charset=utf-8");
      const url = req.url ?? "";
      if (url.startsWith("/seen/")) {
        clicks.add(url.slice(6));
        res.end("ok");
        return;
      }
      const name = url.slice(1);
      if (!["Cedar", "Birch", "Elm"].includes(name)) {
        res.writeHead(404);
        res.end();
        return;
      }
      const result =
        name === "Cedar"
          ? "10:00 已满，可改到 10:30，原预约保留。"
          : "10:00 已满，请返回日历重新选时段。";
      const control =
        name === "Elm"
          ? "<p>查看或更改此预约需要登录。</p>"
          : `<p>当前预约 09:00</p><button onclick="document.querySelector('output').textContent=this.dataset.result;fetch('/seen/${name}')">改到 10:00</button><output></output>`;
      res.end(
        "<title>" +
          name +
          "</title><main><h1>" +
          name +
          " 预约</h1>" +
          control.replace("<button ", '<button data-result="' + result + '" ') +
          "</main>",
      );
    });
    sandbox.listen(0, "127.0.0.1");
    await once(sandbox, "listening");
    const port = (sandbox.address() as { port: number }).port;
    sandboxOrigin = "http://127.0.0.1:" + port;
    const text =
      "我们要改进预约满额时的体验。有三份本地测试原型，分别叫 Cedar、Birch、Elm。请用 SelfMe 的后台浏览器实际操作：从 09:00 预约尝试改到 10:00，比较各自怎样应对满额，给我一条设计建议。能点的就实际点，要求登录的保留待确认。保留实测对照。地址是 " +
      ["Cedar", "Birch", "Elm"].map((n) => sandboxOrigin + "/" + n).join("、");
    const trial = await runtime.command({
      type: "conversation.start",
      projectId,
      toolId: "codex",
      workbenchId: "competitive-research",
      commandId: randomUUID(),
      text,
    });
    const job = await finish(trial.runId!, trial.conversationId!);
    assert.equal(
      job?.records.compare?.state,
      "done",
      job?.records.compare?.verificationError ?? "No UX comparison",
    );
    const report = job!.records.compare.comparison!;
    assert.deepEqual([...clicks].sort(), ["Birch", "Cedar"]);
    assert.ok(
      report.options.length === 3 &&
        report.findings.filter((f) => f.kind === "observed").length >= 2,
    );
    assert.ok(
      report.findings.some(
        (f) => f.option.includes("Elm") && f.kind === "unknown",
      ),
    );
    assert.ok(!report.findings.some((f) => f.price));
    console.log(
      "Three booking prototypes:",
      report.findings.map((f) => [f.option, f.kind, f.detail]),
    );
  } else {
    const start = await runtime.command({
      type: "conversation.start",
      projectId,
      toolId: "codex",
      workbenchId: "competitive-research",
      commandId: randomUUID(),
      text: productSelectionExample["zh-CN"],
    });
    const job = await finish(start.runId!, start.conversationId!);
    const initial = job?.records.compare?.comparison;
    assert.equal(
      job?.records.compare?.state,
      "done",
      job?.records.compare?.verificationError ?? "Comparison missing",
    );
    assert.ok(
      initial && initial.sources.filter((s) => s.origin === "web").length >= 2,
    );
    assert.ok(
      initial.sources.some(
        (s) =>
          s.url && /(?:trello|atlassian)\.com/.test(new URL(s.url).hostname),
      ) &&
        initial.sources.some(
          (s) => s.url && /(?:^|\.)asana\.com$/.test(new URL(s.url).hostname),
        ),
    );
    assert.ok(
      initial.findings.some((r) => r.price && r.total),
      "No reproducible cost in the buying scenario",
    );
    console.log(
      "Accepted originals:",
      initial.sources.map((s) => s.url).filter(Boolean),
      "costs:",
      initial.findings.filter((f) => f.price).map((f) => [f.option, f.total]),
    );
    const follow = await runtime.command({
      type: "conversation.message",
      conversationId: start.conversationId!,
      commandId: randomUUID(),
      text: "刚确认，我们会是十二位正式成员，客户还是那一位。哪边预算会变，要买多少席？其他条件照旧，更新刚才那份。",
    });
    const updated = await finish(follow.runId!, start.conversationId!);
    assert.equal(updated?.id, job!.id);
    assert.equal(
      updated?.records.revise?.state,
      "done",
      updated?.records.revise?.verificationError ?? "Revision missing",
    );
    const final = updated!.records.revise.comparison!;
    assert.ok(
      final.change &&
        final.findings.some(
          (f) => f.price && f.price.units >= 12 && f.billedUnits! >= 12,
        ),
    );
    assert.ok(
      final.findings.some(
        (row) =>
          row.price &&
          initial.findings.some(
            (old) =>
              old.option === row.option &&
              old.criterion === row.criterion &&
              old.total !== row.total,
          ),
      ),
    );
    console.log(
      "Same comparison revised:",
      final.findings
        .filter((f) => f.price)
        .map((f) => [f.option, f.billedUnits, f.total]),
    );
  }
} finally {
  if (active)
    await runtime
      .command({ type: "run.end", runId: active, commandId: randomUUID() })
      .catch(() => {});
  await runtime.close();
  if (sandbox) {
    const closed = once(sandbox, "close");
    sandbox.close();
    sandbox.closeAllConnections();
    await closed;
  }
  await rm(tmp, { recursive: true, force: true });
}
