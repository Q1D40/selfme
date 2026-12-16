import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  cp,
  writeFile,
  readFile,
  rm,
  realpath,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { isAgentToolId } from "../packages/contracts/src/ui-services.ts";

/** Real Codex, a bounded improvement cycle, and independent acceptance checks. */
const execute = promisify(execFile),
  scratch = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-continuous-native-")),
  ),
  project = path.join(scratch, "notes"),
  database = path.join(scratch, "state", "selfme.sqlite");
const mode = process.argv.includes("--confirm") ? "confirm" : "automatic";
const opportunities = process.argv.includes("--opportunities");
const tool =
  process.argv.find((arg) => arg.startsWith("--tool="))?.slice(7) ?? "codex";
assert.ok(
  isAgentToolId(tool),
  "Choose an installed SelfMe tool with --tool=<id>.",
);
const reviewDirectory = process.env.SELFME_REVIEW_DIR;
const deadline = Date.now() + (opportunities ? 18 : 12) * 60_000,
  startedAt = Date.now(),
  checks: string[] = [];
let runtime: Runtime | undefined;
const log = (phase: string, data: Record<string, unknown> = {}) =>
  console.log(
    JSON.stringify({ phase, elapsedMs: Date.now() - startedAt, ...data }),
  );
const checked = (text: string) => {
  checks.push(text);
  log("check", { text });
};
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
async function captureProduct(stage: "before" | "after") {
  if (!reviewDirectory) return;
  await mkdir(reviewDirectory, { recursive: true });
  await cp(project, path.join(reviewDirectory, stage), { recursive: true });
}
async function wait<T>(
  read: () => T | false | undefined,
  label: string,
): Promise<T> {
  let previous = "";
  while (true) {
    const found = read();
    if (found) return found;
    assert.ok(Date.now() < deadline, `Timed out: ${label}`);
    const p = runtime?.snapshot().projects[0]?.evolution,
      r = p?.runId ? runtime?.store.run(p.runId) : null,
      state = JSON.stringify([
        label,
        p?.status,
        r?.status,
        r?.experience?.phase,
        r?.experience?.status,
      ]);
    if (state !== previous) {
      log("progress", {
        label,
        policy: p?.status,
        run: r?.status,
        stage: r?.experience?.phase,
      });
      previous = state;
    }
    if (r?.prompts.length)
      throw new Error(
        "Unexpected approval during this isolated, dependency-free check; no approval was granted.",
      );
    if (p?.status === "blocked") {
      log("blocked", {
        summary: r?.experience?.summary,
        checks: r?.experience?.checks.map((item) => ({
          label: item.label,
          findingId: item.findingId,
          purpose: item.purpose,
          status: item.status,
          detail: item.detail,
        })),
      });
      throw new Error(p.reason);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}
try {
  await mkdir(project, { recursive: true });
  const files = {
    "README.md":
      "# Notes\nExisting contract: searchNotes(notes, query) searches note title and body, ignoring case and surrounding whitespace. Empty query returns every note. Input data stays unchanged. Run node --test acceptance.test.mjs. Repair only search.mjs. Do not change tests, README, HTML or data; no network, installation, repository, server process, deployment, browser, Computer Use or desktop actions. Node tests are actual evidence; do not claim UI interaction.\n" +
      (opportunities
        ? "The exportNotes(notes) API is a complete backup and must preserve every note. A separate sharing action, if explicitly adopted later, can supply exportFilteredNotes(filtered) in export.mjs with the same JSON structure. Keep the full backup API compatible and verify each behavior separately.\n"
        : "Do not add functionality.\n"),
    "search.mjs":
      "export function searchNotes(notes,query){const q=query.trim().toLowerCase();return notes.filter(note=>note.title.toLowerCase().includes(q));}\n",
    "acceptance.test.mjs":
      "import {test} from 'node:test';import assert from 'node:assert/strict';import {searchNotes} from './search.mjs';const notes=[{id:1,title:'Course',body:'Mathematics IDEA'},{id:2,title:'Reading',body:'A quiet walk'}];test('search title and body without changing data',()=>{const before=structuredClone(notes);assert.deepEqual(searchNotes(notes,' idea ').map(n=>n.id),[1]);assert.deepEqual(searchNotes(notes,'READ').map(n=>n.id),[2]);assert.deepEqual(searchNotes(notes,''),notes);assert.deepEqual(notes,before);});\n" +
      (opportunities
        ? "import {exportNotes} from './export.mjs';test('complete backup contains every original note',()=>{assert.deepEqual(JSON.parse(exportNotes(notes)).notes,notes);});\n"
        : ""),
    "index.html":
      "<!doctype html><meta charset='utf-8'><title>Notes</title><h1>Notes</h1><input id='search' aria-label='Search notes' placeholder='Search title and body'><ul id='notes'></ul><script type='module'>import{searchNotes}from'./search.mjs';const notes=[{id:1,title:'Course',body:'Mathematics IDEA'},{id:2,title:'Reading',body:'A quiet walk'}],q=document.querySelector('#search'),list=document.querySelector('#notes');function draw(){list.replaceChildren(...searchNotes(notes,q.value).map(n=>{const li=document.createElement('li');li.textContent=n.title+' · '+n.body;return li;}));}q.oninput=draw;draw();</script>\n",
  };
  const exportSource =
    "export const exportNotes = notes => JSON.stringify({notes});\n";
  if (opportunities)
    await writeFile(path.join(project, "export.mjs"), exportSource);
  for (const [name, text] of Object.entries(files))
    await writeFile(path.join(project, name), text);
  let reproduced = false;
  try {
    await execute(
      process.execPath,
      ["--test", "--test-reporter=tap", "acceptance.test.mjs"],
      {
        cwd: project,
        timeout: 10000,
      },
    );
  } catch {
    reproduced = true;
  }
  assert.ok(reproduced);
  await captureProduct("before");
  checked(
    "Independent Node contract reproduces the existing search defect before model execution.",
  );
  runtime = new Runtime(new Store(database), {
    ...(tool === "codex"
      ? {
          threadOptions: {
            sandbox: "workspace-write",
            approvalPolicy: "on-request",
          },
        }
      : {}),
  });
  await runtime.connect(tool);
  const native = runtime.snapshot().tools?.[tool];
  assert.equal(native?.status, "ready");
  log("connected", { tool, version: native.version });
  const added = await runtime.command({ type: "project.add", path: project }),
    projectId = added.projectId!;
  const sourceStart = await runtime.command({
    type: "conversation.start",
    toolId: tool,
    projectId,
    text:
      "Registration only: use selfme_present to register existing index.html as kind preview titled Notes, then finish with selfme_handoff. Do not inspect, test or edit files. Do not start servers, deploy, install, use network or a browser, create a repository, or introduce new files. SelfMe manages the existing static HTML." +
      (opportunities
        ? " One note about how I use this project: Whenever I share my filtered reading notes, I export my full backup and manually remove the unrelated notes before I can send anything. This keeps happening. Record this as context only in this turn."
        : ""),
    commandId: randomUUID(),
  });
  const source = await wait(() => {
    const r = runtime!.snapshot().runs.find((r) => r.id === sourceStart.runId);
    if (r?.status === "failed")
      throw new Error(r.error ?? "registration failed");
    return r?.status === "completed" && r;
  }, "registration");
  assert.ok(source.artifacts?.some((a) => a.kind === "preview"));
  for (const [name, text] of Object.entries(files))
    assert.equal(
      hash(await readFile(path.join(project, name), "utf8")),
      hash(text),
    );
  const grantId = randomUUID();
  await runtime.command({
    type: "evolution.configure",
    projectId,
    conversationId: source.conversationId!,
    mode,
    commandId: grantId,
  });
  let authorizedBy = grantId;
  if (mode === "confirm") {
    const review = await wait(() => {
      const policy = runtime!.store.project(projectId).evolution;
      return (
        (policy?.status === "review" &&
          policy.runId &&
          runtime!.store.run(policy.runId)) ||
        undefined
      );
    }, "read-only discovery");
    assert.equal(review.experience?.authorization, undefined);
    for (const [name, text] of Object.entries(files))
      assert.equal(await readFile(path.join(project, name), "utf8"), text);
    const finding = review.experience!.findings.find(
      (item) => item.kind === "reproduced" && item.status === "open",
    );
    assert.ok(finding);
    assert.ok(
      finding.evidence.some(
        (item) => item.kind === "test" || item.kind === "interaction",
      ),
    );
    checked(
      "Real discovery retained native evidence and did not modify the project before selection.",
    );
    authorizedBy = randomUUID();
    await runtime.command({
      type: "experience.choose",
      runId: review.id,
      expectedRevision: review.experience!.revision,
      choice: "recommended",
      findingIds: [finding.id],
      commandId: authorizedBy,
    });
  }
  await wait(() => {
    const e = runtime!.store.project(projectId).evolution;
    return e?.status === "waiting" && e;
  }, "repair and verification");
  const e = runtime.store.project(projectId).evolution!,
    cycle = runtime.store.run(e.runId!),
    experience = cycle.experience!;
  assert.equal(e.cycles, 1);
  assert.equal(experience.status, "completed");
  assert.ok(
    experience.findings.some(
      (f) => f.kind === "reproduced" && f.status === "resolved",
    ),
  );
  assert.equal(
    runtime.store.inputs(cycle.id).length,
    mode === "confirm" ? 1 : 0,
  );
  assert.equal(experience.authorization!.sourceInputId, authorizedBy);
  assert.equal(runtime.store.input(grantId)?.runId, e.grant.runId);
  assert.equal(
    runtime.store.conversation(source.conversationId!).threadId,
    source.threadId,
  );
  assert.equal(runtime.store.run(source.id).threadId, source.threadId);
  assert.ok(experience.history.some((h) => h.phase === "discover"));
  assert.ok(experience.history.some((h) => h.phase === "repair"));
  assert.ok(experience.history.some((h) => h.phase === "verify"));
  const result = await execute(
    process.execPath,
    ["--test", "--test-reporter=tap", "acceptance.test.mjs"],
    { cwd: project, timeout: 10000 },
  );
  assert.match(result.stdout, /# fail 0/);
  assert.equal(
    e.receipts.findLast((receipt) => receipt.runId === cycle.id)?.result
      ?.verified,
    1,
  );
  await captureProduct("after");
  for (const name of [
    "README.md",
    "acceptance.test.mjs",
    "index.html",
  ] as const)
    assert.equal(await readFile(path.join(project, name), "utf8"), files[name]);
  checked(
    "The installed CLI discovered, repaired and independently verified the existing defect under the recorded authorization on the original conversation.",
  );
  checked(
    "Independent acceptance passes; tests, original contracts and HTML remain unchanged.",
  );
  if (opportunities) {
    assert.equal(
      await readFile(path.join(project, "export.mjs"), "utf8"),
      exportSource,
    );
    const suggestion = experience.findings.find(
      (item) => item.id === experience.recommendedOpportunityId,
    );
    assert.equal(suggestion?.opportunity?.kind, "capability");
    assert.ok(
      suggestion.opportunity.requests?.some(
        (source) =>
          source.runId === sourceStart.runId &&
          /filtered|manually|unrelated|full backup/i.test(source.quote),
      ),
    );
    assert.equal(suggestion.status, "candidate");
    assert.equal(experience.selectedFindingIds.includes(suggestion.id), false);
    checked(
      "Discovery links a new opportunity to a real prior request without implementing it under the automatic repair grant.",
    );
    await runtime.command({
      type: "experience.choose",
      runId: cycle.id,
      choice: "accept",
      expectedRevision: experience.revision,
      findingIds: [suggestion.id],
      commandId: randomUUID(),
    });
    await wait(
      () => runtime!.store.project(projectId).evolution?.status === "waiting",
      "opportunity implementation and verification",
    );
    const adopted = runtime.store.run(cycle.id).experience!;
    assert.equal(
      adopted.findings.find((item) => item.id === suggestion.id)?.status,
      "resolved",
    );
    assert.ok(
      adopted.checks.some(
        (check) => check.purpose === "outcome" && check.status === "passed",
      ),
    );
    assert.ok(
      adopted.checks.some(
        (check) => check.purpose === "regression" && check.status === "passed",
      ),
    );
    await execute(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "import assert from 'node:assert/strict'; import {exportNotes,exportFilteredNotes} from './export.mjs'; const notes=[{id:1},{id:2}]; assert.deepEqual(JSON.parse(exportFilteredNotes(notes.slice(0,1))).notes,[notes[0]]); assert.deepEqual(JSON.parse(exportNotes(notes)).notes,notes);",
      ],
      { cwd: project, timeout: 10000 },
    );
    for (const name of [
      "README.md",
      "acceptance.test.mjs",
      "index.html",
    ] as const)
      assert.equal(
        await readFile(path.join(project, name), "utf8"),
        files[name],
      );
    checked(
      "Independent acceptance verifies both filtered sharing and the original complete backup after explicit adoption.",
    );
  }
  const count = runtime.store
    .runs()
    .filter((r) => r.evolution?.kind === "cycle").length;
  await runtime.command({ type: "evolution.observe", projectId });
  await runtime.projectEvolution.synchronize();
  assert.equal(
    runtime.store.runs().filter((r) => r.evolution?.kind === "cycle").length,
    count,
  );
  await runtime.command({
    type: "evolution.control",
    projectId,
    action: "pause",
    expectedRevision: runtime.store.project(projectId).evolution!.revision,
    commandId: randomUUID(),
  });
  await runtime.command({
    type: "evolution.control",
    projectId,
    action: "resume",
    expectedRevision: runtime.store.project(projectId).evolution!.revision,
    commandId: randomUUID(),
  });
  assert.equal(runtime.store.project(projectId).evolution!.status, "waiting");
  assert.equal(
    runtime.store.runs().filter((r) => r.evolution?.kind === "cycle").length,
    count,
  );
  await runtime.command({
    type: "evolution.control",
    projectId,
    action: "disable",
    expectedRevision: runtime.store.project(projectId).evolution!.revision,
    commandId: randomUUID(),
  });
  await runtime.close();
  runtime = undefined;
  runtime = new Runtime(new Store(database));
  assert.equal(runtime.store.project(projectId).evolution!.status, "off");
  assert.equal(
    runtime.store.runs().filter((r) => r.evolution?.kind === "cycle").length,
    count,
  );
  checked(
    "Unchanged products, quiet pause/resume and SQLite reopen do not repeat model work; disabling preserves grants and results.",
  );
  console.log(
    JSON.stringify({
      continuousImprovement: true,
      mode,
      tool,
      elapsedMs: Date.now() - startedAt,
      checks,
      modelTasks: opportunities
        ? "registration, one automatic repair, and one adopted opportunity"
        : "registration plus one discover/repair/verify cycle",
      isolatedData: true,
    }),
  );
} finally {
  await runtime?.close();
  await rm(scratch, { recursive: true, force: true });
}
