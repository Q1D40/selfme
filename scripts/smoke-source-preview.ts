import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { build as buildRenderer } from "vite";
import { Store } from "../packages/engine/src/store.ts";
import { ProjectOutlineService } from "../packages/engine/src/product-outline.ts";
import type { ResourceView } from "../packages/contracts/src/contracts.ts";

/** Real core snapshots and the actual React preview in an isolated native Electron window.
 * No model, browser debugging connection, user's database or project is used. */
const appRoot = fileURLToPath(new URL("../", import.meta.url));
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-source-preview-")),
);
const htmlEntry = path.join(
  appRoot,
  "tests/fixtures",
  `.source-preview-${randomUUID()}.html`,
);
let child: ReturnType<typeof spawn> | undefined;
let store: Store | undefined;
try {
  const project = path.join(scratch, "project"),
    projectId = randomUUID();
  const files = ["client", "server"].map((name) =>
    path.join(
      project,
      "packages",
      name,
      "src",
      "long-source-preview-component.ts",
    ),
  );
  const source = Array.from(
    { length: 420 },
    (_, i) =>
      `export const line${i + 1} = '${i + 1} ${"Unicode 内容 · ".repeat(30)}';`,
  ).join("\r\n");
  for (const file of files) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, source);
  }
  const database = path.join(scratch, "state.sqlite");
  store = new Store(database);
  store.putProject({
    id: projectId,
    name: "Source Preview",
    path: project,
    directories: [project],
    createdAt: new Date().toISOString(),
  });
  const service = new ProjectOutlineService(store);
  async function organize() {
    const job = await service.begin(projectId);
    service.attach(job.id, "thread", "turn");
    service.stage(job.id, "turn", {
      token: job.token,
      basisRevision: job.basisRevision,
      sourceVersion: job.sourceVersion,
      summary: "源码预览检查",
      groups: [
        {
          id: "source",
          title: "源码",
          features: [
            {
              id: "search",
              title: "搜索",
              summary: "关键词搜索",
              behavior: ["匹配文本"],
              limits: [],
              evidence: [
                {
                  path: files[0],
                  label: "关键词搜索实现",
                  content: source.split("\r\n")[99]!.slice(0, 100),
                },
                {
                  path: files[0],
                  label: "导出实现",
                  content: source.split("\r\n")[319]!.slice(0, 100),
                },
                {
                  path: files[1],
                  label: "服务实现",
                  content: source.split("\r\n")[199]!.slice(0, 100),
                },
              ],
              checks: [],
              relatedIds: [],
            },
          ],
        },
      ],
    });
    return service.complete(job.id, "turn");
  }
  let current = await organize();
  const sources: ResourceView[] = [0, 1, 2].map((index) =>
    service.sourceEvidence(projectId, current.revision, "search", index),
  );
  await writeFile(files[0]!, source + "\r\n// next saved source version");
  current = await organize();
  sources.push(
    service.sourceEvidence(projectId, current.revision, "search", 0),
  );
  // Simulate a migrated ledger whose historical full file was never retained.
  store.db
    .prepare(
      "DELETE FROM project_outline_sources WHERE project_id=? AND source_version=?",
    )
    .run(projectId, current.currentVersion);
  sources.push(
    service.sourceEvidence(projectId, current.revision, "search", 0),
  );
  assert.equal(sources[4]!.kind, "text");
  store.close();
  store = undefined;
  const reopened = new Store(database);
  try {
    const row = reopened.db
      .prepare(
        "SELECT content FROM project_outline_sources WHERE project_id=? AND source_version=? AND path=?",
      )
      .get(
        projectId,
        sources[0]!.kind === "text" ? sources[0].source!.sourceVersion : "",
        files[0]!,
      );
    assert.equal(
      row?.content,
      source,
      "Earlier full source must persist across SQLite reopen and a new version.",
    );
  } finally {
    reopened.close();
  }
  await writeFile(path.join(scratch, "sources.json"), JSON.stringify(sources));
  await writeFile(
    htmlEntry,
    '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./source-preview.tsx"></script></body></html>',
  );
  // Exercise the same production bundler and plugins as the shipped renderer.
  // A browser-only esbuild fixture can miss CommonJS/global attachment differences.
  await buildRenderer({
    configFile: path.join(appRoot, "apps/studio/vite.config.ts"),
    root: path.dirname(htmlEntry),
    publicDir: false,
    logLevel: "error",
    build: {
      outDir: path.join(scratch, "renderer"),
      emptyOutDir: true,
      rolldownOptions: { input: htmlEntry },
    },
  });
  const main = path.join(scratch, "main.cjs");
  await build({
    entryPoints: [path.join(appRoot, "scripts/smoke-source-preview-main.ts")],
    outfile: main,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SELFME_SOURCE_PREVIEW_DATA: scratch,
    SELFME_SOURCE_PREVIEW_HTML: path.join(
      scratch,
      "renderer",
      path.basename(htmlEntry),
    ),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(createRequire(import.meta.url)("electron") as string, [main], {
    cwd: appRoot,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "",
    err = "";
  child.stdout!.on("data", (data) => (out += String(data)));
  child.stderr!.on("data", (data) => (err += String(data)));
  const timer = setTimeout(() => child?.kill("SIGTERM"), 60000);
  const [code] = await once(child, "exit");
  clearTimeout(timer);
  assert.equal(code, 0, err);
  assert.match(out, /"sourcePreview":true/, err);
  console.log(out.trim());
} finally {
  store?.close();
  if (child && child.exitCode === null) child.kill("SIGTERM");
  await rm(htmlEntry, { force: true });
  await rm(scratch, { recursive: true, force: true });
}
