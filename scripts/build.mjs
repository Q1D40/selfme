import { build as bundle } from "esbuild";
import { build as buildRenderer } from "vite";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { cp, rm } from "node:fs/promises";
import { appRoot, uiSourceVersion } from "./ui-source.mjs";
import { writeSharedManifest } from "./shared-ui-check.mjs";
import { buildAwaken } from "./build-awaken.mjs";
import { buildComputerUse } from "./build-computer-use.mjs";
import { prepareVoiceInput } from "./prepare-voice-input.mjs";

export async function buildDesktop() {
  await Promise.all([buildComputerUse(), buildAwaken(), prepareVoiceInput()]);
  await rm("dist/capabilities", { recursive: true, force: true });
  await cp("resources/capabilities", "dist/capabilities", { recursive: true });
  await bundle({
    entryPoints: {
      main: "apps/desktop/src/main.ts",
      preload: "apps/desktop/src/preload.ts",
      "awaken-hud-preload": "apps/desktop/src/awaken-hud-preload.ts",
      "development/awaken-diagnostics":
        "apps/desktop/src/awaken-development.ts",
      core: "apps/desktop/src/core-process.ts",
      "voice-worker": "apps/desktop/src/voice-worker.ts",
    },
    outdir: "dist/desktop",
    outExtension: { ".js": ".cjs" },
    platform: "node",
    format: "cjs",
    target: "node24",
    bundle: true,
    packages: "external",
    external: ["electron"],
    sourcemap: true,
  });
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const uiSource = uiSourceVersion();
  await buildDesktop();
  await buildRenderer({ configFile: "apps/studio/vite.config.ts" });
  await rm("dist/renderer/capabilities", { recursive: true, force: true });
  if (uiSource !== uiSourceVersion())
    throw new Error("Sources changed during build; rebuild before reviewing.");
  await writeSharedManifest({
    directory: path.join(appRoot, "dist/renderer"),
    entry: "index.html",
    uiSource,
  });
}
