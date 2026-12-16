import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import {
  Runtime,
  type RuntimeOptions,
} from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import {
  outlineFeatures,
  outlineReviewStatus,
  type OutlineContext,
  type ProjectOutlineView,
} from "../packages/contracts/src/product-outline.ts";

const fixture = fileURLToPath(
  new URL("./fixtures/outline-server.mjs", import.meta.url),
);
async function until<T>(
  read: () => T | undefined,
  message: () => unknown,
): Promise<T> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(
    "Outline runtime protocol timeout: " + JSON.stringify(message()),
  );
}
async function setup(empty = false, options: Partial<RuntimeOptions> = {}) {
  const directory = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-outline-runtime-")),
  );
  const projectPath = path.join(directory, "project"),
    otherPath = path.join(directory, "other");
  await mkdir(projectPath);
  await mkdir(otherPath);
  if (!empty) {
    await writeFile(
      path.join(projectPath, "feature.mjs"),
      "export function double(value) { return value; }\n",
    );
    await writeFile(
      path.join(projectPath, "contract.mjs"),
      "import assert from 'node:assert/strict'; import {double} from './feature.mjs'; assert.equal(double(3),6); console.log('double-contract-passed');\n",
    );
  }
  const database = path.join(directory, "state.sqlite");
  const create = () =>
    new Runtime(new Store(database), {
      ...options,
      client: new CodexRPC(process.execPath, [fixture]),
      toolInfo: { path: process.execPath, version: "outline-protocol-fixture" },
      threadOptions: {
        sandbox: "workspace-write",
        approvalPolicy: "on-request",
      },
    });
  const runtime = create();
  const added = await runtime.command({
    type: "project.add",
    path: projectPath,
  });
  const other = await runtime.command({ type: "project.add", path: otherPath });
  const projectId = added.projectId!,
    otherId = other.projectId!;
  const read = async (owner = runtime) =>
    (await owner.command({ type: "outline.read", projectId })).outline!;
  const ready = async (owner = runtime, afterRevision = 0) => {
    await until(
      () => {
        const summary = owner
          .snapshot()
          .productOutlines?.find((item) => item.projectId === projectId);
        return summary?.status === "ready" && summary.revision > afterRevision
          ? summary
          : undefined;
      },
      () => owner.snapshot(),
    );
    return read(owner);
  };
  const refresh = async () => {
    const prior = await read();
    await runtime.command({
      type: "outline.refresh",
      projectId,
      expectedRevision: prior.revision,
      commandId: randomUUID(),
    });
    return ready(runtime, prior.revision);
  };
  const context = (
    view: ProjectOutlineView,
    action: OutlineContext["action"],
  ): OutlineContext => ({
    schema: 1,
    projectId,
    revision: view.revision,
    featureId: "double",
    action,
  });
  const settled = async (id: string) =>
    until(
      () => {
        const run = runtime.snapshot().runs.find((item) => item.id === id);
        if (
          run &&
          ["failed", "recoverable", "paused", "awaiting_input"].includes(
            run.status,
          )
        )
          throw new Error(JSON.stringify(run));
        return run?.status === "completed" ? run : undefined;
      },
      () => runtime.snapshot(),
    );
  const mode = (kind: string) =>
    writeFile(
      path.join(directory, "outline-fixture-mode.json"),
      JSON.stringify({ kind }),
    );
  const events = async (): Promise<
    Array<{
      event: string;
      ok?: boolean;
      error?: string;
      value?: Record<string, unknown>;
      path?: string;
    }>
  > => {
    try {
      return (
        await readFile(
          path.join(directory, "outline-fixture-events.jsonl"),
          "utf8",
        )
      )
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  };
  const event = async (name: string) => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const found = (await events()).find((item) => item.event === name);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error(
      "Missing native protocol fixture event: " +
        name +
        ": " +
        JSON.stringify(runtime.snapshot()),
    );
  };
  return {
    runtime,
    directory,
    projectPath,
    database,
    create,
    projectId,
    otherId,
    read,
    ready,
    refresh,
    context,
    settled,
    mode,
    events,
    event,
    close: async () => {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("project-level indexing routes all source tools, stays read-only and commits only after native completion without a Conversation or Run", async () => {
  const env = await setup();
  try {
    const original = await readFile(
      path.join(env.projectPath, "feature.mjs"),
      "utf8",
    );
    await writeFile(path.join(env.directory, "hold-outline"), "hold");
    const before = await env.read();
    assert.equal(before.status, "empty");
    const command = {
      type: "outline.refresh",
      projectId: env.projectId,
      expectedRevision: before.revision,
      commandId: randomUUID(),
    };
    const started = await env.runtime.command(command);
    const duplicate = await env.runtime.command(command);
    assert.ok(started.outline?.job);
    assert.equal(duplicate.outline?.job?.id, started.outline.job.id);
    await assert.rejects(
      env.runtime.command({ ...command, expectedRevision: 99 }),
      /标识/,
    );
    await until(
      () =>
        env.runtime
          .snapshot()
          .productOutlines?.find(
            (item) =>
              item.projectId === env.projectId &&
              item.job?.phase === "organizing",
          ),
      () => env.runtime.snapshot(),
    );
    const staged = await env.read();
    assert.equal(staged.status, "updating");
    assert.equal(
      staged.snapshot,
      null,
      "An accepted tool report cannot commit before the original native turn completes.",
    );
    assert.equal(staged.revision, 0);
    assert.equal(env.runtime.snapshot().conversations.length, 0);
    assert.equal(env.runtime.snapshot().runs.length, 0);
    await rm(path.join(env.directory, "hold-outline"));
    const current = await env.ready();
    assert.equal(current.revision, 1);
    const indexed = outlineFeatures(current.snapshot)[0]!;
    assert.equal(indexed.id, "double");
    assert.equal(
      outlineReviewStatus(indexed, current.currentVersion),
      "pending",
    );
    assert.deepEqual(indexed.checks, []);
    assert.equal(indexed.evidence[0]!.content, original.trim());
    const source = await env.runtime.command({
      type: "outline.source",
      projectId: env.projectId,
      expectedRevision: current.revision,
      featureId: indexed.id,
      evidenceIndex: 0,
    });
    assert.equal(source.resource?.kind, "text");
    if (source.resource?.kind !== "text")
      throw new Error("Missing source resource.");
    assert.equal(source.resource.content, original);
    assert.deepEqual(source.resource.source, {
      projectId: env.projectId,
      sourceVersion: current.currentVersion,
      description: indexed.evidence[0]!.label,
      displayPath: "feature.mjs",
      excerpt: false,
      range: { startLine: 1, endLine: 1 },
    });
    assert.equal(
      source.resource.path,
      path.join(env.projectPath, "feature.mjs"),
    );
    await assert.rejects(
      env.runtime.command({
        type: "outline.source",
        projectId: env.projectId,
        expectedRevision: 2,
        featureId: indexed.id,
        evidenceIndex: 0,
      }),
      /更新/,
    );
    assert.equal(env.runtime.snapshot().conversations.length, 0);
    assert.equal(env.runtime.snapshot().runs.length, 0);
    assert.equal(
      await readFile(path.join(env.projectPath, "feature.mjs"), "utf8"),
      original,
    );
  } finally {
    await env.close();
  }
});

test("a failed native indexing turn preserves the previous outline; cancellation prevents its staged report from committing", async () => {
  const env = await setup();
  try {
    const original = await env.refresh();
    await writeFile(path.join(env.directory, "hold-outline"), "hold");
    const started = await env.runtime.command({
      type: "outline.refresh",
      projectId: env.projectId,
      expectedRevision: original.revision,
      commandId: randomUUID(),
    });
    await until(
      () =>
        env.runtime
          .snapshot()
          .productOutlines?.find(
            (item) =>
              item.projectId === env.projectId &&
              item.job?.phase === "organizing",
          ),
      () => env.runtime.snapshot(),
    );
    await env.runtime.command({
      type: "outline.cancel",
      projectId: env.projectId,
      jobId: started.outline!.job!.id,
      commandId: randomUUID(),
    });
    await rm(path.join(env.directory, "hold-outline"));
    assert.equal((await env.read()).job, undefined);
    assert.deepEqual((await env.read()).snapshot, original.snapshot);
    assert.equal((await env.read()).revision, original.revision);

    await writeFile(path.join(env.directory, "fail-outline"), "fail");
    await env.runtime.command({
      type: "outline.refresh",
      projectId: env.projectId,
      expectedRevision: original.revision,
      commandId: randomUUID(),
    });
    await until(
      () =>
        env.runtime
          .snapshot()
          .productOutlines?.find(
            (item) =>
              item.projectId === env.projectId &&
              item.status === "failed" &&
              !item.job,
          ),
      () => env.runtime.snapshot(),
    );
    const failed = await env.read();
    assert.deepEqual(failed.snapshot, original.snapshot);
    assert.equal(failed.revision, original.revision);
    assert.equal(env.runtime.snapshot().conversations.length, 0);
    assert.equal(env.runtime.snapshot().runs.length, 0);
  } finally {
    await env.close();
  }
});

test("an empty project can be indexed honestly without fake features or empty conversations", async () => {
  const env = await setup(true);
  try {
    const view = await env.refresh();
    assert.equal(view.status, "ready");
    assert.deepEqual(view.snapshot?.groups, []);
    assert.equal(
      env.runtime
        .snapshot()
        .productOutlines?.find((item) => item.projectId === env.projectId)
        ?.featureCount,
      0,
    );
    assert.equal(env.runtime.snapshot().conversations.length, 0);
    assert.equal(env.runtime.snapshot().runs.length, 0);
  } finally {
    await env.close();
  }
});

test("scoped conversation checks use actual current operations, repair preserves history, automatic indexing catches source changes and reopening never replays work", async () => {
  const env = await setup();
  let reopened: Runtime | null = null;
  try {
    const original = await env.refresh();
    await assert.rejects(
      env.runtime.command({
        type: "conversation.start",
        projectId: env.otherId,
        outlineContext: env.context(original, "check"),
        text: "outline-fixture-check",
        commandId: randomUUID(),
      }),
      /项目/,
    );
    assert.equal(env.runtime.snapshot().conversations.length, 0);
    assert.equal(env.runtime.snapshot().runs.length, 0);
    const started = await env.runtime.command({
      type: "conversation.start",
      projectId: env.projectId,
      outlineContext: env.context(original, "check"),
      text: "outline-fixture-check",
      commandId: randomUUID(),
    });
    const checked = await env.settled(started.runId!);
    const failed = await env.read();
    assert.equal(checked.outlineContext?.featureId, "double");
    assert.equal(
      outlineReviewStatus(
        outlineFeatures(failed.snapshot)[0]!,
        failed.currentVersion,
      ),
      "issues",
    );
    const failedCheck = outlineFeatures(failed.snapshot)[0]!.checks.find(
      (check) => check.status === "failed",
    )!;
    assert.ok(failedCheck);
    assert.equal(failedCheck.evidence[0]!.runId, checked.id);
    assert.equal(failedCheck.evidence[0]!.turnId, checked.turnId);
    assert.equal(failedCheck.evidence[0]!.record?.exitCode, 1);
    assert.match(failedCheck.evidence[0]!.quote, /AssertionError/);
    await assert.rejects(
      env.runtime.command({
        type: "conversation.message",
        conversationId: started.conversationId!,
        outlineContext: env.context(original, "modify"),
        text: "outline-fixture-fix",
        commandId: randomUUID(),
      }),
      /更新/,
    );
    const modified = await env.runtime.command({
      type: "conversation.message",
      conversationId: started.conversationId!,
      outlineContext: env.context(failed, "modify"),
      text: "outline-fixture-fix",
      commandId: randomUUID(),
    });
    const fixed = await env.settled(modified.runId!);
    assert.equal(fixed.threadId, checked.threadId);
    const current = await env.ready(env.runtime, failed.revision);
    assert.notEqual(current.currentVersion, original.currentVersion);
    const feature = outlineFeatures(current.snapshot)[0]!;
    assert.equal(feature.id, "double");
    assert.equal(
      outlineReviewStatus(feature, current.currentVersion),
      "passed",
    );
    const row = env.runtime.store.db
      .prepare("SELECT data FROM project_outlines WHERE project_id=?")
      .get(env.projectId);
    assert.equal(typeof row?.data, "string");
    const history = JSON.parse(row!.data as string).history as Array<{
      groups: Array<{ features: Array<{ checks: unknown[] }> }>;
    }>;
    assert.ok(
      history.some((snapshot) =>
        snapshot.groups.some((group) =>
          group.features.some((item) =>
            item.checks.some(
              (check) => JSON.stringify(check) === JSON.stringify(failedCheck),
            ),
          ),
        ),
      ),
      "The original failed check must remain immutable in the prior snapshot, while the same contract ID receives the new current result.",
    );
    assert.equal(
      feature.checks.find((check) => check.id === failedCheck.id)?.status,
      "passed",
    );
    assert.ok(
      feature.checks.some(
        (check) =>
          check.status === "passed" &&
          check.sourceVersion === current.currentVersion &&
          check.evidence.some(
            (evidence) =>
              evidence.runId === fixed.id && evidence.record?.exitCode === 0,
          ),
      ),
    );
    await writeFile(
      path.join(env.projectPath, "feature.mjs"),
      "export function double(value) { return value * 2; }\n// external revision\n",
    );
    const stale = await env.read();
    assert.equal(stale.status, "stale");
    assert.equal(
      outlineReviewStatus(
        outlineFeatures(stale.snapshot)[0]!,
        stale.currentVersion,
      ),
      "stale",
    );
    const beforeRestart = env.runtime.snapshot();
    await env.runtime.close();
    reopened = env.create();
    const retained = await env.read(reopened);
    assert.deepEqual(retained.snapshot, stale.snapshot);
    assert.equal(retained.currentVersion, stale.currentVersion);
    assert.equal(retained.job, undefined);
    assert.equal(
      reopened.snapshot().conversations.length,
      beforeRestart.conversations.length,
    );
    assert.equal(reopened.snapshot().runs.length, beforeRestart.runs.length);
  } finally {
    await reopened?.close();
    await env.close();
  }
});

test("an actual unavailable check environment remains pending rather than becoming a failed feature", async () => {
  const env = await setup();
  try {
    const original = await env.refresh();
    const start = await env.runtime.command({
      type: "conversation.start",
      projectId: env.projectId,
      outlineContext: env.context(original, "check"),
      text: "outline-fixture-unavailable",
      commandId: randomUUID(),
    });
    await env.settled(start.runId!);
    const current = await env.read(),
      feature = outlineFeatures(current.snapshot)[0]!;
    assert.equal(
      outlineReviewStatus(feature, current.currentVersion),
      "pending",
    );
    assert.equal(feature.checks.length, 1);
    assert.equal(feature.checks[0]!.status, "unavailable");
    assert.match(feature.checks[0]!.evidence[0]!.quote, /MODULE_NOT_FOUND/);
  } finally {
    await env.close();
  }
});

test("archiving a project stops its in-flight index without making the native connection fatal or disrupting another project", async () => {
  const env = await setup();
  try {
    await writeFile(path.join(env.directory, "hold-outline"), "hold");
    await env.runtime.command({
      type: "outline.refresh",
      projectId: env.projectId,
      expectedRevision: 0,
      commandId: randomUUID(),
    });
    await until(
      () =>
        env.runtime
          .snapshot()
          .productOutlines?.find(
            (item) =>
              item.projectId === env.projectId &&
              item.job?.phase === "organizing",
          ),
      () => env.runtime.snapshot(),
    );
    await env.runtime.command({
      type: "project.archive",
      projectId: env.projectId,
      archived: true,
      commandId: randomUUID(),
    });
    await rm(path.join(env.directory, "hold-outline"));
    assert.equal((await env.read()).job, undefined);
    assert.equal((await env.read()).snapshot, null);
    await assert.rejects(
      env.runtime.command({
        type: "outline.refresh",
        projectId: env.projectId,
        commandId: randomUUID(),
      }),
      /归档/,
    );
    assert.equal(env.runtime.snapshot().tool.status, "ready");
    await env.runtime.command({
      type: "outline.refresh",
      projectId: env.otherId,
      expectedRevision: 0,
      commandId: randomUUID(),
    });
    await until(
      () =>
        env.runtime
          .snapshot()
          .productOutlines?.find(
            (item) => item.projectId === env.otherId && item.status === "ready",
          ),
      () => env.runtime.snapshot(),
    );
    assert.equal(env.runtime.snapshot().tool.status, "ready");
    assert.equal(env.runtime.snapshot().conversations.length, 0);
    assert.equal(env.runtime.snapshot().runs.length, 0);
  } finally {
    await env.close();
  }
});

test("native subagent ancestry permits child state and source reads but only the root may submit the project report", async () => {
  const env = await setup();
  try {
    await env.mode("child");
    const current = await env.refresh();
    assert.equal(current.status, "ready");
    assert.equal((await env.event("child-state")).ok, true);
    const source = await env.event("child-source");
    assert.equal(source.ok, true);
    assert.equal(source.path, path.join(env.projectPath, "feature.mjs"));
    const report = await env.event("child-report");
    assert.equal(
      report.ok,
      false,
      "A delegated reader cannot submit or replace its root's functional outline.",
    );
    assert.ok(report.error);
    assert.equal(outlineFeatures(current.snapshot).length, 1);
    assert.equal(env.runtime.snapshot().conversations.length, 0);
    assert.equal(env.runtime.snapshot().runs.length, 0);
  } finally {
    await env.close();
  }
});

test("an unknown thread or plain parentThreadId fork cannot read another native job's state or source", async () => {
  const env = await setup();
  try {
    await env.mode("unknown-child");
    const current = await env.refresh();
    assert.equal(current.status, "ready");
    assert.equal((await env.event("unknown-state")).ok, false);
    assert.equal((await env.event("unknown-source")).ok, false);
    assert.equal(env.runtime.snapshot().tool.status, "ready");
    assert.equal(env.runtime.snapshot().conversations.length, 0);
  } finally {
    await env.close();
  }
});

test("a native outline deadline produces explicit failure and preserves the earlier snapshot instead of silently cancelling", async () => {
  const env = await setup(false, { outlineTimeoutMs: 500 });
  try {
    const original = await env.refresh();
    await env.mode("stuck");
    await env.runtime.command({
      type: "outline.refresh",
      projectId: env.projectId,
      expectedRevision: original.revision,
      commandId: randomUUID(),
    });
    await env.event("stuck-source");
    await until(
      () =>
        env.runtime
          .snapshot()
          .productOutlines?.find(
            (item) =>
              item.projectId === env.projectId &&
              item.status === "failed" &&
              !item.job,
          ),
      () => env.runtime.snapshot(),
    );
    const failed = await env.read();
    assert.equal(failed.status, "failed");
    assert.match(failed.error, /超时|时限|等待过久/);
    assert.doesNotMatch(failed.error, /整理已停止/);
    assert.equal(failed.revision, original.revision);
    assert.deepEqual(failed.snapshot, original.snapshot);
    assert.equal(env.runtime.snapshot().tool.status, "ready");
    await env.mode("standard");
    const retried = await env.refresh();
    assert.equal(retried.status, "ready");
    assert.equal(retried.revision, original.revision + 1);
  } finally {
    await env.close();
  }
});

test("source reads publish real file progress, count unique paths across pages, and deliver a trailing progress snapshot", async () => {
  const env = await setup();
  const samples: Array<NonNullable<ProjectOutlineView["job"]>> = [];
  const collect = () => {
    const job = env.runtime
      .snapshot()
      .productOutlines?.find((item) => item.projectId === env.projectId)?.job;
    if (job) samples.push(structuredClone(job));
  };
  env.runtime.on("snapshot", collect);
  try {
    await env.mode("progress");
    await env.runtime.command({
      type: "outline.refresh",
      projectId: env.projectId,
      expectedRevision: 0,
      commandId: randomUUID(),
    });
    await env.event("first-source");
    const first = await until(
      () => samples.find((job) => job.filesRead === 1),
      () => ({ samples, current: env.runtime.snapshot() }),
    );
    assert.match(first.activity ?? "", /feature\.mjs/);
    assert.ok(Number.isFinite(Date.parse(first.lastActivityAt ?? "")));
    await writeFile(
      path.join(env.directory, "continue-outline-progress"),
      "continue",
    );
    await env.event("repeat-source");
    assert.equal(
      (await env.read()).job?.filesRead,
      1,
      "Another page of the same frozen source does not count as a second file.",
    );
    await writeFile(
      path.join(env.directory, "continue-outline-progress-2"),
      "continue",
    );
    await env.event("second-source");
    const second = await until(
      () => samples.find((job) => job.filesRead === 2),
      () => ({ samples, current: env.runtime.snapshot() }),
    );
    assert.ok(
      Date.parse(second.lastActivityAt ?? "") >=
        Date.parse(first.lastActivityAt!),
    );
    assert.match(second.activity ?? "", /contract\.mjs/);
    await writeFile(
      path.join(env.directory, "continue-outline-progress-3"),
      "continue",
    );
    await env.ready();
    assert.equal(env.runtime.snapshot().conversations.length, 0);
  } finally {
    env.runtime.off("snapshot", collect);
    await env.close();
  }
});

test("late reads from a previously authorized child stay rejected after cancellation even while the same project starts a different job", async () => {
  const env = await setup();
  try {
    const original = await env.refresh();
    await env.mode("child-late");
    await writeFile(path.join(env.directory, "hold-outline"), "hold");
    const start = await env.runtime.command({
      type: "outline.refresh",
      projectId: env.projectId,
      expectedRevision: original.revision,
      commandId: randomUUID(),
    });
    await env.event("child-source");
    await until(
      () =>
        env.runtime
          .snapshot()
          .productOutlines?.find(
            (item) =>
              item.projectId === env.projectId &&
              item.job?.phase === "organizing",
          ),
      () => env.runtime.snapshot(),
    );
    await env.runtime.command({
      type: "outline.cancel",
      projectId: env.projectId,
      jobId: start.outline!.job!.id,
      commandId: randomUUID(),
    });
    await env.mode("standard");
    const later = await env.runtime.command({
      type: "outline.refresh",
      projectId: env.projectId,
      expectedRevision: original.revision,
      commandId: randomUUID(),
    });
    assert.notEqual(later.outline!.job!.id, start.outline!.job!.id);
    assert.equal((await env.event("late-child-state")).ok, false);
    assert.equal((await env.event("late-child-source")).ok, false);
    await env.runtime.command({
      type: "outline.cancel",
      projectId: env.projectId,
      jobId: later.outline!.job!.id,
      commandId: randomUUID(),
    });
    const retained = await env.read();
    assert.deepEqual(retained.snapshot, original.snapshot);
    assert.equal(retained.revision, original.revision);
    assert.equal(retained.job, undefined);
    assert.equal(env.runtime.snapshot().conversations.length, 0);
    assert.equal(env.runtime.snapshot().runs.length, 0);
    assert.equal(env.runtime.snapshot().tool.status, "ready");
  } finally {
    await env.close();
  }
});

test("cached outline reads need no live directory while explicit version checks detect actual external source changes", async () => {
  const env = await setup();
  try {
    const original = await env.refresh();
    await writeFile(
      path.join(env.projectPath, "feature.mjs"),
      "export function double(value) { return value * 2; }\n",
    );
    const offline = path.join(env.directory, "temporarily-offline-project");
    await rename(env.projectPath, offline);
    const cached = await env.runtime.command({
      type: "outline.read",
      projectId: env.projectId,
      checkVersion: false,
    });
    assert.equal(cached.outline?.currentVersion, original.currentVersion);
    assert.equal(cached.outline?.status, "ready");
    assert.deepEqual(cached.outline?.snapshot, original.snapshot);
    await rename(offline, env.projectPath);
    const checked = await env.runtime.command({
      type: "outline.read",
      projectId: env.projectId,
      checkVersion: true,
    });
    assert.notEqual(checked.outline?.currentVersion, original.currentVersion);
    assert.equal(checked.outline?.status, "stale");
    assert.equal(
      checked.snapshot.productOutlines?.find(
        (item) => item.projectId === env.projectId,
      )?.currentVersion,
      checked.outline?.currentVersion,
      "The command snapshot and full view must describe the same observed version.",
    );
    assert.deepEqual(checked.outline?.snapshot, original.snapshot);
    assert.equal(env.runtime.snapshot().conversations.length, 0);
    assert.equal(env.runtime.snapshot().runs.length, 0);
  } finally {
    await env.close();
  }
});

test("automatic outlines adapt to registered software, documents and designs without inventing material for empty projects", async () => {
  const env = await setup(true, { automaticOutlines: true });
  try {
    const runtime = env.runtime;
    const docPath = path.join(env.directory, "brief");
    const designPath = path.join(env.directory, "design");
    const appPath = path.join(env.directory, "software");
    await Promise.all([mkdir(docPath), mkdir(designPath), mkdir(appPath)]);
    const brief = path.join(docPath, "城市 #观察.md");
    const prototype = path.join(designPath, "原型.html");
    const photo = path.join(designPath, "draft.png");
    const source = path.join(appPath, "index.html");
    await Promise.all([
      writeFile(
        brief,
        "# 观察简报\n\n## 换乘用时\n步行用时八分钟。\n\n## 范围\n仅记录工作日。\n",
      ),
      writeFile(
        prototype,
        "<!doctype html><title>路线选择</title><main>原型实物</main>",
      ),
      writeFile(
        photo,
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=",
          "base64",
        ),
      ),
      writeFile(
        source,
        "<!doctype html>\n<title>习惯记录</title>\n<button>新增记录</button>\n",
      ),
      writeFile(
        path.join(appPath, "README.md"),
        "# 习惯记录\n\n## 使用说明\n可以逐日增加记录。\n",
      ),
      writeFile(path.join(env.projectPath, ".gitkeep"), ""),
    ]);
    const add = async (directory: string) =>
      (await runtime.command({ type: "project.add", path: directory }))
        .projectId!;
    const ids = await Promise.all([
      add(docPath),
      add(designPath),
      add(appPath),
    ]);
    const [docId, designId, softwareId] = ids;
    await until(
      () =>
        ids.every(
          (id) => runtime.productOutline.current(id).status === "ready",
        ) || undefined,
      () => runtime.snapshot().productOutlines,
    );

    const document = runtime.productOutline.current(docId);
    const design = runtime.productOutline.current(designId);
    const software = runtime.productOutline.current(softwareId);
    assert.equal(runtime.snapshot().automaticOutlines, true);
    assert.equal(runtime.productOutline.current(env.projectId).snapshot, null);
    assert.equal(document.snapshot?.kind, "document");
    assert.deepEqual(
      outlineFeatures(document.snapshot).map((item) => item.title),
      ["换乘用时", "范围"],
    );
    assert.equal(design.snapshot?.kind, "design");
    assert.equal(software.snapshot?.kind, undefined);
    assert.ok(
      outlineFeatures(software.snapshot).some(
        (item) => item.title === "使用说明",
      ),
    );

    const original = await runtime.command({
      type: "resource.open",
      projectId: docId,
      href: brief,
    });
    assert.equal(original.resource?.kind, "markdown");
    assert.equal(original.resource.path, brief);
    assert.match(original.resource.content, /步行用时八分钟/);
    const opened = await runtime.command({
      type: "resource.open",
      projectId: designId,
      href: prototype,
    });
    assert.equal(opened.resource?.kind, "web");
    assert.match(await (await fetch(opened.resource.url)).text(), /原型实物/);
    const designAsset = await runtime.command({
      type: "resource.open",
      projectId: designId,
      href: photo,
    });
    assert.equal(designAsset.resource?.kind, "asset");
    assert.equal(designAsset.resource.path, photo);

    const code = outlineFeatures(software.snapshot).find(
      (item) => item.evidence.length,
    )!;
    const proof = await runtime.command({
      type: "outline.source",
      projectId: softwareId,
      expectedRevision: software.revision,
      featureId: code.id,
      evidenceIndex: 0,
    });
    assert.equal(proof.resource?.kind, "text");
    assert.equal(proof.resource.path, source);
    assert.deepEqual(proof.resource.source?.range, {
      startLine: 2,
      endLine: 2,
    });
    assert.match(proof.resource.content, /新增记录/);

    const retainedId = outlineFeatures(document.snapshot)[0].id;
    await writeFile(
      brief,
      "# 观察简报\n\n## 换乘用时\n步行用时七分钟。\n\n## 范围\n仅记录工作日。\n",
    );
    const cached = await runtime.command({
      type: "outline.read",
      projectId: docId,
      checkVersion: true,
    });
    assert.equal(cached.outline?.revision, document.revision);
    const updated = await until(
      () => {
        const current = runtime.productOutline.current(docId);
        return current.revision > document.revision ? current : undefined;
      },
      () => runtime.snapshot().productOutlines,
    );
    assert.equal(outlineFeatures(updated.snapshot)[0].id, retainedId);
    assert.match(outlineFeatures(updated.snapshot)[0].summary, /七分钟/);

    await rename(docPath, docPath + "-unmounted");
    runtime.observeProjectOutlines([docId]);
    await until(
      () =>
        runtime.productOutline.current(docId).status === "stale" || undefined,
      () => runtime.productOutline.current(docId),
    );
    assert.deepEqual(
      runtime.productOutline.current(docId).snapshot,
      updated.snapshot,
    );
    await assert.rejects(
      runtime.command({ type: "resource.open", projectId: docId, href: brief }),
    );
    await rename(docPath + "-unmounted", docPath);
    await rm(brief);
    runtime.observeProjectOutlines([docId]);
    await until(
      () =>
        runtime.productOutline.current(docId).snapshot === null || undefined,
      () => runtime.productOutline.current(docId),
    );
    assert.equal(runtime.snapshot().runs.length, 0);
    assert.equal(runtime.snapshot().conversations.length, 0);
    assert.equal((await env.events()).length, 0);
  } finally {
    await env.close();
  }
});

test("completed work contributes actual delivery and reply references, while greetings and removed conversations stay out", async () => {
  const env = await setup(true, { automaticOutlines: true });
  try {
    const runtime = env.runtime;
    await env.mode("recorded-work");
    const greeting = await runtime.command({
      type: "conversation.start",
      projectId: env.projectId,
      text: "你好",
      commandId: randomUUID(),
    });
    await env.settled(greeting.runId!);
    assert.equal(runtime.productOutline.current(env.projectId).snapshot, null);
    const work = await runtime.command({
      type: "conversation.message",
      conversationId: greeting.conversationId!,
      text: "整理会议反馈",
      commandId: randomUUID(),
    });
    const run = await env.settled(work.runId!);
    const view = await env.ready();
    assert.equal(view.snapshot?.kind, "recap");
    const [entry] = outlineFeatures(view.snapshot);
    assert.equal(entry.title, "整理会议反馈");
    assert.equal(entry.summary, "会议结论是先试行一周。");
    assert.equal(outlineFeatures(view.snapshot).length, 1);
    const artifact = entry.references?.find((ref) => ref.kind === "resource");
    const response = entry.references?.find(
      (ref) => ref.kind === "conversation",
    );
    assert.equal(artifact?.path, run.artifacts?.[0].path);
    assert.equal(response?.runId, run.id);
    assert.ok(response?.itemId);
    const fromRecord = await runtime.command({
      type: "item.read",
      runId: response.runId,
      itemId: response.itemId,
    });
    assert.equal(fromRecord.item?.text, entry.summary);
    const delivery = await runtime.command({
      type: "resource.open",
      projectId: env.projectId,
      href: artifact!.path,
    });
    assert.equal(delivery.resource?.kind, "text");
    assert.equal(JSON.parse(delivery.resource.content).decision, "先试行一周");
    assert.equal(runtime.snapshot().runs.length, 2);
    assert.equal(runtime.snapshot().conversations.length, 1);
    await runtime.command({
      type: "conversation.delete",
      conversationId: greeting.conversationId!,
      commandId: randomUUID(),
    });
    await until(
      () =>
        runtime.productOutline.current(env.projectId).snapshot === null ||
        undefined,
      () => runtime.snapshot().productOutlines,
    );
    await assert.rejects(
      runtime.command({
        type: "item.read",
        runId: response.runId,
        itemId: response.itemId,
      }),
      /来源对话已删除/,
    );
  } finally {
    await env.close();
  }
});

test("software delivery preserves readable material during native analysis and keeps checks tied to the source version", async () => {
  const env = await setup(false, { automaticOutlines: true });
  try {
    const runtime = env.runtime;
    const initial = await env.ready();
    const barrier = path.join(env.directory, "hold-outline");
    await writeFile(barrier, "");
    await env.mode("software-delivery");
    const execution = await runtime.command({
      type: "conversation.start",
      projectId: env.projectId,
      text: "实现双倍计算",
      commandId: randomUUID(),
    });
    await env.settled(execution.runId!);
    const organizing = await until(
      () => {
        const state = runtime.productOutline.current(env.projectId);
        return state.job?.phase === "organizing" ? state : undefined;
      },
      () => runtime.snapshot().productOutlines,
    );
    assert.equal(organizing.status, "updating");
    assert.ok(organizing.revision > initial.revision);
    assert.ok(
      outlineFeatures(organizing.snapshot).some(
        (item) => item.title === "实现双倍计算",
      ),
    );
    await rm(barrier);
    const analyzed = await env.ready(runtime, organizing.revision);
    assert.ok(
      outlineFeatures(analyzed.snapshot).some((item) => item.id === "double"),
    );
    assert.ok(
      outlineFeatures(analyzed.snapshot).some(
        (item) => item.id === "work:" + execution.runId,
      ),
    );
    assert.equal(runtime.snapshot().runs.length, 1);

    await env.mode("standard");
    const checked = await runtime.command({
      type: "conversation.message",
      conversationId: execution.conversationId!,
      text: "outline-fixture-check",
      outlineContext: env.context(analyzed, "check"),
      commandId: randomUUID(),
    });
    await env.settled(checked.runId!);
    const verified = await env.ready(runtime, analyzed.revision);
    const reviewed = outlineFeatures(verified.snapshot).find(
      (item) => item.id === "double",
    )!;
    assert.equal(
      outlineReviewStatus(reviewed, verified.currentVersion),
      "passed",
    );

    // An external file version change cannot promote an earlier check to the new version.
    const note = path.join(env.projectPath, "说明.md");
    await writeFile(note, "# 使用范围\n\n这一轮增补了使用说明。\n");
    runtime.observeProjectOutlines([env.projectId]);
    const changed = await env.ready(runtime, verified.revision);
    assert.equal(changed.snapshot?.kind, "mixed");
    const retained = outlineFeatures(changed.snapshot).find(
      (item) => item.id === "double",
    )!;
    assert.equal(
      outlineReviewStatus(retained, changed.currentVersion),
      "stale",
    );
    assert.equal(retained.checks[0].sourceVersion, verified.currentVersion);
    assert.ok(
      outlineFeatures(changed.snapshot).some(
        (item) => item.title === "使用范围",
      ),
    );
    assert.equal(runtime.snapshot().runs.length, 2);
  } finally {
    await env.close();
  }
});
