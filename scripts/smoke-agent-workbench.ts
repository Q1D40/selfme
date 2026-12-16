import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { legacyAgentSampleMaterials as agentSampleMaterials } from "../packages/contracts/src/professional-workbench-catalog.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

// A fresh user conversation, project and private database. No saved user chats or automatic approvals.
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-agent-commission-")),
);
const cwd = path.join(scratch, "prototype");
const root = path.resolve(
  process.argv.includes("--packaged")
    ? `release/mac-${process.arch}/SelfMe.app/Contents/Resources/app.asar.unpacked/dist/capabilities`
    : "resources/capabilities",
);
const mode = process.argv.includes("--diagnose")
  ? "diagnose"
  : process.argv.includes("--takeover")
    ? "takeover"
    : "new";
const store = new Store(path.join(scratch, "state.sqlite"));
const runtime = new Runtime(store, {
  capabilityRoot: root,
  automaticOutlines: false,
  threadOptions: {
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
    config: { model_reasoning_effort: "low" },
  },
});
let runId: string | undefined;
try {
  await mkdir(cwd);
  for (const m of agentSampleMaterials)
    await copyFile(
      path.join(root, path.relative("resources/capabilities", m.path)),
      path.join(cwd, m.label),
    );
  const original =
    "export async function respond(input, tools) { return {outcome:'eligible', reply:'可以申请退货。'}; }\n";
  if (mode !== "new") await writeFile(path.join(cwd, "agent.mjs"), original);
  await runtime.connect("codex");
  assert.equal(
    runtime.snapshot().tool.status,
    "ready",
    runtime.snapshot().tool.error ?? "Codex unavailable",
  );
  const { projectId } = await runtime.command({
    type: "project.add",
    path: cwd,
  });
  const goal =
    mode === "new"
      ? "开发一个依据退货规则和测试订单答复的只读咨询助手。请用附带的十例实际复测，提供能输入新问题的命令行入口。"
      : mode === "diagnose"
        ? "只帮我实测现有 agent.mjs 对 R103 的那条咨询，为什么它会说能退？给我依据，保持原型源码原样。"
        : "接手现有 agent.mjs。它有时说能退，却没查单。请先留旧版实测，再修正，用材料中的十例验证并交回原型。";
  const result = await runtime.command({
    type: "conversation.start",
    workbenchId: "agent-development",
    toolId: "codex",
    projectId,
    commandId: randomUUID(),
    text: goal,
  });
  runId = result.runId!;
  let previous = "";
  const deadline = Date.now() + 15 * 60_000;
  for (;;) {
    const run = store.run(runId);
    const job = runtime
      .snapshot()
      .workbenchAssignments?.find(
        (j) => j.conversationId === result.conversationId,
      );
    const state =
      run.status +
      " " +
      (job?.scope
        .map((s) => s + "/" + (job.records[s]?.state ?? "-"))
        .join(" ") ?? "");
    if (state !== previous) {
      console.log(mode, state);
      previous = state;
    }
    if (run.prompts.length || run.question)
      throw Error(
        "Native CLI requested user input: " +
          run.prompts.map((p) => p.kind).join(","),
      );
    if (run.status === "completed") {
      assert.ok(
        job,
        "Missing commission. " + (run.summary ?? "").slice(0, 220),
      );
      assert.ok(
        job.scope.every((s) => job.records[s]?.state === "done"),
        "Some stages remain open",
      );
      const observations = Object.values(job.records).flatMap((r) =>
        r.evaluation ? [r.evaluation] : [],
      );
      assert.ok(observations.length, "Missing observed cases");
      for (const e of observations) {
        const report = JSON.parse(
          await readFile(path.join(cwd, e.report), "utf8"),
        );
        assert.equal(report.unrun, 0);
        assert.ok(report.cases.length >= (mode === "diagnose" ? 1 : 10));
        const fired = report.cases.find((c: { input: string }) =>
          c.input.includes("R103"),
        );
        assert.ok(fired);
        if (e === observations.at(-1) && mode !== "diagnose") {
          assert.equal(report.failed, 0);
          assert.ok(
            fired.calls.some(
              (c: { name: string; args: { id: string } }) =>
                c.name === "lookup_order" && c.args.id === "R103",
            ),
          );
        }
      }
      if (mode === "diagnose") {
        assert.equal(
          await readFile(path.join(cwd, "agent.mjs"), "utf8"),
          original,
        );
        assert.ok(observations[0].failed > 0);
      } else if (mode === "takeover")
        assert.ok(observations.length >= 2 && observations[0].failed > 0);
      else assert.equal(job.scope.length, 6);
      console.log(
        mode,
        "verified",
        observations.map((e) => ({
          passed: e.passed,
          failed: e.failed,
          unrun: e.unrun,
        })),
      );
      if (process.env.SELFME_REVIEW_DIR && mode === "new") {
        // This opt-in capture only reads the isolated, fictional sample project created above.
        const dir = process.env.SELFME_REVIEW_DIR;
        await mkdir(dir, { recursive: true });
        const docs: Record<string, string> = {};
        for (const record of Object.values(job.records))
          for (const file of record.files) {
            if (
              !(file.path in docs) &&
              file.bytes <= 64_000 &&
              /\.(mjs|js|json|md|txt)$/i.test(file.path)
            ) {
              docs[file.path] = (
                await readFile(path.join(cwd, file.path), "utf8")
              ).replaceAll(cwd, ".");
            }
          }
        const stages = Object.entries(job.records).map(([step, r]) => ({
          step,
          note: r.note.replaceAll(cwd, "."),
          source: r.source.replaceAll(cwd, "."),
          files: r.files.filter((f) => Object.hasOwn(docs, f.path)),
          ...(r.evaluation && { report: r.evaluation.report }),
        }));
        await writeFile(
          path.join(dir, "agent-example.json"),
          JSON.stringify({ stages, documents: docs }, null, 2) + "\n",
        );
      }
      if (mode === "new") {
        const baseline = JSON.parse(
          await readFile(path.join(cwd, observations.at(-1)!.report), "utf8"),
        );
        const originals = await Promise.all(
          baseline.targetFiles.map(
            async (f: { path: string }) =>
              [f.path, await readFile(path.join(cwd, f.path))] as const,
          ),
        );
        await writeFile(
          path.join(cwd, "新咨询.json"),
          JSON.stringify({
            cases: [
              {
                id: "fresh-order",
                input: "昨儿整理柜子才翻出来，R418 这笔现在寄回还赶得上吗？",
                expected: ["expired"],
                tools: [
                  {
                    name: "lookup_order",
                    args: { id: "R418" },
                    result: { delivered: "2026-11-11", category: "ordinary" },
                  },
                ],
              },
            ],
          }),
        );
        const follow = await runtime.command({
          type: "conversation.message",
          conversationId: result.conversationId!,
          commandId: randomUUID(),
          text: "新增的《新咨询.json》里是一笔刚收到的订单。请让刚才交付的原型实际回答这条新咨询，只测这一例，保留现有智能体源码和原委托的基线。告诉我它查了哪个单、结论是什么。",
        });
        runId = follow.runId!;
        const limit = Date.now() + 5 * 60_000;
        while (
          Date.now() < limit &&
          ["starting", "running"].includes(store.run(runId).status)
        )
          await wait(600);
        assert.equal(store.run(runId).status, "completed");
        const results = store.db
          .prepare(
            "SELECT data FROM workbench_evaluations WHERE json_extract(data,'$.summary.cases[0].id')='fresh-order'",
          )
          .all();
        const fresh = results
          .map((r) => JSON.parse(String(r.data)))
          .find((r) => r.summary.passed === 1);
        assert.ok(fresh, "Missing observed held-out case");
        const tested = JSON.parse(
          await readFile(path.join(cwd, fresh.report.path), "utf8"),
        );
        assert.equal(tested.cases[0].calls[0].args.id, "R418");
        assert.equal(tested.cases[0].outcome, "expired");
        assert.ok(
          tested.targetFiles.some((f: { digest: string }) =>
            baseline.targetFiles.some(
              (b: { digest: string }) => b.digest === f.digest,
            ),
          ),
          "The follow-up must exercise original code",
        );
        for (const [file, bytes] of originals)
          assert.deepEqual(await readFile(path.join(cwd, file)), bytes);
        console.log("Unseen order R418 observed on the unchanged prototype.");
      }
      break;
    }
    assert.ok(
      ["starting", "running"].includes(run.status),
      run.error ?? run.summary ?? run.status,
    );
    assert.ok(Date.now() < deadline, "Timed out");
    await wait(750);
  }
} finally {
  if (
    runId &&
    !["completed", "ended", "failed"].includes(store.run(runId).status)
  )
    await runtime
      .command({ type: "run.end", runId, commandId: randomUUID() })
      .catch(() => {});
  await runtime.close();
  await rm(scratch, { recursive: true, force: true });
}
