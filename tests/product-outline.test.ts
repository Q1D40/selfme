import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { Store } from "../packages/engine/src/store.ts";
import {
  ProjectOutlineService,
  type OutlineJob,
} from "../packages/engine/src/product-outline.ts";
import {
  outlineReviewStatus,
  type OutlineCheck,
  type OutlineContext,
  type OutlineSnapshot,
} from "../packages/contracts/src/product-outline.ts";
import type { Run } from "../packages/contracts/src/contracts.ts";
import type {
  ExperienceFinding,
  ExperienceReport,
} from "../packages/contracts/src/product-experience.ts";
import { captureFiles } from "../packages/engine/src/file-observation.ts";

async function setup(t: { after(fn: () => Promise<void>): void }) {
  const directory = await realpath(
      await mkdtemp(path.join(tmpdir(), "selfme-outline-")),
    ),
    store = new Store(":memory:");
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const projectId = randomUUID(),
    file = path.join(directory, "index.js");
  await writeFile(
    file,
    "export function greet(name) { return 'Hello ' + name; }\n",
  );
  store.putProject({
    id: projectId,
    name: "Greeting",
    path: directory,
    directories: [directory],
    createdAt: new Date().toISOString(),
  });
  const service = new ProjectOutlineService(store);
  const report = (job: OutlineJob, checks: unknown[] = []) => ({
    token: job.token,
    basisRevision: job.basisRevision,
    sourceVersion: job.sourceVersion,
    summary: "按名字显示问候。",
    groups: [
      {
        id: "greeting",
        title: "问候",
        features: [
          {
            id: "greet",
            title: "显示问候",
            summary: "输入名字，返回问候。",
            behavior: ["返回 Hello 和名字。"],
            limits: ["没有用户界面。"],
            evidence: [
              {
                label: "问候实现",
                path: file,
                content: "return 'Hello ' + name;",
              },
            ],
            checks,
            relatedIds: [],
          },
        ],
      },
    ],
  });
  const organize = async (checks: unknown[] = []) => {
    const job = await service.begin(projectId);
    service.attach(job.id, "thread-" + job.id, "turn-1");
    service.stage(job.id, "turn-1", report(job, checks));
    return service.complete(job.id, "turn-1");
  };
  return { directory, file, store, service, projectId, report, organize };
}

function linkedFinding(id = randomUUID()): ExperienceFinding {
  return {
    id,
    key: "greeting",
    fingerprint: id,
    artifactIdentity: "file:index.js",
    kind: "reproduced",
    title: "问候内容不完整",
    description: "名字没有按约定显示",
    steps: ["运行问候测试"],
    expected: "Hello Ada",
    actual: "Hello",
    evidence: [],
    status: "open",
    firstSeenAt: "2026-11-06T00:00:00Z",
    updatedAt: "2026-11-06T00:00:00Z",
    originRunIds: [],
  };
}

test("整理大纲只能关联同项目发现，多对多关系增补而不改写发现事实与历史", async (t) => {
  const { service, store, projectId, report } = await setup(t);
  const finding = linkedFinding(),
    prior = store.project(projectId);
  prior.experience = { schema: 1, revision: 1, findings: [finding] };
  store.putProject(prior);
  const job = await service.begin(projectId);
  service.attach(job.id, "thread", "turn");
  const value = report(job);
  const original = value.groups[0]!.features[0]!;
  const linked = {
    ...value,
    groups: [
      {
        ...value.groups[0]!,
        features: [
          { ...original, findingIds: [finding.id] },
          { ...original, id: "format", findingIds: [finding.id] },
        ],
      },
    ],
  };
  assert.throws(
    () =>
      service.stage(job.id, "turn", {
        ...linked,
        groups: [
          {
            ...linked.groups[0]!,
            features: [{ ...original, findingIds: [randomUUID()] }],
          },
        ],
      }),
    /不属于当前项目/,
  );
  service.stage(job.id, "turn", linked);
  await service.complete(job.id, "turn");
  const retained = store.project(projectId).experience!.findings[0]!;
  assert.deepEqual(retained, { ...finding, featureIds: ["greet", "format"] });
  assert.equal(store.project(projectId).experience!.revision, 2);
  assert.ok(
    !(
      "findingIds" in
      service.current(projectId).snapshot!.groups[0]!.features[0]!
    ),
  );
  assert.equal(store.runs().length, 0);
});

test("关联报告拒绝猜测功能、过期版本、错配检查及重复覆盖，旧报告保持兼容", async (t) => {
  const { service, store, projectId, organize } = await setup(t);
  const view = await organize([
    {
      id: "greet-contract",
      label: "名字",
      status: "unverified",
      expected: "Hello Ada",
      observed: "尚未核对",
      evidence: [],
    },
  ]);
  const finding = { ...linkedFinding(), featureIds: ["greet"] },
    p = store.project(projectId);
  p.experience = { schema: 1, revision: 1, findings: [finding] };
  store.putProject(p);
  const base: ExperienceReport = {
    basisRevision: 1,
    phase: "verify",
    token: randomUUID(),
    experienced: true,
    summary: "实际复验",
    findings: [],
    checks: [],
    changes: [],
    outline: { revision: view.revision, sourceVersion: view.currentVersion },
  };
  assert.doesNotThrow(() =>
    service.validateExperience(projectId, { ...base, outline: undefined }),
  );
  assert.throws(
    () =>
      service.validateExperience(projectId, {
        ...base,
        outline: { ...base.outline!, revision: 2 },
      }),
    /版本已变化/,
  );
  const check = {
    id: "check",
    findingId: finding.id,
    featureId: "greet",
    outlineCheckId: "greet-contract",
    label: "问候",
    status: "passed" as const,
    detail: "实际通过",
    evidence: [],
  };
  assert.doesNotThrow(() =>
    service.validateExperience(projectId, { ...base, checks: [check] }),
  );
  assert.doesNotThrow(
    () =>
      service.validateExperience(projectId, {
        ...base,
        checks: [{ ...check, findingId: undefined, status: "unavailable" }],
      }),
    "An untested function path is not forced to become part of an independent issue's verification.",
  );
  assert.throws(
    () =>
      service.validateExperience(projectId, {
        ...base,
        outline: undefined,
        checks: [check],
      }),
    /读取当前体验状态/,
  );
  assert.throws(
    () =>
      service.validateExperience(projectId, {
        ...base,
        checks: [{ ...check, featureId: "invented" }],
      }),
    /实际存在/,
  );
  assert.throws(
    () =>
      service.validateExperience(projectId, {
        ...base,
        checks: [{ ...check, outlineCheckId: "invented" }],
      }),
    /实际存在/,
  );
  assert.throws(
    () =>
      service.validateExperience(projectId, {
        ...base,
        checks: [{ ...check, findingId: randomUUID() }],
      }),
    /实际关联/,
  );
  assert.throws(
    () =>
      service.validateExperience(projectId, {
        ...base,
        checks: [check, { ...check, id: "another" }],
      }),
    /重复提交/,
  );
});

test("来源变化或提交前的大纲竞争不能应用复验回执，讨论引用也不授权检查", async (t) => {
  const { service, store, projectId, organize, file } = await setup(t);
  const view = await organize(),
    finding = { ...linkedFinding(), featureIds: ["greet"] },
    p = store.project(projectId);
  p.experience = { schema: 1, revision: 1, findings: [finding] };
  store.putProject(p);
  const context: OutlineContext = {
    schema: 1,
    projectId,
    revision: view.revision,
    featureId: "",
    action: "overview",
    findingId: finding.id,
  };
  assert.doesNotThrow(() => service.validateContext(projectId, context));
  const run = checkRun(store, projectId);
  assert.match(
    service.runInstructions({ ...run, outlineContext: context }),
    /仅为讨论语境，不自动授权开发/,
  );
  assert.throws(
    () =>
      service.validateContext(projectId, {
        ...context,
        projectId: randomUUID(),
      }),
    /不属于/,
  );
  assert.throws(
    () =>
      service.validateContext(projectId, {
        ...context,
        findingId: randomUUID(),
      }),
    /引用已变化/,
  );
  const report: ExperienceReport = {
    basisRevision: 1,
    phase: "verify",
    token: randomUUID(),
    experienced: true,
    summary: "复验",
    findings: [],
    checks: [],
    changes: [],
    outline: { revision: view.revision, sourceVersion: view.currentVersion },
  };
  const apply = await service.prepareExperience(run, report);
  await writeFile(file, "export const changed = true;\n");
  await service.read(projectId);
  assert.throws(apply, /版本已变化/);
  await assert.rejects(service.prepareExperience(run, report), /版本已变化/);
  assert.equal(
    service.current(projectId).snapshot!.groups[0]!.features[0]!.checks.length,
    0,
  );
});

test("project-only outline persists source-backed functions without creating conversations or runs", async (t) => {
  const { store, service, projectId, organize } = await setup(t);
  const empty = await service.read(projectId);
  assert.equal(empty.status, "empty");
  assert.equal(empty.snapshot, null);
  const result = await organize(),
    feature = result.snapshot!.groups[0]!.features[0]!;
  assert.equal(result.status, "ready");
  assert.equal(outlineReviewStatus(feature, result.currentVersion), "pending");
  assert.equal(store.conversations().length, 0);
  assert.equal(store.runs().length, 0);
  assert.equal(
    new ProjectOutlineService(store).current(projectId).snapshot!.groups[0]!
      .features[0]!.id,
    "greet",
  );
  assert.ok(!("snapshot" in service.summaries()[0]!));
  assert.equal(service.summaries()[0]!.featureCount, 1);
});

test("source previews retain the original full file and true quote lines across disk changes and service reopen", async (t) => {
  const { service, projectId, organize, file, store } = await setup(t);
  const original =
    "// 引用在第三行\r\nexport function greet(name) {\r\n  return 'Hello ' + name;\r\n}\r\n";
  await writeFile(file, original);
  const first = await organize();
  const full = service.sourceEvidence(projectId, first.revision, "greet", 0);
  assert.equal(full.content, original);
  assert.equal(full.title, "index.js");
  assert.equal(full.source?.displayPath, "index.js");
  assert.deepEqual(full.source?.range, { startLine: 3, endLine: 3 });
  assert.equal(full.source?.excerpt, false);
  assert.equal(full.source?.sourceVersion, first.currentVersion);
  await writeFile(file, "export const unrelated = true;\n");
  await service.read(projectId);
  const reopened = new ProjectOutlineService(store).sourceEvidence(
    projectId,
    first.revision,
    "greet",
    0,
  );
  assert.deepEqual(
    reopened,
    full,
    "Reading today's changed file must not replace the source supporting the saved outline.",
  );
  assert.equal(store.conversations().length, 0);
  assert.equal(store.runs().length, 0);
});

test("source storage deduplicates feature references while separating exact versions and bounds retained source history", async (t) => {
  const { service, projectId, file, store, report } = await setup(t);
  for (let i = 0; i < 11; i++) {
    await writeFile(
      file,
      `// revision ${i}\nexport function greet(name) { return 'Hello ' + name; }\n`,
    );
    const job = await service.begin(projectId);
    service.attach(job.id, "thread", "turn-1");
    const value = report(job);
    value.groups[0]!.features.push({
      ...structuredClone(value.groups[0]!.features[0]!),
      id: "same-file",
    });
    value.groups[0]!.features[0]!.evidence.push({
      label: "另一条依据",
      path: file,
      content: "export function greet",
    });
    service.stage(job.id, "turn-1", value);
    const view = await service.complete(job.id, "turn-1");
    assert.equal(
      service.sourceEvidence(projectId, view.revision, "same-file", 0).source
        ?.range?.startLine,
      2,
    );
  }
  const rows = store.db
    .prepare(
      "SELECT source_version,content FROM project_outline_sources WHERE project_id=?",
    )
    .all(projectId);
  assert.equal(
    rows.length,
    9,
    "Each of the eight historical versions and the current version needs one file, independent of quote count.",
  );
  assert.equal(new Set(rows.map((row) => row.source_version)).size, 9);
  assert.ok(
    rows.every(
      (row) =>
        !String(row.content).startsWith("// revision 0\n") &&
        !String(row.content).startsWith("// revision 1\n"),
    ),
  );
});

test("legacy excerpts upgrade only after an exact whole-project version match, and missing old sources never become today's file", async (t) => {
  const { service, projectId, file, store, organize } = await setup(t);
  const current = await organize();
  const legacy = () =>
    store.db
      .prepare("DELETE FROM project_outline_sources WHERE project_id=?")
      .run(projectId);
  legacy();
  const excerpt = service.sourceEvidence(
    projectId,
    current.revision,
    "greet",
    0,
  );
  assert.equal(excerpt.source?.excerpt, true);
  assert.equal(excerpt.source?.range, undefined);
  assert.equal(excerpt.content, "return 'Hello ' + name;");
  await service.read(projectId);
  assert.equal(
    service.sourceEvidence(projectId, current.revision, "greet", 0).source
      ?.excerpt,
    false,
  );
  legacy();
  // The quote still exists, but the project version no longer matches. Quote containment alone is insufficient.
  await writeFile(
    file,
    "// changed after the historical scan\nexport function greet(name) { return 'Hello ' + name; }\n",
  );
  await service.read(projectId);
  assert.deepEqual(
    service.sourceEvidence(projectId, current.revision, "greet", 0),
    excerpt,
  );
});

test("ambiguous or corrupted source has an honest unnumbered excerpt and version scope is enforced", async (t) => {
  const { service, projectId, file, store, organize } = await setup(t);
  await writeFile(
    file,
    "// return 'Hello ' + name;\nexport function greet(name) { return 'Hello ' + name; }\n",
  );
  const current = await organize();
  let source = service.sourceEvidence(projectId, current.revision, "greet", 0);
  assert.equal(source.source?.excerpt, true);
  assert.equal(source.source?.range, undefined);
  assert.throws(
    () => service.sourceEvidence(projectId, current.revision + 1, "greet", 0),
    /更新/,
  );
  assert.throws(
    () => service.sourceEvidence(projectId, current.revision, "unknown", 0),
    /不存在/,
  );
  store.db
    .prepare("UPDATE project_outline_sources SET content=? WHERE project_id=?")
    .run("return 'Hello ' + name;", projectId);
  source = service.sourceEvidence(projectId, current.revision, "greet", 0);
  assert.equal(
    source.source?.excerpt,
    true,
    "A retained file must match its own stored content hash.",
  );
});

test("failed or cancelled indexing never retains unpublished source files", async (t) => {
  const { service, projectId, report, store } = await setup(t);
  const job = await service.begin(projectId);
  service.attach(job.id, "thread", "turn-1");
  service.stage(job.id, "turn-1", report(job));
  service.cancel(projectId, job.id);
  assert.equal(
    store.db.prepare("SELECT COUNT(*) AS n FROM project_outline_sources").get()!
      .n,
    0,
  );
});

test("source excerpts and check provenance reject fabricated proof and inspection-only passes", async (t) => {
  const { service, projectId, report, file } = await setup(t),
    job = await service.begin(projectId);
  service.attach(job.id, "thread", "turn-1");
  assert.throws(() => service.source(job.id, "/etc/passwd"), /不在/);
  const fake = report(job);
  fake.groups[0]!.features[0]!.evidence[0]!.content = "not in file";
  assert.throws(() => service.stage(job.id, "turn-1", fake), /逐字/);
  const check = {
    id: "greet-contract",
    label: "显示名字",
    status: "passed",
    expected: "Hello Ada",
    observed: "Hello Ada",
    evidence: [{ itemId: "read", kind: "test", quote: "Hello Ada" }],
  };
  assert.throws(
    () => service.stage(job.id, "turn-1", report(job, [check])),
    /真实操作/,
  );
  service.record(
    job.id,
    "turn-1",
    {
      id: "read",
      type: "commandExecution",
      command: "cat " + file,
      aggregatedOutput: "Hello Ada",
      commandActions: [{ type: "read" }],
      exitCode: 0,
    },
    true,
  );
  assert.throws(
    () => service.stage(job.id, "turn-1", report(job, [check])),
    /源码阅读/,
  );
  service.record(
    job.id,
    "turn-1",
    {
      id: "unavailable",
      type: "commandExecution",
      aggregatedOutput: "node: command not found",
      exitCode: 127,
    },
    true,
  );
  const unavailable = {
    ...check,
    status: "failed",
    evidence: [
      { itemId: "unavailable", kind: "test", quote: "node: command not found" },
    ],
  };
  assert.throws(
    () => service.stage(job.id, "turn-1", report(job, [unavailable])),
    /未完成核对/,
  );
  assert.doesNotThrow(() =>
    service.stage(
      job.id,
      "turn-1",
      report(job, [{ ...unavailable, status: "unavailable" }]),
    ),
  );
  service.cancel(projectId, job.id);
});

test("source changes invalidate old successful checks while retaining their original evidence", async (t) => {
  const { service, projectId, report, file } = await setup(t),
    job = await service.begin(projectId);
  service.attach(job.id, "thread", "turn-1");
  service.record(
    job.id,
    "turn-1",
    {
      id: "test",
      type: "commandExecution",
      command: "node --test",
      aggregatedOutput: "ok 1 - Hello Ada",
      exitCode: 0,
    },
    true,
  );
  const check = {
    id: "greet-contract",
    label: "显示名字",
    status: "passed",
    expected: "Hello Ada",
    observed: "Hello Ada",
    evidence: [{ itemId: "test", kind: "test", quote: "ok 1 - Hello Ada" }],
  };
  service.stage(job.id, "turn-1", report(job, [check]));
  const first = await service.complete(job.id, "turn-1");
  assert.equal(
    outlineReviewStatus(
      first.snapshot!.groups[0]!.features[0]!,
      first.currentVersion,
    ),
    "passed",
  );
  await writeFile(
    file,
    "export function greet(name) { return 'Hi ' + name; }\n",
  );
  const changed = await service.read(projectId),
    feature = changed.snapshot!.groups[0]!.features[0]!;
  assert.equal(changed.status, "stale");
  assert.equal(outlineReviewStatus(feature, changed.currentVersion), "stale");
  assert.equal(feature.checks[0]!.status, "passed");
  assert.match(feature.checks[0]!.evidence[0]!.record!.text, /ok 1/);
});

test("cancellation and restart retain the last snapshot and refuse late report application", async (t) => {
  const { service, store, projectId, organize, report } = await setup(t);
  await organize();
  const job = await service.begin(projectId);
  service.attach(job.id, "thread", "turn-1");
  const cancelled = service.cancel(projectId, job.id);
  assert.deepEqual(cancelled, { threadId: "thread", turnId: "turn-1" });
  assert.throws(
    () => service.stage(job.id, "turn-1", report(job)),
    /结束或取消/,
  );
  assert.equal(service.current(projectId).revision, 1);
  assert.ok(service.current(projectId).snapshot);
  assert.equal(service.current(projectId).status, "ready");
  assert.equal(service.current(projectId).error, "");
  const second = await service.begin(projectId);
  assert.ok(second.id);
  const reopened = new ProjectOutlineService(store);
  assert.equal(reopened.current(projectId).job, undefined);
  assert.match(reopened.current(projectId).error, /中断/);
  assert.equal(reopened.current(projectId).revision, 1);
});

test("source movement during scan never commits a stale snapshot", async (t) => {
  const { service, projectId, report, file } = await setup(t),
    job = await service.begin(projectId);
  service.attach(job.id, "thread", "turn-1");
  service.stage(job.id, "turn-1", report(job));
  await writeFile(
    file,
    "export function greet(name) { return 'Hi ' + name; }\n",
  );
  await assert.rejects(service.complete(job.id, "turn-1"), /内容已变化/);
  assert.equal(service.current(projectId).snapshot, null);
  assert.equal(service.current(projectId).job, undefined);
  assert.notEqual(service.current(projectId).currentVersion, job.sourceVersion);
});

test("project and revision scope are checked before a feature can become conversation context", async (t) => {
  const { service, projectId, organize } = await setup(t);
  await organize();
  const context: OutlineContext = {
    schema: 1,
    projectId,
    revision: 1,
    featureId: "greet",
    action: "check",
  };
  assert.doesNotThrow(() => service.validateContext(projectId, context));
  assert.throws(() => service.validateContext(randomUUID(), context), /不属于/);
  assert.throws(
    () => service.validateContext(projectId, { ...context, revision: 2 }),
    /已更新/,
  );
});

test("partial successful checks cannot erase unrepeated historical obligations", () => {
  const check = (
    id: string,
    sourceVersion: string,
    status: OutlineCheck["status"],
  ): OutlineCheck => ({
    id,
    sourceVersion,
    status,
    label: id,
    expected: "expected",
    observed: "observed",
    checkedAt: "",
    evidence: [],
  });
  assert.equal(
    outlineReviewStatus(
      { checks: [check("a", "v2", "passed"), check("b", "v1", "passed")] },
      "v2",
    ),
    "stale",
  );
  assert.equal(
    outlineReviewStatus(
      { checks: [check("a", "v2", "passed"), check("b", "v1", "unverified")] },
      "v2",
    ),
    "pending",
  );
  assert.equal(
    outlineReviewStatus(
      { checks: [check("a", "v2", "failed"), check("b", "v1", "passed")] },
      "v2",
    ),
    "issues",
  );
  assert.equal(outlineReviewStatus({ checks: [] }, "v2"), "pending");
});

function checkRun(store: Store, projectId: string, revision = 1): Run {
  const run: Run = {
    id: randomUUID(),
    projectId,
    goal: "检查问候功能",
    revision: 1,
    status: "running",
    threadId: "check-thread",
    turnId: "check-turn",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    summary: "",
    error: null,
    continuationCount: 0,
    emptyContinuations: 0,
    question: null,
    prompts: [],
    handoff: null,
    outlineContext: {
      schema: 1,
      projectId,
      revision,
      featureId: "greet",
      action: "check",
    },
  };
  store.putRun(run);
  return store.run(run.id);
}
function actualCheck(sourceVersion: string) {
  return {
    basisRevision: 1,
    basisRunRevision: 1,
    featureId: "greet",
    sourceVersion,
    checks: [
      {
        id: "greet-contract",
        label: "显示名字",
        status: "passed",
        expected: "Hello Ada",
        observed: "Hello Ada",
        evidence: [
          { itemId: "actual-test", kind: "test", quote: "ok 1 - Hello Ada" },
        ],
      },
    ],
  };
}

test("real conversation checks apply only at successful completion and persist their native provenance", async (t) => {
  const { service, store, projectId, organize } = await setup(t),
    initial = await organize();
  const run = checkRun(store, projectId);
  store.putItem(
    run.id,
    run.turnId!,
    {
      id: "actual-test",
      type: "commandExecution",
      command: "node --test",
      aggregatedOutput: "ok 1 - Hello Ada",
      exitCode: 0,
    },
    true,
  );
  const state = await service.checkState(run.id);
  service.stageRunChecks(run.id, run.turnId!, actualCheck(state.sourceVersion));
  assert.equal(service.current(projectId).revision, initial.revision);
  assert.equal(
    outlineReviewStatus(
      service.current(projectId).snapshot!.groups[0]!.features[0]!,
      initial.currentVersion,
    ),
    "pending",
  );
  assert.equal(await service.completeRunChecks(run.id, run.turnId!), true);
  const checked = service.current(projectId),
    feature = checked.snapshot!.groups[0]!.features[0]!;
  assert.equal(checked.revision, initial.revision + 1);
  assert.equal(outlineReviewStatus(feature, checked.currentVersion), "passed");
  assert.equal(feature.checks[0]!.evidence[0]!.runId, run.id);
  assert.equal(feature.checks[0]!.evidence[0]!.itemId, "actual-test");
});

test("late run checks cannot survive source changes, scope changes or cancelled turns", async (t) => {
  const { service, store, projectId, organize, file } = await setup(t);
  const initial = await organize();
  const run = checkRun(store, projectId);
  store.putItem(
    run.id,
    run.turnId!,
    {
      id: "actual-test",
      type: "commandExecution",
      aggregatedOutput: "ok 1 - Hello Ada",
      exitCode: 0,
    },
    true,
  );
  service.stageRunChecks(
    run.id,
    run.turnId!,
    actualCheck(initial.currentVersion),
  );
  service.discardRunChecks(run.id);
  assert.equal(await service.completeRunChecks(run.id, run.turnId!), false);
  service.stageRunChecks(
    run.id,
    run.turnId!,
    actualCheck(initial.currentVersion),
  );
  await writeFile(
    file,
    "export function greet(name) { return 'Hi ' + name; }\n",
  );
  assert.equal(await service.completeRunChecks(run.id, run.turnId!), false);
  assert.equal(service.current(projectId).revision, 1);
  assert.equal(service.current(projectId).status, "stale");
  assert.equal(
    service.current(projectId).snapshot!.groups[0]!.features[0]!.checks.length,
    0,
  );
  store.putItem(
    run.id,
    "different-turn",
    {
      id: "wrong-turn",
      type: "commandExecution",
      aggregatedOutput: "ok 1 - Hello Ada",
      exitCode: 0,
    },
    true,
  );
  const bad = actualCheck(initial.currentVersion);
  bad.checks[0]!.evidence[0]!.itemId = "wrong-turn";
  assert.throws(
    () => service.stageRunChecks(run.id, run.turnId!, bad),
    /当前回合/,
  );
});

test("same project refresh rejects concurrency and active development instead of creating competing writers", async (t) => {
  const { service, store, projectId } = await setup(t);
  const first = service.begin(projectId);
  await assert.rejects(service.begin(projectId), /正在整理/);
  const job = await first;
  service.cancel(projectId, job.id);
  checkRun(store, projectId);
  await assert.rejects(service.begin(projectId), /正在执行其他工作/);
});

test("a user supplement or explicit discard during asynchronous source capture prevents late check application", async (t) => {
  const { service, store, projectId, organize } = await setup(t),
    initial = await organize();
  const run = checkRun(store, projectId);
  store.putItem(
    run.id,
    run.turnId!,
    {
      id: "actual-test",
      type: "commandExecution",
      aggregatedOutput: "ok 1 - Hello Ada",
      exitCode: 0,
    },
    true,
  );
  service.stageRunChecks(
    run.id,
    run.turnId!,
    actualCheck(initial.currentVersion),
  );
  const checking = service.completeRunChecks(run.id, run.turnId!);
  store.putRun({ ...store.run(run.id), revision: 2 });
  assert.equal(await checking, false);
  assert.equal(service.current(projectId).revision, 1);
  assert.throws(
    () =>
      service.stageRunChecks(
        run.id,
        run.turnId!,
        actualCheck(initial.currentVersion),
      ),
    /版本已变化/,
  );
  store.putRun({ ...store.run(run.id), revision: 1 });
  service.stageRunChecks(
    run.id,
    run.turnId!,
    actualCheck(initial.currentVersion),
  );
  const discarded = service.completeRunChecks(run.id, run.turnId!);
  service.discardRunChecks(run.id);
  assert.equal(await discarded, false);
  assert.equal(
    service.current(projectId).snapshot!.groups[0]!.features[0]!.checks.length,
    0,
  );
});

test("project roots are revalidated after asynchronous reads", async (t) => {
  const { service, store, projectId, directory } = await setup(t);
  const reading = service.read(projectId);
  const project = store.project(projectId);
  store.putProject({ ...project, directories: [directory + "-different"] });
  await assert.rejects(reading, /目录已变化/);
});

test("stale outline instructions preserve ordinary work without rebasing the user's original context", async (t) => {
  const { service, store, projectId, organize } = await setup(t);
  await organize();
  const run = checkRun(store, projectId);
  const old = {
    ...run,
    outlineContext: { ...run.outlineContext!, revision: 99 },
  };
  const instructions = service.runInstructions(old);
  assert.match(instructions, /历史语境/);
  assert.match(instructions, /第1版/);
  assert.match(instructions, /旧引用不可提交核对报告/);
  assert.equal(old.outlineContext.revision, 99);
  assert.throws(
    () => service.validateContext(projectId, old.outlineContext),
    /已更新/,
  );
});

test("archived, removed or moved execution scopes do not block a project outline refresh", async (t) => {
  const { service, store, projectId } = await setup(t);
  const run = checkRun(store, projectId),
    conversationId = run.conversationId ?? run.id;
  const original = store.conversation(conversationId);
  store.putConversation({ ...original, archivedAt: new Date().toISOString() });
  const archived = await service.begin(projectId);
  service.cancel(projectId, archived.id);
  store.putConversation({ ...original, deletedAt: new Date().toISOString() });
  const deleted = await service.begin(projectId);
  service.cancel(projectId, deleted.id);
  store.putConversation({ ...original, executionEpoch: 1 });
  const moved = await service.begin(projectId);
  service.cancel(projectId, moved.id);
  store.putConversation(original);
  await assert.rejects(service.begin(projectId), /正在执行其他工作/);
});

test("rechecking a stable obligation replaces its current result while retaining the original failure snapshot", async (t) => {
  const { service, store, projectId, organize, file } = await setup(t),
    initial = await organize();
  const run = checkRun(store, projectId);
  store.putItem(
    run.id,
    run.turnId!,
    {
      id: "actual-test",
      type: "commandExecution",
      aggregatedOutput: "not ok 1 - Hello Ada",
      exitCode: 1,
    },
    true,
  );
  const failed = actualCheck(initial.currentVersion);
  failed.checks[0]!.status = "failed";
  failed.checks[0]!.evidence[0]!.quote = "not ok 1 - Hello Ada";
  service.stageRunChecks(run.id, run.turnId!, failed);
  assert.equal(await service.completeRunChecks(run.id, run.turnId!), true);
  const failedView = service.current(projectId);
  assert.equal(
    outlineReviewStatus(
      failedView.snapshot!.groups[0]!.features[0]!,
      failedView.currentVersion,
    ),
    "issues",
  );
  await writeFile(
    file,
    "export function greet(name) { return 'Hello ' + String(name); }\n",
  );
  const changed = await service.read(projectId);
  const currentRun = store.run(run.id);
  store.putRun({
    ...currentRun,
    outlineContext: {
      ...currentRun.outlineContext!,
      revision: failedView.revision,
    },
  });
  store.putItem(
    run.id,
    run.turnId!,
    {
      id: "actual-test-fixed",
      type: "commandExecution",
      aggregatedOutput: "ok 1 - Hello Ada",
      exitCode: 0,
    },
    true,
  );
  const passed = actualCheck(changed.currentVersion);
  passed.basisRevision = failedView.revision;
  passed.checks[0]!.evidence[0]!.itemId = "actual-test-fixed";
  service.stageRunChecks(run.id, run.turnId!, passed);
  assert.equal(await service.completeRunChecks(run.id, run.turnId!), true);
  const result = service.current(projectId),
    feature = result.snapshot!.groups[0]!.features[0]!;
  assert.equal(feature.checks.length, 1);
  assert.equal(feature.checks[0]!.status, "passed");
  assert.equal(outlineReviewStatus(feature, result.currentVersion), "passed");
  const row = store.db
    .prepare("SELECT data FROM project_outlines WHERE project_id=?")
    .get(projectId)!;
  const ledger = JSON.parse(String(row.data)) as { history: OutlineSnapshot[] };
  const old = ledger.history
    .flatMap((snapshot) =>
      snapshot.groups.flatMap((group) =>
        group.features.flatMap((entry) => entry.checks),
      ),
    )
    .find((check) => check.status === "failed");
  assert.ok(old);
  assert.equal(old.sourceVersion, initial.currentVersion);
  assert.match(old.evidence[0]!.record!.text, /not ok 1/);
});

test("outline safely pages large source files beyond the unchanged diff capture limit and versions their actual contents", async (t) => {
  const { service, projectId, directory } = await setup(t);
  const file = path.join(directory, "app.js"),
    content =
      "// project implementation\n".repeat(4000) +
      "export const feature = 'large-source-tail';\n";
  await writeFile(file, content);
  assert.ok(Buffer.byteLength(content) > 65536);
  const diff = await captureFiles([directory]);
  assert.equal(
    diff.files.has(file),
    false,
    "Ordinary file observation retains its established limit.",
  );
  const job = await service.begin(projectId),
    state = service.state(job.id);
  assert.ok(state.files.includes(file));
  assert.equal(
    state.fileInfo.find((entry) => entry.path === file)?.byteLength,
    Buffer.byteLength(content),
  );
  const page = service.source(
    job.id,
    file,
    content.indexOf("export const"),
    12000,
  );
  assert.match(page.content, /large-source-tail/);
  assert.equal(page.totalLength, content.length);
  assert.equal(page.hasMore, false);
  service.cancel(projectId, job.id);
  await writeFile(
    file,
    content.replace("large-source-tail", "other-source-tail"),
  );
  const changed = await service.read(projectId);
  assert.notEqual(changed.currentVersion, job.sourceVersion);
});

test("outline prioritizes product entry files and publishes bounded real source-reading progress", async (t) => {
  const { service, store, projectId, directory, file } = await setup(t);
  await writeFile(path.join(directory, "README.md"), "# Product\n");
  await writeFile(path.join(directory, "package.json"), '{"name":"product"}\n');
  const job = await service.begin(projectId);
  service.attach(job.id, "progress-thread", "progress-turn");
  const state = service.state(job.id);
  assert.equal(path.basename(state.files[0]!), "README.md");
  assert.equal(path.basename(state.files[1]!), "package.json");
  assert.equal(path.basename(state.files[2]!), "index.js");
  service.source(job.id, file, 0, 8);
  assert.equal(service.current(projectId).job?.filesRead, 1);
  for (let i = 0; i < 12; i++) service.source(job.id, file, i, 8);
  service.source(job.id, path.join(directory, "README.md"), 0, 12000);
  await new Promise((resolve) => setTimeout(resolve, 550));
  const progress = service.current(projectId).job!;
  assert.equal(progress.filesRead, 2);
  assert.ok(progress.lastActivityAt);
  assert.match(progress.activity!, /README/);
  const count = () =>
    Number(
      store.db
        .prepare(
          "SELECT count(*) AS n FROM events WHERE kind='outline.progress'",
        )
        .get()!.n,
    );
  assert.ok(count() <= 3, "Repeated pages do not publish a snapshot per call.");
  const attached = store.db
    .prepare(
      "SELECT data FROM events WHERE kind='outline.thread.attached' ORDER BY sequence DESC LIMIT 1",
    )
    .get()!;
  assert.equal(JSON.parse(String(attached.data)).threadId, "progress-thread");
  service.cancel(projectId, job.id);
  const before = count();
  assert.throws(() => service.source(job.id, file), /结束或取消/);
  await new Promise((resolve) => setTimeout(resolve, 550));
  assert.equal(count(), before);
});
