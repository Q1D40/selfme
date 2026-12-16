import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import type { RunView } from "../packages/contracts/src/contracts.ts";
const fixture = fileURLToPath(
  new URL("./fixtures/experience-server.mjs", import.meta.url),
);
async function until(r: Runtime, id: string, check: (r: RunView) => boolean) {
  const end = Date.now() + 8000;
  for (;;) {
    const value = r.snapshot().runs.find((r) => r.id === id)!;
    if (check(value)) return value;
    assert.ok(Date.now() < end, JSON.stringify(value));
    await new Promise((done) => setTimeout(done, 15));
  }
}
async function setup({
  pendingChoice = false,
  interruptedDraft = false,
  memoryDuringRepair = false,
  withPreview = false,
}: {
  pendingChoice?: boolean;
  interruptedDraft?: boolean;
  memoryDuringRepair?: boolean;
  withPreview?: boolean;
} = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "selfme-inquiry-test-"));
  const root = path.join(dir, "project");
  await mkdir(root);
  await writeFile(
    path.join(root, "brief.md"),
    "本地摘录阅读器：先查找，暂不做账号与同步。",
  );
  const db = path.join(dir, "data/state.sqlite");
  const make = () =>
    new Runtime(new Store(db), {
      client: new CodexRPC(process.execPath, [fixture]),
      toolInfo: { path: process.execPath, version: "fixture" },
    });
  const runtime = make();
  const p = await runtime.command({ type: "project.add", path: root });
  const start = await runtime.command({
    type: "run.start",
    projectId: p.projectId!,
    text: `idea-flow ${pendingChoice ? "pending-choice " : ""}${interruptedDraft ? "interrupted-draft " : ""}${withPreview ? "with-preview " : ""}先研究已有简报并确定初版范围，尚不要实施。${memoryDuringRepair ? "数据只在本机保留。" : ""}`,
    commandId: randomUUID(),
  });
  const review = await until(runtime, start.runId!, (r) =>
    pendingChoice
      ? r.status === "awaiting_input" && !r.experience
      : r.experience?.status === "review",
  );
  return { dir, root, db, make, runtime, review };
}
test("a real idea dialogue yields an unimplemented proposal, persists acceptance, and verifies in a different read-only turn", async () => {
  const e = await setup({ withPreview: true });
  let runtime = e.runtime;
  try {
    const finding = e.review.experience!.findings[0];
    assert.equal(finding.kind, "inferred");
    assert.equal(e.review.artifacts?.length ?? 0, 0);
    assert.equal(e.review.experience!.intent, "planning");
    const context = runtime
      .snapshot()
      .projectContexts.find(
        (c) => c.conversationId === e.review.conversationId,
      )!;
    assert.equal(context.records.length, 2);
    assert.equal(
      context.records.find((r) => r.kind === "decision")!.source.type,
      "input",
    );
    assert.equal(
      context.records.find((r) => r.kind === "proposal")!.state,
      "tentative",
    );
    assert.equal(runtime.store.pendingContext(e.review.id), null);
    assert.equal(
      e.review.experience!.inquiry?.capabilities[0]?.id,
      "requirements-clarify",
    );
    await assert.rejects(readFile(path.join(e.root, "reader.mjs")), /ENOENT/);
    await runtime.close();
    runtime = e.make();
    const restored = runtime.snapshot().runs.find((r) => r.id === e.review.id)!;
    assert.equal(restored.experience!.status, "review");
    assert.equal(
      runtime
        .snapshot()
        .projectContexts.find(
          (c) => c.conversationId === e.review.conversationId,
        )!.records.length,
      2,
    );
    const id = randomUUID();
    await runtime.command({
      type: "experience.choose",
      runId: restored.id,
      expectedRevision: restored.experience!.revision,
      choice: "accept",
      findingIds: [finding.id],
      commandId: id,
    });
    const completed = await until(
      runtime,
      restored.id,
      (r) => r.experience?.status === "completed",
    );
    assert.equal(completed.experience!.authorization?.kind, "proposal");
    assert.equal(
      completed.experience!.findings[0].decision?.source.messageId,
      id,
    );
    assert.equal(completed.experience!.findings[0].status, "resolved");
    assert.equal(
      completed.experience!.findings[0].verification?.evidence[0].kind,
      "test",
    );
    assert.notEqual(
      completed.experience!.history.find((h) => h.phase === "repair")?.turnId,
      completed.turnId,
    );
    assert.equal(completed.access?.sandbox, "read-only");
    assert.ok(completed.experience!.artifactId);
    const target = runtime.productExperience.state(completed.id).targetArtifact;
    assert.equal(target?.id, completed.experience!.artifactId);
    assert.equal(target?.currentState, "running");
    assert.equal(
      (await fetch(target!.currentUrl, { method: "HEAD" })).ok,
      true,
    );
    assert.match(
      await readFile(path.join(e.root, "reader.mjs"), "utf8"),
      /export const search/,
    );
  } finally {
    await runtime.close();
    await rm(e.dir, { recursive: true, force: true });
  }
});
test("an existing context choice survives an attempted discovery conversion without a second competing review", async () => {
  const e = await setup({ pendingChoice: true });
  try {
    assert.equal(e.review.experience, undefined);
    const context = e.runtime
      .snapshot()
      .projectContexts.find(
        (c) => c.conversationId === e.review.conversationId,
      )!;
    assert.equal(context.records.length, 2);
    assert.equal(context.decisions.length, 1);
    assert.equal(context.decisions[0].status, "pending");
    assert.equal(context.decisions[0].title, "先确定阅读方式");
    assert.equal(e.runtime.store.pendingContext(e.review.id), null);
    await assert.rejects(readFile(path.join(e.root, "reader.mjs")), /ENOENT/);
  } finally {
    await e.runtime.close();
    await rm(e.dir, { recursive: true, force: true });
  }
});

test("interrupted partial implementation reopens read-only, cites the current draft, then completes only the adopted work before independent verification", async () => {
  const e = await setup({ interruptedDraft: true });
  let runtime = e.runtime;
  try {
    const finding = e.review.experience!.findings[0];
    await runtime.command({
      type: "experience.choose",
      runId: e.review.id,
      expectedRevision: e.review.experience!.revision,
      choice: "accept",
      findingIds: [finding.id],
      commandId: randomUUID(),
    });
    await until(
      runtime,
      e.review.id,
      (r) =>
        r.experience?.phase === "repair" &&
        r.items.some((i) => i.id === "reader-draft"),
    );
    await runtime.command({
      type: "run.pause",
      runId: e.review.id,
      commandId: randomUUID(),
    });
    const paused = await until(
      runtime,
      e.review.id,
      (r) => r.status === "paused",
    );
    const authorization = structuredClone(paused.experience!.authorization);
    assert.match(
      await readFile(path.join(e.root, "reader.mjs"), "utf8"),
      /implementation incomplete/,
    );
    await runtime.close();
    runtime = e.make();
    await runtime.command({
      type: "experience.resume",
      runId: paused.id,
      expectedRevision: paused.experience!.revision,
      commandId: randomUUID(),
    });
    const done = await until(
      runtime,
      paused.id,
      (r) => r.experience?.status === "completed",
    );
    assert.equal(done.experience!.findings[0].status, "resolved");
    assert.deepEqual(done.experience!.authorization, authorization);
    assert.deepEqual(done.experience!.selectedFindingIds, [finding.id]);
    const recovery = done.experience!.history.find((h) =>
      h.summary.includes("已核对草稿与原授权"),
    );
    assert.ok(recovery);
    assert.equal(recovery.phase, "verify");
    assert.deepEqual(recovery.checks, []);
    assert.equal(recovery.findings[0].status, "repairing");
    assert.notEqual(recovery.turnId, done.turnId);
    assert.equal(done.experience!.recovery, undefined);
    assert.equal(done.access?.sandbox, "read-only");
    assert.match(
      await readFile(path.join(e.root, "reader.mjs"), "utf8"),
      /notes.filter/,
    );
  } finally {
    await runtime.close();
    await rm(e.dir, { recursive: true, force: true });
  }
});
test("a workspace change after the recovery report prevents restored write access", async () => {
  const e = await setup({ interruptedDraft: true });
  try {
    await e.runtime.command({
      type: "experience.choose",
      runId: e.review.id,
      expectedRevision: e.review.experience!.revision,
      choice: "accept",
      findingIds: [e.review.experience!.findings[0].id],
      commandId: randomUUID(),
    });
    await until(e.runtime, e.review.id, (r) =>
      r.items.some((i) => i.id === "reader-draft"),
    );
    await e.runtime.command({
      type: "run.pause",
      runId: e.review.id,
      commandId: randomUUID(),
    });
    const paused = await until(
      e.runtime,
      e.review.id,
      (r) => r.status === "paused",
    );
    await writeFile(
      path.join(e.root, "recovery-delay.flag"),
      "delay completing the read-only report",
    );
    await e.runtime.command({
      type: "experience.resume",
      runId: paused.id,
      expectedRevision: paused.experience!.revision,
      commandId: randomUUID(),
    });
    await until(
      e.runtime,
      paused.id,
      (r) => !!r.experience?.pendingReport?.report.continuation,
    );
    await writeFile(
      path.join(e.root, "user-change.md"),
      "The current scene changed after inspection.",
    );
    const stopped = await until(
      e.runtime,
      paused.id,
      (r) => r.experience?.status === "failed",
    );
    assert.match(stopped.error!, /现场.*变化|只读体验.*文件变化/);
    assert.equal(stopped.access?.sandbox, "read-only");
    assert.equal(stopped.experience!.phase, "verify");
    assert.equal(stopped.experience!.findings[0].status, "repairing");
    assert.match(
      await readFile(path.join(e.root, "reader.mjs"), "utf8"),
      /implementation incomplete/,
    );
  } finally {
    await e.runtime.close();
    await rm(e.dir, { recursive: true, force: true });
  }
});

test("implementation can retain sourced user constraints without a competing review or expanded authorization", async () => {
  const e = await setup({ memoryDuringRepair: true });
  try {
    const finding = e.review.experience!.findings[0];
    await e.runtime.command({
      type: "experience.choose",
      runId: e.review.id,
      expectedRevision: e.review.experience!.revision,
      choice: "accept",
      findingIds: [finding.id],
      commandId: randomUUID(),
    });
    const done = await until(
      e.runtime,
      e.review.id,
      (r) => r.experience?.status === "completed",
    );
    const context = e.runtime
      .snapshot()
      .projectContexts.find((c) => c.conversationId === done.conversationId)!;
    const constraint = context.records.find((r) => r.topic === "数据保存约束")!;
    assert.equal(constraint.kind, "decision");
    assert.equal(constraint.state, "active");
    assert.equal(constraint.source.type, "input");
    assert.equal(constraint.source.quote, "数据只在本机保留。");
    assert.deepEqual(context.decisions, []);
    assert.deepEqual(done.experience!.authorization!.findingIds, [finding.id]);
    assert.deepEqual(done.experience!.selectedFindingIds, [finding.id]);
  } finally {
    await e.runtime.close();
    await rm(e.dir, { recursive: true, force: true });
  }
});

test("deferred suggestions are durable decisions, never implicit authorization or a phantom implementation", async () => {
  const e = await setup();
  let runtime = e.runtime;
  try {
    const finding = e.review.experience!.findings[0];
    await runtime.command({
      type: "experience.choose",
      runId: e.review.id,
      expectedRevision: e.review.experience!.revision,
      choice: "defer",
      findingIds: [finding.id],
      commandId: randomUUID(),
    });
    const latest = runtime.snapshot().runs.find((r) => r.id === e.review.id)!;
    assert.equal(latest.experience!.status, "deferred");
    assert.equal(latest.experience!.findings[0].decision?.kind, "deferred");
    assert.equal(latest.experience!.authorization, undefined);
    await runtime.close();
    runtime = e.make();
    assert.equal(
      runtime.store.project(latest.projectId).experience?.findings[0].decision
        ?.kind,
      "deferred",
    );
    await assert.rejects(
      runtime.command({
        type: "experience.choose",
        runId: latest.id,
        expectedRevision: latest.experience!.revision,
        choice: "accept",
        findingIds: [finding.id],
        commandId: randomUUID(),
      }),
      /变化|选择/,
    );
    await assert.rejects(readFile(path.join(e.root, "reader.mjs")), /ENOENT/);
  } finally {
    await runtime.close();
    await rm(e.dir, { recursive: true, force: true });
  }
});
test("changed files invalidate an old adoption and return to investigation without carrying its authorization", async () => {
  const e = await setup();
  try {
    await writeFile(
      path.join(e.root, "brief.md"),
      "目标改变：当前只讨论，不实现。",
    );
    const finding = e.review.experience!.findings[0];
    await e.runtime.command({
      type: "experience.choose",
      runId: e.review.id,
      expectedRevision: e.review.experience!.revision,
      choice: "accept",
      findingIds: [finding.id],
      commandId: randomUUID(),
    });
    const latest = e.runtime.snapshot().runs.find((r) => r.id === e.review.id)!;
    assert.equal(latest.experience!.phase, "discover");
    assert.equal(latest.experience!.authorization, undefined);
    await e.runtime.command({
      type: "run.pause",
      runId: latest.id,
      commandId: randomUUID(),
    });
    await assert.rejects(readFile(path.join(e.root, "reader.mjs")), /ENOENT/);
  } finally {
    await e.runtime.close();
    await rm(e.dir, { recursive: true, force: true });
  }
});

test("another conversation can retrieve the same project decisions without treating them as new work", async () => {
  const e = await setup();
  try {
    const f = e.review.experience!.findings[0];
    await e.runtime.command({
      type: "experience.choose",
      runId: e.review.id,
      expectedRevision: e.review.experience!.revision,
      choice: "defer",
      findingIds: [f.id],
      commandId: randomUUID(),
    });
    const other = await e.runtime.command({
      type: "conversation.start",
      projectId: e.review.projectId,
      text: "discovery-read-ledger",
      commandId: randomUUID(),
    });
    const done = await until(
      e.runtime,
      other.runId!,
      (r) => r.status === "completed",
    );
    const value = JSON.parse(
      e.runtime.store.items(done.id).find((i) => i.id === "read-ledger")!.text,
    );
    assert.equal(value.findings[0].id, f.id);
    assert.equal(value.findings[0].decision.kind, "deferred");
    assert.equal(done.experience, undefined);
    assert.equal(done.artifacts?.length ?? 0, 0);
  } finally {
    await e.runtime.close();
    await rm(e.dir, { recursive: true, force: true });
  }
});

test("a verified adopted initial delivery becomes the next discovery basis, without recycling internal check receipts", async () => {
  const e = await setup();
  try {
    await e.runtime.command({
      type: "evolution.configure",
      projectId: e.review.projectId,
      conversationId: e.review.conversationId!,
      mode: "automatic",
      commandId: randomUUID(),
    });
    const f = e.review.experience!.findings[0];
    await e.runtime.command({
      type: "experience.choose",
      runId: e.review.id,
      expectedRevision: e.review.experience!.revision,
      choice: "accept",
      findingIds: [f.id],
      commandId: randomUUID(),
    });
    await until(
      e.runtime,
      e.review.id,
      (r) => r.experience?.status === "completed",
    );
    let next: RunView | undefined;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const snapshot = e.runtime.snapshot();
      next =
        snapshot.projects.find((project) => project.id === e.review.projectId)
          ?.evolution?.status === "waiting"
          ? snapshot.runs.find(
              (r) =>
                r.evolution?.kind === "cycle" &&
                r.experience?.intent === "exploration" &&
                r.experience.status === "completed",
            )
          : undefined;
      if (next) break;
      await new Promise((done) => setTimeout(done, 20));
    }
    assert.ok(
      next,
      JSON.stringify(e.runtime.store.project(e.review.projectId).evolution),
    );
    assert.equal(next.experience!.targetRunId, e.review.id);
    assert.equal(next.experience!.mode, "automatic");
    assert.equal(next.experience!.selectedFindingIds.length, 0);
    assert.equal(
      next.experience!.findings.find((f) => f.key === "reader-packaging")!
        .status,
      "candidate",
    );
    assert.equal(
      e.runtime.store.project(e.review.projectId).evolution!.cycles,
      1,
    );
    assert.equal(
      e.runtime.store.project(e.review.projectId).evolution!.status,
      "waiting",
    );
  } finally {
    await e.runtime.close();
    await rm(e.dir, { recursive: true, force: true });
  }
});
