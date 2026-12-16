import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { build } from "esbuild";

const appRoot = fileURLToPath(new URL("../", import.meta.url)),
  scratch = await mkdtemp(path.join(os.tmpdir(), "selfme-web-preview-")),
  entry = path.join(scratch, "main.cjs");
let child: ReturnType<typeof spawn> | undefined;
try {
  await build({
    entryPoints: [path.join(appRoot, "scripts/smoke-web-preview-main.ts")],
    outfile: entry,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SELFME_PREVIEW_SMOKE_DATA: path.join(scratch, "data"),
    ...(process.argv.includes("--public-only") && {
      SELFME_PREVIEW_PUBLIC_ONLY: "1",
    }),
    ...(process.argv.includes("--public-live") && {
      SELFME_PREVIEW_PUBLIC_LIVE: "1",
    }),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const electron = createRequire(import.meta.url)("electron") as string;
  child = spawn(electron, [entry], {
    cwd: appRoot,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "",
    err = "";
  child.stdout!.on("data", (c) => (out += c));
  child.stderr!.on("data", (c) => (err += c));
  const timer = setTimeout(() => child?.kill("SIGTERM"), 75000);
  const [code] = await once(child, "exit");
  clearTimeout(timer);
  assert.equal(code, 0, out + err);
  assert.match(
    out,
    process.argv.includes("--public-only")
      ? /"viewsReclaimed":true/
      : /"nativePreview":true/,
    err,
  );
  console.log(out.trim());
} finally {
  if (child && child.exitCode === null) child.kill("SIGTERM");
  await rm(scratch, { recursive: true, force: true });
}
