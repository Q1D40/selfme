import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  realpath,
  writeFile,
  readFile,
  rm,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import type { CapabilityInvocation } from "../packages/contracts/src/capability-runtime.ts";
import type {
  ActionBasis,
  ActionProposal,
} from "../packages/contracts/src/action-loop.ts";
import { ActionLoop } from "../packages/engine/src/action-loop.ts";

const nativeFixture = fileURLToPath(
  new URL("./fixtures/action-server.mjs", import.meta.url),
);
async function setup(goal = "local-search") {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-outer-loop-")),
  );
  const project = path.join(root, "field-notes"),
    database = path.join(root, "data", "state.sqlite");
  await mkdir(project);
  await writeFile(
    path.join(project, "search.mjs"),
    "export function search(notes,query) { return notes.filter(note => note.text.toLowerCase().includes(query.toLowerCase())); }\n",
  );
  await writeFile(
    path.join(project, "search.test.mjs"),
    `import {test} from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import {search} from './search.mjs';
test('case, order and empty query',()=>{const n=[{text:'Note A'},{text:'中文笔记'},{text:'NOTE B'}];assert.deepEqual(search(n,'note'),[n[0],n[2]]);assert.deepEqual(search(n,''),n);assert.deepEqual(search(n,'不存在'),[]);});
test('normalizes a collection once',()=>{let reads=0;const notes=Array.from({length:2000},(_,i)=>({text:{toLowerCase(){reads++;return 'note '+i;}}}));search(notes,'1');search(notes,'2');assert.equal(reads,notes.length);});
test('edited and replacement notes stay current',()=>{const n=[{text:'Alpha'}];search(n,'alpha');n[0].text='Beta';assert.deepEqual(search(n,'beta'),n);const next=[{text:'Gamma'}];assert.deepEqual(search(next,'gamma'),next);});
test('one actual implementation',()=>assert.equal(fs.readFileSync('executions.txt','utf8'),'1'));
`,
  );
  const client = () => new CodexRPC(process.execPath, [nativeFixture]);
  const make = () =>
    new Runtime(new Store(database), {
      client: client(),
      toolInfo: { path: process.execPath, version: "fixture" },
    });
  let runtime = make();
  await runtime.connect();
  const p = await runtime.command({ type: "project.add", path: project });
  const start = await runtime.command({
    type: "run.start",
    projectId: p.projectId!,
    text: goal,
    commandId: randomUUID(),
  });
  return {
    root,
    project,
    database,
    id: start.runId!,
    get runtime() {
      return runtime;
    },
    async reopen() {
      await runtime.close();
      runtime = make();
      await runtime.connect();
      return runtime;
    },
    async close() {
      await runtime.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
async function until(
  f: Awaited<ReturnType<typeof setup>>,
  predicate: (runtime: Runtime) => boolean,
) {
  const end = Date.now() + 10000;
  while (!predicate(f.runtime)) {
    if (Date.now() > end)
      throw Error(
        JSON.stringify({
          run: f.runtime.store.run(f.id),
          actions: f.runtime.actionLoop.list(f.id),
        }),
      );
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}
const terminal = (id: string) => (r: Runtime) =>
  ["completed", "failed", "paused", "recoverable"].includes(
    r.store.run(id).status,
  );
const invocation = (
  r: Runtime,
  runId: string,
  tool: string,
): CapabilityInvocation => {
  const run = r.store.run(runId),
    s = r.capabilityRegistry.current("run", runId)!;
  return r.capabilityRegistry.beginCall(
    s.id,
    tool,
    run.turnId!,
    randomUUID(),
    run.threadId!,
    {},
  );
};

test("real native fixture: method selection → accepted task → actual file change → separate checks → delivery, with duplicate proposals executed once", async () => {
  const f = await setup();
  try {
    await until(f, terminal(f.id));
    const run = f.runtime.store.run(f.id),
      actions = f.runtime.actionLoop.list(f.id),
      action = actions[0];
    assert.equal(run.status, "completed", run.error ?? "");
    assert.equal(actions.length, 1);
    assert.equal(action.status, "verified", JSON.stringify(action));
    assert.deepEqual(
      f.runtime.snapshot().runs.find((item) => item.id === f.id)
        ?.deliveryVerification,
      { passed: 1, failed: 0 },
    );
    assert.deepEqual(
      action.dispatches.map((d) => d.phase),
      ["execute", "verify"],
    );
    assert.ok(
      action.dispatches.every(
        (d) => d.status === "completed" && d.report?.sources.length,
      ),
    );
    assert.notEqual(action.dispatches[0].turnId, action.dispatches[1].turnId);
    assert.equal(
      await readFile(path.join(f.project, "executions.txt"), "utf8"),
      "1",
    );
    const ledger = f.runtime.capabilityRegistry.view(f.id);
    assert.match(
      f.runtime.store.items(f.id).find((i) => i.id.startsWith("check-"))!.text,
      /pass 4/,
    );
    assert.ok(ledger.invocations.some((i) => i.kind === "method"));
    for (const receipt of [
      action.invocationId,
      ...action.dispatches.map((d) => d.report!.invocationId),
    ])
      assert.equal(
        ledger.invocations.find((i) => i.id === receipt)?.status,
        "completed",
      );
    assert.equal(
      run.prompts.length,
      0,
      "normal authorized work needs no new user approval",
    );
  } finally {
    await f.close();
  }
});

test("ordinary chat has no forced outer planning or extra native turn", async () => {
  const f = await setup("ordinary");
  try {
    await until(f, terminal(f.id));
    assert.equal(f.runtime.store.run(f.id).status, "completed");
    assert.equal(f.runtime.actionLoop.list(f.id).length, 0);
    assert.equal(f.runtime.store.run(f.id).continuationCount, 0);
  } finally {
    await f.close();
  }
});

test("native completion before turn/start acknowledgement retains exactly one dispatch and one implementation", async () => {
  const f = await setup("early-ack");
  try {
    await until(f, terminal(f.id));
    assert.equal(
      f.runtime.store.run(f.id).status,
      "completed",
      f.runtime.store.run(f.id).error ?? "",
    );
    const a = f.runtime.actionLoop.list(f.id)[0];
    assert.equal(a.status, "verified");
    assert.deepEqual(
      a.dispatches.map((d) => d.phase),
      ["execute", "verify"],
    );
    assert.equal(
      await readFile(path.join(f.project, "executions.txt"), "utf8"),
      "1",
    );
  } finally {
    await f.close();
  }
});

test("same-turn project memory invalidates an unsent proposal, explicit fresh review renews it once and preserves the old basis", async () => {
  const f = await setup("context-change");
  try {
    await until(f, terminal(f.id));
    assert.equal(
      f.runtime.store.run(f.id).status,
      "completed",
      f.runtime.store.run(f.id).error ?? "",
    );
    const actions = f.runtime.actionLoop.list(f.id);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].status, "verified");
    assert.equal(actions[0].priorProposals?.length, 1);
    assert.equal(actions[0].priorProposals![0].basis.projectRevision, 0);
    assert.equal(actions[0].basis.projectRevision, 1);
    assert.equal(
      actions[0].dispatches.filter((d) => d.phase === "execute").length,
      1,
    );
    assert.equal(
      await readFile(path.join(f.project, "executions.txt"), "utf8"),
      "1",
    );
  } finally {
    await f.close();
  }
});

test("process exit during implementation restores uncertain work, waits for explicit resume, then checks instead of repeating writes", async () => {
  const f = await setup("hold-execute");
  try {
    await until(f, (r) => {
      const d = r.actionLoop.list(f.id)[0]?.dispatches.at(-1);
      return (
        !!d?.turnId &&
        r.store
          .items(f.id)
          .some((i) => i.turnId === d.turnId && i.type === "commandExecution")
      );
    });
    const r = await f.reopen();
    assert.equal(r.store.run(f.id).status, "recoverable");
    assert.equal(r.actionLoop.list(f.id)[0].status, "uncertain");
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(
      r.actionLoop.list(f.id)[0].dispatches.length,
      1,
      "reopen itself dispatches nothing",
    );
    await r.command({
      type: "run.resume",
      runId: f.id,
      commandId: randomUUID(),
    });
    await until(f, terminal(f.id));
    assert.equal(r.actionLoop.list(f.id)[0].status, "verified");
    assert.equal(
      r.actionLoop.list(f.id)[0].dispatches.at(-1)?.phase,
      "reconcile",
    );
    assert.equal(
      await readFile(path.join(f.project, "executions.txt"), "utf8"),
      "1",
    );
  } finally {
    await f.close();
  }
});

test("failed real checks remain failed and cannot be certified by a finishing handoff", async () => {
  const f = await setup("hold-execute");
  try {
    await until(f, (r) => {
      const d = r.actionLoop.list(f.id)[0]?.dispatches.at(-1);
      return (
        !!d?.turnId &&
        r.store
          .items(f.id)
          .some((i) => i.turnId === d.turnId && i.type === "commandExecution")
      );
    });
    await writeFile(
      path.join(f.project, "search.test.mjs"),
      "import {test} from 'node:test';test('real failed assertion',()=>{throw Error('regression');});\n",
    );
    await f.runtime.command({
      type: "run.pause",
      runId: f.id,
      commandId: randomUUID(),
    });
    await until(f, (r) => r.store.run(f.id).status === "paused");
    await f.runtime.command({
      type: "run.resume",
      runId: f.id,
      commandId: randomUUID(),
    });
    await until(f, terminal(f.id));
    assert.equal(
      f.runtime.actionLoop.list(f.id)[0].status,
      "failed",
      JSON.stringify({
        action: f.runtime.actionLoop.list(f.id)[0],
        items: f.runtime.store
          .items(f.id)
          .filter((i) => i.type === "commandExecution")
          .map((i) => ({
            id: i.id,
            status: i.status,
            text: i.text.slice(0, 200),
          })),
      }),
    );
    assert.equal(
      f.runtime.actionLoop.list(f.id)[0].dispatches.at(-1)?.report?.outcome,
      "failed",
    );
    assert.deepEqual(
      f.runtime.snapshot().runs.find((item) => item.id === f.id)
        ?.deliveryVerification,
      { passed: 0, failed: 1 },
    );
  } finally {
    await f.close();
  }
});

for (const mode of ["hold-execute", "hold-verify", "run-fails"]) {
  test(`pause/restart (${mode}) reconciles actual files without a second implementation`, async () => {
    const f = await setup(mode);
    try {
      await until(f, (r) =>
        mode === "run-fails"
          ? r.store.run(f.id).status === "failed"
          : r.actionLoop.list(f.id)[0]?.dispatches.at(-1)?.phase ===
              (mode === "hold-execute" ? "execute" : "verify") &&
            r.actionLoop.list(f.id)[0]?.dispatches.at(-1)?.turnId ===
              r.store.run(f.id).turnId &&
            r.store
              .items(f.id)
              .some(
                (i) =>
                  i.turnId === r.store.run(f.id).turnId &&
                  i.type === "commandExecution",
              ),
      );
      if (mode !== "run-fails") {
        await f.runtime.command({
          type: "run.pause",
          runId: f.id,
          commandId: randomUUID(),
        });
        await until(f, (r) => r.store.run(f.id).status === "paused");
      }
      assert.equal(f.runtime.actionLoop.list(f.id)[0].status, "uncertain");
      const runtime = await f.reopen();
      assert.equal(
        runtime.store.run(f.id).status,
        mode === "run-fails" ? "failed" : "paused",
      );
      assert.equal(
        runtime.actionLoop
          .list(f.id)[0]
          .dispatches.filter((d) => d.phase === "execute").length,
        1,
      );
      await runtime.command({
        type: "run.resume",
        runId: f.id,
        commandId: randomUUID(),
      });
      await until(f, terminal(f.id));
      const action = runtime.actionLoop.list(f.id)[0];
      assert.equal(
        runtime.store.run(f.id).status,
        "completed",
        runtime.store.run(f.id).error ?? "",
      );
      assert.equal(action.status, "verified");
      assert.equal(action.dispatches.at(-1)?.phase, "reconcile");
      assert.equal(
        await readFile(path.join(f.project, "executions.txt"), "utf8"),
        "1",
      );
    } finally {
      await f.close();
    }
  });
}

test("a normal turn without an execution report gets a site check, not a repeated task", async () => {
  const f = await setup("missing-report");
  try {
    await until(f, terminal(f.id));
    assert.equal(
      f.runtime.store.run(f.id).status,
      "completed",
      f.runtime.store.run(f.id).error ?? "",
    );
    const action = f.runtime.actionLoop.list(f.id)[0];
    assert.equal(action.status, "verified");
    assert.deepEqual(
      action.dispatches.map((d) => d.phase),
      ["execute", "reconcile"],
    );
    assert.equal(
      await readFile(path.join(f.project, "executions.txt"), "utf8"),
      "1",
    );
  } finally {
    await f.close();
  }
});

test("repeated missing verification results stop after bounded checks instead of accepting prose or spinning", async () => {
  const f = await setup("no-check-report");
  try {
    await until(f, terminal(f.id));
    assert.equal(f.runtime.store.run(f.id).status, "paused");
    const action = f.runtime.actionLoop.list(f.id)[0];
    assert.equal(action.status, "blocked");
    assert.equal(
      action.dispatches.filter((d) => d.phase === "reconcile").length,
      3,
    );
    assert.equal(
      action.dispatches.filter((d) => d.phase === "execute").length,
      1,
    );
  } finally {
    await f.close();
  }
});

test("forged result, wrong turn, stale version and subagent scheduling cannot certify or replace current action", async () => {
  const f = await setup("hold-execute");
  try {
    await until(
      f,
      (r) =>
        r.actionLoop.list(f.id)[0]?.status === "executing" &&
        r.actionLoop.list(f.id)[0]?.dispatches.at(-1)?.turnId ===
          r.store.run(f.id).turnId &&
        r.store
          .items(f.id)
          .some(
            (i) =>
              i.type === "commandExecution" &&
              i.turnId === r.store.run(f.id).turnId,
          ),
    );
    const r = f.runtime,
      action = r.actionLoop.list(f.id)[0],
      d = action.dispatches.at(-1)!,
      receipt = invocation(r, f.id, "selfme_action_result");
    const report = {
      actionId: action.id,
      dispatchId: d.id,
      outcome: "succeeded",
      summary: "claim",
      evidence: [],
    };
    assert.throws(() => r.actionLoop.report(f.id, report, receipt), /工具证据/);
    assert.throws(
      () =>
        r.actionLoop.report(
          f.id,
          { ...report, dispatchId: randomUUID() },
          receipt,
        ),
      /当前委派/,
    );
    assert.throws(
      () =>
        r.actionLoop.report(f.id, report, {
          ...receipt,
          actorThreadId: "child",
        }),
      /主回合/,
    );
    const old = r.store
      .items(f.id)
      .find((i) => i.turnId !== d.turnId && i.type === "commandExecution")!;
    assert.throws(
      () =>
        r.actionLoop.report(
          f.id,
          {
            ...report,
            evidence: [
              {
                runId: f.id,
                type: "item",
                id: old.id,
                quote: old.text.slice(0, 50),
              },
            ],
          },
          receipt,
        ),
      /实际完成/,
    );
    const run = r.store.run(f.id);
    run.revision++;
    r.store.putRun(run);
    assert.throws(
      () => r.actionLoop.report(f.id, report, receipt),
      /依据已变化/,
    );
    assert.equal(r.actionLoop.list(f.id)[0].status, "executing");
  } finally {
    await f.close();
  }
});

test("staged results are idempotent, are not yet completion, and lose validity when the actual evidence changes", async () => {
  const f = await setup("hold-execute");
  try {
    await until(f, (r) => {
      const d = r.actionLoop.list(f.id)[0]?.dispatches.at(-1);
      return (
        !!d?.turnId &&
        r.store
          .items(f.id)
          .some((i) => i.turnId === d.turnId && i.type === "commandExecution")
      );
    });
    const r = f.runtime,
      a = r.actionLoop.list(f.id)[0],
      d = a.dispatches.at(-1)!,
      item = r.store
        .items(f.id)
        .find((i) => i.turnId === d.turnId && i.type === "commandExecution")!;
    const receipt = invocation(r, f.id, "selfme_action_result");
    const report = {
      actionId: a.id,
      dispatchId: d.id,
      outcome: "succeeded",
      summary: "implementation receipt",
      evidence: [
        { runId: f.id, type: "item", id: item.id, quote: item.text.trim() },
      ],
    };
    assert.equal(r.actionLoop.report(f.id, report, receipt).applied, false);
    assert.equal(r.actionLoop.report(f.id, report, receipt).duplicate, true);
    assert.equal(r.actionLoop.list(f.id)[0].status, "executing");
    r.store.putItem(
      f.id,
      d.turnId!,
      {
        ...JSON.parse(item.details),
        aggregatedOutput: "changed late evidence",
      },
      true,
    );
    assert.equal(r.actionLoop.complete(f.id, d.turnId!, true), "next");
    assert.equal(r.actionLoop.list(f.id)[0].status, "uncertain");
  } finally {
    await f.close();
  }
});

test("execution acceptance rechecks changed scope/permissions/capability revision before dispatch and cannot reuse keys for a new task", async () => {
  const f = await setup("ordinary");
  try {
    await until(f, terminal(f.id));
    const store = f.runtime.store,
      run = store.run(f.id);
    run.status = "running";
    store.putRun(run);
    let basis: ActionBasis = {
      runRevision: run.revision,
      projectRevision: 0,
      projectId: run.projectId,
      conversationId: run.conversationId!,
      cwd: f.project,
      executionEpoch: 0,
      toolId: "codex",
      configurationHash: "config",
      permissionHash: "initial",
      capabilityRevision: 0,
    };
    const loop = new ActionLoop(store, () => basis),
      input = store.inputs(run.id)[0];
    const proposal: ActionProposal = {
      key: "stable",
      basisRunRevision: run.revision,
      basisProjectRevision: 0,
      objective: "local",
      task: "actual change",
      verification: "check result",
      sources: [
        { runId: run.id, type: "input", id: input.id, quote: input.text },
      ],
    };
    const receipt = {
      actorThreadId: run.threadId,
      turnId: run.turnId,
      id: randomUUID(),
    } as CapabilityInvocation;
    const accepted = loop.propose(run.id, proposal, receipt);
    assert.equal(loop.complete(run.id, run.turnId!, true), "next");
    basis = { ...basis, permissionHash: "different" };
    assert.equal(loop.prepare(run.id, "session"), null);
    assert.equal(loop.list(run.id)[0].status, "stale");
    assert.equal(loop.list(run.id)[0].dispatches.length, 0);
    assert.equal(
      loop.propose(run.id, proposal, receipt).actionId,
      accepted.actionId,
    );
    assert.throws(
      () => loop.propose(run.id, { ...proposal, task: "overwrite" }, receipt),
      /不同任务/,
    );
    assert.equal(
      loop.complete(run.id, run.turnId!, true),
      null,
      "duplicate completion cannot advance an already invalidated action",
    );
    basis = { ...basis, permissionHash: "initial" };
    loop.propose(run.id, { ...proposal, key: "another" }, receipt);
    loop.complete(run.id, run.turnId!, true);
    const assignment = loop.prepare(run.id, "session")!;
    basis = { ...basis, capabilityRevision: 1 };
    assert.equal(loop.ready(run.id, assignment.dispatchId), false);
    assert.equal(loop.list(run.id)[1].dispatches[0].status, "cancelled");
    const cancelled = loop.list(run.id)[1];
    assert.equal(
      loop.context(run.id).find((a) => a.actionId === cancelled.id)?.canRebase,
      true,
    );
    loop.propose(
      run.id,
      { ...proposal, key: "another", replacesActionId: cancelled.id },
      receipt,
    );
    loop.complete(run.id, run.turnId!, true);
    const renewed = loop.prepare(run.id, "fresh-session")!;
    assert.equal(renewed.phase, "execute");
    assert.equal(
      loop.list(run.id)[1].priorProposals?.[0].dispatches?.[0].status,
      "cancelled",
    );
    loop.suspend(run.id, "lost acknowledgement");
    assert.equal(
      loop.context(run.id).find((a) => a.actionId === cancelled.id)?.canRebase,
      false,
    );
    assert.throws(
      () =>
        loop.propose(
          run.id,
          {
            ...proposal,
            key: "another",
            replacesActionId: cancelled.id,
            verification: "another check",
          },
          receipt,
        ),
      /未曾发送/,
    );
    assert.equal(loop.prepare(run.id, "recovery-session")?.phase, "reconcile");
  } finally {
    await f.close();
  }
});
