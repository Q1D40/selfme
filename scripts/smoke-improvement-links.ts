import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";

/** The compiled app, real preload/IPC/core and an isolated protocol fixture.
 * Actual Node tests produce findings; no model, user's project or browser session is used. */
const appRoot = fileURLToPath(new URL("../", import.meta.url));
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-improvement-links-")),
);
const fixture = path.join(appRoot, "tests/fixtures/experience-server.mjs");
const data = path.join(scratch, "data"),
  project = path.join(scratch, "field-notes");
const shellQuote = (value: string) =>
  "'" + value.replaceAll("'", "'\\''") + "'";
let runtime: Runtime | undefined;
let child: ReturnType<typeof spawn> | undefined;
try {
  await mkdir(data);
  await mkdir(project);
  runtime = new Runtime(new Store(path.join(data, "selfme.sqlite")), {
    client: new CodexRPC(process.execPath, [fixture]),
    toolInfo: { path: process.execPath, version: "fixture" },
    projectFollowUpIntake: true,
  });
  const added = await runtime.command({
    type: "project.add",
    path: project,
  });
  const projectId = added.projectId!;
  const started = await runtime.command({
    type: "conversation.start",
    projectId,
    text: "experience-ui standard",
    commandId: randomUUID(),
  });
  async function until(id: string, review = false) {
    const deadline = Date.now() + 8000;
    for (;;) {
      const run = runtime!.snapshot().runs.find((run) => run.id === id)!;
      if (
        review
          ? run.experience?.status === "review"
          : run.status === "completed"
      )
        return run;
      assert.ok(
        Date.now() < deadline,
        JSON.stringify({ status: run.status, error: run.error }),
      );
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  }
  const source = await until(started.runId!);
  assert.equal(runtime.store.project(projectId).evolutionIntent, undefined);
  const followUp = await runtime.command({
    type: "conversation.message",
    conversationId: source.conversationId!,
    text: "后面每次发新版本，都帮我再核对一遍笔记。",
    commandId: randomUUID(),
  });
  const offered = await until(followUp.runId!);
  assert.equal(offered.followUpSetupOnly, true);
  assert.equal(offered.turnId, null);
  assert.equal(
    runtime.store.project(projectId).evolutionIntent?.kind,
    "request",
  );
  assert.equal(runtime.store.project(projectId).evolution, undefined);
  for (let i = 0; i < 8; i++)
    runtime.store.putItem(
      source.id,
      source.turnId!,
      {
        id: `history-${i}`,
        type: "agentMessage",
        text: `历史讨论 ${i + 1}\n\n${"保留已有范围与约定，让本次检查只处理明确的问题。\n\n".repeat(4)}`,
        status: "completed",
      },
      true,
    );
  const service = runtime.productOutline,
    job = await service.begin(projectId);
  service.attach(job.id, "source-index", "source-read");
  const features = await Promise.all(
    ["search-reset", "export-records"].map(async (id) => ({
      id,
      title: id === "search-reset" ? "搜索笔记" : "导出笔记",
      summary:
        id === "search-reset"
          ? "按关键词查找笔记，清空后恢复完整列表。"
          : "将完整笔记导出为可保留的数据。",
      behavior: ["恢复或导出全部三条笔记"],
      limits: [],
      evidence: [
        {
          path: path.join(
            project,
            id === "search-reset" ? "search.mjs" : "export.mjs",
          ),
          label: "实际功能实现",
          content: await readFile(
            path.join(
              project,
              id === "search-reset" ? "search.mjs" : "export.mjs",
            ),
            "utf8",
          ),
        },
      ],
      checks: [
        {
          id: id + "-contract",
          label: "完整记录",
          status: "unverified",
          expected: "包含全部三条笔记",
          observed: "尚未核对",
          evidence: [],
        },
      ],
      relatedIds: [],
    })),
  );
  service.stage(job.id, "source-read", {
    token: job.token,
    basisRevision: job.basisRevision,
    sourceVersion: job.sourceVersion,
    summary: "本地笔记的搜索与导出。",
    groups: [{ id: "notes", title: "笔记", features }],
  });
  await service.complete(job.id, "source-read");
  const experience = await runtime.command({
    type: "experience.start",
    runId: source.id,
    artifactId: source.artifacts![0]!.id,
    mode: "confirm",
    commandId: randomUUID(),
  });
  const review = await until(experience.runId!, true);
  const finding = review.experience!.findings.find(
      (f) => f.key === "search-reset",
    )!,
    suggestion = review.experience!.findings.find(
      (f) => f.kind === "inferred",
    )!;
  assert.deepEqual(finding.featureIds, ["search-reset"]);
  const attachment = path.join(project, "search.mjs");
  await writeFile(
    path.join(scratch, "fixture.json"),
    JSON.stringify({
      projectId,
      conversationId: review.conversationId,
      runId: review.id,
      findingId: finding.id,
      suggestionId: suggestion.id,
      attachment,
    }),
  );
  await runtime.close();
  runtime = undefined;
  const codex = path.join(scratch, "codex-fixture");
  await writeFile(
    codex,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then\n  echo 'codex-cli 0.166.0'\n  exit 0\nfi\nexec ${shellQuote(process.execPath)} ${shellQuote(fixture)} "$@"\n`,
  );
  await chmod(codex, 0o700);
  const main = path.join(scratch, "main.cjs");
  await build({
    entryPoints: [
      path.join(appRoot, "scripts/smoke-improvement-links-main.ts"),
    ],
    outfile: main,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SELFME_DATA_DIR: data,
    SELFME_CODEX_PATH: codex,
    SELFME_WINDOW_TITLE: "SelfMe · 关联验收",
    SELFME_LINKAGE_REVIEW_DATA: scratch,
    SELFME_LINKAGE_APP_ROOT: process.argv.includes("--packaged")
      ? path.join(
          appRoot,
          `release/mac-${process.arch}/SelfMe.app/Contents/Resources/app.asar`,
        )
      : appRoot,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(createRequire(import.meta.url)("electron") as string, [main], {
    cwd: appRoot,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "",
    error = "";
  child.stdout!.on("data", (value) => {
    output += String(value);
    process.stdout.write(value);
  });
  child.stderr!.on("data", (value) => {
    error = (error + String(value)).slice(-16000);
  });
  const timer = setTimeout(() => child?.kill("SIGTERM"), 10 * 60_000);
  const [code] = await once(child, "exit");
  clearTimeout(timer);
  assert.equal(code, 0, error);
  assert.match(output, /"improvementLinks":true/, error);
} finally {
  await runtime?.close();
  if (child && child.exitCode === null) child.kill("SIGTERM");
  await rm(scratch, { recursive: true, force: true });
}
