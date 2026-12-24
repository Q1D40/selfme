// Opt-in paid check on a Mac. Real model, real input, offline disposable
// windows. No microphone, application profile or desktop image is uploaded.
// The other test suites cover the speech transport and installed system apps.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { build } from "esbuild";
import electron from "electron";

if (
  process.platform !== "darwin" ||
  !process.argv.includes("--live") ||
  !process.env.SELFME_AWAKEN_TEST_KEY
)
  throw Error(
    "Requires an idle Mac with the built helper, --live and a dedicated SELFME_AWAKEN_TEST_KEY. No calls made.",
  );
const dir = await mkdtemp(join(tmpdir(), "selfme-transfer-"));
try {
  const outfile = join(dir, "run.cjs");
  await build({
    entryPoints: ["scripts/awaken-transfer-macos.mjs"],
    bundle: true,
    platform: "node",
    external: ["electron"],
    outfile,
  });
  const child = spawn(
    electron,
    [
      outfile,
      "--live",
      ...(process.argv.includes("--extended") ? ["--extended"] : []),
      ...(process.argv.includes("--variations") ? ["--variations"] : []),
      ...(process.argv.includes("--workflows") ? ["--workflows"] : []),
      ...(process.argv.includes("--trace") ? ["--trace"] : []),
      ...process.argv.filter((arg) => arg.startsWith("--case=")),
    ],
    { env: { ...process.env, SELFME_TEST_HOME: dir }, stdio: "inherit" },
  );
  const [exit] = await once(child, "exit");
  process.exitCode = exit ?? 1;
} finally {
  await rm(dir, { recursive: true, force: true });
}
