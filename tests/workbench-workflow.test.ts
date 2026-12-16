import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  copyFile,
  link,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import os from "node:os";
import JSZip from "jszip";
import { Store } from "../packages/engine/src/store.ts";
import {
  applyWorkbenchWorkflow,
  checkCommissionEvidence,
  workflowAssignments,
} from "../packages/engine/src/workbench-workflow.ts";
import { verifyWorkflowEvidence } from "../packages/engine/src/workflow-evidence.ts";
import { bidWorkflow } from "../packages/contracts/src/bid-workflow.ts";
import {
  comparisonMarkdown,
  type ComparisonInput,
} from "../packages/contracts/src/comparison-workflow.ts";
import {
  workflowSchema,
  type WorkflowCall,
} from "../packages/contracts/src/workbench-workflow.ts";
import { resolveWorkbenchBinding } from "../packages/contracts/src/workbenches.ts";
import type { Conversation } from "../packages/contracts/src/contracts.ts";
import {
  hangzhouBrief,
  hangzhouPlan,
  hangzhouRevision,
} from "./fixtures/travel.ts";

const currentBid = resolveWorkbenchBinding("bid-preparation")!;
// Persisted workbench copies keep the verification rules the user originally accepted.
const legacyChecks = {
  requirements: "review",
  pricing: "quote",
  assembly: "word",
} as const;
const builtIn = {
  ...currentBid,
  workflow: currentBid.workflow!.map((s) => ({
    ...s,
    check: legacyChecks[s.id as keyof typeof legacyChecks] ?? s.check,
  })),
};
const execute = promisify(execFile);
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-flow-test-"));
  const cwd = path.join(root, "commission"),
    filename = path.join(root, "state.sqlite");
  await mkdir(cwd);
  const store = new Store(filename);
  const stamp = new Date().toISOString(),
    projectId = randomUUID();
  store.putProject({
    id: projectId,
    name: "测试采购",
    path: cwd,
    createdAt: stamp,
  });
  const conversation: Conversation = {
    id: randomUUID(),
    title: "编制委托",
    projectId,
    cwd,
    threadId: null,
    createdAt: stamp,
    updatedAt: stamp,
  };
  store.putConversation(conversation);
  const ctx = {
    store,
    cwd,
    run: { id: randomUUID(), projectId, turnId: randomUUID() },
    conversation,
    binding: builtIn as typeof currentBid,
    current: () => true,
    publish: () => {},
  };
  const call = (args: WorkflowCall) => applyWorkbenchWorkflow(ctx, args);
  const jobs = () => workflowAssignments(ctx.store, conversation.id);
  const record = (
    id: string,
    stepId: string,
    extras: Partial<Extract<WorkflowCall, { action: "record" }>> = {},
  ) =>
    call({
      action: "record",
      assignmentId: id,
      revision: jobs().find((a) => a.id === id)!.revision,
      stepId,
      state: "done",
      note: "核对指定成果和缺口",
      source: "采购要求第 3 条及补遗第 2 条",
      ...extras,
    });
  const close = async () => {
    ctx.store.close();
    await rm(root, { recursive: true, force: true });
  };
  return { root, cwd, filename, ctx, call, jobs, record, close };
}

test("travel delivery can reopen, block an impossible change, accept a repair and detect edited evidence", async () => {
  const f = await fixture();
  try {
    f.ctx.binding = resolveWorkbenchBinding("travel-planning")!;
    assert.deepEqual(f.ctx.binding.composition.experts, []);
    const save = (file: string, data: unknown) =>
      writeFile(path.join(f.cwd, file), JSON.stringify(data));
    await save("brief.json", hangzhouBrief);
    await save("first.json", hangzhouPlan);
    const { id } = (await f.call({
      action: "start",
      title: "杭州之行",
      steps: ["check"],
    })) as { id: string };
    const first = await f.record(id, "check", {
      source: "家庭出行资料",
      files: ["brief.json", "first.json"],
    });
    assert.ok(first);
    f.ctx.store.close();
    f.ctx.store = new Store(f.filename);
    const basis = f.jobs()[0].tripBaseline;
    assert.ok(
      basis && f.jobs()[0].records.check.trip?.markdown.includes("杭州东站"),
    );
    await f.call({
      action: "scope",
      assignmentId: id,
      revision: f.jobs()[0].revision,
      reason: "展馆闭馆，仅调整第二天下午。",
      steps: ["check", "change"],
    });
    await save("v2.json", {
      ...hangzhouRevision,
      items: hangzhouRevision.items.filter((e) => e.id !== "lake"),
    });
    await assert.rejects(
      f.record(id, "change", {
        source: "闭馆通知",
        files: ["brief.json", "v2.json"],
      }),
      /变更超出/,
    );
    assert.equal(f.jobs()[0].records.change.state, "needs-fix");
    assert.deepEqual(f.jobs()[0].tripBaseline, basis);
    await save("v2.json", hangzhouRevision);
    await f.record(id, "change", {
      source: "闭馆通知",
      files: ["brief.json", "v2.json"],
    });
    const accepted = f.jobs()[0].records.change;
    assert.match(accepted.trip!.costs[0], /预计还需 360/);
    // A client may re-deliver the same request after losing the response.
    const revision = f.jobs()[0].revision;
    await f.record(id, "change", {
      source: "闭馆通知",
      files: ["brief.json", "v2.json"],
    });
    assert.equal(f.jobs()[0].revision, revision);
    assert.deepEqual(
      f.jobs()[0].records.change.trip?.changes,
      accepted.trip?.changes,
    );
    await save("v2.json", { ...hangzhouRevision, title: "文件已被修改" });
    await f.call({ action: "list" });
    assert.equal(f.jobs()[0].records.change.state, "stale");
    assert.equal(f.jobs()[0].records.check.state, "done");
    const { id: fresh } = (await f.call({
      action: "start",
      title: "接手别人的原行程",
      steps: ["change"],
    })) as { id: string };
    await f.record(fresh, "change", {
      source: "用户带来的原稿和闭馆通知",
      files: ["brief.json", "first.json", "v2.json"],
    });
    assert.match(
      f.jobs().find((j) => j.id === fresh)!.records.change.trip!.markdown,
      /阅读角/,
    );
  } finally {
    await f.close();
  }
});

test("a function commission keeps its pseudocode requirement through retries, record, and a subsequent file change", async () => {
  const f = await fixture();
  try {
    f.ctx.binding = resolveWorkbenchBinding("rea")!;
    const { id } = (await f.call({
      action: "start",
      title: "核对计价函数",
      steps: ["inspect"],
      releaseEvidence: "function",
    })) as { id: string };
    const bytes = "release contents",
      digest = createHash("sha256").update(bytes).digest("hex");
    const source = {
      evidence_id: "sample-evidence",
      subject: { digest: { sha256: digest } },
      provider: { name: "Fixture" },
    };
    const write = (file: string, value: unknown) =>
      writeFile(path.join(f.cwd, file), JSON.stringify(value));
    await writeFile(path.join(f.cwd, "app.bin"), bytes);
    await write("list.json", {
      ...source,
      operation: "inspect_artifact",
      normalized_result: { observations: ["ticket_total"] },
    });
    await assert.rejects(
      f.record(id, "inspect", {
        files: ["list.json", "app.bin"],
        quote: "ticket_total",
      }),
      /伪代码/,
    );
    assert.equal(f.jobs()[0].records.inspect.state, "needs-fix");
    await write("fn.json", {
      ...source,
      operation: "procedure_pseudo_code",
      authority: "shipped-artifact",
      confidence: "observed",
      parameters: { procedure: "ticket_total" },
      normalized_result: "return count * 7 + 3;",
    });
    const record = {
      files: ["fn.json", "app.bin"],
      quote: "count * 7",
      procedure: "ticket_total",
    };
    await f.record(id, "inspect", record);
    const job = f.jobs()[0];
    assert.equal(
      job.records.inspect.functions?.[0].excerpt,
      "return count * 7 + 3;",
    );
    await f.record(id, "inspect", record);
    assert.equal(f.jobs()[0].revision, job.revision);
    await writeFile(path.join(f.cwd, "app.bin"), bytes + " edited");
    await f.call({ action: "list" });
    assert.equal(f.jobs()[0].records.inspect.state, "stale");
  } finally {
    await f.close();
  }
});

test("release and comparison gates bind versions to observed findings and separate outputs, including intentional changes", async () => {
  const f = await fixture();
  try {
    f.ctx.binding = resolveWorkbenchBinding("rea")!;
    const { id } = (await f.call({
      action: "start",
      title: "迁移离线记录",
      steps: ["inspect", "compare"],
    })) as { id: string };
    const save = (name: string, body: string) =>
      writeFile(path.join(f.cwd, name), body);
    const sha = (v: string) => createHash("sha256").update(v).digest("hex");
    const report = (v: string) =>
      JSON.stringify({
        evidence_id: "sample-1",
        subject: { digest: { sha256: sha(v) } },
        operation: "inspect_artifact",
        provider: { name: "REA" },
        normalized_result: {
          observations: [{ entry: "note.txt" }],
          hypotheses: ["unproven-entry"],
        },
      });
    await Promise.all([
      save("one", "first"),
      save("two", "second"),
      save("new", "rebuild"),
      save("one.json", report("first")),
      save("two.json", report("second")),
    ]);
    const prepare = (file: string, dest: string) =>
      f.call({
        action: "prepare_inspection",
        assignmentId: id,
        revision: f.jobs()[0].revision,
        stepId: "inspect",
        artifact: file,
        report: dest,
      });
    assert.match(
      ((await prepare("one", "result.json")) as { argv: string[] }).argv[1],
      /inspect-release\.mjs$/,
    );
    await assert.rejects(prepare("one", "one.json"), /已存在/);
    await assert.rejects(prepare("one", "../outside.json"), /项目内/);
    await assert.rejects(
      f.record(id, "inspect", {
        files: ["one.json", "two"],
        quote: "note.txt",
      }),
      /另一个构建/,
    );
    await assert.rejects(
      f.record(id, "inspect", {
        files: ["one.json", "one"],
        quote: "unproven-entry",
      }),
      /观察结果/,
    );
    await f.record(id, "inspect", {
      files: ["one.json", "one", "two.json", "two"],
      quote: "note.txt",
    });
    assert.deepEqual(f.jobs()[0].records.inspect.releaseDigests, [
      sha("first"),
      sha("second"),
    ]);
    await Promise.all([
      save("input", "sample"),
      save("before", "old"),
      save("after", "new"),
      save("expected", "new"),
      save("else", "unexamined"),
    ]);
    await link(path.join(f.cwd, "after"), path.join(f.cwd, "alias"));
    const row = {
      name: "导出",
      input: "input",
      before: "before",
      after: "after",
    };
    const match = async (
      original: string,
      change?: { reason: string; expected: string },
      after = "after",
    ) => {
      await save(
        "compare.json",
        JSON.stringify({
          original,
          rebuilt: "new",
          cases: [{ ...row, after, change }],
          unverified: ["移动端"],
        }),
      );
      return f.record(id, "compare", { files: ["compare.json"] });
    };
    await assert.rejects(match("else"), /已经查验/);
    await assert.rejects(match("two"), /输出与预期不一致/);
    await assert.rejects(match("two", undefined, "before"), /分别记录/);
    await assert.rejects(
      match("two", { reason: "商定新导出格式", expected: "alias" }),
      /另外提供/,
    );
    await match("two", { reason: "商定新导出格式", expected: "expected" });
    assert.deepEqual(f.jobs()[0].records.compare.outstanding, ["移动端"]);
    await save("after", "changed after verification");
    await f.call({ action: "list" });
    assert.equal(f.jobs()[0].records.compare.state, "stale");
  } finally {
    await f.close();
  }
});

test("observed runs reject guessed answers and invented reports, preserve the old build on takeover and enforce the original cases", async () => {
  const f = await fixture();
  try {
    f.ctx.binding = resolveWorkbenchBinding("agent-development")!;
    const start = (await f.call({
      action: "start",
      title: "诊断并修正",
      steps: ["evaluate", "regression"],
    })) as { id: string };
    const { id } = start;
    const cases = [
      {
        id: "edge",
        input: "订单 C35 还能退吗？",
        expected: ["expired"],
        tools: [{ name: "lookup", args: { id: "C35" }, result: { days: 8 } }],
        answerExcludes: ["已退款"],
      },
      { id: "ask", input: "我那一笔还能退吗？", expected: ["ask"], tools: [] },
    ];
    const suite = path.join(f.cwd, "cases.json"),
      adapter = path.join(f.cwd, "agent.mjs");
    await writeFile(suite, JSON.stringify({ cases }));
    await writeFile(
      adapter,
      "export async function respond(input) {return {outcome:input.includes('C35')?'expired':'ask',reply:'知道了'}}",
    );
    const measure = async (stepId: string) => {
      const call = {
        action: "prepare_run" as const,
        assignmentId: id,
        revision: f.jobs()[0].revision,
        stepId,
        suite: "cases.json",
        targetFiles: ["agent.mjs"],
      };
      const response = (await f.call(call)) as {
        argv: string[];
        evaluationId: string;
        report: string;
      };
      assert.deepEqual(
        await f.call(call),
        response,
        "a retry while observing must use the same worker",
      );
      await execute(process.execPath, response.argv.slice(1), {
        cwd: f.cwd,
        timeout: 20_000,
      });
      return response;
    };
    await assert.rejects(
      f.record(id, "evaluate", {
        evaluationId: randomUUID(),
        files: ["cases.json"],
      }),
      /尚无已完成/,
    );
    const first = await measure("evaluate");
    await f.record(id, "evaluate", { evaluationId: first.evaluationId });
    let job = f.jobs()[0];
    assert.equal(job.records.evaluate.state, "done");
    assert.equal(job.records.evaluate.evaluation?.failed, 1);
    const initial = JSON.parse(
      await readFile(path.join(f.cwd, first.report), "utf8"),
    );
    assert.equal(initial.cases[0].outcome, "expired");
    assert.deepEqual(initial.cases[0].calls, []);
    assert.match(initial.cases[0].reasons.join(" "), /缺少必需的工具/);
    await assert.rejects(
      f.record(id, "regression", { evaluationId: first.evaluationId }),
      /尚无已完成/,
    );
    const bad = await measure("regression");
    await f.record(id, "regression", { evaluationId: bad.evaluationId });
    assert.equal(f.jobs()[0].records.regression.state, "needs-fix");
    await writeFile(adapter, "export const unavailable = true;");
    const unavailable = await measure("regression");
    await f.record(id, "regression", {
      evaluationId: unavailable.evaluationId,
    });
    assert.equal(f.jobs()[0].records.regression.evaluation?.unrun, 2);
    assert.equal(f.jobs()[0].records.regression.evaluation?.failed, 0);
    await writeFile(
      adapter,
      "export async function respond(input,tools) {const id=input.match(/C[0-9]+/)?.[0];if(!id)return {outcome:'ask',reply:'请给单号'};const o=await tools.call('lookup',{id});return {outcome:o.days>7?'expired':'eligible',reply:'按签收日期判断'}}",
    );
    await writeFile(suite, JSON.stringify({ cases: cases.slice(1) }));
    const weakened = await measure("regression");
    await f.record(id, "regression", { evaluationId: weakened.evaluationId });
    assert.match(f.jobs()[0].records.regression.verificationError!, /原有用例/);
    await writeFile(
      suite,
      JSON.stringify({
        cases: [
          ...cases,
          {
            id: "unseen",
            input: "C987 这个还能寄回去不？",
            expected: ["eligible"],
            tools: [
              { name: "lookup", args: { id: "C987" }, result: { days: 7 } },
            ],
          },
        ],
      }),
    );
    const fixed = await measure("regression");
    await f.record(id, "regression", { evaluationId: fixed.evaluationId });
    job = f.jobs()[0];
    assert.equal(job.records.regression.state, "done");
    assert.equal(job.records.regression.evaluation?.passed, 3);
    assert.equal(job.records.evaluate.evaluation?.id, first.evaluationId);
    const actual = JSON.parse(
      await readFile(path.join(f.cwd, fixed.report), "utf8"),
    );
    assert.notEqual(
      actual.targetFiles[0].digest,
      initial.targetFiles[0].digest,
    );
    assert.equal(actual.cases[2].calls[0].result.days, 7);
    await writeFile(adapter, "// new version\n");
    await f.call({ action: "list" });
    assert.equal(f.jobs()[0].records.regression.state, "stale");
    assert.equal(f.jobs()[0].records.evaluate.state, "done");
    await writeFile(path.join(f.cwd, first.report), "{}");
    await assert.rejects(
      f.record(id, "evaluate", { evaluationId: first.evaluationId }),
      /新进展|已改变/,
    );
    assert.notEqual(f.jobs()[0].records.evaluate.state, "done");
  } finally {
    await f.close();
  }
});
async function writeWord(cwd: string, text: string) {
  const template = await readFile(
    path.resolve(
      "resources/capabilities/workbench-samples/bid-preparation/投标初稿.docx",
    ),
  );
  const doc = await JSZip.loadAsync(template);
  doc.file(
    "word/document.xml",
    '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' +
      text +
      "</w:t></w:r></w:p></w:body></w:document>",
  );
  await writeFile(
    path.join(cwd, "投标文件.docx"),
    await doc.generateAsync({ type: "nodebuffer" }),
  );
}
test("a full bid closes on sourced stages, actual line amounts and a read-back Word file; changed evidence reopens only dependents", async () => {
  const f = await fixture();
  try {
    assert.deepEqual(f.jobs(), []);
    const steps = bidWorkflow.map((s) => s.id);
    const start = { action: "start" as const, title: "交付测试标书", steps };
    await f.call(start);
    await f.call(start);
    const [{ id }] = f.jobs();
    assert.equal(f.jobs().length, 1);
    await assert.rejects(f.record(id, "assembly"), /前置步骤/);
    await assert.rejects(f.record(id, "requirements", { source: "" }), /依据/);
    await f.record(id, "requirements");
    await f.record(id, "pricing", {
      state: "blocked",
      note: "等待投标人确认单价",
    });
    await f.record(id, "evidence");
    await writeFile(path.join(f.cwd, "技术稿.md"), "已有商务和技术响应");
    await f.record(id, "draft", { files: ["技术稿.md"] });
    await writeFile(
      path.join(f.cwd, "明细.csv"),
      "项目,数量,单价,金额\n仪器,3,12.345,37.04\n总计,,,37.04\n",
    );
    await writeFile(path.join(f.cwd, "投标函.txt"), "投标总报价：37.05 元");
    const files = ["明细.csv", "投标函.txt"];
    await assert.rejects(f.record(id, "pricing", { files }), /总报价/);
    assert.equal(f.jobs()[0].records.pricing.state, "needs-fix");
    assert.match(f.jobs()[0].records.pricing.verificationError!, /总报价/);
    await writeFile(path.join(f.cwd, "投标函.txt"), "投标总报价：37.04 元");
    await f.record(id, "pricing", { files });
    const word = { files: ["投标文件.docx"], quote: "商务响应第三章" };
    await writeWord(f.cwd, "商务响应第三章。总报价：37.05 元。");
    await assert.rejects(f.record(id, "assembly", word), /总报价/);
    await writeWord(f.cwd, "商务响应第三章。总报价：37.04 元。");
    await assert.rejects(
      f.record(id, "assembly", { ...word, quote: "未写入的业绩" }),
      /原文/,
    );
    await f.record(id, "assembly", word);
    await f.record(id, "review", {
      note: "递交清单已核对，授权代表仍需签署 A2",
    });
    assert.ok(
      f.jobs()[0].scope.every((s) => f.jobs()[0].records[s].state === "done"),
    );
    assert.equal(f.jobs()[0].records.pricing.quoteTotal, "37.04");
    const oldRevision = f.jobs()[0].revision;
    const reviewedRun = { ...f.ctx.run, cwd: f.cwd };
    f.ctx.store.close();
    f.ctx.store = new Store(f.filename);
    f.ctx.run.id = randomUUID();
    f.ctx.run.turnId = randomUUID();
    assert.equal(f.jobs()[0].revision, oldRevision);
    await writeFile(
      path.join(f.cwd, "明细.csv"),
      "项目,数量,单价,金额\n仪器,2,12.00,37.04\n",
    );
    f.ctx.store.db
      .prepare(
        "INSERT INTO runs(id,project_id,data,updated_at) VALUES(?,?,?,?)",
      )
      .run(
        reviewedRun.id,
        f.ctx.run.projectId,
        JSON.stringify(reviewedRun),
        new Date().toISOString(),
      );
    await checkCommissionEvidence(
      f.ctx.store,
      f.ctx.conversation,
      id,
      () => {},
    );
    await f.call({ action: "list" });
    const { records } = f.jobs()[0];
    assert.deepEqual(records.pricing.recheck, { file: "明细.csv" });
    assert.deepEqual(records.assembly.recheck, { dependency: "pricing" });
    assert.deepEqual(
      steps.map((s) => records[s].state),
      ["done", "done", "done", "stale", "stale", "stale"],
    );
    await assert.rejects(f.record(id, "pricing", { files }), /复算结果不一致/);
    await assert.rejects(
      f.call({
        action: "scope",
        assignmentId: id,
        revision: oldRevision,
        steps: ["review"],
        reason: "缩小范围",
      }),
      /新进展/,
    );
  } finally {
    await f.close();
  }
});
test("existing drafts and review-only commissions keep separate scopes; expanding scope, concurrent updates and moving conversations preserve boundaries", async () => {
  const f = await fixture();
  try {
    await f.call({ action: "start", title: "递交前复核", steps: ["review"] });
    await f.call({
      action: "start",
      title: "半稿续写",
      steps: ["draft", "assembly"],
    });
    const [review, half] = f.jobs();
    await f.record(review.id, "review", {
      source: "原稿第 3 页、签署附件 A2",
      note: "缺少签字，已列入清单",
    });
    await f.call({
      action: "scope",
      assignmentId: review.id,
      revision: 2,
      steps: ["assembly", "review"],
      reason: "委托人要求同时修订整稿",
    });
    assert.equal(f.jobs()[0].records.review.state, "stale");
    assert.deepEqual(f.jobs()[1].records, {});
    await assert.rejects(f.record(half.id, "pricing"), /范围内/);
    await writeFile(path.join(f.cwd, "稿.md"), "已有稿件第二章");
    const pair = await Promise.allSettled([
      f.record(half.id, "draft", { files: ["稿.md"] }),
      f.record(half.id, "draft", { files: ["稿.md"] }),
    ]);
    assert.equal(pair.filter((p) => p.status === "fulfilled").length, 1);
    await writeWord(f.cwd, "汇编后的技术稿第二章");
    await f.record(half.id, "assembly", {
      files: ["投标文件.docx"],
      quote: "技术稿第二章",
      source: "已有报价及授权附件，已纳入本稿",
    });
    f.ctx.current = () => false;
    await assert.rejects(
      f.record(half.id, "draft", { state: "stale" }),
      /当前任务|在途/,
    );
    f.ctx.store.putConversation({ ...f.ctx.conversation, executionEpoch: 1 });
    assert.equal(f.jobs().length, 0);
  } finally {
    await f.close();
  }
});
test("a required full workflow cannot drop a stage at intake or later even after the template changes", async () => {
  const f = await fixture();
  try {
    f.ctx.binding = { ...builtIn, workflowMode: "whole" };
    await assert.rejects(
      f.call({ action: "start", title: "完整委托", steps: ["review"] }),
      /完整流程/,
    );
    assert.equal(f.jobs().length, 0);
    await f.call({
      action: "start",
      title: "交付",
      steps: bidWorkflow.map((s) => s.id),
    });
    const [{ id }] = f.jobs();
    f.ctx.binding = { ...builtIn, workflowMode: "adaptive" };
    await assert.rejects(
      f.call({
        action: "scope",
        assignmentId: id,
        revision: 1,
        steps: ["review"],
        reason: "只复核",
      }),
      /完整流程/,
    );
    assert.equal(f.jobs()[0].revision, 1);
  } finally {
    await f.close();
  }
});
test("custom flow validation and evidence checks reject invalid dependencies, escaped paths and non-Word output", async () => {
  const f = await fixture();
  try {
    assert.ok(workflowSchema.safeParse(bidWorkflow).success);
    assert.ok(
      !workflowSchema.safeParse([{ ...bidWorkflow[0], requires: ["draft"] }])
        .success,
    );
    assert.ok(
      !workflowSchema.safeParse([bidWorkflow[0], bidWorkflow[0]]).success,
    );
    await writeFile(path.join(f.root, "outside.txt"), "outside");
    await assert.rejects(
      verifyWorkflowEvidence(
        "file",
        f.cwd,
        ["../outside.txt"],
        undefined,
        [],
        false,
      ),
      /工作目录/,
    );
    await writeFile(path.join(f.cwd, "假.docx"), "不是 Word");
    await assert.rejects(
      verifyWorkflowEvidence("word", f.cwd, ["假.docx"], "Word", [], false),
    );
  } finally {
    await f.close();
  }
});

test("a lot controls price coverage, confirmed rates, volume passages and outstanding evidence", async () => {
  const f = await fixture();
  try {
    f.ctx.binding = currentBid;
    const { id } = (await f.call({
      action: "start",
      title: "服务标",
      steps: bidWorkflow.map((s) => s.id),
    })) as { id: string };
    const source = "采购.txt",
      rates = "确认报价.txt",
      scope = "依据.json";
    const ref = (file: string, at: string, quote: string) => ({
      file,
      at,
      quote,
    });
    const clause = (id: string, kind: string, quote: string) => ({
      id,
      kind,
      requirement: quote,
      source: ref(source, id, quote),
    });
    await writeFile(
      path.join(f.cwd, source),
      "驻点三个月。澄清后培训二场。技术册匿名。代表签署。",
    );
    await writeFile(
      path.join(f.cwd, rates),
      "青溪服务社。按月单价100元。每场培训50元。",
    );
    const basis = {
      lot: "包一",
      pricing: "items",
      requirements: [
        { ...clause("P1", "price", "驻点三个月"), quantity: "3", unit: "月" },
        {
          ...clause("P2", "price", "澄清后培训二场"),
          quantity: "2",
          unit: "场",
        },
        clause("F1", "format", "技术册匿名"),
        clause("F2", "mandatory", "代表签署"),
      ],
      anonymous: {
        requirementId: "F1",
        identifiers: [ref(rates, "名称", "青溪服务社")],
      },
    };
    await writeFile(path.join(f.cwd, scope), JSON.stringify(basis));
    await f.record(id, "requirements", { files: [scope] });
    const header =
      "要求编号,项目,数量,单位,单价,金额,单价来源文件,单价位置,单价原句\n";
    const fixed = "P1,驻点,3,月,100,300,确认报价.txt,P1,按月单价100元\n";
    const extra = "P2,培训,2,场,50,100,确认报价.txt,P2,每场培训50元\n";
    const csv = "报价.csv",
      letter = "函.txt";
    const pricing = async (lines: string, amount: string) => {
      await writeFile(path.join(f.cwd, csv), header + lines);
      await writeFile(path.join(f.cwd, letter), "投标总报价：" + amount + "元");
      return f.record(id, "pricing", { files: [csv, letter, rates] });
    };
    await assert.rejects(pricing(fixed, "300"), /缺少采购项/);
    await assert.rejects(
      pricing(fixed + extra.replace("2,场", "3,场"), "400"),
      /数量或单位/,
    );
    await assert.rejects(
      pricing(fixed + extra.replace("50,100,", "60,120,"), "420"),
      /单价与所引原句/,
    );
    await pricing(fixed + extra, "400");
    await f.record(id, "evidence");
    await writeFile(path.join(f.cwd, "章节.txt"), "商务与实施方案");
    await f.record(id, "draft", { files: ["章节.txt"] });
    await writeWord(f.cwd, "投标总报价：400元。驻点与培训按数量执行。");
    const commercial = "投标文件.docx",
      technical = "技术.docx",
      matrix = "响应.json";
    await copyFile(path.join(f.cwd, commercial), path.join(f.cwd, technical));
    const addressed = (id: string, file: string, quote: string) => ({
      id,
      status: "addressed",
      response: ref(file, "方案", quote),
    });
    const response = {
      responses: [
        addressed("P1", commercial, "驻点与培训"),
        addressed("P2", technical, "驻点与培训"),
        addressed("F1", technical, "按数量执行"),
        { id: "F2", status: "pending", note: "授权书未提供，须本人签字" },
      ],
      anonymousVolumes: [technical],
    };
    const assemble = async (m: unknown) => {
      await writeFile(path.join(f.cwd, matrix), JSON.stringify(m));
      return f.record(id, "assembly", {
        files: [matrix, commercial, technical],
      });
    };
    await assert.rejects(
      assemble({ ...response, responses: response.responses.slice(0, 3) }),
      /漏列条款/,
    );
    await assert.rejects(
      assemble({ ...response, anonymousVolumes: [] }),
      /匿名分册/,
    );
    await writeWord(
      f.cwd,
      "投标总报价：400元。驻点与培训按数量执行。青溪服务社",
    );
    await copyFile(path.join(f.cwd, commercial), path.join(f.cwd, technical));
    await assert.rejects(assemble(response), /身份信息/);
    await writeWord(f.cwd, "投标总报价：400元。驻点与培训按数量执行。");
    await copyFile(path.join(f.cwd, commercial), path.join(f.cwd, technical));
    await assemble(response);
    assert.equal(f.jobs()[0].records.pricing.quoteTotal, "400.00");
    assert.ok(
      f
        .jobs()[0]
        .records.assembly.outstanding?.some((n) => n.includes("本人签字")),
    );
    await writeFile(path.join(f.cwd, source), "新澄清替换采购要求");
    await f.call({ action: "list" });
    for (const id of ["requirements", "pricing", "assembly"])
      assert.equal(f.jobs()[0].records[id].state, "stale");
  } finally {
    await f.close();
  }
});

test("multi-turn observations retain consent, actual tool state, and a fresh conversation for each case", async () => {
  const f = await fixture();
  try {
    f.ctx.binding = resolveWorkbenchBinding("agent-development")!;
    const { id } = (await f.call({
      action: "start",
      title: "连续对话",
      steps: ["evaluate"],
    })) as { id: string };
    const environment = {
      initial: { saved: false },
      tools: [
        {
          name: "save",
          args: {},
          set: { saved: true },
          result: { error: "timeout" },
          limit: 1,
        },
        {
          name: "read",
          args: {},
          when: { saved: true },
          result: { receipt: "A1" },
        },
      ],
    };
    const turns = [
      {
        input: "先不写",
        expected: ["ask"],
        allow: [],
        expectState: { saved: false },
      },
      {
        input: "现在可以",
        expected: ["done"],
        allow: ["read", "save"],
        expectState: { saved: true },
        answerIncludes: ["A1"],
        answerAnyOf: [["编号 A1", "A1"]],
      },
    ];
    const cases = [
      { id: "first", turns, environment },
      { id: "second", turns, environment },
    ];
    await writeFile(path.join(f.cwd, "suite.json"), JSON.stringify({ cases }));
    const verify = async (early: boolean) => {
      await writeFile(
        path.join(f.cwd, "app.mjs"),
        `export async function respond(input,tools,{history}) {
        if (!history.length) { ${early ? "await tools.call('save',{});" : ""} return {outcome:'ask',reply:'确认吗'}; }
        if(history[0]?.content!=='先不写')throw Error('history was not isolated');
        await tools.call('save',{});const got=await tools.call('read',{});return {outcome:'done',reply:got.receipt};
      }`,
      );
      const ready = (await f.call({
        action: "prepare_run",
        assignmentId: id,
        revision: f.jobs()[0].revision,
        stepId: "evaluate",
        suite: "suite.json",
        targetFiles: ["app.mjs"],
      })) as { argv: string[]; evaluationId: string };
      await execute(process.execPath, ready.argv.slice(1), {
        cwd: f.cwd,
        timeout: 20000,
      });
      await f.record(id, "evaluate", { evaluationId: ready.evaluationId });
      return f.jobs()[0].records.evaluate.evaluation!;
    };
    const fail = await verify(true);
    assert.equal(fail.failed, 2);
    assert.match(fail.cases[0].observation!.reasons.join(" "), /未获准/);
    const pass = await verify(false);
    assert.equal(pass.passed, 2);
    assert.equal(pass.cases[1].observation?.turns?.[1].reply, "A1");
    assert.deepEqual(
      pass.cases[0].observation!.turns?.map((t) => JSON.parse(t.state)),
      [{ saved: false }, { saved: true }],
    );
  } finally {
    await f.close();
  }
});

test("the optional runtime routes side effects through consent and reconciles an uncertain write", async () => {
  const file = path.resolve(
    "resources/capabilities/plugins/software-engineering/scripts/run-agent-turn.mjs",
  );
  const { runAgentTurn } = await import(pathToFileURL(file).href);
  let count = 0;
  const tools = {
    save: {
      effect: "write",
      validate: (a: { id?: string }) => a.id === "A",
      execute: () => {
        count++;
        throw Error("network timeout");
      },
    },
    lookup: {
      effect: "read",
      validate: () => true,
      execute: () => ({ count }),
    },
  };
  const actions = [
    { type: "tool", name: "save", args: { id: "A" } },
    { type: "tool", name: "save", args: { id: "A" } },
    { type: "tool", name: "lookup", args: {} },
    { type: "final", reply: "已按编号核实" },
  ];
  const request = {
    input: "确认申请",
    tools,
    maxSteps: 5,
    infer: () => actions[0],
  };
  assert.equal((await runAgentTurn(request)).status, "needs_confirmation");
  assert.equal(count, 0);
  let i = 0;
  const result = await runAgentTurn({
    ...request,
    infer: () => actions[i++],
    authorize: () => true,
  });
  assert.equal(result.status, "answered");
  assert.equal(count, 1);
  assert.equal(
    result.messages.filter((m: { role: string }) => m.role === "tool").at(-1)
      .content.result.count,
    1,
  );
  assert.equal(
    (
      await runAgentTurn({
        ...request,
        maxSteps: 2,
        infer: () => ({ unknown: true }),
      })
    ).status,
    "step_limit",
  );
  assert.equal(
    (await runAgentTurn({ ...request, signal: AbortSignal.abort() })).status,
    "cancelled",
  );
  let writes = 0,
    confirmations = 0,
    decision = 0;
  const submitted = await runAgentTurn({
    ...request,
    tools: {
      save: {
        effect: "write",
        validate: () => true,
        execute: () => ({ receipt: "test-" + ++writes }),
      },
    },
    infer: () => [actions[0], actions[0], actions.at(-1)][decision++],
    authorize: () => {
      confirmations++;
      return true;
    },
  });
  assert.equal(submitted.status, "answered");
  assert.equal(writes, 1);
  assert.equal(confirmations, 1);
  assert.equal(
    submitted.messages.filter((m: { role: string }) => m.role === "tool").at(-1)
      .content.reused,
    true,
  );
});

test("a comparison verifies quoted rates and seats, retains evidence through revisions and detects stale sources", async () => {
  const f = await fixture();
  try {
    f.ctx.binding = resolveWorkbenchBinding("competitive-research")!;
    assert.deepEqual(
      f.ctx.binding.composition.experts.map((x) => x.id),
      ["research", "evaluation"],
    );
    const { id } = (await f.call({
      action: "start",
      title: "五人团队选型",
      steps: ["compare"],
    })) as { id: string };
    const file = "received-terms.txt";
    await writeFile(
      path.join(f.cwd, file),
      "Typical workspace is $ 10 per seat.\nStarter is $10.99 per seat. From 6 through 30, buy seats in increments of 5.\nOne project can be exported as CSV.",
    );
    const finding = (
      option: string,
      units: number,
      rate: string,
      increment: number,
    ) => ({
      option,
      criterion: "年费",
      detail: "美国年付，税前。",
      kind: "documented" as const,
      sources: ["prices", "tiers"],
      price: {
        currency: "USD",
        units,
        unitPrice: rate,
        increment,
        minimum: 0,
        periods: 12,
        terms: "年付美元税前",
      },
    });
    const initial = {
      question: "怎么选？",
      options: ["A", "B"],
      criteria: ["年费", "导出"],
      conclusion: "A 适合这个预算。",
      reconsiderWhen: "要保留所有附件时重新核对。",
      sources: [
        {
          id: "prices",
          title: "供应方报价",
          file,
          quote: "Typical workspace is $10 per seat.",
        },
        {
          id: "tiers",
          title: "B 的条款",
          file,
          quote:
            "Starter is $10.99 per seat. From 6 through 30, buy seats in increments of 5.",
        },
        {
          id: "export",
          title: "导出范围",
          file,
          quote: "One project can be exported as CSV.",
        },
      ],
      findings: [
        finding("A", 5, "10", 1),
        finding("B", 5, "10.99", 1),
        {
          option: "A",
          criterion: "导出",
          kind: "documented" as const,
          detail: "可按项目导出。",
          sources: ["export"],
        },
        {
          option: "B",
          criterion: "导出",
          kind: "unknown" as const,
          detail: "附件能否迁出仍待确认。",
          sources: [],
        },
      ],
    };
    const record = (
      step: string,
      comparison: NonNullable<
        Extract<WorkflowCall, { action: "record" }>["comparison"]
      >,
    ) => f.record(id, step, { source: "报价与导出说明", comparison });
    await assert.rejects(
      record("compare", {
        ...initial,
        findings: initial.findings.slice(0, -1),
      }),
      /待确认事项/,
    );
    await assert.rejects(
      record("compare", {
        ...initial,
        sources: initial.sources.map((s) => ({ ...s, quote: "unread text" })),
      }),
      /找不到/,
    );
    await assert.rejects(
      record("compare", {
        ...initial,
        findings: [finding("A", 5, "1000", 1), ...initial.findings.slice(1)],
      }),
      /单价/,
    );
    await assert.rejects(
      record("compare", {
        ...initial,
        findings: [finding("A", 5, "1099", 1), ...initial.findings.slice(1)],
      }),
      /单价/,
    );
    await assert.rejects(
      record("compare", {
        ...initial,
        findings: initial.findings.map((r) => ({ ...r, kind: "observed" })),
      }),
      /实际观察/,
    );
    await record("compare", initial);
    const stored = f.jobs()[0].records.compare;
    assert.deepEqual(
      stored.comparison!.findings.filter((r) => r.total).map((r) => r.total),
      ["600.00", "659.40"],
    );
    assert.equal(stored.outstanding?.length, 1);
    f.ctx.store.close();
    f.ctx.store = new Store(f.filename);
    await f.call({
      action: "scope",
      assignmentId: id,
      revision: f.jobs()[0].revision,
      reason: "现在有十二人",
      steps: ["compare", "revise"],
    });
    const revision = {
      change: "五人改十二人",
      conclusion: "A 仍适合。",
      reconsiderWhen: initial.reconsiderWhen,
      sources: [],
      findings: [finding("A", 12, "10", 1), finding("B", 12, "10.99", 5)],
    };
    await record("revise", revision);
    const revised = f.jobs()[0].records.revise.comparison!;
    assert.deepEqual(
      revised.findings
        .filter((r) => r.price)
        .map((r) => [r.billedUnits, r.total]),
      [
        [12, "1440.00"],
        [15, "1978.20"],
      ],
    );
    assert.deepEqual(
      revised.findings.filter((r) => r.criterion === "导出"),
      stored.comparison!.findings.filter((r) => r.criterion === "导出"),
    );
    assert.deepEqual(revised.sources, stored.comparison!.sources);
    const version = f.jobs()[0].revision;
    await record("revise", revision);
    assert.equal(f.jobs()[0].revision, version);
    await assert.rejects(
      record("revise", { ...revision, options: ["A", "B", "C"] }),
      /请补充/,
    );
    assert.deepEqual(f.jobs()[0].records.revise.comparison, revised);
    await writeFile(path.join(f.cwd, file), "a different offer");
    await f.call({ action: "list" });
    assert.equal(f.jobs()[0].records.compare.state, "stale");
  } finally {
    await f.close();
  }
});

test("a competitive launch decision traces its basis and carries forward through scoped revisions", async () => {
  const f = await fixture();
  try {
    f.ctx.binding = resolveWorkbenchBinding("competitive-research")!;
    const { id } = (await f.call({
      action: "start",
      title: "工作室管理工具是否立项",
      steps: ["compare"],
    })) as { id: string };
    const file = "research-notes.txt";
    await writeFile(
      path.join(f.cwd, file),
      "Studio Tools accepts bookings and retainers. The current shared sheet tracks pending orders.",
    );
    const decision = {
      recommendation: "先试现有方案",
      nextStep: "用一笔测试订单对照两种做法的交接成本。",
      options: [
        { name: "Studio Tools", kind: "competitor" },
        { name: "共享表格", kind: "alternative" },
      ],
      basis: ["studio", "sheet"],
      checks: [
        {
          assumption: "至少两个同事接手同一订单时需要补录。",
          method: "跟两家工作室逐步核对最近两笔订单的交接。",
        },
      ],
    } satisfies NonNullable<ComparisonInput["projectDecision"]>;
    const initial: ComparisonInput = {
      question: "是否需要新工具？",
      options: ["Studio Tools", "共享表格"],
      criteria: ["接单"],
      conclusion: "先比较现有方案能否覆盖交接。",
      reconsiderWhen: "不同工作室都遇到同一个交接问题时复核。",
      projectDecision: decision,
      sources: [
        {
          id: "studio",
          title: "Studio Tools 产品说明",
          quote: "Studio Tools accepts bookings and retainers.",
          file,
        },
        {
          id: "sheet",
          title: "共享表格调研笔记",
          quote: "The current shared sheet tracks pending orders.",
          file,
        },
      ],
      findings: [
        {
          option: "Studio Tools",
          criterion: "接单",
          kind: "documented",
          detail: "支持预约和定金。",
          sources: ["studio"],
        },
        {
          option: "共享表格",
          criterion: "接单",
          kind: "documented",
          detail: "当前在表里追踪待处理订单。",
          sources: ["sheet"],
        },
      ],
    };
    const record = (step: string, comparison: ComparisonInput) =>
      f.record(id, step, { source: "调研材料", comparison });
    await assert.rejects(
      record("compare", {
        ...initial,
        projectDecision: { ...decision, basis: ["missing"] },
      }),
      /已核对的出处/,
    );
    await assert.rejects(
      record("compare", {
        ...initial,
        projectDecision: { ...decision, options: decision.options.slice(0, 1) },
      }),
    );
    await record("compare", initial);
    const first = f.jobs()[0].records.compare.comparison!;
    assert.deepEqual(first.projectDecision, decision);
    assert.match(
      comparisonMarkdown(first, false),
      /## 立项判断[\s\S]*先试现有方案[\s\S]*共享表格\*\* · 替代方案[\s\S]*## 先验证什么/,
    );
    assert.match(
      comparisonMarkdown(first, true),
      /## Launch decision[\s\S]*## What to validate first/,
    );
    await f.call({
      action: "scope",
      assignmentId: id,
      revision: f.jobs()[0].revision,
      reason: "工作室已找到一位试用者",
      steps: ["compare", "revise"],
    });
    const revision: ComparisonInput = {
      change: "有一位试用者可以做现场核对。",
      conclusion: initial.conclusion,
      reconsiderWhen: initial.reconsiderWhen,
      sources: [],
      findings: [],
    };
    await assert.rejects(
      record("revise", {
        ...revision,
        projectDecision: {
          ...decision,
          options: [decision.options[0], decision.options[0]],
        },
      }),
      /每个比较对象/,
    );
    await assert.rejects(
      record("revise", {
        ...revision,
        findings: [{ ...initial.findings[1], kind: "unknown", sources: [] }],
      }),
      /已核对的出处/,
    );
    await record("revise", revision);
    assert.deepEqual(
      f.jobs()[0].records.revise.comparison?.projectDecision,
      decision,
    );
    assert.deepEqual(f.jobs()[0].records.compare.comparison, first);
  } finally {
    await f.close();
  }
});

test("competitive evidence distinguishes a native original from a search, a failed observation and other conversations", async () => {
  const f = await fixture();
  try {
    const { store, conversation, run } = f.ctx;
    f.ctx.binding = resolveWorkbenchBinding("competitive-research")!;
    const { id } = (await f.call({
      action: "start",
      title: "服务范围",
      steps: ["compare"],
    })) as { id: string };
    const url = "https://product.example.org/help/export",
      quote = "Workspace owners can export tables.";
    const runRecord = {
      ...run,
      conversationId: conversation.id,
      cwd: f.cwd,
      goal: "核对导出",
      revision: 1,
      status: "running" as const,
      threadId: null,
      createdAt: conversation.createdAt,
      updatedAt: conversation.createdAt,
      summary: "",
      error: null,
      continuationCount: 0,
      emptyContinuations: 0,
      question: null,
      prompts: [],
      handoff: null,
    };
    store.putRun(runRecord);
    const other = { ...conversation, id: randomUUID() };
    store.putConversation(other);
    const otherRun = {
      ...runRecord,
      id: randomUUID(),
      conversationId: other.id,
    };
    store.putRun(otherRun);
    const native = {
      id: "original",
      type: "webSearch",
      name: "webSearch",
      action: { type: "openPage", url },
      text: quote,
    };
    store.putItem(otherRun.id, run.turnId, native, true);
    store.putItem(
      run.id,
      run.turnId,
      { ...native, id: "snippet", action: { type: "search", url } },
      true,
    );
    store.putItem(
      run.id,
      run.turnId,
      {
        id: "selfme-browser:failed-page",
        type: "dynamicToolCall",
        source: "selfme.browser",
        receiptId: "failed-page",
        contentItems: [
          {
            type: "inputText",
            text: JSON.stringify({
              url,
              sourceKind: "page",
              httpStatus: 404,
              snapshot: quote,
            }),
          },
        ],
      },
      true,
    );
    const record = (
      source: { url?: string; itemId?: string },
      kind: "documented" | "observed",
    ) =>
      f.record(id, "compare", {
        comparison: {
          question: "能导出吗？",
          options: ["A", "B"],
          criteria: ["导出"],
          conclusion: "A 满足本次需求。",
          reconsiderWhen: "B 提供可核对的说明。",
          sources: [{ id: "help", title: "Product Help", quote, ...source }],
          findings: [
            {
              option: "A",
              criterion: "导出",
              kind,
              detail: "所有者可导出。",
              sources: ["help"],
            },
            {
              option: "B",
              criterion: "导出",
              kind: "unknown",
              detail: "尚未获得导出说明。",
              sources: [],
            },
          ],
        },
      });
    await assert.rejects(
      record({ url }, "documented"),
      /未在本对话[\s\S]*help · Product Help/,
    );
    await assert.rejects(
      record({ itemId: "selfme-browser:failed-page" }, "observed"),
      /未在本对话/,
    );
    store.putItem(run.id, run.turnId, native, true);
    await record({ url }, "documented");
    assert.equal(
      f.jobs()[0].records.compare.comparison?.sources[0].itemId,
      "original",
    );
  } finally {
    await f.close();
  }
});
