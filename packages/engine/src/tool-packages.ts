import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, constants } from "node:fs";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import type { AgentToolId } from "../../contracts/src/ui-services.ts";
import { localCliEnvironment } from "./acp/environment.ts";
import { cliLaunch, execLocalCli } from "./cli-process.ts";
import { readGrokVersion } from "./grok/executable.ts";
import {
  fetchToolRelease,
  grokWindowsCompanions,
  releaseVersion,
  toolDistributions,
  type NativeDownload,
  type ToolRelease,
} from "./tool-distributions.ts";

import {
  officialUnixMiniMaxLauncher,
  officialUnixQwenLauncher,
  readInstallationJson,
  readInstallationText,
} from "./vendor-launchers.ts";

const binaryLimit = 768 * 1024 * 1024;
const downloadTimeout = 8 * 60_000;
const metadataTimeout = 9_000;
const systemWindows = process.platform === "win32";
const releaseFailure = "未能读取工具官方发布信息。请稍后重试。";

function limiter(
  maximum: number,
  hash?: ReturnType<typeof createHash>,
  progress?: (bytes: number) => void,
) {
  let bytes = 0;
  return new Transform({
    transform(chunk: Buffer, _, done) {
      bytes += chunk.length;
      if (bytes > maximum)
        return done(new Error("官方安装包超出下载大小限制。"));
      hash?.update(chunk);
      progress?.(bytes);
      done(null, chunk);
    },
  });
}

const readableBody = (body: NonNullable<Response["body"]>) =>
  Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]);

async function releaseText(url: string, signal: AbortSignal) {
  const request = AbortSignal.any([
    signal,
    AbortSignal.timeout(metadataTimeout),
  ]);
  try {
    const response = await fetch(url, { signal: request });
    if (
      !response.ok ||
      !response.body ||
      new URL(response.url).protocol !== "https:"
    ) {
      await response.body?.cancel();
      throw new Error(releaseFailure);
    }
    const parts: Buffer[] = [];
    await pipeline(
      readableBody(response.body),
      limiter(1024 * 1024),
      new Transform({
        transform(chunk: Buffer, _, done) {
          parts.push(chunk);
          done();
        },
      }),
      { signal: request },
    );
    return Buffer.concat(parts).toString("utf8");
  } catch {
    throw new Error(releaseFailure);
  }
}

export async function downloadBinary(
  asset: NativeDownload,
  file: string,
  signal: AbortSignal,
  timeout = downloadTimeout,
  progress?: (bytes: number) => void,
) {
  const request = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  const response = await fetch(asset.url, {
    signal: request,
    ...(asset.compression
      ? { headers: { "Accept-Encoding": "identity" } }
      : {}),
  }).catch(() => undefined);
  if (response?.status === 404) {
    await response.body?.cancel();
    return false;
  }
  if (
    !response?.ok ||
    !response.body ||
    new URL(response.url).protocol !== "https:"
  ) {
    await response?.body?.cancel();
    throw new Error("官方安装包下载失败。请检查网络后重试。");
  }
  const hash = asset.checksum && createHash(asset.checksum.algorithm);
  const unpack =
    asset.compression === "gzip" ? [limiter(binaryLimit), createGunzip()] : [];
  try {
    await pipeline(
      [
        readableBody(response.body),
        ...unpack,
        limiter(binaryLimit, hash, progress),
        createWriteStream(file, { flags: "wx", mode: 0o600 }),
      ],
      { signal: request },
    );
  } catch {
    throw new Error("官方安装包下载失败。请检查网络和磁盘空间后重试。");
  }
  if (asset.checksum && hash?.digest("hex") !== asset.checksum.value)
    throw new Error("官方安装包校验失败。请重试或查看官方安装说明。");
  return true;
}

/** Extract a single published archive member to a new file without writing archive paths. */
async function extractExecutable(
  archive: string,
  member: string,
  destination: string,
  signal: AbortSignal,
) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  const tar = systemWindows
    ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "/usr/bin/tar";
  const child = spawn(tar, ["-xOzf", archive, member], {
    signal: timeout,
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  const exited = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error("archive")),
    );
  });
  try {
    await Promise.all([
      exited,
      pipeline(
        child.stdout,
        limiter(binaryLimit),
        createWriteStream(destination, {
          flags: "wx",
          mode: 0o700,
        }),
        { signal: timeout },
      ),
    ]);
  } catch {
    child.kill();
    throw new Error("无法解压官方安装包。请重试或查看官方安装说明。");
  }
}

async function installGrokWindowsCompanions(
  executable: string,
  directory: string,
  signal: AbortSignal,
) {
  const files: string[] = [];
  try {
    const { version, publicVersion } = await readGrokVersion(executable);
    const companions = await grokWindowsCompanions(
      publicVersion ?? (version.startsWith("1.") ? version : undefined),
      process.arch === "arm64" ? "arm64" : "x64",
      (url) => releaseText(url, signal),
    );
    for (const [name, asset] of Object.entries(companions)) {
      const file = path.join(directory, name);
      files.push(file);
      if (!(await downloadBinary(asset, file, signal)))
        throw new Error("Grok Build Windows helper unavailable");
    }
    // These helpers have no checksum manifest. The vendor verifies the signed set.
    const powershell = path.join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    await execLocalCli(
      powershell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "foreach ($file in (ConvertFrom-Json $env:SELFME_GROK_HELPERS)) { " +
          "$signature = Get-AuthenticodeSignature -LiteralPath $file -ErrorAction Stop; " +
          "if ($signature.Status -ne 'Valid' -or -not $signature.TimeStamperCertificate " +
          "-or $signature.SignerCertificate.Subject -notmatch '(?:^|,\\s*)CN=X Corp\\.(?:,|$)' " +
          "-or $signature.SignerCertificate.Subject -notmatch '(?:^|,\\s*)O=X Corp\\.(?:,|$)') { exit 1 } }",
      ],
      {
        env: { ...process.env, SELFME_GROK_HELPERS: JSON.stringify(files) },
        signal,
        timeout: 20_000,
        windowsHide: true,
      },
    );
  } catch {
    await Promise.all(files.map((file) => rm(file, { force: true })));
    signal.throwIfAborted();
  }
}

async function installNative(
  release: Extract<ToolRelease, { kind: "native" }>,
  directory: string,
  signal: AbortSignal,
) {
  const file = path.join(
    directory,
    release.command + (systemWindows ? ".exe" : ""),
  );
  const archive = path.join(directory, "release.tar.gz");
  const install = async (asset: NativeDownload) => {
    if (
      !(await downloadBinary(
        asset,
        asset.archiveMember ? archive : file,
        signal,
      ))
    )
      throw new Error("官方暂未提供适用于此系统的安装包。");
    if (asset.archiveMember) {
      await extractExecutable(archive, asset.archiveMember, file, signal);
      await rm(archive);
    } else if (!systemWindows) {
      await chmod(file, 0o700);
    }
  };
  try {
    await install(release.download);
  } catch (error) {
    if (!release.fallback || signal.aborted) throw error;
    await Promise.all([
      rm(archive, { force: true }),
      rm(file, { force: true }),
    ]);
    await install(release.fallback);
  }
  if (systemWindows && release.command === "grok")
    await installGrokWindowsCompanions(file, directory, signal);
  return file;
}

async function exists(file: string) {
  return access(file, constants.X_OK).then(
    () => true,
    () => false,
  );
}

async function findNpm(environment: NodeJS.ProcessEnv) {
  const directories = (environment.PATH ?? "")
    .split(path.delimiter)
    .filter(path.isAbsolute);
  const node = (
    await Promise.all(
      directories.map(async (directory) => {
        const candidate = path.join(
          directory,
          systemWindows ? "node.exe" : "node",
        );
        if (await exists(candidate)) return candidate;
      }),
    )
  ).find(Boolean);
  if (!node) return;
  for (const directory of directories) {
    if (systemWindows) {
      const cli = path.join(
        directory,
        "node_modules",
        "npm",
        "bin",
        "npm-cli.js",
      );
      if (await exists(cli)) return { file: node, args: [cli] };
    } else {
      const file = path.join(directory, "npm");
      if (await exists(file)) return { file, args: [] };
    }
  }
}

// The registry process needs system/runtime variables. CLI login, proxy keys and npm
// configuration are deliberately excluded. Custom CLIs still run with their normal environment.
export function npmEnvironment(inherited: NodeJS.ProcessEnv = process.env) {
  const allowed = new Set([
    "PATH",
    "HOME",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LANG",
    "SYSTEMDRIVE",
    "USER",
    "USERNAME",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "PROCESSOR_ARCHITEW6432",
  ]);
  return localCliEnvironment(
    Object.fromEntries(
      Object.entries(inherited).filter(([name]) =>
        allowed.has(name.toUpperCase()),
      ),
    ),
  );
}

async function installNpm(
  release: Extract<ToolRelease, { kind: "npm" }>,
  directory: string,
  signal: AbortSignal,
) {
  const env = npmEnvironment();
  const npm = await findNpm(env);
  if (!npm) throw new Error("此工具需要 Node.js 和 npm。安装后可在这里重试。");
  const userConfig = path.join(directory, "user.npmrc");
  const globalConfig = path.join(directory, "global.npmrc");
  await Promise.all([
    writeFile(userConfig, "", { mode: 0o600 }),
    writeFile(globalConfig, "", { mode: 0o600 }),
  ]);
  const args = [
    ...npm.args,
    "install",
    "--global",
    "--prefix",
    directory,
    "--registry=https://registry.npmjs.org/",
    "--userconfig",
    userConfig,
    "--globalconfig",
    globalConfig,
    "--cache",
    path.join(directory, "npm-cache"),
    "--no-fund",
    "--no-audit",
    "--no-progress",
    "--engine-strict",
    "--include=optional",
    ...(release.name === "@minimax-ai/code"
      ? [
          "--ignore-scripts=false",
          "--allow-scripts=@minimax-ai/code,better-sqlite3",
        ]
      : release.name === "@qwen-code/qwen-code"
        ? []
        : ["--ignore-scripts"]),
    release.name + "@" + release.version,
  ];
  try {
    await execLocalCli(npm.file, args, {
      cwd: directory,
      env,
      signal,
      timeout: downloadTimeout,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
  } catch (error) {
    if (
      /EBADENGINE|Unsupported engine/i.test(
        (error as { stderr?: string }).stderr ?? "",
      )
    )
      throw new Error(
        "当前 Node.js 版本不满足此工具的要求。请查看官方安装说明。",
      );
    throw new Error("未能通过 npm 安装工具。请检查网络后重试。");
  }
  await Promise.allSettled([
    rm(userConfig),
    rm(globalConfig),
    rm(path.join(directory, "npm-cache"), { recursive: true, force: true }),
  ]);
  return systemWindows
    ? path.join(directory, release.command + ".cmd")
    : path.join(directory, "bin", release.command);
}

function outside(relative: string) {
  return (
    !relative ||
    path.isAbsolute(relative) ||
    relative === ".." ||
    relative.startsWith(".." + path.sep)
  );
}

export class ToolPackageInstaller {
  private readonly abort = new AbortController();
  constructor(private readonly dataDirectory: string | null) {}

  close() {
    this.abort.abort();
  }

  async latest(tool: AgentToolId) {
    try {
      return await fetchToolRelease(
        tool,
        process.platform,
        process.arch,
        (url) => releaseText(url, this.abort.signal),
      );
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof TypeError)
        throw new Error(releaseFailure);
      throw error;
    }
  }

  private root(tool: AgentToolId) {
    return (
      this.dataDirectory && path.join(this.dataDirectory, "cli-tools", tool)
    );
  }

  relative(tool: AgentToolId, file: string) {
    const root = this.root(tool);
    if (!root) return undefined;
    const relative = path.relative(root, file);
    if (
      outside(relative) ||
      !/^install-[A-Za-z0-9]{6}$/.test(relative.split(path.sep)[0])
    )
      return undefined;
    return relative;
  }

  executable(tool: AgentToolId, relative: unknown) {
    const root = this.root(tool);
    if (!root || typeof relative !== "string" || path.isAbsolute(relative))
      return undefined;
    const file = path.resolve(root, relative);
    return this.relative(tool, file) ? file : undefined;
  }

  async stage(tool: AgentToolId, release: ToolRelease) {
    const root = this.root(tool);
    if (!root) throw new Error("当前环境无法安装本机工具。");
    const signal = this.abort.signal;
    signal.throwIfAborted();
    await mkdir(root, { recursive: true, mode: 0o700 });
    await this.checkRoot(tool, root);
    const directory = await mkdtemp(path.join(root, "install-"));
    try {
      return release.kind === "npm"
        ? await installNpm(release, directory, signal)
        : await installNative(release, directory, signal);
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  async discard(tool: AgentToolId, file: string) {
    const relative = this.relative(tool, file);
    const root = this.root(tool);
    if (!root || !relative) return;
    try {
      const canonicalRoot = await this.checkRoot(tool, root);
      const directory = path.join(canonicalRoot, relative.split(path.sep)[0]);
      await rm(directory, { recursive: true, force: true });
    } catch {
      // A stale or locked installation directory is harmless.
    }
  }

  private async checkRoot(tool: AgentToolId, root: string) {
    const base = await realpath(this.dataDirectory!);
    const expected = path.join(base, "cli-tools", tool);
    const canonical = await realpath(root);
    if (path.relative(expected, canonical))
      throw new Error("本机工具安装目录不可用。请查看官方安装说明。");
    return canonical;
  }
}

async function codexStandalone(entry: string, homeDirectory: string) {
  const root = path.join(
    homeDirectory,
    ".codex",
    "packages",
    "standalone",
    "releases",
  );
  const parts = path.relative(root, entry).split(path.sep);
  const command = systemWindows ? "codex.exe" : "codex";
  if (parts.length !== 3 || parts[1] !== "bin" || parts[2] !== command)
    return false;
  const match = parts[0].match(
    /^(.+)-((?:aarch64|x86_64)-(?:apple-darwin|pc-windows-msvc))$/,
  );
  if (
    !match ||
    !releaseVersion(match[1]) ||
    !match[2].endsWith(systemWindows ? "pc-windows-msvc" : "apple-darwin")
  )
    return false;
  const packageInfo = await readInstallationJson(
    readInstallationText,
    path.join(root, parts[0], "codex-package.json"),
  );
  return (
    packageInfo?.variant === "codex" &&
    releaseVersion(packageInfo.version) === releaseVersion(match[1]) &&
    packageInfo.target === match[2] &&
    typeof packageInfo.entrypoint === "string" &&
    packageInfo.entrypoint.replaceAll("\\", "/") === "bin/" + command
  );
}

async function matchesKnownNativeLayout(
  tool: AgentToolId,
  entry: string,
  homeDirectory: string,
) {
  const source = toolDistributions[tool];
  const local =
    process.env.LOCALAPPDATA ?? path.join(homeDirectory, "AppData", "Local");
  const locations: Partial<Record<AgentToolId, string[]>> = {
    codex: [
      path.join(homeDirectory, ".local/bin"),
      path.join(local, "Programs/OpenAI/Codex/bin"),
    ],
    antigravity: [
      path.join(homeDirectory, ".local/bin"),
      path.join(local, "agy/bin"),
    ],
    grok: [path.join(homeDirectory, ".grok/bin")],
    qwen: [path.join(homeDirectory, ".qwen/bin")],
    kimi: [path.join(homeDirectory, ".kimi-code/bin")],
    minimax: [
      path.join(homeDirectory, ".minimax-code/bin"),
      path.join(homeDirectory, ".minimax-code"),
    ],
    claude: [path.join(homeDirectory, ".local/bin")],
  };
  const directory = path.dirname(entry);
  const name = path.basename(entry);
  if (
    (locations[tool] ?? []).some(
      (item) => path.relative(item, directory) === "",
    ) &&
    name === source.command + (systemWindows ? ".exe" : "")
  )
    return true;
  switch (tool) {
    case "codex":
      return codexStandalone(entry, homeDirectory);
    case "claude":
      return (
        path.relative(
          path.join(homeDirectory, ".local/share/claude/versions"),
          directory,
        ) === ""
      );
    case "grok": {
      if (
        systemWindows &&
        name === "agent-host.exe" &&
        !path.relative(path.join(homeDirectory, ".grok/bin"), directory)
      )
        return true;
      if (path.relative(path.join(homeDirectory, ".grok/downloads"), directory))
        return false;
      const artifact = name.match(
        systemWindows
          ? /^(?:grok|agent-host)-(?:(.+)-)?windows-(?:aarch64|x86_64)\.exe$/
          : /^(?:grok|agent-host)-(?:(.+)-)?macos-(?:aarch64|x86_64)$/,
      );
      return !!artifact && (!artifact[1] || !!releaseVersion(artifact[1]));
    }
    case "qwen": {
      if (path.relative(path.join(homeDirectory, ".qwen/bin/qwen"), directory))
        return false;
      if (systemWindows && name === "qwen.exe") return true;
      const withoutExtension = systemWindows
        ? name.replace(/\.exe$/, "")
        : name;
      return (
        withoutExtension.startsWith("qwen-") &&
        !!releaseVersion(withoutExtension.slice(5))
      );
    }
    default:
      return false;
  }
}

/** Recognize an installed vendor release while preserving user-defined launchers. */
export async function isStandardToolInstallation(
  tool: AgentToolId,
  file: string,
  homeDirectory = os.homedir(),
) {
  const source = toolDistributions[tool];
  try {
    const launch = await cliLaunch(file, []);
    if (launch.vendor) return launch.vendor === tool;
    const entry = await realpath(launch.args.at(-1) ?? launch.file);
    const publishedName =
      source.kind === "npm"
        ? source.name
        : tool === "claude"
          ? "@anthropic-ai/claude-code"
          : tool === "kimi"
            ? "@moonshot-ai/kimi-code"
            : undefined;
    if (publishedName) {
      const location =
        path.sep + path.join("node_modules", publishedName) + path.sep;
      const index = entry.lastIndexOf(location);
      if (index !== -1) {
        const directory = entry.slice(0, index + location.length);
        const manifest = await readInstallationJson(
          readInstallationText,
          path.join(directory, "package.json"),
        );
        const bin =
          typeof manifest?.bin === "string"
            ? manifest.bin
            : (manifest?.bin as Record<string, unknown> | undefined)?.[
                source.command
              ];
        if (
          manifest?.name === publishedName &&
          typeof bin === "string" &&
          path.resolve(directory, bin) === entry
        )
          return true;
      }
    }
    if (launch.args.length) return false;
    if (process.platform === "darwin") {
      if (tool === "minimax" && (await officialUnixMiniMaxLauncher(entry)))
        return true;
      if (tool === "qwen" && (await officialUnixQwenLauncher(entry)))
        return true;
    }
    const home = await realpath(homeDirectory).catch(() => homeDirectory);
    if (!(await matchesKnownNativeLayout(tool, entry, home))) return false;
    const handle = await open(entry, "r");
    try {
      const header = Buffer.alloc(4);
      if ((await handle.read(header)).bytesRead !== 4) return false;
      return systemWindows
        ? header.subarray(0, 2).toString("ascii") === "MZ"
        : ["cffaedfe", "feedfacf", "bebafeca", "cafebabf", "bfbafeca"].includes(
            header.toString("hex"),
          );
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}
