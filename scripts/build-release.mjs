import path from "node:path";
import { tmpdir } from "node:os";
import {
  readFile,
  mkdir,
  mkdtemp,
  writeFile,
  readdir,
  rm,
  copyFile,
  lstat,
  open,
} from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { extractFile, listPackage, uncache } from "@electron/asar";
import { updateKey as validateKey } from "../apps/desktop/src/update-proof.ts";
import { desktopIdentity } from "../apps/desktop/src/desktop-identity.ts";
import {
  checksumList,
  desktopPlatforms,
  desktopTargets,
  desktopArchitectures,
  installerName,
  repositorySlug,
  versionParts,
} from "../packages/contracts/src/desktop-release.ts";
import { appRoot, sourceDigest } from "./ui-source.mjs";
import { developmentFolder } from "./development-package-paths.ts";
import { buildAwaken } from "./build-awaken.mjs";
import { buildComputerUse } from "./build-computer-use.mjs";
import { prepareVoiceInput } from "./prepare-voice-input.mjs";

const json = async (filename) => JSON.parse(await readFile(filename, "utf8"));
const metadata = await json(path.join(appRoot, "package.json"));
const { repository, minimumSystem, updateKey } = await json(
  path.join(appRoot, "release.json"),
);
const { version } = metadata;
versionParts(version);
const lock = await json(path.join(appRoot, "package-lock.json"));
if (lock.version !== version || lock.packages?.[""]?.version !== version)
  throw Error(
    "Set the same version in package.json and package-lock.json before packaging.",
  );
if (repository !== null) repositorySlug(repository);
const directory = path.join(appRoot, "release", "candidates", version);
const work = path.join(appRoot, ".cache", "release-build", version);
const targets = (platform) =>
  desktopTargets.filter((t) => t.platform === platform);
const bundleName = (t) => installerName(version, t.platform, t.arch);
const fileHash = async (name) => {
  const hash = createHash("sha256");
  for await (const data of createReadStream(name)) hash.update(data);
  return hash.digest("hex");
};

// Release builds never import the configuration that discovers a developer's identity.
export function releaseConfig(platform) {
  if (!desktopPlatforms.includes(platform)) throw Error("Unsupported platform");
  validateKey(updateKey);
  const base = metadata.build;
  return {
    ...base,
    directories: {
      ...base.directories,
      output: path.join(work, platform),
    },
    publish: null,
    extraMetadata: {
      selfmeDistribution: { channel: "direct", repository, updateKey },
    },
    mac: {
      ...base.mac,
      extraResources: [
        ...base.mac.extraResources,
        {
          from: "dist/update/darwin/${arch}/SelfMeUpdate",
          to: "update/SelfMeUpdate",
        },
      ],
      target: ["dmg"],
      identity: "-",
      notarize: false,
      hardenedRuntime: false,
      minimumSystemVersion: minimumSystem.macos,
    },
    dmg: { sign: false, writeUpdateInfo: false },
    win: { ...base.win, target: ["nsis"], signExecutable: false },
    nsis: {
      buildUniversalInstaller: false,
      differentialPackage: false,
      deleteAppDataOnUninstall: false,
    },
  };
}

export function directBuildEnvironment(env) {
  for (const key of Object.keys(env)) {
    if (
      /^(?:WIN_CSC_|CSC_|APPLE_|SELFME_MAC_DEVELOPMENT_IDENTITY$|GH_TOKEN$|GITHUB_TOKEN$|KEYCHAIN_NAME$)/i.test(
        key,
      )
    )
      delete env[key];
  }
  env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
}

// NSIS itself is a bootstrapper. Inspect the payload's PE headers, not its launcher CPU.
async function peHeaders(filename) {
  const fd = await open(filename, "r");
  try {
    const head = Buffer.alloc(64),
      pe = Buffer.alloc(264);
    await fd.read(head, 0, head.length, 0);
    const { bytesRead } = await fd.read(
      pe,
      0,
      pe.length,
      head.readUInt32LE(60),
    );
    if (
      head.readUInt16LE(0) !== 0x5a4d ||
      bytesRead !== pe.length ||
      pe.readUInt32LE(0) !== 0x4550
    )
      throw Error("Invalid PE file: " + filename);
    const machine = pe.readUInt16LE(4);
    const cert = 24 + (pe.readUInt16LE(24) === 0x20b ? 112 : 96) + 8 * 4;
    return {
      arch: machine === 0xaa64 ? "arm64" : machine === 0x8664 ? "x64" : "other",
      signed: pe.readUInt32LE(cert + 4) !== 0,
    };
  } finally {
    await fd.close();
  }
}

// Inspect the built archive so an accidentally bundled journal or missing
// overlay preload stops distribution before a release can be signed.
export function checkAwakenArchive(archive, channel) {
  const files = listPackage(archive).map((entry) =>
    entry.replaceAll("\\", "/"),
  );
  const recorder = "/dist/desktop/development/awaken-diagnostics.cjs";
  if (!files.includes("/dist/desktop/awaken-hud-preload.cjs"))
    throw Error("Missing Awaken overlay preload");
  if (channel === "development") {
    if (!files.includes(recorder))
      throw Error("Missing development Awaken diagnostic module");
    return;
  }
  if (
    files.some(
      (entry) =>
        entry.startsWith("/dist/desktop/development/") ||
        entry.endsWith("/awaken-diagnostics.cjs"),
    ) ||
    /["']awaken-dev["']/.test(
      extractFile(archive, "dist/desktop/main.cjs").toString(),
    )
  )
    throw Error("Unexpected Awaken diagnostic module for " + channel);
}

export async function inspectPayload(
  folder,
  { platform, arch },
  channel = "direct",
  developmentSource,
) {
  const mac = platform === "darwin";
  const identity = desktopIdentity(true, channel);
  const bundle = mac ? path.join(folder, identity.name + ".app") : folder;
  const resources = mac
    ? path.join(bundle, "Contents/Resources")
    : path.join(bundle, "resources");
  const pkg = JSON.parse(
    extractFile(path.join(resources, "app.asar"), "package.json").toString(),
  );
  checkAwakenArchive(path.join(resources, "app.asar"), channel);
  if (
    pkg.name !== metadata.name ||
    pkg.productName !== identity.name ||
    pkg.version !== version ||
    pkg.selfmeDistribution?.channel !== channel ||
    pkg.selfmeDistribution.repository !== repository ||
    (channel === "development" &&
      developmentSource &&
      pkg.selfmeDistribution.source !== developmentSource) ||
    (channel === "direct" && pkg.selfmeDistribution.updateKey !== updateKey) ||
    (await readdir(resources)).includes("app-update.yml") ||
    (await readdir(resources)).includes("dev.png") !==
      (channel === "development")
  )
    throw Error("Wrong release version or update channel in " + resources);
  const voice = path.join(resources, "voice-input/native");
  const binaries = [
    path.join(
      bundle,
      mac ? "Contents/MacOS/" + identity.name : identity.name + ".exe",
    ),
    path.join(
      resources,
      "computer-use",
      mac ? "SelfMeComputerUse" : "SelfMeComputerUse.exe",
    ),
    path.join(resources, "awaken", mac ? "SelfMeAwaken" : "SelfMeAwaken.exe"),
    ...[
      "sherpa-onnx.node",
      ...(mac
        ? ["libsherpa-onnx-c-api.dylib", "libonnxruntime.dylib"]
        : [
            "sherpa-onnx-c-api.dll",
            "onnxruntime.dll",
            "onnxruntime_providers_shared.dll",
          ]),
    ].map((name) => path.join(voice, name)),
  ];
  if (mac && channel === "direct")
    binaries.push(path.join(resources, "update/SelfMeUpdate"));
  for (const file of binaries) {
    if (mac) {
      const actual = execFileSync("/usr/bin/lipo", ["-archs", file], {
        encoding: "utf8",
      })
        .trim()
        .split(/\s+/);
      if (
        !actual.includes(arch === "x64" ? "x86_64" : "arm64") ||
        (file === binaries[0] && actual.length !== 1)
      )
        throw Error("Wrong Mach-O architecture: " + file);
    } else if ((await peHeaders(file)).arch !== arch)
      throw Error("Wrong PE architecture: " + file);
  }
  if (mac) {
    execFileSync("/usr/bin/codesign", [
      "--verify",
      "--deep",
      "--strict",
      bundle,
    ]);
    const info = path.join(bundle, "Contents/Info.plist");
    for (const [key, value] of [
      ["CFBundleIdentifier", identity.id],
      ["CFBundleName", identity.name],
      ["CFBundleDisplayName", identity.name],
    ]) {
      const actual = execFileSync(
        "/usr/bin/plutil",
        ["-extract", key, "raw", info],
        { encoding: "utf8" },
      ).trim();
      if (actual !== value) throw Error("Unexpected " + key + " in " + info);
    }
    if (channel === "development") return;
    const declared = execFileSync(
      "/usr/bin/plutil",
      [
        "-extract",
        "LSMinimumSystemVersion",
        "raw",
        path.join(bundle, "Contents/Info.plist"),
      ],
      { encoding: "utf8" },
    ).trim();
    if (declared !== minimumSystem.macos)
      throw Error("Bundle and release.json disagree on minimumSystem.macos");
    // codesign writes the signing identity to stderr.
    const result = spawnSync("/usr/bin/codesign", ["-dv", bundle], {
      encoding: "utf8",
    });
    if (
      result.status !== 0 ||
      !/^Signature=adhoc$/m.test(result.stderr) ||
      /^Authority=/m.test(result.stderr)
    )
      throw Error("Release must use ad hoc signing only: " + bundle);
  }
}

// Verify what a user actually receives. Do not trust the intermediate unpacked
// folder: NSIS can otherwise contain multiple architectures under a single name.
async function inspectInstaller(installer, target) {
  const scratch = await mkdtemp(path.join(tmpdir(), "selfme-verify-"));
  let mounted = false;
  try {
    if (target.platform === "darwin") {
      execFileSync("hdiutil", [
        "attach",
        "-readonly",
        "-nobrowse",
        "-noautoopen",
        "-mountpoint",
        scratch,
        installer,
      ]);
      mounted = true;
      await inspectPayload(scratch, target);
    } else {
      if ((await peHeaders(installer)).signed)
        throw Error("Unexpected signing identity in " + installer);
      const { getPath7za } =
        await import("app-builder-lib/out/toolsets/7zip.js");
      const seven = await getPath7za();
      execFileSync(seven, ["e", "-o" + scratch, installer, "*.7z", "-r"]);
      const payload = target.arch === "arm64" ? "app-arm64.7z" : "app-64.7z";
      const files = await readdir(scratch);
      if (files.length !== 1 || files[0] !== payload)
        throw Error("Unexpected NSIS payload: " + files.join(", "));
      const extracted = path.join(scratch, "app");
      execFileSync(seven, ["x", "-o" + extracted, path.join(scratch, payload)]);
      await inspectPayload(extracted, target);
    }
  } finally {
    if (mounted) execFileSync("hdiutil", ["detach", scratch]);
    await rm(scratch, { recursive: true, force: true });
  }
}

async function buildPlatform(platform) {
  const before = source();
  directBuildEnvironment(process.env);
  const { default: builder } = await import("electron-builder");
  const mac = platform === "darwin";
  const config = releaseConfig(platform);
  const out = config.directories.output;
  await mkdir(out, { recursive: true });
  await rm(path.join(out, "verified.json"), { force: true });
  for (const arch of desktopArchitectures) {
    await Promise.all([
      buildComputerUse(platform, arch),
      buildAwaken(platform, arch),
    ]);
    if (mac) {
      const dir = path.join(appRoot, "dist/update/darwin", arch);
      await mkdir(dir, { recursive: true });
      execFileSync(
        "/usr/bin/xcrun",
        [
          "swiftc",
          "-O",
          "-target",
          (arch === "x64" ? "x86_64" : "arm64") + "-apple-macos14.0",
          path.join(appRoot, "apps/desktop/native/macos/Update.swift"),
          "-o",
          path.join(dir, "SelfMeUpdate"),
        ],
        { stdio: "inherit" },
      );
    }
  }
  await prepareVoiceInput(platform, ...desktopArchitectures);
  const artifacts = await builder.build({
    projectDir: appRoot,
    publish: "never",
    config,
    targets: (mac
      ? builder.Platform.MAC
      : builder.Platform.WINDOWS
    ).createTarget(
      [mac ? "dmg" : "nsis"],
      ...desktopArchitectures.map((arch) => builder.Arch[arch]),
    ),
  });
  const results = [];
  for (const target of targets(platform)) {
    const name = bundleName(target),
      installer = path.join(out, name);
    if (!artifacts.some((f) => path.resolve(f) === installer))
      throw Error("Build did not emit " + name);
    await inspectInstaller(installer, target);
    results.push({ ...target, name, sha256: await fileHash(installer) });
    console.log("Verified", name);
  }
  if (before !== source())
    throw Error("Source changed during build. Rebuild both platforms.");
  await writeFile(
    path.join(out, "verified.json"),
    JSON.stringify({ version, source: before, files: results }, null, 2) + "\n",
  );
}

export function source() {
  return sourceDigest(
    appRoot,
    [
      "apps/desktop/src",
      "apps/desktop/native/macos",
      "apps/studio/src",
      "packages",
      "resources",
      "packaging",
      "scripts",
    ],
    [
      "package.json",
      "package-lock.json",
      "release.json",
      "apps/studio/vite.config.ts",
      "LICENSE",
      "TRADEMARK.md",
      "PRIVACY.md",
      "THIRD_PARTY.md",
      ...windowsSources,
    ],
  );
}
const windowsSources = (
  await readdir(path.join(appRoot, "apps/desktop/native/windows"))
)
  .filter((n) => /\.(cs|csproj)$/.test(n))
  .map((n) => "apps/desktop/native/windows/" + n);

export async function verifySet(root, expectedSource, staged) {
  const files = [];
  for (const platform of desktopPlatforms) {
    const out = path.join(root, staged ? "installers" : platform);
    const verified = staged ?? (await json(path.join(out, "verified.json")));
    if (
      verified.version !== version ||
      verified.source !== expectedSource ||
      verified.files.length !==
        (staged ? desktopTargets.length : targets(platform).length)
    )
      throw Error("Stale or incomplete release build: " + platform);
    for (const target of targets(platform)) {
      const name = bundleName(target),
        file = path.join(out, name);
      const info = verified.files.find(
        (f) =>
          f.platform === platform && f.arch === target.arch && f.name === name,
      );
      const stat = await lstat(file);
      if (
        !info ||
        !stat.isFile() ||
        !stat.size ||
        info.sha256 !== (await fileHash(file))
      )
        throw Error("Release verification failed: " + name);
      files.push({ ...target, name, bytes: stat.size, sha256: info.sha256 });
    }
  }
  return files;
}

export async function assemble(
  root,
  expectedSource,
  verifyOnly,
  destination = root,
) {
  const output = path.join(destination, "installers");
  const index = path.join(destination, "release-index.json");
  // Staged installers remain verifiable after the build cache is cleared.
  const files = verifyOnly
    ? await verifySet(destination, expectedSource, await json(index))
    : await verifySet(root, expectedSource);
  if (!verifyOnly) await mkdir(output, { recursive: true });
  const allowed = new Set([...files.map((f) => f.name), "SHA256SUMS"]);
  const entries = await readdir(output, { withFileTypes: true });
  if (
    entries.some((e) => !e.isFile() || !allowed.has(e.name)) ||
    !(await lstat(output)).isDirectory()
  )
    throw Error("Unexpected file in " + output);
  for (const { platform, name, sha256 } of files) {
    const file = path.join(output, name);
    if (verifyOnly) continue;
    await copyFile(path.join(root, platform, name), file);
    if ((await fileHash(file)) !== sha256)
      throw Error("Copy verification failed: " + name);
  }
  const sums = checksumList(files);
  const record =
    JSON.stringify(
      { repository, version, source: expectedSource, files },
      null,
      2,
    ) + "\n";
  const checksums = path.join(output, "SHA256SUMS");
  if (!verifyOnly) {
    await writeFile(checksums, sums);
    await writeFile(index, record);
  } else if (
    (await readFile(checksums, "utf8")) !== sums ||
    (await readFile(index, "utf8")) !== record
  ) {
    throw Error("Release manifest or SHA256SUMS has changed");
  }
  return output;
}

// A clean release checkout needs no local builds. If this checkout also hosts
// daily builds, read the installed archives, never a sidecar or the build cache.
export async function verifyLocalDevelopment(root, expectedSource) {
  const stale = [];
  const platforms = new Set();
  const dev = desktopIdentity(true, "development");
  for (const { platform, arch } of desktopTargets) {
    const name = developmentFolder(platform, arch);
    const folder = path.join(root, name);
    try {
      if (!(await lstat(folder)).isDirectory())
        throw Error("Expected a directory: " + folder);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    const archive = path.join(
      folder,
      platform === "darwin"
        ? dev.name + ".app/Contents/Resources/app.asar"
        : "resources/app.asar",
    );
    try {
      const pkg = JSON.parse(extractFile(archive, "package.json").toString());
      if (
        pkg.name === metadata.name &&
        pkg.productName === dev.name &&
        pkg.version === version &&
        pkg.selfmeDistribution?.channel === "development" &&
        pkg.selfmeDistribution.source === expectedSource
      )
        continue;
    } catch {
      // Missing or unreadable payloads need the same rebuild as stale versions.
    } finally {
      uncache(archive);
    }
    stale.push(name);
    platforms.add(platform);
  }
  if (stale.length) {
    const which =
      platforms.size > 1 ? "all" : platforms.has("darwin") ? "mac" : "win";
    throw Error(
      "Stale or incomplete SelfMe Dev builds for " +
        version +
        ": " +
        stale.join(", ") +
        ". Quit SelfMe Dev, run npm run package:" +
        which +
        ", then rerun npm run release:preflight.",
    );
  }
}

export function checkSystemRequirements(minimum) {
  // The Mac helper targets macOS 14. Windows 11 is the desktop support
  // policy, independent of the Windows SDK version used by the helper.
  for (const [key, floor] of Object.entries({ macos: 14, windows: 11 })) {
    const value = minimum?.[key];
    if (
      typeof value !== "string" ||
      !/^[1-9]\d{0,2}(?:\.(?:0|[1-9]\d{0,4})){0,2}$/.test(value) ||
      Number(value.split(".")[0]) < floor
    )
      throw Error(
        `Set minimumSystem.${key} in release.json to a numeric version string of ${floor} or later.`,
      );
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const preflight = process.argv[2] === "preflight";
  if (preflight) repositorySlug(repository);
  const what = preflight ? "check" : process.argv[2];
  if (![...desktopPlatforms, "all", "stage", "check"].includes(what))
    throw Error("Expected darwin, win32, all, stage, check or preflight");
  checkSystemRequirements(minimumSystem);
  if ((what === "darwin" || what === "all") && process.platform !== "darwin")
    throw Error("macOS releases require a Mac.");
  if (what !== "check")
    await rm(path.join(directory, "release-index.json"), { force: true });
  for (const platform of desktopPlatforms)
    if (what === "all" || what === platform) await buildPlatform(platform);
  if (["all", "stage", "check"].includes(what)) {
    const expected = source();
    if (preflight)
      await verifyLocalDevelopment(path.join(appRoot, "release"), expected);
    console.log(
      "Verified all four installers in",
      await assemble(work, expected, what === "check", directory),
    );
  }
}
