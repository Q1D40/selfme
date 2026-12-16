import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isStandardToolInstallation } from "../packages/engine/src/tool-packages.ts";
import { windowsVendorLauncher } from "../packages/engine/src/vendor-launchers.ts";

async function fixture(writeTo: string, data: string | Buffer) {
  await mkdir(path.dirname(writeTo), { recursive: true });
  await writeFile(writeTo, data, { mode: 0o700 });
}

test(
  "official macOS version directories are recognized and scripts at native paths are rejected",
  {
    skip: process.platform !== "darwin",
  },
  async (t) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "selfme-native-layout-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const binary = Buffer.from("cffaedfe", "hex");
    const codex = path.join(
      home,
      ".codex/packages/standalone/releases/0.172.0-aarch64-apple-darwin",
    );
    const codexEntry = path.join(codex, "bin/codex");
    await fixture(codexEntry, binary);
    assert.equal(
      await isStandardToolInstallation("codex", codexEntry, home),
      false,
    );
    await fixture(
      path.join(codex, "codex-package.json"),
      JSON.stringify({
        variant: "codex",
        entrypoint: "bin/codex",
        version: "0.172.0",
        target: "aarch64-apple-darwin",
      }),
    );
    const alias = path.join(home, ".local/bin/codex");
    await mkdir(path.dirname(alias), { recursive: true });
    await symlink(codexEntry, alias);
    assert.equal(await isStandardToolInstallation("codex", alias, home), true);

    const grok = path.join(home, ".grok/downloads/grok-1.0.70-macos-aarch64");
    const grokUnified = path.join(
      home,
      ".grok/downloads/agent-host-2.0.15-macos-aarch64",
    );
    const qwen = path.join(home, ".qwen/bin/qwen/qwen-1.0.0-preview.1");
    const agy = path.join(home, ".local/bin/agy");
    for (const [tool, entry] of [
      ["grok", grok],
      ["grok", grokUnified],
      ["qwen", qwen],
      ["antigravity", agy],
    ] as const) {
      await fixture(entry, binary);
      assert.equal(
        await isStandardToolInstallation(tool, entry, home),
        true,
        tool,
      );
      await fixture(
        entry,
        '#!/bin/sh\nexport WORKSPACE_PROFILE=my-profile\nexec tool "$@"\n',
      );
      assert.equal(
        await isStandardToolInstallation(tool, entry, home),
        false,
        tool,
      );
    }
  },
);

const miniMaxReceipt = (prefix: string) => ({
  schemaVersion: 2,
  layoutVersion: 2,
  product: "minimax-code",
  packageName: "@minimax-ai/code",
  updateOwner: "npm-prefix",
  releasesDirectory: "releases",
  currentFile: "current",
  prefix,
});
const miniMaxManifest = {
  name: "@minimax-ai/code",
  version: "0.7.7",
  bin: { mcode: "./cli.js" },
};

test(
  "MiniMax's macOS install receipt and launcher resolve its exact released package",
  {
    skip: process.platform !== "darwin",
  },
  async (t) => {
    const home = await mkdtemp(
      path.join(os.tmpdir(), "selfme-minimax-layout-"),
    );
    t.after(() => rm(home, { recursive: true, force: true }));
    const root = path.join(home, ".minimax-code");
    const entry = path.join(root, "bin/mcode");
    const node = "/opt/homebrew/opt/node/bin/node";
    const release = path.join(root, "releases/0.7.7");
    const outer = [
      "#!/bin/sh",
      "set -eu",
      'root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)',
      "release=$(tr -d '\\r\\n' < \"$root/current\")",
      'case "$release" in ""|*[!0-9A-Za-z._-]*) echo "Invalid MCode current release pointer." >&2; exit 1;; esac',
      'exec "$root/releases/$release/.mcode-launcher" "$@"',
    ].join("\n");
    await fixture(entry, outer);
    await fixture(path.join(root, "current"), "0.7.7\n");
    await fixture(
      path.join(root, "install.json"),
      JSON.stringify({ ...miniMaxReceipt(root), nodeExecutable: node }),
    );
    await fixture(
      path.join(release, "lib/node_modules/@minimax-ai/code/package.json"),
      JSON.stringify(miniMaxManifest),
    );
    const inner = [
      "#!/bin/sh",
      "set -eu",
      'root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)',
      "node='" + node + "'",
      'if [ ! -x "$node" ]; then',
      '  printf "%s\\n" "MCode: Node runtime is missing: $node" >&2',
      "  exit 127",
      "fi",
      'exec "$node" "$root/lib/node_modules/@minimax-ai/code/cli.js" "$@"',
    ].join("\n");
    await fixture(path.join(release, ".mcode-launcher"), inner);
    assert.equal(
      await isStandardToolInstallation("minimax", entry, home),
      true,
    );
    await fixture(
      entry,
      outer.replace(
        "set -eu",
        'export MINIMAX_DATA_DIR="$root/profile"\nset -eu',
      ),
    );
    assert.equal(
      await isStandardToolInstallation("minimax", entry, home),
      false,
    );
    await fixture(entry, outer);
    await fixture(
      path.join(release, ".mcode-launcher"),
      inner.replace('exec "$node"', 'exec "$node" --inspect'),
    );
    assert.equal(
      await isStandardToolInstallation("minimax", entry, home),
      false,
    );
  },
);

test(
  "Qwen's macOS bundle is recognized through the official installer shim",
  {
    skip: process.platform !== "darwin",
  },
  async (t) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "selfme-qwen-layout-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const root = path.join(home, "Qwen Code", "qwen-code");
    const inner = path.join(root, "bin/qwen");
    const outer = path.join(home, ".local/bin/qwen");
    await fixture(
      path.join(root, "manifest.json"),
      JSON.stringify({
        name: "@qwen-code/qwen-code",
        target: "darwin-arm64",
        version: "0.28.7",
        runtime: "node",
      }),
    );
    await fixture(
      inner,
      [
        "#!/usr/bin/env sh",
        "set -e",
        'ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"',
        'QWEN_CODE_LAUNCHER_PATH="$ROOT/bin/qwen" exec "$ROOT/node/bin/node" "$ROOT/lib/cli-entry.js" "$@"',
      ].join("\n"),
    );
    await fixture(outer, "#!/usr/bin/env sh\nexec '" + inner + '\' "$@"\n');
    assert.equal(await isStandardToolInstallation("qwen", outer, home), true);
    await fixture(
      outer,
      "#!/usr/bin/env sh\nQWEN_TUI_RENDERER=ink exec '" + inner + '\' "$@"\n',
    );
    assert.equal(await isStandardToolInstallation("qwen", outer, home), false);
  },
);

test("Windows vendor wrappers resolve Node, CLI entry, and required environment without starting a shell", async () => {
  const qwenRoot = "C:\\Users\\Test User\\AppData\\Local\\qwen-code\\qwen-code";
  const qwenInner = qwenRoot + "\\bin\\qwen.cmd";
  const qwenOuter =
    "C:\\Users\\Test User\\AppData\\Local\\qwen-code\\bin\\qwen.cmd";
  const miniMaxRoot = "C:\\Users\\Test User\\.minimax-code";
  const miniMax = miniMaxRoot + "\\mcode.cmd";
  const version = miniMaxRoot + "\\releases\\0.7.7";
  const node = "C:\\Program Files\\nodejs\\node.exe";
  const files = new Map([
    [
      qwenRoot + "\\manifest.json",
      JSON.stringify({
        name: "@qwen-code/qwen-code",
        version: "0.28.7",
        target: "win-x64",
      }),
    ],
    [
      qwenInner,
      [
        "@echo off",
        "setlocal",
        'set "ROOT=%~dp0.."',
        'set "QWEN_CODE_LAUNCHER_PATH=%ROOT%\\bin\\qwen.cmd"',
        '"%ROOT%\\node\\node.exe" "%ROOT%\\lib\\cli-entry.js" %*',
        "exit /b %ERRORLEVEL%",
      ].join("\r\n"),
    ],
    [miniMaxRoot + "\\current", "0.7.7\r\n"],
    [
      miniMaxRoot + "\\install.json",
      "\uFEFF" + JSON.stringify(miniMaxReceipt(miniMaxRoot)),
    ],
    [
      version + "\\node_modules\\@minimax-ai\\code\\package.json",
      JSON.stringify(miniMaxManifest),
    ],
    [
      version + "\\.mcode-launcher.cmd",
      '@echo off\r\n"' +
        node +
        '" "%~dp0node_modules\\@minimax-ai\\code\\cli.js" %*\r\nexit /b %ERRORLEVEL%\r\n',
    ],
  ]);
  const read = async (file: string) => files.get(file);
  const qwen = '@echo off\r\ncall "' + qwenInner + '" %*\r\n';
  assert.deepEqual(await windowsVendorLauncher(qwenOuter, qwen, read), {
    tool: "qwen",
    file: qwenRoot + "\\node\\node.exe",
    entry: qwenRoot + "\\lib\\cli-entry.js",
    environment: { QWEN_CODE_LAUNCHER_PATH: qwenInner },
  });
  assert.equal(
    await windowsVendorLauncher(
      qwenOuter,
      qwen.replace("call", "set CUSTOM_PROFILE=1\r\ncall"),
      read,
    ),
    undefined,
  );

  const dispatch = [
    "@ECHO off",
    "SETLOCAL",
    'SET /P MCODE_RELEASE=<"%~dp0current"',
    'ECHO(%MCODE_RELEASE%| %SystemRoot%\\System32\\findstr.exe /R /X "[0-9A-Za-z][0-9A-Za-z._-]*" >NUL || EXIT /B 1',
    'CALL "%~dp0releases\\%MCODE_RELEASE%\\.mcode-launcher.cmd" %*',
    "EXIT /B %ERRORLEVEL%",
  ].join("\r\n");
  assert.deepEqual(await windowsVendorLauncher(miniMax, dispatch, read), {
    tool: "minimax",
    file: node,
    entry: version + "\\node_modules\\@minimax-ai\\code\\cli.js",
  });
  files.set(miniMaxRoot + "\\current", "..\\shared");
  assert.equal(await windowsVendorLauncher(miniMax, dispatch, read), undefined);
});
