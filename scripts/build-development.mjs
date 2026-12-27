import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, rename, rm, rmdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractFile } from "@electron/asar";
import {
  developmentIdentity,
  releaseIdentity,
} from "../apps/desktop/src/desktop-identity.ts";
import {
  desktopArchitectures,
  desktopPlatforms,
} from "../packages/contracts/src/desktop-release.ts";
import { appRoot } from "./ui-source.mjs";
import { buildAwaken } from "./build-awaken.mjs";
import { buildComputerUse } from "./build-computer-use.mjs";
import { prepareVoiceInput } from "./prepare-voice-input.mjs";
import { inspectPayload, source as buildSource } from "./build-release.mjs";
import { developmentFolder } from "./development-package-paths.ts";

const release = path.join(appRoot, "release");
const exists = async (dir) => {
  try {
    if (!(await lstat(dir)).isDirectory())
      throw Error("Expected a real directory: " + dir);
    return true;
  } catch (e) {
    if (e.code === "ENOENT") return false;
    throw e;
  }
};

export function developmentPath(platform, arch) {
  return path.join(release, developmentFolder(platform, arch));
}

// A signed daily build keeps its identity across rebuilds. Do not silently
// replace it with an ad hoc build if a local certificate becomes unavailable.
function designatedRequirement(bundle) {
  const info = execFileSync("/usr/bin/codesign", ["-d", "-r-", bundle], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
  if (!info.includes("designated =>"))
    throw Error("Missing macOS signing requirement");
  return info.trim();
}

async function validateDestination({ mac, from, to }) {
  let legacy = false;
  if (!(await exists(to))) {
    if (!mac || path.basename(to) !== developmentIdentity.name + ".app") return;
    const previous = path.join(path.dirname(to), releaseIdentity.name + ".app");
    if (!(await exists(previous))) return;
    to = previous;
    legacy = true;
  }
  const resources = path.join(to, mac ? "Contents/Resources" : "resources");
  const old = JSON.parse(
    extractFile(path.join(resources, "app.asar"), "package.json").toString(),
  );
  if (
    old.name !== "selfme" ||
    old.selfmeDistribution?.channel === "direct" ||
    (legacy && old.selfmeDistribution?.channel !== "development")
  )
    throw Error("Refusing to overwrite an unrelated or release build: " + to);
  if (mac) {
    const running = execFileSync("/bin/ps", ["-axo", "command="], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    if (
      running
        .split("\n")
        .some((line) => line.trimStart().startsWith(to + "/Contents/"))
    )
      throw Error("Exit the running development app before replacing it.");
    // Only the bundle ID changes on the first upgrade of a local Dev build.
    // Keep the exact same signing requirement for the developer certificate.
    const previous = legacy
      ? designatedRequirement(to).replace(
          `identifier "${releaseIdentity.id}"`,
          `identifier "${developmentIdentity.id}"`,
        )
      : designatedRequirement(to);
    if (
      !previous.includes("designated => cdhash") &&
      previous !== designatedRequirement(from)
    )
      throw Error(
        "Local development signing identity changed. Previous build retained.",
      );
  }
  return to;
}

// Validate the complete batch before moving any previous build. Old copies
// stay in a separate directory until every new package has been put in place.
export async function installDevelopment(items, backup) {
  const validated = [];
  for (const item of items)
    validated.push({ ...item, previous: await validateDestination(item) });
  const changes = [];
  try {
    for (const { from, to, previous } of validated) {
      const old = path.join(backup, String(changes.length));
      if (previous) await rename(previous, old);
      changes.push({ from, to, old, previous, installed: false });
      await rename(from, to);
      changes.at(-1).installed = true;
    }
  } catch (error) {
    for (const item of changes.reverse()) {
      if (item.installed) await rename(item.to, item.from);
      if (item.previous) await rename(item.old, item.previous);
    }
    throw error;
  }
  await rm(backup, { recursive: true });
}

async function buildDevelopment(what) {
  if (![...desktopPlatforms, "all"].includes(what))
    throw Error("Expected darwin, win32 or all");
  const platforms = what === "all" ? desktopPlatforms : [what];
  if (platforms.includes("darwin") && process.platform !== "darwin")
    throw Error("macOS development builds require a Mac.");
  const { default: config } = await import("../electron-builder.config.mjs");
  const { default: builder } = await import("electron-builder");
  const before = buildSource();
  await mkdir(release, { recursive: true });
  if (!(await exists(release))) throw Error("No release directory");
  const scratch = await mkdtemp(path.join(release, ".development-"));
  const items = [];
  try {
    for (const platform of platforms) {
      const mac = platform === "darwin";
      const output = path.join(scratch, platform);
      for (const arch of desktopArchitectures)
        await Promise.all([
          buildComputerUse(platform, arch),
          buildAwaken(platform, arch),
        ]);
      await prepareVoiceInput(platform, ...desktopArchitectures);
      await builder.build({
        projectDir: appRoot,
        publish: "never",
        config: {
          ...config,
          directories: { ...config.directories, output },
          extraMetadata: {
            ...config.extraMetadata,
            selfmeDistribution: {
              ...config.extraMetadata.selfmeDistribution,
              source: before,
            },
          },
        },
        targets: (mac
          ? builder.Platform.MAC
          : builder.Platform.WINDOWS
        ).createTarget(
          ["dir"],
          ...desktopArchitectures.map((arch) => builder.Arch[arch]),
        ),
      });
      for (const arch of desktopArchitectures) {
        const suffix = arch === "arm64" ? "-arm64" : "";
        const source = path.join(
          output,
          mac ? "mac" + suffix : "win" + suffix + "-unpacked",
        );
        await inspectPayload(source, { platform, arch }, "development", before);
        const destination = developmentPath(platform, arch);
        if (mac) {
          await mkdir(destination, { recursive: true });
          await exists(destination);
        }
        items.push({
          mac,
          from: mac
            ? path.join(source, developmentIdentity.name + ".app")
            : source,
          to: mac
            ? path.join(destination, developmentIdentity.name + ".app")
            : destination,
        });
      }
    }
    if (before !== buildSource())
      throw Error("Source changed during packaging. Previous builds retained.");
    const backup = await mkdtemp(path.join(release, ".previous-"));
    try {
      await installDevelopment(items, backup);
    } catch (error) {
      // If rollback itself failed the previous applications must survive cleanup.
      await rmdir(backup).catch(() =>
        console.warn("Previous builds retained in", backup),
      );
      throw error;
    }
    for (const item of items)
      console.log(
        "Development package verified:",
        path.relative(appRoot, item.to),
      );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await buildDevelopment(process.argv[2]);
