import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AGENT_TOOL_IDS } from "../packages/contracts/src/ui-services.ts";
import { rendererCommandSchema } from "../packages/contracts/src/contracts.ts";
import {
  fetchToolRelease,
  grokWindowsCompanions,
  isNewerToolVersion,
  releaseVersion,
  type ToolRelease,
} from "../packages/engine/src/tool-distributions.ts";
import {
  isStandardToolInstallation,
  ToolPackageInstaller,
} from "../packages/engine/src/tool-packages.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

test("all eight tools select an official release route on each desktop architecture", async () => {
  for (const platform of ["darwin", "win32"] as const) {
    for (const arch of ["arm64", "x64"] as const) {
      for (const tool of AGENT_TOOL_IDS) {
        const checked = await fetchToolRelease(
          tool,
          platform,
          arch,
          async (url) => {
            const uri = new URL(url);
            if (uri.hostname === "registry.npmjs.org")
              return JSON.stringify({
                name: decodeURIComponent(uri.pathname.split("/")[1]),
                version: "2.0.0-rc.5",
              });
            if (tool === "antigravity") {
              const binary = platform === "win32" ? "agy.exe" : "agy.tar.gz";
              assert.equal(
                uri.pathname,
                "/manifests/" +
                  (platform === "win32" ? "windows" : "darwin") +
                  "_" +
                  (arch === "x64" ? "amd64" : arch) +
                  ".json",
              );
              return JSON.stringify({
                version: "2.0.0-rc.5",
                url:
                  "https://storage.googleapis.com/antigravity-public/antigravity-cli/2.0.0-rc.5-123/" +
                  binary,
                sha512: "a".repeat(128),
              });
            }
            if (tool === "grok") {
              assert.match(uri.pathname, /^\/cli\/unified\//);
              if (uri.pathname.endsWith(".sha256")) {
                const expectedTarget =
                  (platform === "win32" ? "windows" : "macos") +
                  "-" +
                  (arch === "arm64" ? "aarch64" : "x86_64");
                assert.ok(uri.pathname.includes(expectedTarget));
                return "b".repeat(64) + "  " + path.basename(uri.pathname);
              }
              assert.equal(
                uri.pathname,
                platform === "win32"
                  ? "/cli/unified/latest-windows"
                  : "/cli/unified/latest",
              );
              return "v2.0.0-rc.5\n";
            }
            if (uri.pathname.endsWith("manifest.json"))
              return JSON.stringify({
                version: "2.0.0-rc.5",
                platforms: {
                  [platform + "-" + arch]: { checksum: "b".repeat(64) },
                },
              });
            return "v2.0.0-rc.5\n";
          },
        );
        assert.equal(checked.version, "2.0.0-rc.5");
        if (checked.kind === "native")
          assert.match(
            checked.download.url,
            platform === "win32" ? /\.exe(?:\.gz)?$/ : /^https:/,
          );
      }
    }
  }
  await assert.rejects(
    fetchToolRelease("antigravity", "darwin", "arm64", async () =>
      JSON.stringify({
        version: "2.0.0",
        url: "https://example.com/antigravity-public/antigravity-cli/2.0.0-123/agy.tar.gz",
        sha512: "a".repeat(128),
      }),
    ),
    /官方发布信息/,
  );
  await assert.rejects(
    fetchToolRelease("dsh", "darwin", "arm64", async () =>
      JSON.stringify({ name: "different-package", version: "2.0.0" }),
    ),
    /官方发布信息/,
  );
  assert.equal(releaseVersion("2.0.0 && other command"), undefined);
  assert.equal(isNewerToolVersion("1.1.0", "1.1.0-rc.30"), true);
  assert.equal(isNewerToolVersion("1.1.0-rc.11", "1.1.0-rc.9"), true);
  assert.equal(isNewerToolVersion("1.1.0-rc.11", "1.1.0"), false);
  assert.equal(isNewerToolVersion("1.1.0", "1.1.0+custom"), false);
  assert.equal(
    rendererCommandSchema.safeParse({
      type: "tool.package",
      id: "codex",
      action: "install",
      url: "https://example.com/tool",
    }).success,
    false,
  );
});

test("the Grok Windows feed can fall back to the published x64 build and pairs its helpers with the native public version", async () => {
  const version = "2.0.15";
  const release = await fetchToolRelease(
    "grok",
    "win32",
    "arm64",
    async (url) => {
      if (url.endsWith("/latest-windows")) return version;
      if (url.includes("windows-aarch64")) throw new Error("not published");
      assert.ok(
        url.endsWith("agent-host-" + version + "-windows-x86_64.exe.sha256"),
      );
      return "a".repeat(64);
    },
  );
  assert.equal(release.kind, "native");
  assert.equal(release.download.compression, "gzip");
  assert.ok(
    release.download.url.endsWith(
      "agent-host-" + version + "-windows-x86_64.exe.gz",
    ),
  );
  assert.equal(release.download.checksum?.value, "a".repeat(64));
  const companions = await grokWindowsCompanions(
    "1.0.106",
    "arm64",
    async () => {
      assert.fail(
        "The unified build already supplies its matching public version",
      );
    },
  );
  assert.equal(
    companions["grove.exe"].url,
    "https://x.ai/cli/grove-1.0.106-windows-aarch64.exe",
  );
});

test("downloads require the published checksum and can only remove owned install directories", async (t) => {
  const data = await mkdtemp(path.join(os.tmpdir(), "selfme-package-test-"));
  t.after(() => rm(data, { recursive: true, force: true }));
  const installer = new ToolPackageInstaller(data);
  t.after(() => installer.close());
  const originalConfig = path.join(data, "native-user-config");
  await writeFile(originalConfig, "retained");
  const bytes = Buffer.from("test package bytes");
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const response = new Response(bytes);
    Object.defineProperty(response, "url", { value: url });
    return response;
  });
  const release: ToolRelease = {
    kind: "native",
    version: "1.2.3",
    command: "kimi",
    download: {
      url: "https://example.com/kimi",
      checksum: { algorithm: "sha256", value: "f".repeat(64) },
    },
  };
  await assert.rejects(installer.stage("kimi", release), /校验失败/);
  release.download.checksum!.value = createHash("sha256")
    .update(bytes)
    .digest("hex");
  const file = await installer.stage("kimi", release);
  assert.deepEqual(await readFile(file), bytes);
  assert.equal(
    installer.executable("kimi", installer.relative("kimi", file)),
    file,
  );
  assert.equal(
    installer.executable("kimi", "../../native-user-config"),
    undefined,
  );
  await installer.discard("kimi", originalConfig);
  assert.equal(await readFile(originalConfig, "utf8"), "retained");
  await installer.discard("kimi", file);
  await assert.rejects(access(file), { code: "ENOENT" });
});

test("Grok gzip releases are verified against the decoded executable", async (t) => {
  const data = await mkdtemp(path.join(os.tmpdir(), "selfme-grok-package-"));
  t.after(() => rm(data, { recursive: true, force: true }));
  const installer = new ToolPackageInstaller(data);
  t.after(() => installer.close());
  const executable = Buffer.from("official unpacked Grok executable");
  let compressed = gzipSync(executable);
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const response = new Response(new Uint8Array(compressed));
    Object.defineProperty(response, "url", { value: url });
    return response;
  });
  const release: ToolRelease = {
    kind: "native",
    version: "2.0.15",
    // Use an ordinary staged executable to test decompression without launching Windows helpers.
    command: "gzip-fixture",
    download: {
      url: "https://example.com/agent-host.gz",
      compression: "gzip",
      checksum: {
        algorithm: "sha256",
        value: createHash("sha256").update(executable).digest("hex"),
      },
    },
  };
  const file = await installer.stage("grok", release);
  assert.deepEqual(await readFile(file), executable);
  compressed = gzipSync(Buffer.from("different executable"));
  await assert.rejects(installer.stage("grok", release), /校验失败/);
});

test("Claude uses its verified compressed platform package with a native download fallback", async () => {
  const version = "2.1.332";
  for (const [platform, target, suffix] of [
    ["darwin", "darwin-arm64", ""],
    ["win32", "win32-arm64", ".exe"],
  ] as const) {
    const name = "@anthropic-ai/claude-code-" + target;
    const archive =
      "https://registry.npmjs.org/" +
      name +
      "/-/claude-code-" +
      target +
      "-" +
      version +
      ".tgz";
    const digest = createHash("sha512").update("official archive").digest();
    const release = await fetchToolRelease(
      "claude",
      platform,
      "arm64",
      async (url) => {
        if (url.endsWith("/latest")) return version;
        if (url.endsWith("/manifest.json"))
          return JSON.stringify({
            version,
            platforms: { [target]: { checksum: "a".repeat(64) } },
          });
        return JSON.stringify({
          name,
          version,
          dist: {
            tarball: archive,
            integrity: "sha512-" + digest.toString("base64"),
          },
        });
      },
    );
    assert.equal(release.kind, "native");
    assert.equal(release.download.archiveMember, "package/claude" + suffix);
    assert.deepEqual(release.download.checksum, {
      algorithm: "sha512",
      value: digest.toString("hex"),
    });
    assert.ok(
      release.fallback?.url.endsWith("/" + target + "/claude" + suffix),
    );
  }
});

async function wrapper(
  file: string,
  version: string,
  starts = true,
  authFile?: string,
) {
  const fixture = new URL("./fixtures/app-server.mjs", import.meta.url).href;
  await writeFile(
    file,
    "#!" +
      process.execPath +
      "\n" +
      "if (process.argv.includes('--version')) console.log('codex-cli " +
      version +
      "');\n" +
      (authFile
        ? "else if (process.argv.length === 2) require('node:fs').writeFileSync(" +
          JSON.stringify(authFile) +
          ", 'signed in');\n" +
          "else { process.env.SELFME_TEST_CODEX_AUTH = " +
          JSON.stringify(authFile) +
          "; import(" +
          JSON.stringify(fixture) +
          "); }\n"
        : starts
          ? "else import(" + JSON.stringify(fixture) + ");\n"
          : "else process.exit(1);\n"),
  );
  await chmod(file, 0o700);
  return file;
}

async function waitFor(runtime: Runtime, status: string) {
  for (let n = 0; n < 200; n++) {
    const view = runtime.toolSettings.read();
    if (view.package?.status === status) return view;
    await setTimeout(20);
  }
  assert.fail(JSON.stringify(runtime.toolSettings.read().package));
}

test(
  "an installation that needs sign-in survives restart and rechecks the executable opened in Terminal",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const data = await mkdtemp(path.join(os.tmpdir(), "selfme-first-tool-"));
    const database = path.join(data, "core.sqlite");
    const credentials = path.join(data, "native profile");
    const store = new Store(database);
    store.putPreference(
      "tool-installation.v1.codex",
      path.join("install-000000", "codex"),
    );
    let runtime = new Runtime(store);
    const priorPath = process.env.PATH;
    t.after(async () => {
      process.env.PATH = priorPath;
      await runtime.close();
      await rm(data, { recursive: true, force: true });
    });
    const chooseTerminal = {
      type: "tool.terminalTarget",
      id: "codex",
    } as const;
    const detect = { type: "tool.detect", id: "codex" } as const;
    assert.equal(
      rendererCommandSchema.safeParse(chooseTerminal).success,
      false,
    );
    await runtime.restoreTools();
    await assert.rejects(runtime.command(chooseTerminal), /先检测/);
    const installation = path.join(
      data,
      "cli-tools",
      "codex",
      "install-123456",
    );
    const bin = path.join(installation, "managed bin's files");
    const executable = path.join(bin, "codex");
    t.mock.method(ToolPackageInstaller.prototype, "latest", async () => ({
      kind: "npm",
      name: "@openai/codex",
      command: "codex",
      version: "1.0.0",
    }));
    t.mock.method(ToolPackageInstaller.prototype, "stage", async () => {
      await mkdir(bin, { recursive: true });
      const program = await wrapper(
        path.join(installation, "codex-entry"),
        "1.0.0",
        true,
        credentials,
      );
      await symlink(program, executable);
      return executable;
    });
    await runtime.command({
      type: "tool.package",
      id: "codex",
      action: "install",
    });
    const installed = await waitFor(runtime, "installed");
    assert.equal(installed.status, "failed");
    assert.equal(installed.needsSetup, true);
    assert.equal(installed.version, "1.0.0");

    const other = path.join(data, "another-installation");
    await mkdir(other);
    await wrapper(path.join(other, "codex"), "9.0.0");
    process.env.PATH = other + path.delimiter + (priorPath ?? "");
    await runtime.close();
    const reopened = new Store(database);
    runtime = new Runtime(reopened);
    await runtime.restoreTools();
    assert.equal(runtime.toolSettings.read().needsSetup, true);
    await assert.rejects(runtime.connect("codex"), /尚未登录/);
    await assert.rejects(runtime.command(detect), /尚未登录/);
    assert.equal(runtime.toolSettings.read().version, "1.0.0");
    const { terminalExecutable } = await runtime.command(chooseTerminal);
    assert.equal(terminalExecutable, executable);
    execFileSync(terminalExecutable!, []);
    await runtime.command(detect);
    const ready = runtime.toolSettings.read();
    assert.equal(ready.status, "ready");
    assert.equal(ready.needsSetup, false);
    assert.equal(ready.mode, "auto");
    assert.equal(ready.version, "1.0.0");

    const { projectId } = await runtime.command({
      type: "project.add",
      path: data,
    });
    const { runId } = await runtime.command({
      type: "run.start",
      projectId: projectId!,
      text: "Confirm the new installation",
      commandId: randomUUID(),
    });
    for (let n = 0; n < 200 && reopened.run(runId!).status !== "completed"; n++)
      await setTimeout(20);
    assert.equal(reopened.run(runId!).status, "completed");

    assert.equal(
      (await runtime.command(chooseTerminal)).terminalExecutable,
      executable,
    );
    await rm(credentials);
    await assert.rejects(runtime.command(detect), /尚未登录/);
    assert.equal(runtime.toolSettings.read().needsSetup, true);
    assert.equal(runtime.toolSettings.read().version, "1.0.0");
  },
);

test(
  "settings install a missing tool, preserve defaults, and roll back a failed upgrade",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const data = await mkdtemp(
      path.join(os.tmpdir(), "selfme-package-runtime-"),
    );
    const database = path.join(data, "core.sqlite");
    const config = path.join(data, "native-user-config");
    await writeFile(config, "keep existing preferences and credentials");
    const store = new Store(database);
    store.putPreference(
      "tool-installation.v1.codex",
      path.join("install-000000", "codex"),
    );
    let runtime = new Runtime(store);
    t.after(async () => {
      await runtime.close();
      await rm(data, { recursive: true, force: true });
    });
    let release = "1.0.0";
    let canStart = true;
    let stageCount = 0;
    t.mock.method(ToolPackageInstaller.prototype, "latest", async () => ({
      kind: "npm",
      name: "@openai/codex",
      command: "codex",
      version: release,
    }));
    t.mock.method(ToolPackageInstaller.prototype, "stage", async () => {
      stageCount++;
      const base = path.join(data, "cli-tools", "codex");
      await mkdir(base, { recursive: true });
      const staged = await mkdtemp(path.join(base, "install-"));
      return wrapper(path.join(staged, "codex"), release, canStart);
    });
    await runtime.restoreTools();
    assert.equal(runtime.toolSettings.read().status, "missing");
    const installed = await runtime.command({
      type: "tool.package",
      id: "codex",
      action: "install",
    });
    assert.equal(
      installed.snapshot.toolSettings?.codex.package?.status,
      "installing",
    );
    await assert.rejects(
      runtime.command({ type: "tool.package", id: "codex", action: "install" }),
      /正在/,
    );
    const first = await waitFor(runtime, "installed");
    assert.equal(first.status, "ready");
    assert.equal(first.mode, "auto");
    assert.equal(first.version, "1.0.0");
    await runtime.command({ type: "tool.select", id: "codex" });

    release = "1.1.0";
    await runtime.command({
      type: "tool.package",
      id: "codex",
      action: "check",
    });
    assert.equal(
      (await waitFor(runtime, "available")).package?.canUpdate,
      true,
    );
    assert.equal(stageCount, 1);
    const { projectId } = await runtime.command({
      type: "project.add",
      path: data,
    });
    const { runId } = await runtime.command({
      type: "run.start",
      projectId: projectId!,
      text: "hold",
      commandId: randomUUID(),
    });
    for (
      let attempt = 0;
      attempt < 150 && store.run(runId!).status !== "running";
      attempt++
    )
      await setTimeout(20);
    assert.equal(store.run(runId!).status, "running");
    await runtime.command({
      type: "tool.package",
      id: "codex",
      action: "update",
    });
    assert.match(
      (await waitFor(runtime, "failed")).package?.error ?? "",
      /任务在运行/,
    );
    assert.equal(store.run(runId!).status, "running");
    assert.equal(stageCount, 1);
    await runtime.command({
      type: "run.pause",
      runId: runId!,
      commandId: randomUUID(),
    });
    for (
      let attempt = 0;
      attempt < 150 && store.run(runId!).status !== "paused";
      attempt++
    )
      await setTimeout(20);
    assert.equal(store.run(runId!).status, "paused");
    canStart = false;
    await runtime.command({
      type: "tool.package",
      id: "codex",
      action: "update",
    });
    const failure = await waitFor(runtime, "failed");
    assert.match(failure.package?.error ?? "", /保留之前/);
    assert.equal(failure.status, "ready");
    assert.equal(failure.path, first.path);
    assert.equal(failure.version, "1.0.0");
    await access(first.path);

    canStart = true;
    await runtime.command({
      type: "tool.package",
      id: "codex",
      action: "update",
    });
    const updated = await waitFor(runtime, "updated");
    assert.equal(updated.version, "1.1.0");
    assert.equal("defaults" in updated, false);
    assert.equal(updated.mode, first.mode);
    assert.equal(
      await readFile(config, "utf8"),
      "keep existing preferences and credentials",
    );
    await runtime.close();
    runtime = new Runtime(new Store(database));
    await runtime.restoreTools();
    assert.equal(runtime.toolSettings.read().path, updated.path);
    assert.equal(runtime.toolSettings.read().status, "ready");
    await assert.rejects(access(first.path), { code: "ENOENT" });
  },
);

test(
  "a self-authored launcher is outside the automatic update route",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "selfme-wrapper-test-"),
    );
    t.after(() => rm(directory, { recursive: true, force: true }));
    const custom = await wrapper(path.join(directory, "codex"), "2.0.0");
    assert.equal(await isStandardToolInstallation("codex", custom), false);
    const packageFolder = path.join(
      directory,
      "node_modules",
      "@openai",
      "codex",
    );
    await mkdir(packageFolder, { recursive: true });
    await writeFile(
      path.join(packageFolder, "package.json"),
      JSON.stringify({ name: "@openai/codex", bin: { codex: "codex.js" } }),
    );
    await writeFile(path.join(packageFolder, "codex.js"), "// official entry");
    assert.equal(
      await isStandardToolInstallation(
        "codex",
        path.join(packageFolder, "codex.js"),
      ),
      true,
    );
  },
);
