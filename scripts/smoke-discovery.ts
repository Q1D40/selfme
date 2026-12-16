import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  realpath,
  readdir,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import type { RunView } from "../packages/contracts/src/contracts.ts";
const scratch = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-discovery-real-")),
  ),
  root = path.join(scratch, "project"),
  db = path.join(scratch, "state/db.sqlite");
await mkdir(root);
await writeFile(
  path.join(root, "brief.md"),
  "目标：交付一个 Node ESM 模块，不制作界面、不安装依赖。提供 searchNotes(notes, query)：按 title/body 的关键词筛选，空查询返回全部；以及 backupNotes(notes)：JSON 备份全部记录。需要 Node 自带测试证明两个行为。只做这两个能力，不加账号、服务端、同步、浏览器或存储。\n",
);
process.env.npm_config_cache = path.join(root, ".npm-cache");
const runtime = new Runtime(new Store(db), {
  threadOptions: { sandbox: "workspace-write", approvalPolicy: "on-request" },
});
const deadline = Date.now() + 12 * 60000;
let tracked: string | null = null,
  last = "";
async function wait(id: string, done: (run: RunView) => boolean) {
  for (;;) {
    const r = runtime.snapshot().runs.find((r) => r.id === id)!;
    const s = JSON.stringify([
      r.status,
      r.experience?.phase,
      r.experience?.status,
      r.activity.label,
      r.itemCount,
    ]);
    if (s !== last) {
      last = s;
      console.log(s);
    }
    if (done(r)) return r;
    if (["failed", "recoverable"].includes(r.status))
      throw new Error(r.error ?? JSON.stringify(r));
    assert.equal(
      r.prompts.length,
      0,
      "Unexpected permission prompt in the isolated local-only task: " +
        JSON.stringify(
          r.prompts.map((p) => ({
            kind: p.kind,
            title: p.title,
            summary: p.summary,
            detail: p.detail,
            command: p.command,
          })),
        ),
    );
    if (Date.now() > deadline)
      throw new Error("Real discovery exercise exceeded its bounded runtime");
    await new Promise((done) => setTimeout(done, 1000));
  }
}
try {
  const project = await runtime.command({ type: "project.add", path: root });
  const start = await runtime.command({
    type: "run.start",
    projectId: project.projectId!,
    text: "请先读 brief.md，为其中严格限定的 Node 模块提出一条有依据、可操作采纳或暂缓的方案。当前不要修改文件；采纳后只实现简报里的两个函数及对应测试，不制作界面、不安装依赖、不增加其它功能。使用 Node 自带测试，实施后必须在独立阶段重新运行检查。无需我选择技术参数。",
    commandId: randomUUID(),
  });
  tracked = start.runId!;
  const review = await wait(tracked, (r) => r.experience?.status === "review");
  assert.equal(review.experience?.intent, "planning");
  assert.equal(review.artifacts?.length ?? 0, 0);
  assert.deepEqual(
    (await readdir(root)).filter((name) => name !== ".npm-cache"),
    ["brief.md"],
  );
  const proposal = review.experience!.findings.find(
    (f) => f.kind === "inferred" && f.status === "candidate",
  );
  assert.ok(proposal);
  assert.ok(proposal.evidence.length);
  console.log(
    JSON.stringify({
      phase: "proposal-ready",
      title: proposal.title,
      methods: review.capabilityUses?.map((m) => m.id),
    }),
  );
  await runtime.command({
    type: "experience.choose",
    runId: review.id,
    expectedRevision: review.experience!.revision,
    choice: "accept",
    findingIds: [proposal.id],
    commandId: randomUUID(),
  });
  const finished = await wait(
    tracked,
    (r) => r.experience?.status === "completed",
  );
  assert.equal(
    finished.experience!.findings.find((f) => f.id === proposal.id)?.status,
    "resolved",
  );
  assert.ok(
    finished.experience!.checks.some(
      (c) =>
        c.status === "passed" &&
        c.evidence.some((e) => e.kind === "test" || e.kind === "interaction"),
    ),
  );
  assert.equal(finished.access?.sandbox, "read-only");
  assert.ok((await readdir(root)).length > 1);
  console.log(
    JSON.stringify({
      phase: "verified",
      files: await readdir(root),
      changes: finished.experience!.changes,
      checks: finished.experience!.checks.map((c) => ({
        label: c.label,
        status: c.status,
      })),
    }),
  );
  const view = runtime.productOutline.current(project.projectId!);
  let outline = view;
  const outlineDeadline = Date.now() + 5 * 60000;
  while (
    ((!outline.snapshot && outline.status !== "failed") || outline.job) &&
    Date.now() < outlineDeadline
  ) {
    await new Promise((done) => setTimeout(done, 500));
    outline = runtime.productOutline.current(project.projectId!);
  }
  assert.ok(
    outline.snapshot,
    "Verified initial implementation should acquire a real-source outline",
  );
  console.log(
    JSON.stringify({
      phase: "outline-ready",
      groups: outline.snapshot.groups.map((g) => ({
        title: g.title,
        features: g.features.map((f) => f.title),
      })),
    }),
  );
  const manifest = JSON.parse(
    await readFile(
      path.join(runtime.capabilities.root, "manifest.json"),
      "utf8",
    ),
  );
  const runtimeSkills = runtime.capabilities
    .snapshot()
    .entries.filter((entry) => entry.section === "skills");
  assert.deepEqual(
    manifest.skills.map((skill: { id: string }) => skill.id).sort(),
    runtimeSkills.map((skill) => skill.id).sort(),
  );
  console.log(
    JSON.stringify({ passed: true, realCLI: "Codex", userDataTouched: false }),
  );
} finally {
  if (tracked) {
    const r = runtime.snapshot().runs.find((r) => r.id === tracked);
    if (r && ["running", "starting", "pausing"].includes(r.status))
      await runtime
        .command({ type: "run.pause", runId: r.id, commandId: randomUUID() })
        .catch(() => {});
  }
  await runtime.close();
  await rm(scratch, { recursive: true, force: true });
}
