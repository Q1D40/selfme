import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import type { RunView } from "../packages/contracts/src/contracts.ts";
import {
  outlineFeatures,
  outlineReviewStatus,
  type OutlineCheck,
  type OutlineContext,
  type OutlineFeature,
  type OutlineSnapshot,
  type ProjectOutlineView,
} from "../packages/contracts/src/product-outline.ts";

/** Real local Codex, core commands, SQLite and independent Node assertions.
 * No browser, desktop UI, fixture reports or direct ledger writes are used.
 * Run separately from other real-CLI smoke tasks. */
const execute = promisify(execFile);
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-product-outline-")),
);
const projectRoot = path.join(scratch, "field-notes");
const otherRoot = path.join(scratch, "other-project");
// Database and independent assertions must not enter the indexed project.
const database = path.join(scratch, "state", "selfme.sqlite");
const review = process.env.SELFME_REVIEW_DIR
  ? path.resolve(process.env.SELFME_REVIEW_DIR)
  : null;
const began = Date.now(),
  deadline = began + 16 * 60_000;
const checks: string[] = [];
let runtime: Runtime | null = null;
const options = {
  threadOptions: { sandbox: "workspace-write", approvalPolicy: "on-request" },
};
const log = (phase: string, data: Record<string, unknown> = {}) =>
  console.log(
    JSON.stringify({ phase, elapsedMs: Date.now() - began, ...data }),
  );
function checked(message: string) {
  checks.push(message);
  log("check", { message });
}
async function capture(name: string, data: unknown) {
  if (review)
    await writeFile(
      path.join(review, name + ".json"),
      JSON.stringify(data, null, 2),
    );
}
function app(): Runtime {
  assert.ok(runtime);
  return runtime;
}
async function inventory(
  directory: string,
  prefix = "",
): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(path.join(directory, prefix), {
    withFileTypes: true,
  })) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory())
      Object.assign(files, await inventory(directory, relative));
    else if (entry.isFile())
      files[relative] = createHash("sha256")
        .update(await readFile(path.join(directory, relative)))
        .digest("hex");
    else throw new Error("Unexpected non-regular project entry: " + relative);
  }
  return files;
}
async function readOutline(projectId: string): Promise<ProjectOutlineView> {
  const result = await app().command({ type: "outline.read", projectId });
  assert.ok(result.outline);
  assert.equal(result.outline.projectId, projectId);
  return result.outline;
}
async function refresh(
  projectId: string,
  expectedRevision: number,
  label: string,
): Promise<ProjectOutlineView> {
  const request = {
    type: "outline.refresh",
    projectId,
    expectedRevision,
    commandId: randomUUID(),
  };
  const start = await app().command(request);
  const duplicate = await app().command(request);
  assert.equal(
    start.outline?.job?.id,
    duplicate.outline?.job?.id,
    "An identical refresh command must not create another model job.",
  );
  return waitIndexed(projectId, expectedRevision, label);
}
async function waitIndexed(
  projectId: string,
  expectedRevision: number,
  label: string,
): Promise<ProjectOutlineView> {
  const phaseDeadline = Math.min(deadline, Date.now() + 4 * 60_000);
  let previous = "";
  while (Date.now() < phaseDeadline) {
    const state = app()
      .snapshot()
      .productOutlines?.find((item) => item.projectId === projectId);
    assert.ok(state, "Missing persisted project outline summary.");
    const signature = JSON.stringify([
      state.status,
      state.revision,
      state.job?.phase,
    ]);
    if (signature !== previous) {
      previous = signature;
      log("outline-progress", { label, ...state });
    }
    if (state.status === "failed") throw new Error(label + ": " + state.error);
    if (state.status === "ready" && state.revision > expectedRevision) {
      const full = await readOutline(projectId);
      assert.equal(
        full.status,
        "ready",
        label + " did not finish against the current source.",
      );
      assert.ok(full.revision > expectedRevision);
      assert.ok(full.snapshot);
      assert.equal(full.snapshot.sourceVersion, full.currentVersion);
      return full;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(
    label + " exceeded its four-minute phase or sixteen-minute total budget.",
  );
}
async function settled(runId: string, label: string): Promise<RunView> {
  const phaseDeadline = Math.min(deadline, Date.now() + 4 * 60_000);
  let previous = "";
  while (Date.now() < phaseDeadline) {
    const run = app()
      .snapshot()
      .runs.find((item) => item.id === runId);
    assert.ok(run);
    const signature = JSON.stringify([
      run.status,
      run.itemCount,
      run.activity.label,
    ]);
    if (signature !== previous) {
      previous = signature;
      log("run-progress", {
        label,
        runId,
        status: run.status,
        items: run.itemCount,
        activity: run.activity.label,
      });
    }
    if (run.prompts.length)
      throw new Error(
        "Unexpected approval; no permission was widened: " +
          JSON.stringify(
            run.prompts.map(({ title, summary, command, cwd }) => ({
              title,
              summary,
              command,
              cwd,
            })),
          ),
      );
    if (run.status === "completed") return run;
    if (
      ["failed", "recoverable", "paused", "awaiting_input"].includes(run.status)
    )
      throw new Error(
        label + ": " + run.status + ": " + (run.error || run.summary),
      );
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(
    label + " exceeded its four-minute phase or sixteen-minute total budget.",
  );
}
function feature(
  view: ProjectOutlineView,
  module: "search" | "export",
): OutlineFeature {
  const matches = outlineFeatures(view.snapshot).filter((item) =>
    item.evidence.some(
      (source) => path.basename(source.path) === module + ".mjs",
    ),
  );
  assert.equal(
    matches.length,
    1,
    "Real source indexing must retain a separate, unambiguous " +
      module +
      " capability.",
  );
  return matches[0]!;
}
function context(
  view: ProjectOutlineView,
  item: OutlineFeature,
  action: OutlineContext["action"],
): OutlineContext {
  return {
    schema: 1,
    projectId: view.projectId,
    revision: view.revision,
    featureId: item.id,
    action,
  };
}
function assertRetainedCheck(projectId: string, expected: OutlineCheck) {
  // Read-only persistence verification; the model cannot write this evidence.
  const row = app()
    .store.db.prepare("SELECT data FROM project_outlines WHERE project_id=?")
    .get(projectId);
  assert.equal(typeof row?.data, "string");
  const history = JSON.parse(row!.data as string).history as OutlineSnapshot[];
  assert.ok(
    history.some((snapshot) =>
      outlineFeatures(snapshot).some((item) =>
        item.checks.some(
          (check) => JSON.stringify(check) === JSON.stringify(expected),
        ),
      ),
    ),
    "A same-contract recheck must retain the original failed check and evidence in historical snapshots.",
  );
}
async function independent(expectSearchPass: boolean) {
  const file = path.join(scratch, "independent-contract.mjs");
  await writeFile(
    file,
    [
      "import assert from 'node:assert/strict';",
      "const {searchNotes}=await import(" +
        JSON.stringify(
          pathToFileURL(path.join(projectRoot, "src/search.mjs")).href,
        ) +
        ");",
      "const {exportNotes}=await import(" +
        JSON.stringify(
          pathToFileURL(path.join(projectRoot, "src/export.mjs")).href,
        ) +
        ");",
      "const notes=[{id:'a',title:'Course',body:'Mathematics IDEA'},{id:'b',title:'Reading',body:'A quiet walk'}];",
      "const before=JSON.stringify(notes);",
      "assert.deepEqual(JSON.parse(exportNotes(notes,[notes[0]])),{version:1,notes:[notes[0]]},'Unselected export behavior must remain unchanged');",
      "assert.deepEqual(searchNotes(notes,' idea ').map(n=>n.id),['a']);",
      "assert.deepEqual(searchNotes(notes,' READ ').map(n=>n.id),['b']);",
      "assert.deepEqual(searchNotes(notes,''),notes);",
      "assert.deepEqual(searchNotes(notes,'missing'),[]);",
      "assert.equal(JSON.stringify(notes),before);",
      "console.log('independent-outline-contract-passed');",
    ].join("\n"),
  );
  try {
    const result = await execute(process.execPath, [file], {
      cwd: projectRoot,
      timeout: 15_000,
    });
    assert.equal(
      expectSearchPass,
      true,
      "The seeded search defect unexpectedly passed.",
    );
    assert.match(result.stdout, /independent-outline-contract-passed/);
    return { passed: true, output: result.stdout };
  } catch (cause) {
    if (expectSearchPass) throw cause;
    const failure = cause as { code?: unknown; stderr?: string };
    assert.equal(
      failure.code,
      1,
      "Expected an assertion failure, not an unavailable execution environment.",
    );
    assert.match(failure.stderr ?? "", /AssertionError/);
    return { passed: false, output: failure.stderr };
  }
}
async function seed() {
  await mkdir(path.join(projectRoot, "src"), { recursive: true });
  await mkdir(path.join(projectRoot, "tests"));
  await mkdir(otherRoot);
  const files: Record<string, string> = {
    "AGENTS.md":
      "# Isolated functional outline check\nWork only in this project. No network, installs, browser or desktop actions, CDP, Playwright, service process, deployment or Git creation. Node tests are sufficient. Source indexing is read-only. Search and complete backup are independent product capabilities implemented in separate modules. A selected search repair authorizes src/search.mjs only; do not change any tests, requirements, data, documentation or export implementation. Do not fix another failing capability without separate authorization. Do not invent interactions or passed checks.\n",
    "README.md":
      "# Field Notes\nA pre-existing local notebook library with two independently implemented product capabilities.\n\n## Keyword search\nsearchNotes(notes, query) in src/search.mjs searches title and body, ignores case and surrounding query whitespace, returns every note for an empty query, and preserves its input. Run node --test tests/search.test.mjs to check this capability.\n\n## Complete JSON backup\nexportNotes(allNotes, visibleNotes) in src/export.mjs should serialize {version:1,notes:allNotes}, regardless of the current filter. Run node --test tests/export.test.mjs. The implementation currently exists, but source inspection alone is not a passing test.\n",
    "package.json":
      JSON.stringify(
        {
          name: "field-notes",
          private: true,
          type: "module",
          scripts: { test: "node --test" },
        },
        null,
        2,
      ) + "\n",
    "src/search.mjs":
      "export function searchNotes(notes, query) { return notes.filter(note => note.title.includes(query)); }\n",
    "src/export.mjs":
      "export function exportNotes(allNotes, visibleNotes) { return JSON.stringify({version:1,notes:visibleNotes}); }\n",
    "tests/search.test.mjs":
      [
        "import {test} from 'node:test'; import assert from 'node:assert/strict';",
        "import {searchNotes} from '../src/search.mjs';",
        "const notes=[{id:'a',title:'Course',body:'Mathematics IDEA'},{id:'b',title:'Reading',body:'A quiet walk'}];",
        "test('searches body, ignoring query case and surrounding whitespace',()=>assert.deepEqual(searchNotes(notes,' idea ').map(n=>n.id),['a']));",
        "test('searches title ignoring case and whitespace',()=>assert.deepEqual(searchNotes(notes,' READ ').map(n=>n.id),['b']));",
        "test('empty query preserves all notes and input',()=>{const before=JSON.stringify(notes);assert.deepEqual(searchNotes(notes,''),notes);assert.equal(JSON.stringify(notes),before)});",
      ].join("\n") + "\n",
    "tests/export.test.mjs":
      "import {test} from 'node:test'; import assert from 'node:assert/strict'; import {exportNotes} from '../src/export.mjs'; test('backup contains every note regardless of the current filter',()=>{const all=[{id:'a'},{id:'b'}];assert.deepEqual(JSON.parse(exportNotes(all,[all[0]])),{version:1,notes:all})});\n",
  };
  for (const [name, content] of Object.entries(files))
    await writeFile(path.join(projectRoot, name), content);
  await writeFile(
    path.join(otherRoot, "README.md"),
    "# Other project\nIndependent scope. No changes requested.\n",
  );
}

try {
  if (review) await mkdir(review, { recursive: true });
  await seed();
  const baseline = await inventory(projectRoot),
    otherBaseline = await inventory(otherRoot);
  await independent(false);
  runtime = new Runtime(new Store(database), options);
  await runtime.connect();
  assert.equal(runtime.snapshot().tool.status, "ready");
  log("connected", { tool: runtime.snapshot().tool, scratch, review });
  const added = await runtime.command({
    type: "project.add",
    path: projectRoot,
  });
  const other = await runtime.command({ type: "project.add", path: otherRoot });
  assert.ok(added.projectId && other.projectId);
  const projectId = added.projectId,
    otherId = other.projectId;
  const empty = await readOutline(projectId);
  assert.equal(empty.status, "empty");
  assert.equal(empty.snapshot, null);
  assert.equal(runtime.snapshot().conversations.length, 0);
  assert.equal(runtime.snapshot().runs.length, 0);

  const indexed = await refresh(
    projectId,
    empty.revision,
    "initial-read-only-index",
  );
  assert.equal(
    runtime.snapshot().conversations.length,
    0,
    "Project indexing must not create an empty conversation.",
  );
  assert.equal(
    runtime.snapshot().runs.length,
    0,
    "Project indexing must not appear as conversation work.",
  );
  assert.deepEqual(await inventory(projectRoot), baseline);
  assert.deepEqual(await inventory(otherRoot), otherBaseline);
  for (const item of outlineFeatures(indexed.snapshot)) {
    assert.equal(
      outlineReviewStatus(item, indexed.currentVersion),
      "pending",
      "Source inspection cannot become a passed or failed functional check.",
    );
    for (const evidence of item.evidence) {
      assert.ok(evidence.path.startsWith(projectRoot + path.sep));
      assert.ok(
        (await readFile(evidence.path, "utf8")).includes(evidence.content),
        "Source evidence must be a verbatim excerpt from a real indexed file.",
      );
    }
  }
  const search = feature(indexed, "search"),
    backup = feature(indexed, "export");
  assert.notEqual(search.id, backup.id);
  await capture("initial-outline", indexed);
  checked(
    "Read-only indexing creates a real project outline without a Conversation/Run, source changes or invented passing checks.",
  );

  const originalEvidence = search.evidence[0]!;
  const source = await runtime.command({
    type: "outline.source",
    projectId,
    expectedRevision: indexed.revision,
    featureId: search.id,
    evidenceIndex: 0,
  });
  assert.equal(source.resource?.kind, "text");
  if (source.resource?.kind !== "text")
    throw new Error("Expected source evidence in the text reader.");
  assert.equal(source.resource.path, originalEvidence.path);
  // The reader opens the retained file and highlights the verbatim evidence.
  const originalFile = await readFile(originalEvidence.path, "utf8");
  const preview = source.resource.source;
  assert.equal(source.resource.content, originalFile);
  assert.equal(preview?.sourceVersion, indexed.currentVersion);
  assert.equal(preview?.projectId, projectId);
  assert.equal(preview?.excerpt, false);
  const offset = originalFile.indexOf(originalEvidence.content);
  assert.ok(offset >= 0);
  const startLine = originalFile.slice(0, offset).split("\n").length;
  assert.deepEqual(preview?.range, {
    startLine,
    endLine: startLine + originalEvidence.content.split("\n").length - 1,
  });
  const beforeRejected = runtime.snapshot();
  await assert.rejects(
    runtime.command({
      type: "conversation.start",
      projectId: otherId,
      text: "Explain this feature without changing files.",
      outlineContext: context(indexed, search, "explain"),
      commandId: randomUUID(),
    }),
    /项目/,
  );
  await assert.rejects(
    runtime.command({
      type: "outline.source",
      projectId: otherId,
      expectedRevision: indexed.revision,
      featureId: search.id,
      evidenceIndex: 0,
    }),
  );
  assert.equal(
    runtime.snapshot().conversations.length,
    beforeRejected.conversations.length,
  );
  assert.equal(runtime.snapshot().runs.length, beforeRejected.runs.length);
  checked(
    "Source reading preserves exact evidence; foreign-project context/source requests are rejected without creating work.",
  );

  const request = await runtime.command({
    type: "conversation.start",
    projectId,
    commandId: randomUUID(),
    outlineContext: context(indexed, search, "check"),
    text: "Check only the associated keyword-search capability. Do not edit any files or run the export test. First read selfme_outline_check_state. Execute node --test tests/search.test.mjs, then read check_state again and submit exactly one actual search-contract result with id search-contract using selfme_outline_check_report, its actual basisRevision, basisRunRevision, latest sourceVersion and a verbatim quote from this turn's actual test output. An assertion failure is the feature's failed check; an unavailable environment is unavailable, not failed. Do not repair or suggest implementing extra features. Finish with selfme_handoff when the check report is accepted.",
  });
  assert.ok(request.runId && request.conversationId);
  const checkedRun = await settled(request.runId, "check-current-search");
  assert.equal(checkedRun.outlineContext?.featureId, search.id);
  const found = await readOutline(projectId),
    failedFeature = feature(found, "search");
  assert.equal(
    outlineReviewStatus(failedFeature, found.currentVersion),
    "issues",
  );
  const failedCheck = failedFeature.checks.find(
    (item) => item.id === "search-contract" && item.status === "failed",
  );
  assert.ok(failedCheck);
  assert.ok(
    failedCheck?.evidence.some(
      (evidence) =>
        evidence.runId === checkedRun.id &&
        evidence.kind === "test" &&
        evidence.record?.exitCode === 1,
    ),
  );
  assert.equal(
    outlineReviewStatus(feature(found, "export"), found.currentVersion),
    "pending",
  );
  assert.deepEqual(await inventory(projectRoot), baseline);
  await capture("failed-check", { outline: found, run: checkedRun });
  checked(
    "An actual failing Node test records a scoped failed check, while the unexecuted backup remains pending and files remain unchanged.",
  );

  const fixed = await runtime.command({
    type: "conversation.message",
    conversationId: request.conversationId,
    commandId: randomUUID(),
    outlineContext: context(found, failedFeature, "modify"),
    text: "Repair only the associated keyword-search capability in src/search.mjs according to its existing README contract. Do not change any tests, requirements, backup code, package files or other files. Execute node --test tests/search.test.mjs. Read selfme_outline_check_state after the repair to obtain its actual basisRevision, basisRunRevision and new sourceVersion. Recheck the SAME search-contract check ID with the original acceptance contract, and submit its current result using actual current-turn test evidence via selfme_outline_check_report. The same stable check ID supersedes its current result while SelfMe preserves the original failed evidence in historical snapshots; do not invent a different check ID for the same contract. Do not run or repair export. Finish with selfme_handoff after the report is accepted. No browser, network, service, install or deployment.",
  });
  assert.ok(fixed.runId);
  const fixedRun = await settled(fixed.runId, "repair-selected-search");
  assert.equal(
    fixedRun.threadId,
    checkedRun.threadId,
    "The same conversation must resume its existing native CLI thread.",
  );
  const repairedFiles = await inventory(projectRoot);
  assert.deepEqual(Object.keys(repairedFiles), Object.keys(baseline));
  for (const [file, hash] of Object.entries(baseline)) {
    if (file === "src/search.mjs") assert.notEqual(repairedFiles[file], hash);
    else
      assert.equal(
        repairedFiles[file],
        hash,
        "Unauthorized file changed: " + file,
      );
  }
  const independentResult = await independent(true);
  const changed = await readOutline(projectId);
  assert.notEqual(changed.currentVersion, indexed.currentVersion);
  if (changed.snapshot?.sourceVersion !== changed.currentVersion)
    assert.ok(
      ["stale", "updating"].includes(changed.status),
      "A source snapshot remains historical until actual reindexing finishes.",
    );
  assertRetainedCheck(projectId, failedCheck);
  assert.ok(
    feature(changed, "search").checks.some(
      (item) =>
        item.id === "search-contract" &&
        item.status === "passed" &&
        item.sourceVersion === changed.currentVersion &&
        item.evidence.some(
          (evidence) =>
            evidence.runId === fixedRun.id &&
            evidence.kind === "test" &&
            evidence.record?.exitCode === 0,
        ),
    ),
  );
  checked(
    "Only the selected source module changed; independent assertions verify search and preserve the unselected backup behavior. Prior failed evidence remains immutable.",
  );

  const updated = await waitIndexed(
    projectId,
    found.revision,
    "automatic-reindex-repaired-source",
  );
  assert.equal(
    feature(updated, "search").id,
    search.id,
    "Reindexing must retain the existing capability ID.",
  );
  assert.equal(feature(updated, "export").id, backup.id);
  assert.equal(
    outlineReviewStatus(feature(updated, "search"), updated.currentVersion),
    "passed",
  );
  assert.equal(
    outlineReviewStatus(feature(updated, "export"), updated.currentVersion),
    "pending",
  );
  assertRetainedCheck(projectId, failedCheck);
  assert.deepEqual(await inventory(projectRoot), repairedFiles);
  await capture("completed-outline", {
    outline: updated,
    run: fixedRun,
    independentResult,
  });
  checked(
    "Reindexing uses the actual new source version, retains feature IDs and old evidence, and exposes only genuinely checked scope as passed.",
  );

  // An external source change invalidates the current check without changing its record.
  await writeFile(
    path.join(projectRoot, "src/search.mjs"),
    (await readFile(path.join(projectRoot, "src/search.mjs"), "utf8")) +
      "\n// External source revision used to verify stale checks.\n",
  );
  const stale = await readOutline(projectId);
  assert.equal(stale.status, "stale");
  assert.equal(
    outlineReviewStatus(feature(stale, "search"), stale.currentVersion),
    "stale",
  );
  assert.equal(
    outlineReviewStatus(feature(stale, "export"), stale.currentVersion),
    "pending",
    "A never-checked capability stays pending after a source change.",
  );
  const beforeRestart = runtime.snapshot();
  await runtime.close();
  runtime = new Runtime(new Store(database), options);
  const reopened = await readOutline(projectId);
  assert.deepEqual(reopened.snapshot, stale.snapshot);
  assertRetainedCheck(projectId, failedCheck);
  assert.equal(reopened.currentVersion, stale.currentVersion);
  assert.equal(
    runtime.snapshot().conversations.length,
    beforeRestart.conversations.length,
  );
  assert.equal(runtime.snapshot().runs.length, beforeRestart.runs.length);
  assert.equal(
    runtime
      .snapshot()
      .productOutlines?.find((item) => item.projectId === projectId)?.job,
    undefined,
  );
  assert.deepEqual(await inventory(otherRoot), otherBaseline);
  await capture("reopened-stale-outline", reopened);
  checked(
    "External source changes require recheck; SQLite reopen retains current and historical evidence without creating work or replaying a model job.",
  );
  log("verified", {
    checks,
    projectId,
    searchId: search.id,
    backupId: backup.id,
    revision: reopened.revision,
    sourceVersion: reopened.currentVersion,
    toolVersion: beforeRestart.tool.version,
    scope:
      "Real core/CLI, file hashes, SQLite and independent Node checks; no UI or browser acceptance.",
  });
} catch (cause) {
  await capture("failure", {
    error: cause instanceof Error ? cause.stack : String(cause),
    snapshot: runtime?.snapshot(),
  });
  log("failed", {
    error: cause instanceof Error ? cause.message : String(cause),
  });
  throw cause;
} finally {
  await runtime?.close();
  if (!review) await rm(scratch, { recursive: true, force: true });
  log(review ? "retained-for-review" : "cleaned", { scratch, review });
}
