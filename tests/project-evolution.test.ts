import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  rm,
  readFile,
  writeFile,
  realpath,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import type { ProjectEvolution } from "../packages/contracts/src/contracts.ts";
import { availableProjectEvolutions } from "../packages/contracts/src/project-evolution.ts";

const fixture = fileURLToPath(
  new URL("./fixtures/experience-server.mjs", import.meta.url),
);
async function until<T>(
  get: () => T | undefined | false,
  describe: () => unknown = () => "",
): Promise<T> {
  const end = Date.now() + 12000;
  for (;;) {
    const value = get();
    if (value) return value;
    assert.ok(Date.now() < end, JSON.stringify(describe()));
    await new Promise((r) => setTimeout(r, 20));
  }
}
async function setup(
  scenario = "standard",
  product = true,
  scheduleInterval?: number,
) {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-continuous-")),
    directory = path.join(root, "project"),
    database = path.join(root, "data.sqlite");
  await mkdir(directory);
  const create = () =>
    new Runtime(new Store(database), {
      client: new CodexRPC(process.execPath, [fixture]),
      toolInfo: { path: process.execPath, version: "fixture" },
      evolutionScheduleIntervalMs: scheduleInterval,
      threadOptions: { sandbox: "workspace-write" },
    });
  let runtime = create();
  const added = await runtime.command({ type: "project.add", path: directory }),
    projectId = added.projectId!;
  let sourceId: string | undefined, conversationId: string | undefined;
  if (product) {
    const start = await runtime.command({
      type: "conversation.start",
      projectId,
      text: `experience-ui ${scenario}${
        scenario.startsWith("opportunit")
          ? " 我把筛选后的笔记发给合作者时，每次都要手工删掉其他笔记。"
          : ""
      }`,
      commandId: randomUUID(),
    });
    sourceId = start.runId;
    const source = await until(() => {
      const r = runtime.snapshot().runs.find((r) => r.id === sourceId);
      return r?.status === "completed" && r;
    });
    conversationId = source.conversationId;
  }
  const policy = () => runtime.store.project(projectId).evolution!;
  const wait = (status: ProjectEvolution["status"]) =>
    until(
      () => policy()?.status === status && policy(),
      () => ({
        policy: policy(),
        runs: runtime
          .snapshot()
          .runs.map((r) => [r.id, r.status, r.error, r.experience?.status]),
      }),
    );
  const configure = (mode: "confirm" | "automatic") =>
    runtime.command({
      type: "evolution.configure",
      projectId,
      ...(conversationId ? { conversationId } : {}),
      mode,
      ...(policy() ? { expectedRevision: policy().revision } : {}),
      commandId: randomUUID(),
    });
  const control = (
    action: "pause" | "resume" | "check" | "disable" | "extend",
  ) =>
    runtime.command({
      type: "evolution.control",
      projectId,
      expectedRevision: policy().revision,
      action,
      commandId: randomUUID(),
    });
  return {
    get runtime() {
      return runtime;
    },
    root,
    directory,
    projectId,
    sourceId,
    conversationId,
    policy,
    wait,
    configure,
    control,
    async reopen() {
      await runtime.close();
      runtime = create();
    },
    async close() {
      await runtime.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("持续自动改进复用真实授权和原生会话，完成后等待且不伪造新的用户输入", async () => {
  const env = await setup();
  try {
    const before = env.runtime.snapshot();
    assert.equal(
      availableProjectEvolutions(
        before.projects,
        before.conversations,
        before.runs,
      ).size,
      0,
      "The initial delivery alone does not offer ongoing work.",
    );
    const original = env.runtime.store.conversation(
      env.conversationId!,
    ).threadId;
    const request = {
      type: "evolution.configure" as const,
      projectId: env.projectId,
      conversationId: env.conversationId,
      mode: "automatic" as const,
      commandId: randomUUID(),
    };
    const accepted = await env.runtime.command(request);
    await env.wait("waiting");
    const e = env.policy(),
      cycle = env.runtime.store.run(e.runId!);
    assert.equal(cycle.evolution?.trigger, "enabled");
    assert.equal(cycle.evolution?.round, 1);
    assert.deepEqual(e.receipts.at(-1)?.result, {
      verified: 2,
      open: 0,
      suggestions: 1,
      deferred: false,
      next: "waiting",
    });
    assert.equal(cycle.experience?.status, "completed");
    const after = env.runtime.snapshot();
    const owner = after.conversations.find((c) => c.id === env.conversationId)!;
    const source = before.runs.find((r) => r.id === env.sourceId)!;
    const project = {
      ...after.projects.find((p) => p.id === env.projectId)!,
      evolution: undefined,
    };
    const intent = {
      inputId: source.inputs[0].id,
      runId: source.id,
      conversationId: owner.id,
      executionEpoch: owner.executionEpoch ?? 0,
      createdAt: source.createdAt,
    };
    assert.ok(
      availableProjectEvolutions([project], [owner], [cycle]).has(project.id),
    );
    assert.equal(
      availableProjectEvolutions(
        [project],
        [{ ...owner, projectId: null }],
        [cycle],
      ).size,
      0,
    );
    assert.ok(
      availableProjectEvolutions(
        [{ ...project, evolutionIntent: { ...intent, kind: "ongoing" } }],
        [owner],
        [],
      ).has(project.id),
    );
    const finished = {
      ...project,
      evolutionIntent: { ...intent, kind: "one-off" as const },
    };
    assert.equal(
      availableProjectEvolutions([finished], [owner], [cycle]).size,
      0,
    );
    assert.ok(
      availableProjectEvolutions(
        [{ ...finished, evolution: { ...e, status: "paused" } }],
        [owner],
        [],
      ).has(project.id),
    );
    assert.equal(
      cycle.experience?.findings
        .filter((f) => f.kind === "reproduced")
        .every((f) => f.status === "resolved"),
      true,
    );
    assert.equal(env.runtime.store.inputs(cycle.id).length, 0);
    assert.equal(
      cycle.experience!.authorization!.sourceInputId,
      request.commandId,
    );
    assert.equal(
      env.runtime.store.input(request.commandId)?.runId,
      accepted.runId,
    );
    assert.equal(
      env.runtime.store.conversation(env.conversationId!).threadId,
      original,
    );
    assert.match(
      await readFile(path.join(env.directory, "search.mjs"), "utf8"),
      /return notes;/,
    );
    const count = env.runtime.store.runs().length,
      ids = e.settledRunIds.slice();
    await env.runtime.command(request);
    await env.runtime.command({
      type: "evolution.observe",
      projectId: env.projectId,
    });
    await env.runtime.projectEvolution.synchronize();
    assert.equal(env.runtime.store.runs().length, count);
    assert.deepEqual(env.policy().settledRunIds, ids);
  } finally {
    await env.close();
  }
});

test("从体验记录继续会同步所属持续改进，重复继续不能再排一轮", async () => {
  const env = await setup("slow");
  try {
    await env.configure("confirm");
    await until(
      () =>
        env.policy()?.runId &&
        env.runtime.store.run(env.policy().runId!).status === "running",
    );
    const id = env.policy().runId!,
      signal = env.policy().signalRevision;
    await env.runtime.command({
      type: "run.pause",
      runId: id,
      commandId: randomUUID(),
    });
    await env.wait("paused");
    const paused = env.runtime.store.run(id);
    await env.runtime.command({
      type: "experience.resume",
      runId: id,
      expectedRevision: paused.experience!.revision,
      commandId: randomUUID(),
    });
    assert.equal(env.policy().status, "checking");
    assert.equal(env.policy().runId, id);
    assert.equal(env.policy().signalRevision, signal);
    await assert.rejects(env.control("resume"), /没有需要继续/);
    await env.wait("review");
    const review = env.runtime.store.run(id);
    await env.runtime.command({
      type: "experience.choose",
      runId: id,
      expectedRevision: review.experience!.revision,
      choice: "later",
      commandId: randomUUID(),
    });
    await env.wait("waiting");
    assert.equal(env.policy().cycles, 1);
    assert.equal(env.policy().runId, id);
    assert.equal(
      env.runtime.store.runs().filter((r) => r.evolution?.kind === "cycle")
        .length,
      1,
    );
  } finally {
    await env.close();
  }
});

test("旧的暂停安排遇到已运行的原检查时只接回原轮次，不制造变化信号", async () => {
  const env = await setup("slow");
  try {
    await env.configure("confirm");
    await until(
      () =>
        env.policy()?.runId &&
        env.runtime.store.run(env.policy().runId!).status === "running",
    );
    const id = env.policy().runId!,
      signal = env.policy().signalRevision,
      p = env.runtime.store.project(env.projectId);
    p.evolution!.status = "paused";
    p.evolution!.revision++;
    env.runtime.store.putProject(p);
    await env.control("resume");
    assert.equal(env.policy().status, "checking");
    assert.equal(env.policy().runId, id);
    assert.equal(env.policy().signalRevision, signal);
    await env.wait("review");
    assert.equal(env.policy().cycles, 1);
    assert.equal(
      env.runtime.store.runs().filter((r) => r.evolution?.kind === "cycle")
        .length,
      1,
    );
  } finally {
    await env.close();
  }
});

test("开启安排不承接对话旧执行范围中的待确认体验", async () => {
  const env = await setup();
  try {
    const source = env.runtime.store.run(env.sourceId!);
    const started = await env.runtime.command({
      type: "experience.start",
      runId: source.id,
      artifactId: source.artifacts![0].id,
      mode: "confirm",
      commandId: randomUUID(),
    });
    await until(
      () =>
        env.runtime.store.run(started.runId!).experience?.status === "review",
    );
    const conversation = env.runtime.store.conversation(env.conversationId!);
    env.runtime.store.putConversation({
      ...conversation,
      executionEpoch: (conversation.executionEpoch ?? 0) + 1,
      threadId: null,
    });
    await env.configure("automatic");
    await env.wait("awaiting-product");
    assert.equal(env.policy().runId, null);
    assert.equal(env.policy().cycles, 0);
    assert.equal(
      env.runtime.store.run(started.runId!).experience!.status,
      "review",
    );
  } finally {
    await env.close();
  }
});

test("承接对话变更执行范围后关闭旧安排，可以重新明确开启而不复用旧授权", async () => {
  const env = await setup();
  try {
    await env.configure("automatic");
    await env.wait("waiting");
    const originalGrant = env.policy().grant.inputId;
    const conversation = env.runtime.store.conversation(env.conversationId!);
    env.runtime.store.putConversation({
      ...conversation,
      executionEpoch: (conversation.executionEpoch ?? 0) + 1,
      threadId: null,
    });
    await env.runtime.projectEvolution.synchronize();
    assert.equal(env.policy().status, "off");
    assert.equal(env.policy().enabled, false);
    assert.equal(env.policy().grant.inputId, originalGrant);
    await assert.rejects(env.control("resume"), /所属项目与对话/);
    await env.configure("confirm");
    await env.wait("awaiting-product");
    assert.notEqual(env.policy().grant.inputId, originalGrant);
    assert.equal(env.policy().executionEpoch, 1);
    assert.equal(env.policy().runId, null);
    assert.equal(env.policy().cycles, 0);
  } finally {
    await env.close();
  }
});

test("先确认只修所选问题，改变方式不扩大本轮授权，新变化后才采用新方式", async () => {
  const env = await setup();
  try {
    const before = await readFile(
      path.join(env.directory, "search.mjs"),
      "utf8",
    );
    await env.configure("confirm");
    await env.wait("review");
    const first = env.runtime.store.run(env.policy().runId!);
    assert.equal(first.experience!.authorization, undefined);
    assert.equal(
      await readFile(path.join(env.directory, "search.mjs"), "utf8"),
      before,
    );
    await env.configure("automatic");
    assert.equal(env.runtime.store.run(first.id).experience!.mode, "confirm");
    assert.equal(env.policy().status, "review");
    const search = first.experience!.findings.find(
      (f) => f.key === "search-reset",
    )!;
    await env.runtime.command({
      type: "experience.choose",
      runId: first.id,
      expectedRevision: first.experience!.revision,
      choice: "recommended",
      findingIds: [search.id],
      commandId: randomUUID(),
    });
    await env.wait("waiting");
    const after = env.runtime.store.run(first.id).experience!;
    assert.equal(
      after.findings.find((f) => f.key === "export-records")!.status,
      "open",
    );
    assert.equal(after.selectedFindingIds.length, 1);
    assert.equal(env.policy().receipts.at(-1)?.result?.open, 1);
    await writeFile(
      path.join(env.directory, "README.md"),
      "New delivery context\n",
    );
    await env.runtime.command({
      type: "evolution.observe",
      projectId: env.projectId,
    });
    await env.wait("waiting");
    // Observe can return before the queued task starts; wait for the new receipt.
    await until(
      () =>
        env.policy().cycles === 2 && env.policy().status === "waiting" && true,
      () => env.policy(),
    );
    const next = env.runtime.store.run(env.policy().runId!);
    assert.notEqual(next.id, first.id);
    assert.equal(next.evolution?.trigger, "files");
    assert.equal(next.evolution?.round, 2);
    assert.equal(next.experience!.mode, "automatic");
    assert.equal(
      next
        .experience!.findings.filter((f) => f.kind === "reproduced")
        .every((f) => f.status === "resolved"),
      true,
    );
    assert.deepEqual(
      new Set(next.experience!.findings.map((f) => f.id)),
      new Set(after.findings.map((f) => f.id)),
    );
  } finally {
    await env.close();
  }
});

test("cycles with suggestions alone settle quietly and keep their evidence available", async () => {
  for (const mode of ["confirm", "automatic"] as const) {
    const env = await setup("suggestions-only");
    try {
      await env.configure(mode);
      await env.wait("waiting");
      const cycle = env.runtime.store.run(env.policy().runId!);
      const suggestion = cycle.experience!.findings.find(
        (item) => item.kind === "inferred",
      )!;
      assert.equal(cycle.experience!.status, "completed");
      assert.equal(suggestion.status, "candidate");
      assert.equal(env.policy().receipts.at(-1)?.result?.suggestions, 1);
      assert.deepEqual(cycle.experience!.selectedFindingIds, []);
      await env.runtime.command({
        type: "experience.choose",
        runId: cycle.id,
        expectedRevision: cycle.experience!.revision,
        choice: mode === "confirm" ? "defer" : "accept",
        findingIds: [suggestion.id],
        commandId: randomUUID(),
      });
      if (mode === "automatic") {
        assert.equal(env.policy().status, "checking");
        assert.equal(env.policy().runId, cycle.id);
        await env.wait("waiting");
        assert.equal(env.policy().receipts.at(-1)?.result?.verified, 1);
        assert.match(
          await readFile(path.join(env.directory, "export.mjs"), "utf8"),
          /total: allNotes.length/,
        );
      }
      assert.equal(
        env.runtime.store.run(cycle.id).experience!.status,
        "completed",
      );
      assert.equal(env.policy().cycles, 1);
      assert.equal(env.policy().status, "waiting");
    } finally {
      await env.close();
    }
  }
});

test("mixed rounds fix existing behavior without taking new scope and independently verify an accepted opportunity", async () => {
  const env = await setup("opportunities");
  try {
    await env.configure("automatic");
    await env.wait("waiting");
    let cycle = env.runtime.store.run(env.policy().runId!);
    const experience = cycle.experience!;
    const issue = experience.findings.find(
      (finding) => finding.kind === "reproduced",
    )!;
    const proposal = experience.findings.find(
      (finding) => finding.id === experience.recommendedOpportunityId,
    )!;
    assert.equal(issue.status, "resolved");
    assert.equal(proposal.opportunity?.kind, "capability");
    assert.equal(proposal.opportunity?.requests?.[0].runId, env.sourceId);
    assert.equal(proposal.status, "candidate");
    assert.deepEqual(experience.selectedFindingIds, [issue.id]);
    assert.doesNotMatch(
      await readFile(path.join(env.directory, "export.mjs"), "utf8"),
      /exportFilteredNotes/,
    );
    assert.equal(
      env.policy().receipts.at(-1)?.result?.opportunity,
      "capability",
    );

    const approval = randomUUID();
    await env.runtime.command({
      type: "experience.choose",
      runId: cycle.id,
      expectedRevision: experience.revision,
      choice: "accept",
      findingIds: [proposal.id],
      commandId: approval,
    });
    await env.wait("waiting");
    cycle = env.runtime.store.run(cycle.id);
    assert.equal(cycle.experience!.authorization?.sourceInputId, approval);
    assert.equal(
      cycle.experience!.findings.find((finding) => finding.id === proposal.id)
        ?.status,
      "resolved",
    );
    assert.deepEqual(
      cycle.experience!.checks.map((check) => [check.purpose, check.status]),
      [
        ["outcome", "passed"],
        ["regression", "passed"],
      ],
    );
    assert.match(
      await readFile(path.join(env.directory, "export.mjs"), "utf8"),
      /exportFilteredNotes/,
    );
    assert.equal(env.policy().receipts.at(-1)?.result?.implemented, 1);

    await env.control("check");
    await until(
      () => env.policy().cycles === 2 && env.policy().status === "waiting",
    );
    const recheck = env.runtime.store.run(env.policy().runId!);
    assert.equal(recheck.experience!.recommendedOpportunityId, undefined);
    assert.equal(
      recheck.experience!.findings.find((finding) => finding.id === issue.id)
        ?.verification?.evidence[0].runId,
      recheck.id,
    );
    assert.equal(env.policy().receipts.at(-1)?.result?.rechecked, 1);
    assert.equal(env.policy().receipts.at(-1)?.result?.verified, 0);
  } finally {
    await env.close();
  }
});

test("confirm mode can defer a reproduced issue and keep a separate opportunity; incomplete verification stays unresolved", async () => {
  const env = await setup("opportunity-no-regression");
  try {
    await env.configure("confirm");
    await env.wait("review");
    const cycle = env.runtime.store.run(env.policy().runId!);
    const experience = cycle.experience!;
    const issue = experience.findings.find(
      (finding) => finding.kind === "reproduced",
    )!;
    const proposal = experience.findings.find(
      (finding) => finding.id === experience.recommendedOpportunityId,
    )!;
    const choose = (choice: "accept" | "later", id: string) =>
      env.runtime.command({
        type: "experience.choose",
        runId: cycle.id,
        expectedRevision: env.runtime.store.run(cycle.id).experience!.revision,
        choice,
        findingIds: [id],
        commandId: randomUUID(),
      });
    await assert.rejects(choose("accept", proposal.id), /先决定如何处理/);
    await choose("later", issue.id);
    await env.wait("waiting");
    assert.equal(
      env.runtime.store
        .run(cycle.id)
        .experience!.findings.find((f) => f.id === proposal.id)?.status,
      "candidate",
    );
    await choose("accept", proposal.id);
    await env.wait("blocked");
    const saved = env.runtime.store.run(cycle.id).experience!;
    assert.equal(saved.phase, "verify");
    assert.equal(saved.findings.find((f) => f.id === issue.id)?.status, "open");
    assert.equal(
      saved.findings.find((f) => f.id === proposal.id)?.verification?.status,
      "unavailable",
    );
    assert.equal(
      saved.findings.find((f) => f.id === proposal.id)?.status,
      "candidate",
    );
    assert.deepEqual(saved.selectedFindingIds, [proposal.id]);
    assert.equal(saved.verificationFollowUp, true);
    assert.equal(
      saved.history.filter((entry) => entry.phase === "verify").length,
      2,
    );
    assert.equal(
      saved.history.filter((entry) => entry.phase === "repair").length,
      1,
    );
  } finally {
    await env.close();
  }
});

test("a renamed recurring problem keeps its identity and scope, and the same optional idea stays quiet after deferral", async () => {
  const env = await setup("opportunities");
  try {
    const file = path.join(env.directory, "search.mjs");
    const original = await readFile(file, "utf8");
    await env.configure("automatic");
    await env.wait("waiting");
    const initial = env.runtime.store.run(env.policy().runId!);
    const issue = initial.experience!.findings.find(
      (f) => f.kind === "reproduced",
    )!;
    const suggestion = initial.experience!.recommendedOpportunityId!;
    await env.runtime.command({
      type: "experience.choose",
      runId: initial.id,
      choice: "defer",
      findingIds: [suggestion],
      expectedRevision: initial.experience!.revision,
      commandId: randomUUID(),
    });
    await env.configure("confirm");
    await writeFile(file, original);
    await env.runtime.command({
      type: "evolution.observe",
      projectId: env.projectId,
    });
    await env.wait("review");
    const recheck = env.runtime.store.run(env.policy().runId!);
    assert.ok(recheck.experience!.changedPaths?.includes(await realpath(file)));
    assert.equal(recheck.experience!.recommendedOpportunityId, undefined);
    const ledger = env.runtime.store.project(env.projectId).experience!;
    assert.equal(
      ledger.findings.filter((f) => f.kind === "reproduced").length,
      1,
    );
    assert.ok(ledger.findings.find((f) => f.id === issue.id)?.regressed);
    assert.equal(
      ledger.findings.find((f) => f.id === suggestion)?.status,
      "deferred",
    );
    assert.equal(await readFile(file, "utf8"), original);
  } finally {
    await env.close();
  }
});

test("a document delivery is inspected without inventing an app, a passing check or a repair", async () => {
  const env = await setup("local-delivery");
  try {
    await env.configure("automatic");
    await env.wait("waiting");
    const cycle = env.runtime.store.run(env.policy().runId!);
    assert.equal(cycle.experience?.targetKind, "file");
    assert.equal(cycle.experience?.title, "交付说明");
    assert.equal(cycle.experience?.phase, "discover");
    assert.equal(cycle.experience?.checks[0].status, "unavailable");
    assert.equal(cycle.experience?.checks[0].evidence[0].kind, "inspection");
    assert.deepEqual(cycle.experience?.selectedFindingIds, []);
    assert.equal(env.policy().receipts.at(-1)?.result?.verified, 0);
  } finally {
    await env.close();
  }
});

test("自动轮次有上限，明确继续只追加一轮，同一线索和先不做的建议不重复催促", async () => {
  const env = await setup();
  try {
    await env.configure("automatic");
    await env.wait("waiting");
    const suggestion = env.runtime.store
      .project(env.projectId)
      .experience!.findings.find((f) => f.kind === "inferred")!;
    await env.runtime.command({
      type: "evolution.defer",
      projectId: env.projectId,
      findingId: suggestion.id,
      expectedRevision: env.policy().revision,
      commandId: randomUUID(),
    });
    await env.control("check");
    await until(
      () =>
        env.policy().cycles === 2 && env.policy().status === "waiting" && true,
      () => env.policy(),
    );
    await env.control("check");
    await env.wait("limit");
    assert.equal(env.policy().cycles, 3);
    assert.equal(
      env.runtime.store.run(env.policy().runId!).evolution?.trigger,
      "manual",
    );
    await assert.rejects(env.control("check"), /上限/);
    await env.control("extend");
    await until(
      () =>
        env.policy().cycles === 4 && env.policy().status === "limit" && true,
      () => env.policy(),
    );
    assert.equal(env.policy().allowance, 4);
    assert.equal(
      env.runtime.store.run(env.policy().runId!).evolution?.trigger,
      "manual",
    );
    assert.deepEqual(env.policy().deferredIds, [suggestion.id]);
    assert.equal(env.policy().receipts.at(-1)?.result?.suggestions, 0);
    assert.equal(
      env.runtime.store
        .project(env.projectId)
        .experience!.findings.filter((f) => f.kind === "inferred").length,
      1,
    );
    assert.equal(
      env.runtime.store
        .runs()
        .filter((r) => r.evolution?.kind === "cycle")
        .every(
          (r) => !r.experience!.selectedFindingIds.includes(suggestion.id),
        ),
      true,
    );
  } finally {
    await env.close();
  }
});

test("暂停与重开不自动执行，恢复核对原阶段；关闭后新变化不能偷偷开启", async () => {
  const env = await setup("slow");
  try {
    await env.configure("confirm");
    await env.wait("checking");
    const id = env.policy().runId!;
    await env.control("pause");
    await env.wait("paused");
    const count = env.runtime.store
      .runs()
      .filter((r) => r.evolution?.kind === "cycle").length;
    await env.reopen();
    assert.equal(env.policy().status, "paused");
    assert.equal(env.runtime.store.run(id).experience!.status, "paused");
    await env.control("resume");
    await env.wait("review");
    assert.equal(env.policy().runId, id);
    assert.equal(
      env.runtime.store.runs().filter((r) => r.evolution?.kind === "cycle")
        .length,
      count,
    );
    await env.control("disable");
    assert.equal(env.policy().enabled, false);
    await writeFile(path.join(env.directory, "README.md"), "changed\n");
    await env.runtime.command({
      type: "evolution.observe",
      projectId: env.projectId,
    });
    await env.runtime.projectEvolution.synchronize();
    assert.equal(env.policy().status, "off");
    assert.equal(
      env.runtime.store.runs().filter((r) => r.evolution?.kind === "cycle")
        .length,
      count,
    );
  } finally {
    await env.close();
  }
});

test("没有产物时只等待，删除与恢复承接对话保留原授权并暂停", async () => {
  const env = await setup("standard", false);
  try {
    const accepted = await env.configure("confirm");
    await env.wait("awaiting-product");
    assert.equal(
      env.runtime.store.runs().filter((r) => r.experience).length,
      0,
    );
    const grant = structuredClone(env.policy().grant);
    await env.runtime.command({
      type: "conversation.delete",
      conversationId: accepted.conversationId!,
      commandId: randomUUID(),
    });
    await env.wait("off");
    assert.equal(env.policy().enabled, false);
    await env.runtime.command({
      type: "conversation.restore",
      conversationId: accepted.conversationId!,
      commandId: randomUUID(),
    });
    await env.wait("paused");
    assert.deepEqual(env.policy().grant, grant);
    assert.equal(env.policy().enabled, true);
  } finally {
    await env.close();
  }
});

test("项目级持续改进能沿用另一对话的交付，不替换任何原生线程或消费待生效权限", async () => {
  const env = await setup();
  try {
    const source = env.runtime.store.conversation(env.conversationId!),
      owner = {
        ...source,
        id: randomUUID(),
        title: "持续改进",
        threadId: null,
      };
    env.runtime.store.putConversation(owner);
    assert.ok(owner.permissions);
    env.runtime.store.putConversation({
      ...owner,
      approvalPolicy: {
        executionEpoch: owner.executionEpoch ?? 0,
        selection: "inherited",
        pending: "on-request",
      },
      permissions: { ...owner.permissions!, pending: "on-request" },
    });
    await env.runtime.command({
      type: "evolution.configure",
      projectId: env.projectId,
      conversationId: owner.id,
      mode: "automatic",
      commandId: randomUUID(),
    });
    await env.wait("waiting");
    const cycle = env.runtime.store.run(env.policy().runId!);
    assert.equal(cycle.conversationId, owner.id);
    assert.equal(cycle.experience!.targetRunId, env.sourceId);
    assert.equal(env.runtime.store.conversation(owner.id).threadId, null);
    assert.equal(
      env.runtime.store.conversation(owner.id).approvalPolicy?.pending,
      "on-request",
    );
    assert.equal(
      env.runtime.store.conversation(owner.id).permissions!.pending,
      "on-request",
    );
    assert.equal(
      env.runtime.store.conversation(source.id).threadId,
      source.threadId,
    );
  } finally {
    await env.close();
  }
});

test("普通工作优先，等待变化时暂停继续不重新开工，相同变化只登记一次", async () => {
  const env = await setup();
  try {
    const source = env.runtime.store.run(env.sourceId!);
    source.status = "paused";
    env.runtime.store.putRun(source);
    await env.configure("automatic");
    await until(
      () => env.policy()?.status === "queued" && true,
      () => env.policy(),
    );
    assert.equal(env.policy().cycles, 0);
    source.status = "completed";
    env.runtime.store.putRun(source);
    await env.runtime.projectEvolution.synchronize();
    await env.wait("waiting");
    await env.control("pause");
    await env.control("resume");
    assert.equal(env.policy().status, "waiting");
    assert.equal(env.policy().cycles, 1);
    await env.control("pause");
    await writeFile(
      path.join(env.directory, "README.md"),
      "A changed product\n",
    );
    await env.runtime.command({
      type: "evolution.observe",
      projectId: env.projectId,
    });
    const signal = env.policy().signalRevision;
    await env.runtime.command({
      type: "evolution.observe",
      projectId: env.projectId,
    });
    assert.equal(env.policy().signalRevision, signal);
    assert.equal(env.policy().status, "paused");
    assert.equal(env.policy().cycles, 1);
    await env.control("resume");
    await until(
      () =>
        env.policy().cycles === 2 && env.policy().status === "waiting" && true,
      () => env.policy(),
    );
  } finally {
    await env.close();
  }
});

test("过期管理操作及伪造授权不能开工，错误原因保留且不修改项目", async () => {
  const env = await setup();
  try {
    await env.configure("confirm");
    await env.wait("review");
    const stale = env.policy().revision;
    await env.configure("automatic");
    const count = env.runtime.store.runs().length;
    await assert.rejects(
      env.runtime.command({
        type: "evolution.control",
        projectId: env.projectId,
        expectedRevision: stale,
        action: "resume",
        commandId: randomUUID(),
      }),
      /状态已变化/,
    );
    assert.equal(env.runtime.store.runs().length, count);
    await env.control("disable");
    const r = env.runtime.store.run(env.policy().runId!);
    await env.runtime.command({
      type: "experience.choose",
      runId: r.id,
      expectedRevision: r.experience!.revision,
      choice: "later",
      commandId: randomUUID(),
    });
    await env.configure("automatic");
    await env.wait("waiting");
    await env.control("pause");
    const p = env.runtime.store.project(env.projectId);
    p.evolution!.grant.inputId = randomUUID();
    env.runtime.store.putProject(p);
    await env.control("check").then(
      () => assert.fail("check must only be available while waiting"),
      () => {},
    );
    await env.control("resume");
    assert.equal(env.policy().status, "waiting");
    await env.control("check");
    await env.wait("blocked");
    assert.match(env.policy().reason, /授权来源/);
  } finally {
    await env.close();
  }
});

test("普通工作改变已有产物但没有再登记成果时，完成事件仍触发一次后续检查", async () => {
  const env = await setup();
  try {
    await env.configure("automatic");
    await env.wait("waiting");
    const key = env.policy().lastDeliveryKey;
    const message = await env.runtime.command({
      type: "conversation.message",
      conversationId: env.conversationId!,
      text: "product-change-only",
      commandId: randomUUID(),
    });
    await until(
      () =>
        env.runtime.store.run(message.runId!).status === "completed" && true,
    );
    await until(
      () =>
        env.policy().cycles === 2 && env.policy().status === "waiting" && true,
      () => env.policy(),
    );
    assert.equal(env.policy().lastDeliveryKey, key);
    assert.equal(
      env.runtime.store.run(env.policy().runId!).experience!.targetRunId,
      env.sourceId,
    );
  } finally {
    await env.close();
  }
});

test("the core wakes a due weekly signal without renderer focus or observation commands", async () => {
  const env = await setup("standard", true, 25);
  try {
    await env.configure("automatic");
    await env.wait("waiting");
    let p = env.runtime.store.project(env.projectId);
    const cycles = p.evolution!.cycles;
    p.evolution!.schedule = {
      enabled: true,
      nextAt: new Date(Date.now() - 30 * 86400000).toISOString(),
    };
    env.runtime.store.putProject(p);
    await until(() => {
      const current = env.runtime.store.project(env.projectId).evolution!;
      return current.cycles === cycles + 1 && current;
    });
    p = env.runtime.store.project(env.projectId);
    assert.ok(Date.parse(p.evolution!.schedule!.nextAt) > Date.now());
    assert.equal(p.evolution!.cycles, cycles + 1);
  } finally {
    await env.close();
  }
});
