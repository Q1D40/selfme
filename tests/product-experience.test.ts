import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import type { RunView } from "../packages/contracts/src/contracts.ts";
import { experienceCurrentFailedChecks } from "../packages/contracts/src/product-experience.ts";
import {
  outlineFeatures,
  outlineReviewStatus,
} from "../packages/contracts/src/product-outline.ts";

const fixture = fileURLToPath(
  new URL("./fixtures/experience-server.mjs", import.meta.url),
);
function applicationCheck(directory: string, key: string): number | null {
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  const checked = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-reporter=tap",
      "--test-name-pattern=^" + key + "$",
      "application-contract.test.mjs",
    ],
    { cwd: directory, env: environment, encoding: "utf8", timeout: 3000 },
  );
  assert.ifError(checked.error);
  assert.match(checked.stdout, /# tests 1/);
  return checked.status;
}
async function until(
  runtime: Runtime,
  id: string,
  predicate: (run: RunView) => boolean,
) {
  const deadline = Date.now() + 6000;
  for (;;) {
    const run = runtime.snapshot().runs.find((r) => r.id === id)!;
    if (predicate(run)) return run;
    assert.ok(
      Date.now() < deadline,
      `timeout: ${run.status} ${run.error} ${JSON.stringify(run.experience)}`,
    );
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}
async function setup(scenario = "standard") {
  const directory = await mkdtemp(
    path.join(tmpdir(), "selfme-experience-core-"),
  );
  // Keep the app's SQLite and WAL outside the project observation roots.
  const projectPath = path.join(directory, "project");
  await import("node:fs/promises").then(({ mkdir }) => mkdir(projectPath));
  const database = path.join(directory, "data.sqlite");
  const create = () =>
    new Runtime(new Store(database), {
      client: new CodexRPC(process.execPath, [fixture]),
      toolInfo: { path: process.execPath, version: "fixture" },
    });
  const runtime = create();
  const project = await runtime.command({
    type: "project.add",
    path: projectPath,
  });
  const started = await runtime.command({
    type: "run.start",
    projectId: project.projectId!,
    text: `experience-ui ${scenario}`,
    commandId: randomUUID(),
  });
  const source = await until(
    runtime,
    started.runId!,
    (r) => r.status === "completed",
  );
  const start = (mode: "confirm" | "automatic" = "confirm", owner = runtime) =>
    owner.command({
      type: "experience.start",
      runId: source.id,
      artifactId: source.artifacts![0].id,
      mode,
      commandId: randomUUID(),
    });
  return {
    runtime,
    directory,
    projectPath,
    database,
    create,
    source,
    start,
    close: async () => {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function indexExperience(env: Awaited<ReturnType<typeof setup>>) {
  const projectId = env.source.projectId,
    service = env.runtime.productOutline;
  const job = await service.begin(projectId);
  service.attach(job.id, "source-index", "source-read");
  const features = await Promise.all(
    ["search-reset", "export-records"].map(async (id) => {
      const file = path.join(
        job.roots[0]!,
        id === "search-reset" ? "search.mjs" : "export.mjs",
      );
      return {
        id,
        title: id === "search-reset" ? "搜索笔记" : "导出笔记",
        summary: "已有笔记功能",
        behavior: ["恢复或导出全部三条笔记"],
        limits: [],
        evidence: [
          {
            path: file,
            label: "实际功能实现",
            content: await readFile(file, "utf8"),
          },
        ],
        checks: [
          {
            id: id + "-contract",
            label: "完整记录",
            status: "unverified",
            expected: "包含全部三条笔记",
            observed: "尚未运行",
            evidence: [],
          },
          {
            id: id + "-untested",
            label: "其他边界",
            status: "unverified",
            expected: "其他路径仍需独立核对",
            observed: "尚未运行",
            evidence: [],
          },
        ],
        relatedIds: [],
      };
    }),
  );
  service.stage(job.id, "source-read", {
    token: job.token,
    basisRevision: job.basisRevision,
    sourceVersion: job.sourceVersion,
    summary: "已有搜索与导出",
    groups: [{ id: "notes", title: "笔记", features }],
  });
  return service.complete(job.id, "source-read");
}

test("真实发现关联已有功能，局部修复只更新实际复验的检查，未测义务与未选功能保留", async () => {
  const env = await setup();
  try {
    const initial = await indexExperience(env);
    const started = await env.start();
    assert.equal(
      env.runtime.snapshot().runs.find((r) => r.id === started.runId)!
        .experience!.summary,
      "",
      "starting an inspection does not prefill a report",
    );
    const review = await until(
      env.runtime,
      started.runId!,
      (run) => run.experience?.status === "review",
    );
    const search = review.experience!.findings.find(
      (finding) => finding.key === "search-reset",
    )!;
    const exported = review.experience!.findings.find(
      (finding) => finding.key === "export-records",
    )!;
    const suggestion = review.experience!.findings.find(
      (finding) => finding.kind === "inferred",
    )!;
    assert.deepEqual(search.featureIds, ["search-reset"]);
    assert.deepEqual(exported.featureIds, ["export-records"]);
    assert.equal(
      suggestion.featureIds,
      undefined,
      "A proposed new capability stays project-level.",
    );
    assert.equal(search.observedSourceVersion, initial.currentVersion);
    await env.runtime.command({
      type: "experience.choose",
      runId: review.id,
      expectedRevision: review.experience!.revision,
      choice: "recommended",
      findingIds: [search.id],
      commandId: randomUUID(),
    });
    const done = await until(
      env.runtime,
      review.id,
      (run) => run.experience?.status === "completed",
    );
    const view = await env.runtime.productOutline.read(env.source.projectId);
    const feature = outlineFeatures(view.snapshot).find(
      (feature) => feature.id === "search-reset",
    )!;
    const untouched = outlineFeatures(view.snapshot).find(
      (feature) => feature.id === "export-records",
    )!;
    const passed = feature.checks.find(
      (check) => check.id === "search-reset-contract",
    )!;
    assert.equal(passed.status, "passed");
    assert.equal(passed.sourceVersion, view.currentVersion);
    assert.equal(passed.evidence[0]?.runId, review.id);
    assert.ok(
      passed.evidence[0]?.record?.text.includes(passed.evidence[0].quote),
    );
    assert.equal(
      feature.checks.find((check) => check.id === "search-reset-untested")
        ?.status,
      "unverified",
    );
    assert.equal(outlineReviewStatus(feature, view.currentVersion), "pending");
    assert.deepEqual(untouched, outlineFeatures(initial.snapshot)[1]);
    assert.equal(
      done.experience!.findings.find((finding) => finding.id === exported.id)
        ?.status,
      "open",
    );
    assert.equal(
      done.experience!.findings.find((finding) => finding.id === search.id)
        ?.verificationSourceVersion,
      view.currentVersion,
    );
    assert.equal(applicationCheck(env.projectPath, "search-reset"), 0);
    assert.notEqual(applicationCheck(env.projectPath, "export-records"), 0);
    const reopened = new Store(env.database);
    try {
      assert.deepEqual(
        reopened
          .project(env.source.projectId)
          .experience?.findings.find((finding) => finding.id === search.id)
          ?.featureIds,
        ["search-reset"],
      );
    } finally {
      reopened.close();
    }
  } finally {
    await env.close();
  }
});

test("讨论项目建议沿用对话并保持待确认体验，不修复、不消费原选择", async () => {
  const env = await setup();
  try {
    const started = await env.start();
    const review = await until(
      env.runtime,
      started.runId!,
      (run) => run.experience?.status === "review",
    );
    const suggestion = review.experience!.findings.find(
      (finding) => finding.kind === "inferred",
    )!;
    const before = await readFile(
      path.join(env.projectPath, "search.mjs"),
      "utf8",
    );
    const result = await env.runtime.command({
      type: "conversation.message",
      conversationId: review.conversationId!,
      text: "discuss-finding 先讨论建议的价值，不修改文件。",
      outlineContext: {
        schema: 1,
        projectId: review.projectId,
        revision: 0,
        featureId: "",
        action: "overview",
        findingId: suggestion.id,
      },
      commandId: randomUUID(),
    });
    assert.notEqual(result.runId, review.id);
    const discussion = await until(
      env.runtime,
      result.runId!,
      (run) => run.status === "completed",
    );
    assert.equal(discussion.conversationId, review.conversationId);
    assert.equal(discussion.experience, undefined);
    assert.match(
      discussion.items.map((item) => item.text).join("\n"),
      /这里只讨论建议/,
    );
    assert.deepEqual(
      env.runtime.store.run(review.id).experience,
      review.experience,
    );
    assert.equal(
      env.runtime.store
        .project(review.projectId)
        .experience?.findings.find((finding) => finding.id === suggestion.id)
        ?.status,
      "candidate",
    );
    assert.equal(
      await readFile(path.join(env.projectPath, "search.mjs"), "utf8"),
      before,
    );
  } finally {
    await env.close();
  }
});

test("复验报告待提交时来源发生变化，发现与大纲均不能写入通过结论", async () => {
  const env = await setup();
  try {
    await indexExperience(env);
    const service = env.runtime.productOutline,
      prepare = service.prepareExperience.bind(service);
    service.prepareExperience = async (run, report) => {
      const apply = await prepare(run, report);
      if (report.phase === "verify") {
        const file = path.join(env.projectPath, "search.mjs");
        await writeFile(
          file,
          (await readFile(file, "utf8")) + "\n// external edit before commit\n",
        );
        await service.read(run.projectId);
      }
      return apply;
    };
    const started = await env.start();
    const review = await until(
      env.runtime,
      started.runId!,
      (run) => run.experience?.status === "review",
    );
    const search = review.experience!.findings.find(
      (finding) => finding.key === "search-reset",
    )!;
    await env.runtime.command({
      type: "experience.choose",
      runId: review.id,
      expectedRevision: review.experience!.revision,
      choice: "recommended",
      findingIds: [search.id],
      commandId: randomUUID(),
    });
    const failed = await until(
      env.runtime,
      review.id,
      (run) => run.experience?.status === "failed",
    );
    assert.match(failed.error ?? "", /版本已变化/);
    assert.notEqual(
      failed.experience!.findings.find((finding) => finding.id === search.id)
        ?.status,
      "resolved",
    );
    assert.notEqual(
      env.runtime.store
        .project(review.projectId)
        .experience?.findings.find((finding) => finding.id === search.id)
        ?.status,
      "resolved",
    );
    assert.ok(
      outlineFeatures(service.current(review.projectId).snapshot).every(
        (feature) =>
          feature.checks.every((check) => check.status === "unverified"),
      ),
    );
  } finally {
    await env.close();
  }
});

test("只读发现后改为可写权限，人工确认修复采用新权限而不沿用旧阶段快照", async () => {
  const env = await setup();
  try {
    await writeFile(
      path.join(env.directory, "selfme-native-permissions.json"),
      JSON.stringify({
        sandbox_mode: "read-only",
        approval_policy: "on-request",
      }),
    );
    const conversationId = env.source.conversationId!;
    await env.runtime.command({
      type: "permissions.select",
      conversationId,
      mode: "inherited",
      commandId: randomUUID(),
    });
    const count = env.runtime.snapshot().runs.length;
    await assert.rejects(env.start("automatic"), /权限|只读|修复/);
    assert.equal(
      env.runtime.snapshot().runs.length,
      count,
      "an impossible automatic repair must not create a new run",
    );
    const started = await env.start();
    const review = await until(
      env.runtime,
      started.runId!,
      (run) => run.experience?.status === "review",
    );
    assert.equal(review.access?.sandbox, "read-only");
    const choice = await env.runtime.command({
      type: "permissions.select",
      conversationId,
      mode: "on-request",
      commandId: randomUUID(),
    });
    assert.equal(choice.permissions?.active.id, "on-request");
    await env.runtime.command({
      type: "experience.choose",
      runId: review.id,
      expectedRevision: review.experience!.revision,
      choice: "recommended",
      commandId: randomUUID(),
    });
    const completed = await until(
      env.runtime,
      review.id,
      (run) => run.experience?.status === "completed",
    );
    assert.equal(
      completed.permissionSnapshot?.policy.sandbox.type,
      "workspaceWrite",
    );
    assert.ok(
      completed.experience!.history.some((entry) => entry.phase === "repair"),
    );
    const repaired = completed.experience!.findings.filter(
      (finding) => finding.kind === "reproduced",
    );
    assert.ok(repaired.length > 0);
    assert.ok(repaired.every((finding) => finding.status === "resolved"));
  } finally {
    await env.close();
  }
});

test("发现后切成只读立即阻止人工修复，保留发现与文件，调整后仍能继续", async () => {
  const env = await setup();
  try {
    const started = await env.start();
    const review = await until(
      env.runtime,
      started.runId!,
      (run) => run.experience?.status === "review",
    );
    const before = await readFile(
      path.join(env.projectPath, "experience-fixture.json"),
      "utf8",
    );
    await writeFile(
      path.join(env.directory, "selfme-native-permissions.json"),
      JSON.stringify({
        sandbox_mode: "read-only",
        approval_policy: "on-request",
      }),
    );
    const conversationId = env.source.conversationId!;
    const selected = await env.runtime.command({
      type: "permissions.read",
      conversationId,
    });
    assert.equal(
      selected.permissions?.selection,
      "inherited",
      "changing one CLI's local mode does not change the shared selection",
    );
    assert.equal(
      env.runtime.store.conversation(conversationId).permissions?.effective
        .sandbox.type,
      "workspaceWrite",
      "reading the changed native policy does not rewrite a prior execution snapshot",
    );
    const attempt = () =>
      env.runtime.command({
        type: "experience.choose",
        runId: review.id,
        expectedRevision: review.experience!.revision,
        choice: "recommended",
        commandId: randomUUID(),
      });
    await assert.rejects(attempt(), /权限|只读|修复/);
    const preserved = env.runtime
      .snapshot()
      .runs.find((run) => run.id === review.id)!;
    assert.equal(preserved.experience?.status, "review");
    assert.equal(preserved.experience?.revision, review.experience!.revision);
    assert.equal(
      await readFile(
        path.join(env.projectPath, "experience-fixture.json"),
        "utf8",
      ),
      before,
    );
    assert.deepEqual(
      preserved.experience?.findings,
      review.experience!.findings,
    );
    await env.runtime.command({
      type: "permissions.select",
      conversationId,
      mode: "on-request",
      commandId: randomUUID(),
    });
    await attempt();
    await until(
      env.runtime,
      review.id,
      (run) => run.experience?.status === "completed",
    );
  } finally {
    await env.close();
  }
});

test("confirm observes read-only, persists review across restart, repairs only after selection and verifies in isolated threads", async () => {
  const env = await setup();
  let runtime = env.runtime;
  try {
    const originalThread = runtime.snapshot().conversations[0].threadId;
    const before = await readFile(
      path.join(env.projectPath, "experience-fixture.json"),
      "utf8",
    );
    const start = await env.start();
    const review = await until(
      runtime,
      start.runId!,
      (r) => r.experience?.status === "review",
    );
    assert.equal(review.access?.sandbox, "read-only");
    assert.notEqual(review.threadId, originalThread);
    assert.equal(runtime.snapshot().conversations[0].threadId, originalThread);
    assert.equal(review.experience!.findings.length, 3);
    const discoveryUrl = runtime.productExperience.state(review.id)
      .targetArtifact!.currentUrl;
    assert.equal((await fetch(discoveryUrl, { method: "HEAD" })).status, 200);
    assert.equal(
      await readFile(
        path.join(env.projectPath, "experience-fixture.json"),
        "utf8",
      ),
      before,
    );
    await runtime.close();
    runtime = env.create();
    const restored = runtime.snapshot().runs.find((r) => r.id === review.id)!;
    assert.equal(restored.experience!.status, "review");
    assert.equal(
      runtime.snapshot().runs.find((r) => r.id === env.source.id)!.artifacts![0]
        .previewService!.state,
      "stopped",
    );
    const command = {
      type: "experience.choose" as const,
      runId: review.id,
      expectedRevision: restored.experience!.revision,
      choice: "recommended" as const,
      commandId: randomUUID(),
    };
    await runtime.command(command);
    const result = await until(
      runtime,
      review.id,
      (r) => r.experience?.status === "completed",
    );
    assert.equal(result.access?.sandbox, "read-only");
    assert.equal(
      result.experience!.findings.filter((f) => f.status === "resolved").length,
      2,
    );
    assert.equal(
      result.experience!.findings.find((f) => f.kind === "inferred")!.status,
      "candidate",
    );
    assert.deepEqual(
      result
        .experience!.changes.map((change) =>
          path.basename(change.replace(/^变更 /, "")),
        )
        .sort(),
      ["experience-fixture.json", "export.mjs", "search.mjs"],
    );
    assert.ok(result.experience!.history.some((h) => h.phase === "repair"));
    assert.ok(result.experience!.history.every((h) => h.turnId));
    assert.equal(runtime.snapshot().conversations[0].threadId, originalThread);
    const phaseUrls = result.items
      .filter((item) => item.type === "commandExecution")
      .map((item) => ({
        phase: item.id,
        url: JSON.parse(item.details).targetUrl as string,
      }));
    const repairUrl = phaseUrls.find((item) =>
      item.phase.startsWith("evidence-repair"),
    )!.url;
    const verifyUrl = phaseUrls.find((item) =>
      item.phase.startsWith("evidence-verify"),
    )!.url;
    assert.notEqual(repairUrl, discoveryUrl);
    assert.equal(verifyUrl, repairUrl);
    assert.equal((await fetch(verifyUrl, { method: "HEAD" })).status, 200);
    assert.equal(
      runtime.productExperience.state(result.id).targetArtifact!.currentUrl,
      verifyUrl,
    );
    const sourceReceipt = runtime.store.run(env.source.id).artifacts![0];
    for (const key of [
      "id",
      "path",
      "createdAt",
      "sourceItemId",
      "sourceTurnId",
    ] as const)
      assert.equal(sourceReceipt[key], env.source.artifacts![0][key]);
    await assert.rejects(
      runtime.command({ ...command, commandId: randomUUID() }),
      /选择.*变化/,
    );
    const next = await env.start("confirm", runtime);
    const rechecked = await until(
      runtime,
      next.runId!,
      (r) => r.experience?.status === "completed",
    );
    assert.equal(rechecked.experience!.findings.length, 3);
    assert.equal(runtime.snapshot().projects[0].experience!.findings.length, 3);
    assert.equal(
      rechecked.experience!.findings.filter((f) => f.status === "resolved")
        .length,
      2,
    );
  } finally {
    await runtime.close();
    await rm(env.directory, { recursive: true, force: true });
  }
});

test("starting an experience directly restarts only the managed static host and supplies a live current URL", async () => {
  const env = await setup();
  try {
    const beforeUrl = env.source.artifacts![0].previewService!.url;
    await env.runtime.command({
      type: "artifact.service",
      runId: env.source.id,
      artifactId: env.source.artifacts![0].id,
      action: "stop",
    });
    const stopped = env.runtime
      .snapshot()
      .runs.find((r) => r.id === env.source.id)!.artifacts![0];
    assert.equal(stopped.previewService!.state, "stopped");
    const started = await env.start();
    const review = await until(
      env.runtime,
      started.runId!,
      (r) => r.experience?.status === "review",
    );
    const target = env.runtime.productExperience.state(
      review.id,
    ).targetArtifact!;
    assert.equal(target.currentState, "running");
    assert.equal(target.previewService!.url, target.currentUrl);
    assert.notEqual(target.currentUrl, beforeUrl);
    assert.equal(
      (await fetch(target.currentUrl, { method: "HEAD" })).status,
      200,
    );
    const evidence = review.items.find((i) =>
      i.id.startsWith("evidence-discover"),
    )!;
    assert.equal(JSON.parse(evidence.details).targetUrl, target.currentUrl);
  } finally {
    await env.close();
  }
});

test("automatic authorization never implements inferred suggestions and failed verification remains open until explicit retry", async () => {
  const env = await setup("verification");
  try {
    const started = await env.start("automatic");
    const failed = await until(
      env.runtime,
      started.runId!,
      (r) => r.experience?.status === "failed",
    );
    assert.equal(failed.experience!.phase, "verify");
    assert.equal(
      failed.experience!.findings.filter((f) => f.status === "resolved").length,
      1,
    );
    assert.equal(
      failed.experience!.findings.filter((f) => f.status === "open").length,
      1,
    );
    assert.equal(failed.experience!.selectedFindingIds.length, 2);
    assert.equal(
      failed.experience!.findings.find((f) => f.kind === "inferred")!.status,
      "candidate",
    );
    await env.runtime.command({
      type: "experience.retry",
      runId: failed.id,
      expectedRevision: failed.experience!.revision,
      commandId: randomUUID(),
    });
    const result = await until(
      env.runtime,
      failed.id,
      (r) => r.experience?.status === "completed",
    );
    assert.equal(result.experience!.selectedFindingIds.length, 1);
    assert.equal(
      result.experience!.changes.some((change) =>
        change.endsWith("repair-first.txt"),
      ),
      true,
    );
    assert.equal(
      result.experience!.changes.some((change) =>
        change.endsWith("repair-later.txt"),
      ),
      true,
    );
    assert.equal(
      result.experience!.findings.filter((f) => f.status === "resolved").length,
      2,
    );
  } finally {
    await env.close();
  }
});

test("inspection alone remains unverified, and stale review cannot authorize writes", async () => {
  const env = await setup("unavailable");
  try {
    const start = await env.start("automatic");
    const result = await until(
      env.runtime,
      start.runId!,
      (r) => r.experience?.status === "failed",
    );
    assert.equal(result.experience!.phase, "discover");
    assert.ok(
      result.experience!.checks.every((c) => c.status === "unavailable"),
    );
    assert.equal(result.experience!.selectedFindingIds.length, 0);
  } finally {
    await env.close();
  }
  const next = await setup();
  try {
    const start = await next.start();
    const review = await until(
      next.runtime,
      start.runId!,
      (r) => r.experience?.status === "review",
    );
    await writeFile(
      path.join(next.projectPath, "index.html"),
      "external update",
    );
    const ordinary = await next.runtime.command({
      type: "conversation.message",
      conversationId: review.conversationId!,
      text: "补充现有成果的使用背景。",
      commandId: randomUUID(),
    });
    assert.notEqual(ordinary.runId, review.id);
    await until(
      next.runtime,
      ordinary.runId!,
      (run) => run.status === "completed",
    );
    await next.runtime.command({
      type: "experience.choose",
      runId: review.id,
      expectedRevision: review.experience!.revision,
      choice: "recommended",
      commandId: randomUUID(),
    });
    const refreshing = next.runtime
      .snapshot()
      .runs.find((r) => r.id === review.id)!;
    assert.equal(refreshing.experience!.phase, "discover");
    assert.equal(refreshing.experience!.authorization, undefined);
    assert.equal(refreshing.experience!.mode, "confirm");
    const freshReview = await until(
      next.runtime,
      review.id,
      (r) =>
        r.experience?.status === "review" &&
        r.experience.revision > review.experience!.revision,
    );
    assert.equal(freshReview.access?.sandbox, "read-only");
    assert.equal(freshReview.experience!.findings.length, 3);
    await next.runtime.command({
      type: "experience.choose",
      runId: review.id,
      expectedRevision: freshReview.experience!.revision,
      choice: "recommended",
      commandId: randomUUID(),
    });
    await until(
      next.runtime,
      review.id,
      (r) => r.experience?.status === "completed",
    );
  } finally {
    await next.close();
  }
});

test("pause and restart do not replay modifications and stale phase reports are rejected", async () => {
  const env = await setup("slow");
  try {
    const started = await env.start();
    const running = await until(
      env.runtime,
      started.runId!,
      (r) => r.status === "running" && !!r.turnId,
    );
    await assert.rejects(
      Promise.resolve().then(() =>
        env.runtime.productExperience.stage(running.id, running.turnId!, {
          basisRevision: 99,
        }),
      ),
      /Invalid|invalid|expected/i,
    );
    await env.runtime.command({
      type: "run.pause",
      runId: running.id,
      commandId: randomUUID(),
    });
    const paused = await until(
      env.runtime,
      running.id,
      (r) => r.status === "paused",
    );
    assert.equal(paused.experience!.status, "paused");
    assert.equal(paused.experience!.pendingReport, undefined);
    assert.equal(
      JSON.parse(
        await readFile(
          path.join(env.projectPath, "experience-fixture.json"),
          "utf8",
        ),
      ).attempts,
      0,
    );
    await env.runtime.command({
      type: "experience.resume",
      runId: paused.id,
      expectedRevision: paused.experience!.revision,
      commandId: randomUUID(),
    });
    const reviewed = await until(
      env.runtime,
      paused.id,
      (r) => r.experience?.status === "review",
    );
    assert.equal(reviewed.experience!.findings.length, 3);
  } finally {
    await env.close();
  }
});

test("different simultaneous start commands create one project experience, and acceptance rolls back if its receipt cannot commit", async () => {
  const env = await setup();
  try {
    const results = await Promise.allSettled([env.start(), env.start()]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(results.filter((r) => r.status === "rejected").length, 1);
    const started = (
      results.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<
        Awaited<ReturnType<typeof env.start>>
      >
    ).value;
    const review = await until(
      env.runtime,
      started.runId!,
      (r) => r.experience?.status === "review",
    );
    const command = {
      type: "experience.choose" as const,
      runId: review.id,
      expectedRevision: review.experience!.revision,
      choice: "recommended" as const,
      commandId: randomUUID(),
    };
    const putReceipt = env.runtime.store.putReceipt.bind(env.runtime.store);
    let failOnce = true;
    env.runtime.store.putReceipt = (...args) => {
      if (failOnce && args[1] === "experience.choose") {
        failOnce = false;
        throw new Error("simulated receipt transaction failure");
      }
      putReceipt(...args);
    };
    await assert.rejects(
      env.runtime.command(command),
      /receipt transaction failure/,
    );
    const unchanged = env.runtime
      .snapshot()
      .runs.find((r) => r.id === review.id)!;
    assert.equal(unchanged.experience!.status, "review");
    assert.equal(unchanged.experience!.revision, review.experience!.revision);
    assert.equal(unchanged.experience!.authorization, undefined);
    assert.equal(
      env.runtime.store
        .inputs(review.id)
        .some((i) => i.id === command.commandId),
      false,
    );
    assert.equal(env.runtime.store.receipt(command.commandId), null);
    await env.runtime.command(command);
    await until(
      env.runtime,
      review.id,
      (r) => r.experience?.status === "completed",
    );
    const duplicate = await env.runtime.command(command);
    assert.equal(duplicate.runId, review.id);
  } finally {
    await env.close();
  }
});

test("read-only historical file-HTML uses only an already-running service and cannot implicitly restart a stopped one", async () => {
  const env = await setup();
  try {
    const source = env.runtime.store.run(env.source.id);
    const legacyId = randomUUID();
    source.artifacts!.push({
      id: legacyId,
      kind: "file",
      title: "Legacy HTML result",
      path: path.join(env.projectPath, "index.html"),
      url: null,
      createdAt: new Date().toISOString(),
    });
    env.runtime.store.putRun(source);
    await env.runtime.command({
      type: "project.archive",
      projectId: source.projectId,
      archived: true,
      commandId: randomUUID(),
    });
    const live = await env.runtime.command({
      type: "artifact.open",
      runId: source.id,
      artifactId: legacyId,
    });
    assert.equal(live.resource?.kind, "web");
    await env.runtime.command({
      type: "project.archive",
      projectId: source.projectId,
      archived: false,
      commandId: randomUUID(),
    });
    await env.runtime.command({
      type: "artifact.service",
      runId: source.id,
      artifactId: env.source.artifacts![0].id,
      action: "stop",
    });
    await env.runtime.command({
      type: "project.archive",
      projectId: source.projectId,
      archived: true,
      commandId: randomUUID(),
    });
    const stopped = await env.runtime.command({
      type: "artifact.open",
      runId: source.id,
      artifactId: legacyId,
    });
    assert.equal(
      stopped.resource?.kind === "web" && stopped.resource.service?.state,
      "stopped",
    );
    assert.equal(
      env.runtime.snapshot().runs.find((r) => r.id === source.id)!.artifacts![0]
        .previewService!.state,
      "stopped",
    );
  } finally {
    await env.close();
  }
});

test("reports require current terminal evidence, preserve external dynamic tools, and never accept inspection or failed activity as a passed check", async () => {
  const env = await setup("slow");
  try {
    const started = await env.start();
    const run = await until(
      env.runtime,
      started.runId!,
      (r) => r.status === "running" && !!r.turnId,
    );
    const e = run.experience!,
      turnId = run.turnId!;
    const base = {
      basisRevision: e.revision,
      phase: e.phase,
      token: e.token,
      experienced: true,
      summary: "实际核对报告",
      findings: [],
      checks: [],
      changes: [],
    };
    const evidence = (
      itemId: string,
      kind: "test" | "inspection" = "test",
    ) => ({
      runId: run.id,
      itemId,
      turnId,
      kind,
      label: "已取得的检查证据",
      quote: "observable result",
    });
    const report = (itemId: string, kind: "test" | "inspection" = "test") => ({
      ...base,
      checks: [
        {
          id: "check",
          label: "真实检查",
          status: "passed",
          detail: "核对当前结果。",
          evidence: [evidence(itemId, kind)],
        },
      ],
    });
    const put = (
      id: string,
      type: string,
      rest: Record<string, unknown> = {},
    ) =>
      env.runtime.store.putItem(
        run.id,
        turnId,
        { id, type, status: "completed", text: "observable result", ...rest },
        true,
      );
    put("running", "commandExecution", { status: "inProgress" });
    put("assistant", "agentMessage");
    put("own-report", "dynamicToolCall", { tool: "selfme_experience_report" });
    put("external-browser", "dynamicToolCall", {
      tool: "browser_interact",
      namespace: "browser",
      success: true,
    });
    put("failed-command", "commandExecution", { exitCode: 1 });
    put("failed-tool", "dynamicToolCall", {
      tool: "browser_interact",
      success: false,
    });
    put("inspection", "commandExecution", { exitCode: 0 });
    put("typed-read", "commandExecution", {
      exitCode: 0,
      commandActions: [
        { type: "read" },
        { type: "search" },
        { type: "listFiles" },
      ],
    });
    const target = "https://museum.example/visit";
    const citePage = (id: string) =>
      env.runtime.productExperience.stage(run.id, turnId, {
        ...base,
        checks: [
          {
            id: "source",
            label: "公开说明",
            status: "unavailable",
            detail: "缺少现场复验。",
            evidence: [
              { ...evidence("selfme-browser:" + id, "inspection"), target },
            ],
          },
        ],
      });
    for (const [id, kind, status, html] of [
      ["page", "page", 200, "observable result"],
      ["search", "search-results", 200, "observable result"],
      ["error", "page", 404, "observable result"],
      ["only-query", "page", 200, "unrelated page text"],
    ] as const) {
      put("selfme-browser:" + id, "dynamicToolCall", {
        tool: "selfme_browser",
        source: "selfme.browser",
        receiptId: id,
        arguments: { url: target, query: "observable result" },
        contentItems: [
          {
            type: "inputText",
            text: JSON.stringify({
              url: target,
              sourceKind: kind,
              httpStatus: status,
              snapshot: html,
            }),
          },
        ],
      });
    }
    for (const id of ["search", "error", "only-query"])
      assert.throws(() => citePage(id), /原文页面/);
    assert.equal(citePage("page").accepted, true);
    put("native-search", "webSearch", {
      action: { type: "search", query: target },
      text: "observable result",
    });
    put("native-read", "mcpToolCall", {
      tool: "WebFetch",
      arguments: { url: target },
      result: { content: [{ type: "text", text: "observable result" }] },
    });
    const citeNative = (id: string) =>
      env.runtime.productExperience.stage(run.id, turnId, {
        ...base,
        checks: [
          {
            id: "source",
            label: "公开说明",
            status: "unavailable",
            detail: "缺少现场复验。",
            evidence: [{ ...evidence(id, "inspection"), target }],
          },
        ],
      });
    assert.throws(() => citeNative("native-search"), /原文页面/);
    assert.equal(citeNative("native-read").accepted, true);
    for (const [id, sourceKind, snapshot] of [
      ["read", "page", "observable result"],
      ["index", "search-results", "observable result"],
      ["wrong", "page", "other text"],
    ] as const) {
      put("selfme-web:" + id, "dynamicToolCall", {
        tool: "selfme_web",
        source: "selfme.web",
        receiptId: id,
        contentItems: [
          {
            type: "inputText",
            text: JSON.stringify({
              url: target,
              status: "read",
              sourceKind,
              httpStatus: 200,
              snapshot,
            }),
          },
        ],
      });
    }
    assert.equal(citeNative("selfme-web:read").accepted, true);
    assert.throws(() => citeNative("selfme-web:index"));
    assert.throws(() => citeNative("selfme-web:wrong"), /原文页面/);
    put("file-change", "fileChange");
    for (const id of [
      "running",
      "assistant",
      "own-report",
      "failed-command",
      "failed-tool",
      "typed-read",
      "file-change",
    ])
      assert.throws(() =>
        env.runtime.productExperience.stage(run.id, turnId, report(id)),
      );
    assert.throws(
      () =>
        env.runtime.productExperience.stage(
          run.id,
          turnId,
          report("inspection", "inspection"),
        ),
      /实际交互或测试/,
    );
    assert.equal(
      env.runtime.productExperience
        .state(run.id)
        .evidence.some((i) => i.itemId === "external-browser"),
      true,
    );
    assert.equal(
      env.runtime.productExperience
        .state(run.id)
        .evidence.some((i) => i.itemId === "own-report"),
      false,
    );
    assert.equal(
      env.runtime.productExperience.stage(
        run.id,
        turnId,
        report("external-browser"),
      ).accepted,
      true,
    );
    const proposal = {
      key: "filtered-sharing",
      kind: "inferred",
      title: "分享筛选结果",
      description: "提供必要的导出范围。",
      steps: [],
      expected: "分享前可检查所选范围。",
      actual: "只看到全量导出的入口。",
      evidence: [evidence("inspection", "inspection")],
      opportunity: {
        kind: "capability",
        goal: "只分享必要的信息。",
        existingApproach: "手工整理全量导出后的文件。",
        benefit: "减少手工删减。",
        validation: "导出选择结果，并核对完整备份。",
        requests: [
          {
            runId: env.source.id,
            inputId: env.source.inputs[0].id,
            quote: "不存在于原消息中的证据",
          },
        ],
      },
    };
    assert.throws(
      () =>
        env.runtime.productExperience.stage(run.id, turnId, {
          ...base,
          findings: [proposal],
        }),
      /用户原话/,
    );
    assert.throws(
      () =>
        env.runtime.productExperience.stage(run.id, turnId, {
          ...base,
          findings: [
            {
              ...proposal,
              opportunity: undefined,
              priorFindingId: randomUUID(),
            },
          ],
        }),
      /旧发现与本次/,
    );
    assert.throws(
      () =>
        env.runtime.productExperience.stage(run.id, turnId, {
          ...base,
          experienced: false,
          findings: [
            {
              key: "unsupported",
              kind: "reproduced",
              title: "不能凭空复现",
              description: "未实际体验。",
              steps: ["推测"],
              expected: "预期",
              actual: "未知",
              evidence: [evidence("inspection", "inspection")],
            },
          ],
        }),
      /尚未实际体验/,
    );
    assert.throws(
      () =>
        env.runtime.productExperience.stage(run.id, turnId, {
          ...report("external-browser"),
          token: randomUUID(),
        }),
      /版本已经变化/,
    );
  } finally {
    await env.close();
  }
});

test("changed work between authorization and dispatch returns to a fresh read-only review", async () => {
  const env = await setup();
  try {
    const started = await env.start();
    const review = await until(
      env.runtime,
      started.runId!,
      (run) => run.experience?.status === "review",
    );
    const core = env.runtime.productExperience;
    const inputId = randomUUID();
    await core.choose(
      review.id,
      review.experience!.revision,
      "recommended",
      inputId,
      [
        review.experience!.findings.find(
          (finding) => finding.kind === "reproduced",
        )!.id,
      ],
      () =>
        env.runtime.store.putInput({
          id: inputId,
          runId: review.id,
          kind: "answer",
          text: "修复所选问题。",
          revision: review.revision,
          delivery: "delivered",
          createdAt: new Date().toISOString(),
        }),
    );
    const authorized = core.current(review.id);
    assert.equal(authorized.experience.phase, "repair");
    await writeFile(
      path.join(env.projectPath, "new-condition.txt"),
      "Changed after authorization.",
    );
    const next = await core.checkRepairBasis(authorized);
    assert.equal(next.experience?.phase, "discover");
    assert.equal(next.experience?.mode, "confirm");
    assert.equal(next.experience?.authorization, undefined);
    assert.deepEqual(next.experience?.selectedFindingIds, []);
    assert.notEqual(next.experience?.token, authorized.experience.token);
  } finally {
    await env.close();
  }
});

test("ordinary in-flight supplements stay in the experience conversation without expanding authorization or accepting an old report", async () => {
  const env = await setup("slow");
  try {
    const started = await env.start();
    const running = await until(
      env.runtime,
      started.runId!,
      (r) => r.status === "running" && !!r.turnId,
    );
    const before = running.experience!;
    const sent = await env.runtime.command({
      type: "conversation.message",
      conversationId: running.conversationId!,
      text: "请保留现有功能边界，先核对真实结果。",
      commandId: randomUUID(),
    });
    assert.equal(sent.runId, running.id);
    const updated = env.runtime
      .snapshot()
      .runs.find((r) => r.id === running.id)!;
    assert.equal(updated.experience!.revision, before.revision + 1);
    assert.notEqual(updated.experience!.token, before.token);
    assert.deepEqual(
      updated.experience!.selectedFindingIds,
      before.selectedFindingIds,
    );
    assert.deepEqual(updated.experience!.authorization, before.authorization);
    assert.throws(
      () =>
        env.runtime.productExperience.stage(running.id, running.turnId!, {
          basisRevision: before.revision,
          phase: before.phase,
          token: before.token,
          experienced: false,
          summary: "过期报告",
          findings: [],
          checks: [],
          changes: [],
        }),
      /版本已经变化/,
    );
    const reviewed = await until(
      env.runtime,
      running.id,
      (r) => r.experience?.status === "review",
    );
    assert.equal(
      reviewed.inputs.some(
        (i) =>
          i.text.includes("保留现有功能边界") && i.delivery === "delivered",
      ),
      true,
    );
    assert.equal(reviewed.experience!.selectedFindingIds.length, 0);
    assert.equal(
      JSON.parse(
        await readFile(
          path.join(env.projectPath, "experience-fixture.json"),
          "utf8",
        ),
      ).attempts,
      0,
    );
  } finally {
    await env.close();
  }
});

for (const selectedKey of ["search-reset", "export-records"])
  test(`explicit ${selectedKey} selection modifies only its file and survives reopening before the other problem is separately authorized`, async () => {
    const env = await setup();
    let runtime = env.runtime;
    try {
      const started = await env.start();
      const review = await until(
        runtime,
        started.runId!,
        (r) => r.experience?.status === "review",
      );
      const selected = review.experience!.findings.find(
          (f) => f.key === selectedKey,
        )!,
        other = review.experience!.findings.find(
          (f) => f.kind === "reproduced" && f.id !== selected.id,
        )!;
      const selectedPath = path.join(
          env.projectPath,
          selectedKey === "search-reset" ? "search.mjs" : "export.mjs",
        ),
        otherPath = path.join(
          env.projectPath,
          selectedKey === "search-reset" ? "export.mjs" : "search.mjs",
        );
      const untouched = await readFile(otherPath, "utf8");
      await runtime.command({
        type: "experience.choose",
        runId: review.id,
        expectedRevision: review.experience!.revision,
        choice: "recommended",
        findingIds: [selected.id],
        commandId: randomUUID(),
      });
      const result = await until(
        runtime,
        review.id,
        (r) => r.experience?.status === "completed",
      );
      assert.deepEqual(result.experience!.authorization!.findingIds, [
        selected.id,
      ]);
      assert.deepEqual(result.experience!.selectedFindingIds, [selected.id]);
      assert.deepEqual(
        result.experience!.findings.find((f) => f.id === other.id),
        other,
      );
      assert.equal(await readFile(otherPath, "utf8"), untouched);
      assert.deepEqual(
        result.experience!.checks.map((check) => check.findingId),
        [selected.id],
      );
      assert.equal(applicationCheck(env.projectPath, selected.key), 0);
      assert.equal(applicationCheck(env.projectPath, other.key), 1);
      assert.equal(
        result.experience!.changes.some((change) => change.endsWith(otherPath)),
        false,
      );
      assert.equal(
        result.experience!.changes.some((change) =>
          change.endsWith(selectedPath),
        ),
        true,
      );
      const repairedSource = await readFile(selectedPath, "utf8");
      await runtime.close();
      runtime = env.create();
      assert.deepEqual(
        runtime.store.run(result.id).experience!.authorization!.findingIds,
        [selected.id],
      );
      const next = await env.start("confirm", runtime),
        nextReview = await until(
          runtime,
          next.runId!,
          (r) => r.experience?.status === "review",
        );
      const selectable = nextReview.experience!.findings.filter(
        (f) =>
          f.kind === "reproduced" &&
          f.status === "open" &&
          nextReview.experience!.observedFindingIds!.includes(f.id),
      );
      assert.deepEqual(
        selectable.map((f) => f.id),
        [other.id],
      );
      assert.equal(
        nextReview.experience!.findings.find((f) => f.id === selected.id)!
          .status,
        "resolved",
      );
      assert.equal(
        runtime.snapshot().projects[0].experience!.findings.length,
        3,
      );
      const before = runtime.snapshot(),
        refusedId = randomUUID();
      await assert.rejects(
        runtime.command({
          type: "experience.choose",
          runId: nextReview.id,
          expectedRevision: nextReview.experience!.revision,
          choice: "recommended",
          findingIds: [selected.id],
          commandId: refusedId,
        }),
        /已复现问题/,
      );
      assert.deepEqual(runtime.snapshot(), before);
      assert.equal(runtime.store.receipt(refusedId), null);
      await runtime.command({
        type: "experience.choose",
        runId: nextReview.id,
        expectedRevision: nextReview.experience!.revision,
        choice: "recommended",
        findingIds: [other.id],
        commandId: randomUUID(),
      });
      const final = await until(
        runtime,
        nextReview.id,
        (r) => r.experience?.status === "completed",
      );
      assert.deepEqual(final.experience!.selectedFindingIds, [other.id]);
      assert.equal(await readFile(selectedPath, "utf8"), repairedSource);
      assert.equal(applicationCheck(env.projectPath, selected.key), 0);
      assert.equal(applicationCheck(env.projectPath, other.key), 0);
      assert.equal(
        final.experience!.findings.find((f) => f.kind === "inferred")!.status,
        "candidate",
      );
      assert.deepEqual(
        JSON.parse(
          await readFile(
            path.join(env.projectPath, "experience-fixture.json"),
            "utf8",
          ),
        ).repairSelections,
        [[selected.key], [other.key]],
      );
    } finally {
      await runtime.close();
      await rm(env.directory, { recursive: true, force: true });
    }
  });

test("invalid explicit selections reject without any state, input, receipt or ledger change even when the scene became stale", async () => {
  const env = await setup();
  try {
    const started = await env.start(),
      review = await until(
        env.runtime,
        started.runId!,
        (r) => r.experience?.status === "review",
      );
    const issue = review.experience!.findings.find(
        (f) => f.kind === "reproduced",
      )!,
      candidate = review.experience!.findings.find(
        (f) => f.kind === "inferred",
      )!;
    const persisted = env.runtime.store.run(review.id),
      foreign = {
        ...structuredClone(issue),
        id: randomUUID(),
        key: "not-observed-this-round",
        originRunIds: [randomUUID()],
      };
    persisted.experience!.findings.push(foreign);
    env.runtime.store.putRun(persisted);
    await writeFile(
      path.join(env.projectPath, "index.html"),
      "external scene change",
    );
    for (const ids of [
      [],
      [issue.id, issue.id],
      [randomUUID()],
      [candidate.id],
      [issue.id, candidate.id],
      [foreign.id],
    ]) {
      const before = env.runtime.snapshot(),
        id = randomUUID(),
        inputs = env.runtime.store.inputs(review.id).length;
      await assert.rejects(
        env.runtime.command({
          type: "experience.choose",
          runId: review.id,
          expectedRevision: review.experience!.revision,
          choice: "recommended",
          findingIds: ids,
          commandId: id,
        }),
        /已复现问题/,
      );
      assert.deepEqual(env.runtime.snapshot(), before);
      assert.equal(env.runtime.store.inputs(review.id).length, inputs);
      assert.equal(env.runtime.store.receipt(id), null);
    }
    const before = env.runtime.snapshot();
    await assert.rejects(
      env.runtime.command({
        type: "experience.choose",
        runId: review.id,
        expectedRevision: review.experience!.revision + 1,
        choice: "recommended",
        findingIds: [issue.id],
        commandId: randomUUID(),
      }),
      /选择已经变化/,
    );
    assert.deepEqual(env.runtime.snapshot(), before);
  } finally {
    await env.close();
  }
});

test("export-only failure and retry preserve the authorized subset and leave unselected search code and finding untouched", async () => {
  const env = await setup("verification");
  let runtime = env.runtime;
  try {
    const started = await env.start(),
      review = await until(
        runtime,
        started.runId!,
        (r) => r.experience?.status === "review",
      );
    const exported = review.experience!.findings.find(
        (f) => f.key === "export-records",
      )!,
      search = review.experience!.findings.find(
        (f) => f.key === "search-reset",
      )!,
      searchBefore = await readFile(
        path.join(env.projectPath, "search.mjs"),
        "utf8",
      );
    await runtime.command({
      type: "experience.choose",
      runId: review.id,
      expectedRevision: review.experience!.revision,
      choice: "recommended",
      findingIds: [exported.id],
      commandId: randomUUID(),
    });
    const failed = await until(
      runtime,
      review.id,
      (r) => r.experience?.status === "failed",
    );
    assert.deepEqual(
      failed.experience!.findings.find((f) => f.id === search.id),
      search,
    );
    assert.deepEqual(
      failed.experience!.checks.map((check) => [check.findingId, check.status]),
      [[exported.id, "failed"]],
    );
    await runtime.close();
    runtime = env.create();
    const restored = runtime.store.run(failed.id);
    assert.deepEqual(restored.experience!.authorization!.findingIds, [
      exported.id,
    ]);
    await runtime.command({
      type: "experience.retry",
      runId: failed.id,
      expectedRevision: restored.experience!.revision,
      commandId: randomUUID(),
    });
    const done = await until(
      runtime,
      failed.id,
      (r) => r.experience?.status === "completed",
    );
    assert.deepEqual(done.experience!.selectedFindingIds, [exported.id]);
    assert.deepEqual(done.experience!.authorization!.findingIds, [exported.id]);
    assert.deepEqual(
      done.experience!.findings.find((f) => f.id === search.id),
      search,
    );
    assert.equal(
      await readFile(path.join(env.projectPath, "search.mjs"), "utf8"),
      searchBefore,
    );
    assert.equal(applicationCheck(env.projectPath, "export-records"), 0);
    assert.equal(applicationCheck(env.projectPath, "search-reset"), 1);
    assert.deepEqual(
      JSON.parse(
        await readFile(
          path.join(env.projectPath, "experience-fixture.json"),
          "utf8",
        ),
      ).repairSelections,
      [["export-records"], ["export-records"]],
    );
  } finally {
    await runtime.close();
    await rm(env.directory, { recursive: true, force: true });
  }
});

test("a paused and reopened one-item repair rechecks only that item, and explicit retry cannot add the unselected problem", async () => {
  const env = await setup("slow-repair");
  let runtime = env.runtime;
  try {
    const started = await env.start(),
      review = await until(
        runtime,
        started.runId!,
        (r) => r.experience?.status === "review",
      );
    const search = review.experience!.findings.find(
        (f) => f.key === "search-reset",
      )!,
      exported = review.experience!.findings.find(
        (f) => f.key === "export-records",
      )!,
      untouched = await readFile(
        path.join(env.projectPath, "export.mjs"),
        "utf8",
      );
    await runtime.command({
      type: "experience.choose",
      runId: review.id,
      expectedRevision: review.experience!.revision,
      choice: "recommended",
      findingIds: [search.id],
      commandId: randomUUID(),
    });
    await until(
      runtime,
      review.id,
      (r) =>
        r.status === "running" &&
        r.experience!.phase === "repair" &&
        !!r.turnId,
    );
    await runtime.command({
      type: "run.pause",
      runId: review.id,
      commandId: randomUUID(),
    });
    const paused = await until(
      runtime,
      review.id,
      (r) => r.status === "paused",
    );
    assert.deepEqual(paused.experience!.authorization!.findingIds, [search.id]);
    await runtime.close();
    runtime = env.create();
    const restored = runtime.store.run(review.id);
    assert.equal(restored.experience!.status, "paused");
    await runtime.command({
      type: "experience.resume",
      runId: review.id,
      expectedRevision: restored.experience!.revision,
      commandId: randomUUID(),
    });
    const rechecked = await until(
      runtime,
      review.id,
      (r) => r.experience?.status === "failed",
    );
    assert.equal(rechecked.experience!.phase, "verify");
    assert.deepEqual(
      rechecked.experience!.checks.map((check) => check.findingId),
      [search.id],
    );
    assert.equal(
      JSON.parse(
        await readFile(
          path.join(env.projectPath, "experience-fixture.json"),
          "utf8",
        ),
      ).attempts,
      0,
    );
    await runtime.command({
      type: "experience.retry",
      runId: review.id,
      expectedRevision: rechecked.experience!.revision,
      commandId: randomUUID(),
    });
    const done = await until(
      runtime,
      review.id,
      (r) => r.experience?.status === "completed",
    );
    assert.deepEqual(done.experience!.authorization!.findingIds, [search.id]);
    assert.deepEqual(done.experience!.selectedFindingIds, [search.id]);
    assert.match(done.inputs.at(-1)!.text, /继续修复原授权中尚未通过的部分/);
    assert.deepEqual(
      done.experience!.findings.find((f) => f.id === exported.id),
      exported,
    );
    assert.equal(
      await readFile(path.join(env.projectPath, "export.mjs"), "utf8"),
      untouched,
    );
    assert.equal(applicationCheck(env.projectPath, "search-reset"), 0);
    assert.equal(applicationCheck(env.projectPath, "export-records"), 1);
  } finally {
    await runtime.close();
    await rm(env.directory, { recursive: true, force: true });
  }
});

test("a second verify turn that fails without a new check resumes read-only after reopening instead of replaying a third repair", async () => {
  const env = await setup("verify-recovery");
  let runtime = env.runtime;
  try {
    const started = await env.start();
    const review = await until(
      runtime,
      started.runId!,
      (run) => run.experience?.status === "review",
    );
    const exported = review.experience!.findings.find(
      (finding) => finding.key === "export-records",
    )!;
    const unselected = review.experience!.findings.find(
      (finding) => finding.key === "search-reset",
    )!;
    await runtime.command({
      type: "experience.choose",
      runId: review.id,
      expectedRevision: review.experience!.revision,
      choice: "recommended",
      findingIds: [exported.id],
      commandId: randomUUID(),
    });
    const firstFailure = await until(
      runtime,
      review.id,
      (run) => run.experience?.status === "failed",
    );
    assert.equal(
      experienceCurrentFailedChecks(firstFailure.experience!, [exported.id])
        .length,
      1,
    );
    const failedHistory = structuredClone(
      firstFailure.experience!.history.find(
        (record) => record.phase === "verify" && record.status === "failed",
      )!,
    );
    const authorization = structuredClone(
      firstFailure.experience!.authorization!,
    );
    const prefetched = runtime.productExperience.context(review.id);
    assert.deepEqual(prefetched.experience.authorization, authorization);
    assert.ok(prefetched.experience.history.every((h) => !("findings" in h)));
    const reportPage = await runtime.productExperience.stateWithOutline(
      review.id,
      { historyId: failedHistory.id, offset: 0, limit: 240 },
    );
    assert.ok("text" in reportPage);
    assert.equal(reportPage.text, JSON.stringify(failedHistory).slice(0, 240));
    assert.ok(reportPage.nextOffset);
    await assert.rejects(
      runtime.productExperience.stateWithOutline(review.id, {
        historyId: randomUUID(),
      }),
      /不属于当前体验工作/,
    );
    await runtime.command({
      type: "experience.retry",
      runId: review.id,
      expectedRevision: firstFailure.experience!.revision,
      commandId: randomUUID(),
    });
    const interrupted = await until(
      runtime,
      review.id,
      (run) =>
        run.experience?.status === "failed" &&
        run.experience.revision > firstFailure.experience!.revision,
    );
    assert.equal(interrupted.experience!.phase, "verify");
    assert.notEqual(
      interrupted.experience!.turnId,
      firstFailure.experience!.turnId,
    );
    assert.equal(
      interrupted.experience!.findings.find(
        (finding) => finding.id === exported.id,
      )!.verification!.status,
      "failed",
    );
    assert.deepEqual(interrupted.experience!.checks, []);
    assert.deepEqual(
      experienceCurrentFailedChecks(interrupted.experience!, [exported.id]),
      [],
    );
    assert.deepEqual(
      interrupted.experience!.history.find(
        (record) => record.id === failedHistory.id,
      ),
      failedHistory,
    );
    const beforeRetry = await readFile(
      path.join(env.projectPath, "experience-fixture.json"),
      "utf8",
    );
    assert.equal(JSON.parse(beforeRetry).attempts, 2);
    assert.equal(applicationCheck(env.projectPath, "export-records"), 0);
    assert.equal(applicationCheck(env.projectPath, "search-reset"), 1);
    await runtime.close();
    runtime = env.create();
    const restored = runtime.store.run(review.id);
    assert.deepEqual(restored.experience!.authorization, authorization);
    assert.deepEqual(
      experienceCurrentFailedChecks(restored.experience!, [exported.id]),
      [],
    );
    const resumed = await runtime.command({
      type: "experience.retry",
      runId: review.id,
      expectedRevision: restored.experience!.revision,
      commandId: randomUUID(),
    });
    assert.equal(
      resumed.snapshot.runs.find((run) => run.id === review.id)!.experience!
        .phase,
      "verify",
    );
    const completed = await until(
      runtime,
      review.id,
      (run) => run.experience?.status === "completed",
    );
    assert.equal(completed.access!.sandbox, "read-only");
    assert.deepEqual(completed.experience!.selectedFindingIds, [exported.id]);
    assert.deepEqual(completed.experience!.authorization, authorization);
    assert.deepEqual(
      completed.experience!.checks.map((check) => [
        check.findingId,
        check.status,
      ]),
      [[exported.id, "passed"]],
    );
    assert.deepEqual(
      completed.experience!.findings.find(
        (finding) => finding.id === unselected.id,
      ),
      unselected,
    );
    assert.deepEqual(
      completed.experience!.history.find(
        (record) => record.id === failedHistory.id,
      ),
      failedHistory,
    );
    assert.equal(
      await readFile(
        path.join(env.projectPath, "experience-fixture.json"),
        "utf8",
      ),
      beforeRetry,
    );
    assert.deepEqual(JSON.parse(beforeRetry).repairSelections, [
      ["export-records"],
      ["export-records"],
    ]);
  } finally {
    await runtime.close();
    await rm(env.directory, { recursive: true, force: true });
  }
});
