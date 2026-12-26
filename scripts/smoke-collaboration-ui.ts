import { macDevArchive } from "./development-package-paths.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdtemp,
  mkdir,
  writeFile,
  chmod,
  rm,
  realpath,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const appFlag = process.argv.indexOf("--app");
const packageApp = appFlag < 0 ? null : process.argv[appFlag + 1];
if (appFlag >= 0 && !packageApp)
  throw Error("--app requires a staged SelfMe.app path");
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-collaboration-ui-")),
);
let child: ReturnType<typeof spawn> | undefined;
try {
  const project = path.join(scratch, "notes"),
    data = path.join(scratch, "data"),
    fixture = path.join(root, "tests/fixtures/agent-server.mjs");
  await mkdir(project);
  await mkdir(data);
  const qwen = path.join(scratch, "qwen"),
    qwenStore = path.join(scratch, "qwen-store");
  await mkdir(qwenStore);
  await writeFile(
    qwen,
    `#!${process.execPath}\nif(process.argv.includes('--version'))console.log('qwen 1.0.0-preview.1 (fixture)');else if(process.argv.includes('--help'))console.log('stdio headless --model');else{process.argv.push('--fixture-store',${JSON.stringify(qwenStore)});import(${JSON.stringify(new URL("../tests/fixtures/qwen-acp-protocol.mjs", import.meta.url).href)})}\n`,
  );
  await chmod(qwen, 0o700);
  await writeFile(
    path.join(project, "search.mjs"),
    "export const normalized = false;\n",
  );
  await writeFile(
    path.join(scratch, "fixture.json"),
    JSON.stringify({ project, qwen, qwenStore }),
  );
  const quote = (v: string) => "'" + v.replaceAll("'", "'\\''") + "'";
  const codex = path.join(scratch, "codex");
  await writeFile(
    codex,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then\n echo 'codex-cli 0.167.0'\n exit 0\nfi\nexec ${quote(process.execPath)} ${quote(fixture)} "$@"\n`,
  );
  await chmod(codex, 0o700);
  const entry = path.join(scratch, "main.cjs");
  await build({
    entryPoints: [path.join(root, "scripts/smoke-collaboration-ui-main.ts")],
    outfile: entry,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
  });
  if (process.env.SELFME_REVIEW_DIR)
    await mkdir(process.env.SELFME_REVIEW_DIR, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SELFME_DATA_DIR: data,
    SELFME_CODEX_PATH: codex,
    SELFME_COLLAB_QA_DIR: scratch,
    SELFME_COLLAB_QA_ROOT: packageApp
      ? path.join(path.resolve(packageApp), "Contents/Resources/app.asar")
      : process.argv.includes("--packaged")
        ? path.join(root, macDevArchive)
        : root,
    SELFME_WINDOW_TITLE: "SelfMe · 独立协作验收",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const phase of ["exercise", "reopen"]) {
    child = spawn(
      createRequire(import.meta.url)("electron") as string,
      [entry],
      {
        cwd: root,
        env: { ...env, SELFME_COLLAB_QA_PHASE: phase },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "",
      errors = "";
    child.stdout!.on("data", (b) => {
      output += String(b);
      process.stdout.write(b);
    });
    child.stderr!.on(
      "data",
      (b) => (errors = (errors + String(b)).slice(-18000)),
    );
    const timer = setTimeout(() => child?.kill("SIGTERM"), 150000);
    const [code] = await once(child, "exit");
    clearTimeout(timer);
    assert.equal(code, 0, errors);
    const marker =
      phase === "exercise"
        ? /"collaborationUI":true/
        : /"collaborationReopen":true/;
    assert.match(
      output,
      marker,
      errors || "Missing completion record for " + phase,
    );
  }
} finally {
  if (child?.exitCode === null) child.kill("SIGTERM");
  await rm(scratch, { recursive: true, force: true });
}
