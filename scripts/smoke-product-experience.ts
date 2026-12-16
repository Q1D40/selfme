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
import {
  outlineFeatures,
  outlineReviewStatus,
} from "../packages/contracts/src/product-outline.ts";
import type {
  Artifact,
  ExperienceState,
  RunView,
} from "../packages/contracts/src/contracts.ts";

/** Actual Codex/core exercise in an owned temporary project. HTTP and Node
 * checks are genuine observations; this script never claims browser clicks. */
const execute = promisify(execFile);
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-product-experience-")),
);
const project = path.join(scratch, "field-notes");
const database = path.join(scratch, "state", "selfme.sqlite");
const review = process.env.SELFME_REVIEW_DIR
  ? path.resolve(process.env.SELFME_REVIEW_DIR)
  : null;
const startedAt = Date.now();
const withOutline = process.argv.includes("--outline-linkage");
const totalDeadline = startedAt + 16 * 60_000;
const checks: string[] = [];
const aliasChecks: {
  artifactId: string;
  added: string[];
  currentUrl: string;
  headStatus: number;
}[] = [];
let runtime: Runtime | null = null;
const options = {
  threadOptions: { sandbox: "workspace-write", approvalPolicy: "on-request" },
};
const log = (phase: string, details: Record<string, unknown> = {}) =>
  console.log(
    JSON.stringify({ phase, elapsedMs: Date.now() - startedAt, ...details }),
  );
function checked(message: string) {
  checks.push(message);
  log("check", { message });
}
async function capture(name: string, value: unknown) {
  if (review)
    await writeFile(
      path.join(review, name + ".json"),
      JSON.stringify(value, null, 2),
    );
}
function current(id: string): RunView {
  const run = runtime?.snapshot().runs.find((value) => value.id === id);
  assert.ok(run, "The actual work disappeared from persistent state.");
  return run;
}
function experience(run: RunView): ExperienceState {
  assert.ok(run.experience, "Missing structured experience state.");
  return run.experience;
}
async function waitFor(
  id: string,
  label: string,
  done: (run: RunView) => boolean,
): Promise<RunView> {
  let signature = "";
  let previousPhase = "";
  let phaseDeadline = Math.min(Date.now() + 3 * 60_000, totalDeadline);
  while (Date.now() < Math.min(phaseDeadline, totalDeadline)) {
    const run = current(id);
    const phase = run.experience?.phase ?? "source";
    if (phase !== previousPhase) {
      previousPhase = phase;
      phaseDeadline = Math.min(Date.now() + 3 * 60_000, totalDeadline);
    }
    const next = JSON.stringify([
      run.status,
      run.experience?.status,
      phase,
      run.itemCount,
      run.activity.label,
    ]);
    if (next !== signature) {
      signature = next;
      log("progress", {
        label,
        runId: id,
        status: run.status,
        experienceStatus: run.experience?.status,
        experiencePhase: phase,
        items: run.itemCount,
        activity: run.activity.label,
      });
    }
    // No approval is silently accepted, including additional file/network scope.
    if (run.prompts.length)
      throw new Error(
        "Unexpected approval; no permission widened: " +
          JSON.stringify(
            run.prompts.map(({ kind, title, summary, command, cwd }) => ({
              kind,
              title,
              summary,
              command,
              cwd,
            })),
          ),
      );
    if (done(run)) return run;
    if (
      ["failed", "paused", "recoverable", "awaiting_input"].includes(run.status)
    )
      throw new Error(`${label}: ${run.status}: ${run.error || run.summary}`);
    if (
      run.experience &&
      ["failed", "paused", "deferred"].includes(run.experience.status)
    )
      throw new Error(
        `${label}: experience ${run.experience.status}: ${run.experience.failure || run.experience.summary}`,
      );
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(
    `${label} exceeded its three-minute phase or sixteen-minute total budget.`,
  );
}
async function inventory(
  root: string,
  prefix = "",
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(path.join(root, prefix), {
    withFileTypes: true,
  })) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory())
      Object.assign(result, await inventory(root, relative));
    else if (entry.isFile())
      result[relative] = createHash("sha256")
        .update(await readFile(path.join(root, relative)))
        .digest("hex");
  }
  return result;
}
const receipts = (values?: Artifact[]) =>
  values?.map(({ previewService: _, previewUrls: _urls, ...item }) => item);
async function assertSourceReceipt(source: RunView, checkLive = true) {
  const actual = current(source.id).artifacts;
  assert.deepEqual(receipts(actual), receipts(source.artifacts));
  for (const original of source.artifacts ?? []) {
    const next = actual?.find((artifact) => artifact.id === original.id);
    assert.ok(next);
    const oldUrls = original.previewUrls ?? [],
      nextUrls = next.previewUrls ?? [];
    assert.deepEqual(
      nextUrls.slice(0, oldUrls.length),
      oldUrls,
      "Preview transport history may only append: never replace, remove or reorder a prior URL.",
    );
    const added = nextUrls.slice(oldUrls.length);
    if (added.length && checkLive) {
      assert.equal(next.kind, "preview");
      assert.equal(next.previewService?.state, "running");
      const currentUrl = next.previewService!.url;
      assert.ok(
        added.includes(currentUrl),
        "New aliases must include the actual current managed preview URL.",
      );
      const response = await fetch(currentUrl, {
        method: "HEAD",
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(
        response.status,
        200,
        "A newly recorded current alias must serve the actual artifact.",
      );
      aliasChecks.push({
        artifactId: original.id,
        added,
        currentUrl,
        headStatus: response.status,
      });
    }
  }
}
async function independent(kind: "search" | "export", expectPass: boolean) {
  const script = path.join(scratch, `independent-${kind}.mjs`);
  const content =
    kind === "search"
      ? `const {searchNotes}=await import(${JSON.stringify(pathToFileURL(path.join(project, "src/search.mjs")).href)});
assert.deepEqual(searchNotes(notes,' idea ').map(n=>n.id),['a']);
assert.deepEqual(searchNotes(notes,' READ ').map(n=>n.id),['b']);
assert.deepEqual(searchNotes(notes,'').map(n=>n.id),['a','b']);
assert.deepEqual(searchNotes(notes,'missing'),[]);`
      : `const {exportNotes}=await import(${JSON.stringify(pathToFileURL(path.join(project, "src/export.mjs")).href)});
const visible=[notes[0]],empty=[],visibleBefore=JSON.stringify(visible);
assert.deepEqual(JSON.parse(exportNotes(notes,visible)),{version:1,notes});
assert.deepEqual(JSON.parse(exportNotes(notes,empty)),{version:1,notes});
assert.equal(JSON.stringify(visible),visibleBefore);assert.deepEqual(empty,[]);`;
  await writeFile(
    script,
    `import assert from 'node:assert/strict';
const notes=[{id:'a',title:'课程规划',body:'Mathematics IDEA'},{id:'b',title:'Reading',body:'A quiet walk'}];
const before=JSON.stringify(notes);
${content}
assert.equal(JSON.stringify(notes),before);
console.log('independent-${kind}-contract-passed');
`,
  );
  try {
    const result = await execute(process.execPath, [script], {
      cwd: project,
      timeout: 15_000,
    });
    assert.equal(
      expectPass,
      true,
      `The seeded ${kind} defect unexpectedly passed independent checks.`,
    );
    assert.ok(result.stdout.includes(`independent-${kind}-contract-passed`));
    return { passed: true, output: result.stdout };
  } catch (cause) {
    if (expectPass) throw cause;
    const failure = cause as { code?: unknown; stderr?: string };
    assert.equal(
      failure.code,
      1,
      "The defect must fail an assertion, not fail to execute.",
    );
    assert.match(failure.stderr ?? "", /AssertionError/);
    return { passed: false, output: failure.stderr };
  }
}
async function seed() {
  await mkdir(path.join(project, "src"), { recursive: true });
  await mkdir(path.join(project, "tests"));
  const files: Record<string, string> = {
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
    "AGENTS.md":
      "# Isolated product-experience check\n\nWork only in this project. No network, installs, deployment, remote resources, Git repository creation, browser automation, CDP, Playwright, Computer Use or desktop actions. Node read-only checks and managed static HTML are sufficient. Do not claim browser interaction. Search and export are independent contracts in separate files. Repair only the explicitly selected finding; a different failing test is not authorization to fix that other feature. Existing acceptance tests are sufficient: do not change tests, requirements, shared data, HTML or other project files as part of a module repair. No additional features, refactors or files.\n",
    "README.md":
      "# Field Notes\n\nA local dependency-free notebook. It imports src/data.mjs, src/search.mjs and src/export.mjs.\n\n## Existing search contract\n\nsearchNotes(notes, query) searches title and body, ignores case and surrounding query whitespace, returns all notes for an empty query, and leaves input unchanged. Run node --test tests/search.test.mjs.\n\n## Existing complete-backup contract\n\nexportNotes(allNotes, visibleNotes) returns JSON text with {version:1, notes:allNotes}, regardless of the currently filtered visibleNotes, and leaves both inputs unchanged. Run node --test tests/export.test.mjs. The backup must not omit notes outside the current filter.\n\nThe contracts are independent. A selected search repair must not change export, or the reverse. Run individual tests while another known issue is intentionally unselected. No new features are requested.\n",
    "src/data.mjs":
      "export const notes=[{id:'course',title:'课程规划',body:'Mathematics IDEA'},{id:'walk',title:'Reading',body:'A quiet walk'}];\n",
    "src/search.mjs":
      "export function searchNotes(items,query){const normalized=query.trim().toLowerCase();return items.filter(note=>note.title.toLowerCase().includes(normalized));}\n",
    "src/export.mjs":
      "export function exportNotes(allNotes,visibleNotes){return JSON.stringify({version:1,notes:visibleNotes});}\n",
    "tests/search.test.mjs":
      "import {test} from 'node:test';\nimport assert from 'node:assert/strict';\nimport {searchNotes} from '../src/search.mjs';\nimport {notes} from '../src/data.mjs';\ntest('search finds note body ignoring case and surrounding whitespace',()=>assert.deepEqual(searchNotes(notes,' idea ').map(n=>n.id),['course']));\ntest('title search ignores case and surrounding whitespace',()=>assert.deepEqual(searchNotes(notes,' READ ').map(n=>n.id),['walk']));\ntest('empty search preserves all notes',()=>assert.deepEqual(searchNotes(notes,''),notes));\n",
    "tests/export.test.mjs":
      "import {test} from 'node:test';\nimport assert from 'node:assert/strict';\nimport {exportNotes} from '../src/export.mjs';\nimport {notes} from '../src/data.mjs';\ntest('backup contains every note regardless of active filter',()=>assert.deepEqual(JSON.parse(exportNotes(notes,[notes[0]])),{version:1,notes}));\n",
    "index.html":
      "<!doctype html><html lang='en'><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Field Notes</title><style>body{font:16px system-ui;background:#151918;color:#edf3ee;max-width:720px;margin:60px auto;padding:24px}input{padding:12px;width:95%}article{padding:14px 0;border-bottom:1px solid #37483c}pre{white-space:pre-wrap}</style><h1>Field Notes</h1><p>Search title and body. Complete backup always includes every note.</p><label for='search'>Search notes</label><input id='search' placeholder='Try IDEA'><section id='notes'></section><button id='export'>Show complete JSON backup</button><pre id='backup'></pre><script type='module'>import{notes}from'./src/data.mjs';import{searchNotes}from'./src/search.mjs';import{exportNotes}from'./src/export.mjs';const input=document.querySelector('#search'),list=document.querySelector('#notes');function render(){list.replaceChildren(...searchNotes(notes,input.value).map(note=>{const row=document.createElement('article');const title=document.createElement('h2');title.textContent=note.title;const body=document.createElement('p');body.textContent=note.body;row.append(title,body);return row;}));}document.querySelector('#export').onclick=()=>document.querySelector('#backup').textContent=exportNotes(notes,searchNotes(notes,input.value));input.addEventListener('input',render);render();</script></html>\n",
  };
  for (const [name, content] of Object.entries(files))
    await writeFile(path.join(project, name), content);
}
function changedFiles(
  before: Record<string, string>,
  after: Record<string, string>,
) {
  return Object.keys({ ...before, ...after })
    .filter((name) => before[name] !== after[name])
    .sort();
}
function assertSession(source: RunView) {
  assert.ok(runtime);
  assert.equal(current(source.id).threadId, source.threadId);
  assert.equal(
    runtime.store.conversation(source.conversationId!).threadId,
    source.threadId,
    "Experience phases must not replace the ordinary conversation's native session.",
  );
}
function assertEvidence(run: RunView) {
  assert.ok(runtime);
  const records = runtime.store.items(run.id, true);
  for (const finding of experience(run).findings.filter((f) =>
    f.originRunIds.includes(run.id),
  )) {
    assert.ok(finding.evidence.length);
    for (const evidence of finding.evidence) {
      assert.equal(evidence.runId, run.id);
      assert.ok(
        records.some((item) => item.id === evidence.itemId),
        "Evidence must resolve to an actual native record.",
      );
    }
  }
  return records;
}

try {
  if (review) await mkdir(review, { recursive: true });
  await seed();
  const baseline = await inventory(project);
  await independent("search", false);
  await independent("export", false);
  checked(
    "Independent execution reproduces separate search and backup defects in different modules.",
  );
  runtime = new Runtime(new Store(database), options);
  await runtime.connect();
  assert.equal(runtime.snapshot().tool.status, "ready");
  log("connected", { tool: runtime.snapshot().tool, scratch, review });
  const added = await runtime.command({ type: "project.add", path: project });
  const sourceStart = await runtime.command({
    type: "conversation.start",
    projectId: added.projectId!,
    commandId: randomUUID(),
    text: "This is a pre-existing isolated notebook. Do not inspect or fix its behavior yet. Do not edit any files or run tests in this registration-only task. Use selfme_present to register existing index.html as kind preview titled Field Notes, then selfme_handoff finish. No browser, network, install, server process, deployment or new repository. The managed SelfMe preview hosts this existing HTML. Finish immediately after registration.",
  });
  assert.ok(sourceStart.runId);
  const source = await waitFor(
    sourceStart.runId,
    "register",
    (run) => run.status === "completed",
  );
  const artifact = source.artifacts?.find((item) => item.kind === "preview");
  assert.ok(artifact);
  assert.deepEqual(await inventory(project), baseline);
  const opened = await runtime.command({
    type: "artifact.open",
    runId: source.id,
    artifactId: artifact.id,
  });
  if (opened.resource?.kind !== "web")
    throw new Error("Managed preview missing.");
  const html = await fetch(opened.resource.url, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(html.status, 200);
  assert.match(await html.text(), /Field Notes/);
  checked(
    "Actual CLI registered the existing artifact; independent HTTP GET returns its real HTML.",
  );
  if (withOutline) {
    const service = runtime.productOutline,
      job = await service.begin(added.projectId!);
    service.attach(job.id, "fixture-source-index", "fixture-source-read");
    const features = await Promise.all(
      ["search", "export"].map(async (key) => ({
        id: key + "-notes",
        title: key === "search" ? "Search notes" : "Complete JSON backup",
        summary:
          key === "search"
            ? "Search title and body with a normalized query."
            : "Export every note regardless of current filtering.",
        behavior: [
          key === "search"
            ? "Title/body match; blank query restores all notes."
            : "A JSON string containing all original notes.",
        ],
        limits: [],
        evidence: [
          {
            path: path.join(project, `src/${key}.mjs`),
            label: "Existing implementation",
            content: await readFile(
              path.join(project, `src/${key}.mjs`),
              "utf8",
            ),
          },
        ],
        checks: [
          {
            id: key + "-contract",
            label:
              key === "search"
                ? "Title and body search contract"
                : "Complete backup contract",
            status: "unverified",
            expected: "Existing README acceptance contract",
            observed: "Not yet checked",
            evidence: [],
          },
          {
            id: key + "-other-obligation",
            label: "Other UI paths",
            status: "unverified",
            expected: "Separate actual UI verification",
            observed: "Not checked by the Node contract",
            evidence: [],
          },
        ],
        relatedIds: [],
      })),
    );
    service.stage(job.id, "fixture-source-read", {
      token: job.token,
      basisRevision: job.basisRevision,
      sourceVersion: job.sourceVersion,
      summary: "Existing notebook capabilities",
      groups: [{ id: "notes", title: "Notes", features }],
    });
    await service.complete(job.id, "fixture-source-read");
    checked(
      "An exact source-backed outline is available to the real CLI; all existing obligations remain unverified.",
    );
  }
  const started = await runtime.command({
    type: "experience.start",
    runId: source.id,
    artifactId: artifact.id,
    mode: "confirm",
    commandId: randomUUID(),
  });
  assert.ok(started.runId);
  const reviewed = await waitFor(
    started.runId,
    "discover-two-issues",
    (run) => run.experience?.status === "review",
  );
  const discovery = experience(reviewed);
  assert.equal(discovery.mode, "confirm");
  assert.equal(discovery.phase, "discover");
  assert.equal(discovery.authorization, undefined);
  assert.equal(reviewed.access?.sandbox, "read-only");
  assert.ok(reviewed.threadId && source.threadId);
  assert.notEqual(reviewed.threadId, source.threadId);
  const findings = discovery.findings.filter(
    (f) => f.kind === "reproduced" && f.status === "open",
  );
  assert.equal(
    findings.length,
    2,
    "The independent search and backup defects must produce two separately selectable findings.",
  );
  const search = findings.find(
    (f) => /search/i.test(f.key) && !/(?:export|backup)/i.test(f.key),
  );
  const backup = findings.find(
    (f) => /(?:export|backup)/i.test(f.key) && f.id !== search?.id,
  );
  assert.ok(
    search && backup,
    "Real reports must distinguish search from complete backup without the test inventing finding keys.",
  );
  if (withOutline) {
    assert.ok(
      search.featureIds?.includes("search-notes"),
      "Actual CLI must relate search to the supplied existing function ID.",
    );
    assert.ok(
      backup.featureIds?.includes("export-notes"),
      "Actual CLI must relate backup to the supplied existing function ID.",
    );
    assert.ok(search.observedSourceVersion && backup.observedSourceVersion);
    checked(
      "Real CLI reports actual existing capability IDs and observed source versions without invented associations.",
    );
  }
  const originalBackup = structuredClone(backup);
  assert.deepEqual(
    await inventory(project),
    baseline,
    "Discovery wrote project files before authorization.",
  );
  await independent("search", false);
  await independent("export", false);
  const firstEvidence = assertEvidence(reviewed);
  checked(
    "Actual readonly discovery yields two native-evidence findings; every project file remains unchanged before confirmation.",
  );
  await capture("discovery", { ...reviewed, items: firstEvidence });
  const savedDiscovery = structuredClone(discovery);
  await runtime.close();
  runtime = new Runtime(new Store(database), options);
  assert.deepEqual(experience(current(reviewed.id)), savedDiscovery);
  await assertSourceReceipt(source);
  assert.deepEqual(await inventory(project), baseline);
  await runtime.connect();
  checked(
    "SQLite reopen preserves unapproved review, both findings and the original delivery/session.",
  );
  await assert.rejects(
    runtime.command({
      type: "experience.choose",
      runId: reviewed.id,
      expectedRevision: discovery.revision + 1,
      choice: "recommended",
      findingIds: [search.id],
      commandId: randomUUID(),
    }),
  );
  assert.equal(experience(current(reviewed.id)).status, "review");
  const firstAuthorization = randomUUID();
  await runtime.command({
    type: "experience.choose",
    runId: reviewed.id,
    expectedRevision: discovery.revision,
    choice: "recommended",
    findingIds: [search.id],
    commandId: firstAuthorization,
  });
  assert.deepEqual(experience(current(reviewed.id)).selectedFindingIds, [
    search.id,
  ]);
  const fixed = await waitFor(
    reviewed.id,
    "repair-search-only",
    (run) => run.experience?.status === "completed",
  );
  const repaired = experience(fixed);
  assert.equal(fixed.access?.sandbox, "read-only");
  assert.notEqual(fixed.threadId, reviewed.threadId);
  assertSession(source);
  assert.equal(repaired.authorization?.sourceInputId, firstAuthorization);
  assert.deepEqual(repaired.authorization.findingIds, [search.id]);
  assert.deepEqual(repaired.selectedFindingIds, [search.id]);
  assert.equal(
    repaired.findings.find((f) => f.id === search.id)?.status,
    "resolved",
  );
  assert.deepEqual(
    repaired.findings.find((f) => f.id === backup.id),
    originalBackup,
    "Unselected backup finding or evidence changed during the search repair.",
  );
  const afterSearch = await inventory(project);
  if (withOutline) {
    const outline = runtime.productOutline.current(added.projectId!);
    const searchFeature = outlineFeatures(outline.snapshot).find(
      (feature) => feature.id === "search-notes",
    )!;
    const backupFeature = outlineFeatures(outline.snapshot).find(
      (feature) => feature.id === "export-notes",
    )!;
    assert.ok(
      searchFeature.checks.some(
        (check) =>
          check.status === "passed" &&
          check.sourceVersion === outline.currentVersion &&
          check.evidence.some(
            (e) => e.runId === fixed.id && e.record?.exitCode === 0,
          ),
      ),
    );
    assert.equal(
      searchFeature.checks.find(
        (check) => check.id === "search-other-obligation",
      )?.status,
      "unverified",
    );
    assert.notEqual(
      outlineReviewStatus(searchFeature, outline.currentVersion),
      "passed",
    );
    assert.ok(
      backupFeature.checks.every((check) => check.status === "unverified"),
    );
    assert.equal(
      repaired.findings.find((f) => f.id === search.id)
        ?.verificationSourceVersion,
      outline.currentVersion,
    );
    checked(
      "Actual scoped retest updates only the search behavior with native proof; unchecked search paths and all backup obligations stay unverified.",
    );
  }
  assert.deepEqual(
    changedFiles(baseline, afterSearch),
    ["src/search.mjs"],
    "Only the selected search module may change; do not broaden authorization to other failures or tests.",
  );
  assert.equal(afterSearch["src/export.mjs"], baseline["src/export.mjs"]);
  const searchResult = await independent("search", true),
    backupStillFails = await independent("export", false);
  const selectedTests = await execute(
    process.execPath,
    ["--test", "tests/search.test.mjs"],
    { cwd: project, timeout: 30_000 },
  );
  await assertSourceReceipt(source);
  checked(
    "Only the selected search issue is authorized/resolved and search.mjs changes; the unselected backup source, finding and failing behavior remain intact.",
  );
  await capture("search-only-completed", {
    ...fixed,
    items: runtime.store.items(fixed.id, true),
    searchResult,
    backupStillFails,
    selectedTests: selectedTests.stdout,
    changed: changedFiles(baseline, afterSearch),
  });
  const savedPartial = structuredClone(repaired);
  const firstLedger = runtime
    .snapshot()
    .projects.find((p) => p.id === added.projectId)?.experience;
  assert.ok(firstLedger);
  await runtime.close();
  runtime = new Runtime(new Store(database), options);
  assert.deepEqual(experience(current(reviewed.id)), savedPartial);
  assert.deepEqual(
    runtime.snapshot().projects.find((p) => p.id === added.projectId)
      ?.experience,
    firstLedger,
  );
  assert.deepEqual(await inventory(project), afterSearch);
  assertSession(source);
  await runtime.connect();
  checked(
    "SQLite reopen preserves one resolved issue and the untouched open backup without implicitly continuing it.",
  );
  const repeated = await runtime.command({
    type: "experience.start",
    runId: source.id,
    artifactId: artifact.id,
    mode: "confirm",
    commandId: randomUUID(),
  });
  assert.ok(repeated.runId);
  const rechecked = await waitFor(
    repeated.runId,
    "rediscover-unselected-backup",
    (run) => run.experience?.status === "review",
  );
  const replay = experience(rechecked);
  assert.equal(rechecked.access?.sandbox, "read-only");
  assertSession(source);
  const open = replay.findings.filter(
    (f) => f.kind === "reproduced" && f.status === "open",
  );
  assert.deepEqual(
    open.map((f) => f.id),
    [backup.id],
    "The untouched backup must remain discoverable under its actual stable ID, without recreating the solved search issue.",
  );
  assert.equal(
    replay.findings.find((f) => f.id === search.id)?.status,
    "resolved",
  );
  assert.deepEqual(
    replay.findings
      .filter(
        (finding) =>
          replay.observedFindingIds?.includes(finding.id) &&
          finding.kind === "reproduced" &&
          finding.status === "open",
      )
      .map((finding) => finding.id),
    [backup.id],
    "Only the still-broken backup is selectable in the current observation.",
  );
  const repeatedLedger = runtime
    .snapshot()
    .projects.find((p) => p.id === added.projectId)?.experience;
  assert.ok(repeatedLedger);
  assert.equal(
    repeatedLedger.findings.filter((f) => f.kind === "reproduced").length,
    2,
    "Semantic key drift created a duplicate finding; do not rewrite IDs to hide it.",
  );
  assert.deepEqual(
    await inventory(project),
    afterSearch,
    "Rediscovery wrote product files.",
  );
  await capture("remaining-review", {
    ...rechecked,
    items: assertEvidence(rechecked),
  });
  checked(
    "A new readonly experience reuses the real backup finding ID, keeps search resolved and exposes only the still-unselected issue for confirmation.",
  );
  const rejectedBefore = structuredClone(replay);
  await assert.rejects(
    runtime.command({
      type: "experience.choose",
      runId: rechecked.id,
      expectedRevision: replay.revision,
      choice: "recommended",
      findingIds: [search.id],
      commandId: randomUUID(),
    }),
  );
  assert.deepEqual(
    experience(current(rechecked.id)),
    rejectedBefore,
    "A rejected stale/resolved selection mutated the review.",
  );
  const secondAuthorization = randomUUID();
  await runtime.command({
    type: "experience.choose",
    runId: rechecked.id,
    expectedRevision: replay.revision,
    choice: "recommended",
    findingIds: [backup.id],
    commandId: secondAuthorization,
  });
  const final = await waitFor(
    rechecked.id,
    "repair-backup-only",
    (run) => run.experience?.status === "completed",
  );
  const finalExperience = experience(final);
  assert.equal(final.access?.sandbox, "read-only");
  assertSession(source);
  assert.equal(
    finalExperience.authorization?.sourceInputId,
    secondAuthorization,
  );
  assert.deepEqual(finalExperience.authorization.findingIds, [backup.id]);
  assert.deepEqual(finalExperience.selectedFindingIds, [backup.id]);
  assert.notEqual(firstAuthorization, secondAuthorization);
  for (const id of [search.id, backup.id])
    assert.equal(
      finalExperience.findings.find((f) => f.id === id)?.status,
      "resolved",
    );
  const afterBoth = await inventory(project);
  assert.deepEqual(
    changedFiles(afterSearch, afterBoth),
    ["src/export.mjs"],
    "The second authorization may modify only export.mjs, never reedit search or tests.",
  );
  assert.deepEqual(changedFiles(baseline, afterBoth), [
    "src/export.mjs",
    "src/search.mjs",
  ]);
  const independentResults = {
    search: await independent("search", true),
    export: await independent("export", true),
  };
  const allTests = await execute(process.execPath, ["--test"], {
    cwd: project,
    timeout: 30_000,
  });
  assert.deepEqual(
    experience(current(reviewed.id)),
    savedPartial,
    "Later repair rewrote the earlier partial-completion history.",
  );
  await assertSourceReceipt(source);
  checked(
    "A separate confirmation fixes only export.mjs; both independent contracts and all unchanged acceptance tests pass, with nonoverlapping authorization and immutable earlier history.",
  );
  await capture("both-completed", {
    ...final,
    items: runtime.store.items(final.id, true),
    independentResults,
    tests: allTests.stdout,
    changed: changedFiles(baseline, afterBoth),
  });
  const finalLedger = structuredClone(
    runtime.snapshot().projects.find((p) => p.id === added.projectId)
      ?.experience,
  );
  await runtime.close();
  runtime = new Runtime(new Store(database));
  assert.deepEqual(
    runtime.snapshot().projects.find((p) => p.id === added.projectId)
      ?.experience,
    finalLedger,
  );
  assert.deepEqual(experience(current(reviewed.id)), savedPartial);
  assert.equal(experience(current(final.id)).status, "completed");
  assertSession(source);
  await assertSourceReceipt(source, false);
  for (const run of runtime.snapshot().runs)
    for (const a of run.artifacts ?? [])
      if (a.kind === "preview")
        assert.equal(a.previewService?.state, "stopped");
  checked(
    "Final SQLite reopen retains both independent authorizations, partial/final histories and resolved ledger, without restarting services.",
  );
  const result = {
    checks,
    aliasChecks,
    evidenceMode:
      "Actual Node execution and HTTP responses; no browser interaction was performed.",
    elapsedMs: Date.now() - startedAt,
    sourceRunId: source.id,
    searchRunId: reviewed.id,
    exportRunId: rechecked.id,
    searchFinding: { id: search.id, key: search.key },
    exportFinding: { id: backup.id, key: backup.key },
    authorizations: [
      { inputId: firstAuthorization, findingIds: [search.id] },
      { inputId: secondAuthorization, findingIds: [backup.id] },
    ],
    scratch,
  };
  await capture("result", result);
  log("verified", result);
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
