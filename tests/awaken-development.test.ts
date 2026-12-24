import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { build } from "esbuild";
import { developmentJournal } from "../apps/desktop/src/awaken-development.ts";
import { AwakenService } from "../apps/desktop/src/awaken-service.ts";
import type { Context, Decision } from "../apps/desktop/src/awaken-decision.ts";
import type { AwakenVisual } from "../apps/desktop/src/awaken-visual.ts";

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), "awaken-journal-"));
  const dir = path.join(root, "diagnostics", "awaken-dev");
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, dir };
}
const answer: Decision = {
  kind: "answer",
  key: null,
  x: null,
  y: null,
  x2: null,
  y2: null,
  deltaY: null,
  target: "private control",
  text: "private output",
};
const context = (text: string): Context => ({
  text,
  platform: "darwin",
  locale: "zh-CN",
  steps: ["private step"],
  recent: ["private history"],
  recheck: false,
  frame: {
    width: 700,
    height: 500,
    bounds: { x: 0, y: 0, width: 700, height: 500 },
    stamp: "private stamp",
    focus: "private focus",
    jpeg: "private pixels",
    application: "Editor",
    windowRef: "private owner",
    search: false,
    tabs: [1, 2].map((i) => ({
      ref: "private " + i,
      title: "private title",
      selected: i === 1,
      x: 10 * i,
      y: 20,
    })),
  },
});
async function records(dir: string) {
  const files = await readdir(dir);
  const text = await readFile(path.join(dir, files[0]), "utf8");
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}
test("Only an active development desktop session journals a committed voice turn and visible replies", async (t) => {
  const { root, dir } = await fixture(t);
  const diagnostics = developmentJournal(root);
  const key = "sk-" + randomUUID(),
    id = randomUUID(),
    turn = randomUUID();
  const text =
    "回到上一个窗口 " +
    key +
    " https://example.org/private 123456 口令 private";
  let received = "";
  const host = new AwakenService({
    diagnostics,
    available: () => true,
    desktopReady: async () => true,
    permission: async () => true,
    signal() {},
    present() {},
    vault: { hasEntry: async () => true, command: async () => key },
    exchange: async () => ({ ok: true, sdp: "private transport" }),
    createVisual: (_id, _locale, _signal, _credential, _prefs, journal) =>
      ({
        pause() {},
        close() {},
        async run(_turn: string, message: string) {
          received = message;
          await journal!.plan(context(message), async () => answer);
          journal!.failure("returnWindow", "surface_missing");
          journal!.failure("returnWindow", "private error message");
          return { ok: true, outcome: { kind: "done" } };
        },
      }) as unknown as AwakenVisual,
  });
  t.after(async () => {
    host.stop();
    await diagnostics.close();
  });
  const start = async (mode: "probe" | "desktop") => {
    for (const cmd of [
      { type: "begin", id, mode },
      { type: "connect", id, locale: "zh-CN", sdp: "v=0".padEnd(100, "a") },
      { type: "ready", id },
    ])
      assert.ok((await host.command(cmd)).ok);
  };
  await start("probe");
  await diagnostics.flush();
  await assert.rejects(stat(dir), { code: "ENOENT" });
  await start("desktop");
  const result = await host.command({
    type: "visual",
    id,
    turn,
    spoken: true,
    text,
  });
  assert.equal(received, text);
  assert.ok(result.ok);
  for (const detail of [
    { action: "draft", text: "private draft" },
    { text: "是否继续？" },
    { text: "是否继续？" },
    { action: "stay", text: "private timer" },
  ])
    await host.command({
      type: "phase",
      id,
      phase: "listening",
      muted: false,
      detail,
    });
  host.stop();
  await diagnostics.flush();
  const rows = await records(dir);
  assert.doesNotMatch(JSON.stringify(rows), /private|sk-|123456|example\.org/);
  assert.equal(rows[0].event, "start");
  assert.equal(rows.at(-1).event, "end");
  const command = rows.find((r) => r.event === "command");
  assert.equal(command.source, "voice");
  assert.match(command.text, /回到上一个窗口/);
  const plan = rows.find((r) => r.event === "plan");
  assert.equal(plan.request, command.text);
  assert.equal(plan.tabs[1].sameTitleAs, 1);
  assert.notEqual(plan.tabs[0].id, plan.tabs[1].id);
  assert.deepEqual(
    rows.filter((r) => r.event === "native").map((r) => r.code),
    ["surface_missing", "native_error"],
  );
  assert.equal(rows.filter((r) => r.event === "bubble").length, 1);
  assert.ok(
    rows
      .slice(1)
      .every((r) => r.turn === command.turn && r.session === command.session),
  );
  assert.equal(rows.find((r) => r.event === "outcome").result, "done");
});
test("Outstanding speculative work never borrows another turn's identifier or logs partial speech", async (t) => {
  const { root, dir } = await fixture(t);
  const log = developmentJournal(root),
    s = log.session();
  t.after(() => log.close());
  const pending = Promise.withResolvers<Decision>();
  let work: Promise<Decision> | undefined;
  s.prepare(randomUUID(), () => {
    work = s.plan(context("partial"), () => pending.promise);
  });
  await s.run(
    { type: "visual", id: randomUUID(), turn: randomUUID(), text: "final" },
    async () => ({ ok: false, error: "cancelled" }),
  );
  pending.resolve(answer);
  await work;
  s.end();
  await log.flush();
  const rows = await records(dir);
  assert.doesNotMatch(JSON.stringify(rows), /partial/);
  const early = rows.find((x) => x.event === "proposal");
  assert.ok(early.preview);
  assert.equal(early.turn, rows.find((x) => x.event === "plan").turn);
  assert.notEqual(early.turn, rows.find((x) => x.event === "command").turn);
});
test("Journal prunes only its own expired or excess segments, and disk errors cannot break a turn", async (t) => {
  const { root, dir } = await fixture(t);
  await mkdir(dir, { recursive: true });
  const stale = Date.now() - 25 * 3600000 + "-" + randomUUID() + ".jsonl";
  const fresh = Array.from(
    { length: 17 },
    (_, i) => Date.now() - 1000 + i + "-" + randomUUID() + ".jsonl",
  );
  for (const file of [stale, ...fresh, "unrelated.jsonl"])
    await writeFile(path.join(dir, file), "test");
  const log = developmentJournal(root);
  log.session().end();
  await log.close();
  const names = await readdir(dir);
  assert.equal(names.length, 17);
  assert.ok(
    names.includes("unrelated.jsonl") &&
      !names.includes(stale) &&
      !names.includes(fresh[0]),
  );
  if (process.platform !== "win32")
    assert.equal(
      (await stat(path.join(dir, names.sort().at(-2)!))).mode & 0o077,
      0,
    );
  const failed = developmentJournal(path.join(dir, "unrelated.jsonl"));
  const action = await failed
    .session()
    .run(
      { type: "visual", id: randomUUID(), turn: randomUUID(), text: "run" },
      async () => ({ ok: true, outcome: { kind: "done" } }),
    );
  await failed.close();
  assert.ok(action.ok);
});
test("The normal desktop bundle cannot contain the development transcript writer", async () => {
  const result = await build({
    entryPoints: ["apps/desktop/src/main.ts"],
    platform: "node",
    format: "cjs",
    packages: "external",
    write: false,
    bundle: true,
    metafile: true,
  });
  assert.ok(
    !Object.keys(result.metafile.inputs).some((f) =>
      f.endsWith("awaken-development.ts"),
    ),
  );
  assert.doesNotMatch(result.outputFiles[0].text, /["']awaken-dev["']/);
});
