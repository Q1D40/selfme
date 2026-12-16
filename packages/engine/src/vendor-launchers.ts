import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { releaseVersion } from "./tool-distributions.ts";

type Reader = (file: string) => Promise<string | undefined>;

/** Read only launcher scripts and installation receipts, with a bounded size. */
export async function readInstallationText(file: string) {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > 64 * 1024) return;
    return (await readFile(file, "utf8")).replace(/^\uFEFF/, "").trimEnd();
  } catch {
    // A missing vendor file leaves the installation unrecognized.
  }
}

export async function readInstallationJson(read: Reader, file: string) {
  const text = await read(file);
  if (!text) return;
  try {
    const data: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    return data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : undefined;
  } catch {
    // The updater cannot use malformed receipts.
  }
}

function unixQuote(value: string) {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

function unixLiteral(value: string) {
  if (/^'[^']*'(?:\"'\"'[^']*')*$/.test(value))
    return value.slice(1, -1).replaceAll("'\"'\"'", "'");
}

function qwenManifest(
  manifest: Record<string, unknown> | undefined,
  windows: boolean,
) {
  if (
    manifest?.name !== "@qwen-code/qwen-code" ||
    !releaseVersion(manifest.version) ||
    !(windows ? /^win-(x64|arm64)$/ : /^darwin-(x64|arm64)$/).test(
      String(manifest.target),
    )
  )
    return;
  const runtime = manifest.runtime ?? "node";
  if (runtime === "node" || runtime === "bun") return runtime;
}

async function unixQwenBundle(entry: string) {
  if (
    path.basename(entry) !== "qwen" ||
    path.basename(path.dirname(entry)) !== "bin"
  )
    return false;
  const root = path.dirname(path.dirname(entry));
  const runtime = qwenManifest(
    await readInstallationJson(
      readInstallationText,
      path.join(root, "manifest.json"),
    ),
    false,
  );
  if (!runtime) return false;
  const expected = [
    "#!/usr/bin/env sh",
    "set -e",
    'ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"',
    ...(runtime === "bun"
      ? ['export QWEN_TUI_RENDERER="${QWEN_TUI_RENDERER:-opentui}"']
      : []),
    'QWEN_CODE_LAUNCHER_PATH="$ROOT/bin/qwen" exec "$ROOT/' +
      (runtime === "bun" ? "bun/bin/bun" : "node/bin/node") +
      '" "$ROOT/lib/cli-entry.js" "$@"',
  ].join("\n");
  return (await readInstallationText(entry)) === expected;
}

export async function officialUnixQwenLauncher(entry: string) {
  const source = await readInstallationText(entry);
  const match = source?.match(/^#!\/usr\/bin\/env sh\nexec (.+) "\$@"$/);
  const target = match && unixLiteral(match[1]);
  if (target && path.isAbsolute(target) && path.basename(entry) === "qwen")
    return unixQwenBundle(target);
  return unixQwenBundle(entry);
}

const miniMaxPackage = "@minimax-ai/code";
function miniMaxReceipt(receipt: Record<string, unknown> | undefined) {
  return (
    receipt?.product === "minimax-code" &&
    receipt.schemaVersion === 2 &&
    receipt.layoutVersion === 2 &&
    receipt.packageName === miniMaxPackage &&
    receipt.updateOwner === "npm-prefix" &&
    receipt.releasesDirectory === "releases" &&
    receipt.currentFile === "current"
  );
}

function miniMaxVersion(
  packageInfo: Record<string, unknown> | undefined,
  release: string,
) {
  return (
    packageInfo?.name === miniMaxPackage &&
    releaseVersion(packageInfo.version) === releaseVersion(release)
  );
}

function miniMaxBin(packageInfo: Record<string, unknown> | undefined) {
  const raw = (packageInfo?.bin as { mcode?: unknown } | undefined)?.mcode;
  if (typeof raw !== "string") return;
  const bin = raw.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  if (/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.(?:mjs|js)$/.test(bin))
    return bin;
}

export async function officialUnixMiniMaxLauncher(entry: string) {
  if (
    path.basename(entry) !== "mcode" ||
    path.basename(path.dirname(entry)) !== "bin"
  )
    return false;
  const root = path.dirname(path.dirname(entry));
  const stable = [
    "#!/bin/sh",
    "set -eu",
    'root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)',
    "release=$(tr -d '\\r\\n' < \"$root/current\")",
    'case "$release" in ""|*[!0-9A-Za-z._-]*) echo "Invalid MCode current release pointer." >&2; exit 1;; esac',
    'exec "$root/releases/$release/.mcode-launcher" "$@"',
  ].join("\n");
  if ((await readInstallationText(entry)) !== stable) return false;
  const [receipt, release] = await Promise.all([
    readInstallationJson(readInstallationText, path.join(root, "install.json")),
    readInstallationText(path.join(root, "current")),
  ]);
  if (
    !miniMaxReceipt(receipt) ||
    !release ||
    !releaseVersion(release) ||
    typeof receipt?.prefix !== "string" ||
    typeof receipt.nodeExecutable !== "string" ||
    !path.isAbsolute(receipt.nodeExecutable) ||
    (await realpath(receipt.prefix).catch(() => undefined)) !== root
  )
    return false;
  const releaseRoot = path.join(root, "releases", release);
  const packageDirectory = "lib/node_modules/" + miniMaxPackage;
  const [packageInfo, launcher] = await Promise.all([
    readInstallationJson(
      readInstallationText,
      path.join(releaseRoot, packageDirectory, "package.json"),
    ),
    readInstallationText(path.join(releaseRoot, ".mcode-launcher")),
  ]);
  const bin = miniMaxBin(packageInfo);
  if (!bin || !miniMaxVersion(packageInfo, release) || !launcher) return false;
  const lines = launcher.split("\n");
  return (
    lines.length === 9 &&
    lines[0] === "#!/bin/sh" &&
    lines[1] === "set -eu" &&
    lines[2] === 'root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)' &&
    lines[3] === "node=" + unixQuote(receipt.nodeExecutable) &&
    lines[4] === 'if [ ! -x "$node" ]; then' &&
    /^  printf "%s\\n"(?: "[^"\x60$\\]*")+ >&2$/.test(
      lines[5].replaceAll("$node", "node"),
    ) &&
    lines[6] === "  exit 127" &&
    lines[7] === "fi" &&
    lines[8] ===
      'exec "$node" "$root/' + packageDirectory + "/" + bin + '" "$@"'
  );
}

type VendorLaunch = {
  tool: "qwen" | "minimax";
  file: string;
  entry: string;
  environment?: NodeJS.ProcessEnv;
};

const win = path.win32;
const batchText = (source: string) =>
  source
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .trimEnd();
const sameWindowsPath = (a: string, b: string) => win.relative(a, b) === "";

async function windowsQwenLauncher(
  file: string,
  source: string,
  read: Reader,
): Promise<VendorLaunch | undefined> {
  const outer = source.match(/^@echo off\ncall "([^"\r\n%]+)" %\*$/i);
  if (outer) {
    const target = outer[1];
    if (
      !win.isAbsolute(target) ||
      win.basename(target).toLowerCase() !== "qwen.cmd" ||
      sameWindowsPath(file, target)
    )
      return;
    const contents = await read(target);
    if (!contents) return;
    file = target;
    source = batchText(contents);
  }
  const root = win.dirname(win.dirname(file));
  const runtime = qwenManifest(
    await readInstallationJson(read, win.join(root, "manifest.json")),
    true,
  );
  if (!runtime || win.basename(win.dirname(file)).toLowerCase() !== "bin")
    return;
  const relativeRuntime = runtime === "bun" ? "bun\\bun.exe" : "node\\node.exe";
  const expected = [
    "@echo off",
    "setlocal",
    'set "ROOT=%~dp0.."',
    ...(runtime === "bun"
      ? ['if not defined QWEN_TUI_RENDERER set "QWEN_TUI_RENDERER=opentui"']
      : []),
    'set "QWEN_CODE_LAUNCHER_PATH=%ROOT%\\bin\\qwen.cmd"',
    '"%ROOT%\\' + relativeRuntime + '" "%ROOT%\\lib\\cli-entry.js" %*',
    "exit /b %ERRORLEVEL%",
  ].join("\n");
  if (source.toLowerCase() !== expected.toLowerCase()) return;
  return {
    tool: "qwen",
    file: win.join(root, relativeRuntime),
    entry: win.join(root, "lib", "cli-entry.js"),
    environment: {
      QWEN_CODE_LAUNCHER_PATH: file,
      ...(runtime === "bun" ? { QWEN_TUI_RENDERER: "opentui" } : {}),
    },
  };
}

async function windowsMiniMaxLauncher(
  file: string,
  source: string,
  read: Reader,
): Promise<VendorLaunch | undefined> {
  const expected = [
    "@ECHO off",
    "SETLOCAL",
    'SET /P MCODE_RELEASE=<"%~dp0current"',
    'ECHO(%MCODE_RELEASE%| %SystemRoot%\\System32\\findstr.exe /R /X "[0-9A-Za-z][0-9A-Za-z._-]*" >NUL || EXIT /B 1',
    'CALL "%~dp0releases\\%MCODE_RELEASE%\\.mcode-launcher.cmd" %*',
    "EXIT /B %ERRORLEVEL%",
  ].join("\n");
  if (source.toLowerCase() !== expected.toLowerCase()) return;
  const root = win.dirname(file);
  const [receipt, release] = await Promise.all([
    readInstallationJson(read, win.join(root, "install.json")),
    read(win.join(root, "current")),
  ]);
  const version = release?.trim();
  if (
    !miniMaxReceipt(receipt) ||
    typeof receipt?.prefix !== "string" ||
    !sameWindowsPath(receipt.prefix, root) ||
    !version ||
    !releaseVersion(version)
  )
    return;

  const directory = win.join(root, "releases", version);
  const packagePath = "node_modules\\@minimax-ai\\code\\";
  const [manifest, launcher] = await Promise.all([
    readInstallationJson(
      read,
      win.join(directory, packagePath, "package.json"),
    ),
    read(win.join(directory, ".mcode-launcher.cmd")),
  ]);
  const bin = miniMaxBin(manifest);
  if (!launcher || !bin || !miniMaxVersion(manifest, version)) return;
  const command = batchText(launcher).match(
    /^@echo off\n"([^"\r\n]+)" "%~dp0([^"\r\n]+)" %\*\nexit \/b %ERRORLEVEL%$/i,
  );
  if (
    !command ||
    command[2].toLowerCase() !==
      (packagePath + bin.replaceAll("/", "\\")).toLowerCase()
  )
    return;
  const node = command[1].replaceAll("%%", "%");
  if (!win.isAbsolute(node) || win.basename(node).toLowerCase() !== "node.exe")
    return;
  return {
    tool: "minimax",
    file: node,
    entry: win.join(directory, packagePath, bin),
  };
}

/** Resolve the dispatchers emitted by the vendors without going through cmd.exe. */
export async function windowsVendorLauncher(
  file: string,
  contents: string,
  read = readInstallationText,
) {
  switch (win.basename(file).toLowerCase()) {
    case "qwen.cmd":
      return windowsQwenLauncher(file, batchText(contents), read);
    case "mcode.cmd":
      return windowsMiniMaxLauncher(file, batchText(contents), read);
  }
}
