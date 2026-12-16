import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { downloadBinary, npmEnvironment } from "./tool-packages.ts";
import { localCliEnvironment } from "./acp/environment.ts";

const exec = promisify(execFile);
const reaVersion = "6.5.0";
const ghidraVersion = "12.1.4";
const javaVersion = "21.0.13.1";
const javaBuild = "2";
const entry = "node_modules/rea-agents/scripts/rea.mjs";
const ghidraFolder = "ghidra_" + ghidraVersion + "_PUBLIC";
const javaFolder = "jdk-" + javaVersion + "+" + javaBuild;
const jdkHashes: Record<string, string> = {
  "darwin-arm64":
    "48067f2b7c958ed104a9d8a5749be7d25220b0a356b4d2d1bcfaab3e16ad0b14",
  "darwin-x64":
    "1b5eff1741bb83d32e2e19aade71452bb42e40f047c01d3e178d438304c9a26d",
  "win32-x64":
    "bbebea1469996b276683c9299c227b294f85c847039c82633218186a4ad4fbf2",
};
const jdkBytes: Record<string, number> = {
  "darwin-arm64": 199772678,
  "darwin-x64": 193986883,
  "win32-x64": 205447663,
};

export type ReleaseComponent = "rea" | "engine";
type Distribution = {
  url: string;
  algorithm: "sha256" | "sha512";
  value: string;
  bytes?: number;
};
const npmDist: Distribution = {
  url: "https://registry.npmjs.org/npm/-/npm-11.10.1.tgz",
  algorithm: "sha512",
  value: Buffer.from(
    "woavuY2OgDFQ1K/tB9QHsUuW989nKfvsKTN/h5qGyS+3+BhvXN/DA2TNzx569JaFfTqrET5bEQNHwVhFk+U1gg==",
    "base64",
  ).toString("hex"),
};
const ghidraDist: Distribution = {
  url: "https://github.com/NationalSecurityAgency/ghidra/releases/download/Ghidra_12.1.4_build/ghidra_12.1.4_PUBLIC_20260921.zip",
  algorithm: "sha256",
  value: "ddac49f903da9d5bac833e5cc79395098b9c33cfd3279be5f31bd00387d2d4db",
  bytes: 569649598,
};

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );
const javaBin = (home: string, name: string) =>
  path.join(home, "bin", name + (process.platform === "win32" ? ".exe" : ""));
const privateJava = (base: string) =>
  path.join(
    base,
    javaFolder,
    ...(process.platform === "darwin" ? ["Contents", "Home"] : []),
  );
const engineManifest = path.join(
  ghidraFolder,
  "Ghidra",
  "application.properties",
);
const macDecompilerHashes: Record<string, string> = {
  arm64: "22ec9c341bf7da3c54943e0ddb0cdf23799eab43402de8c8822d25d84407fa3d",
  x64: "89a6ed0400d53ab0284ad58d6fe0c5462f44bf4b447e55ea27b614b7bf76c4fe",
};

// Ghidra 12.1.4 ships Windows natives. For macOS the app carries a checksummed
// build of the same release source so first use does not require developer tools.
async function ensureNativeDecompiler(
  base: string,
  capabilities: string,
  signal: AbortSignal,
) {
  const natives = path.join(
    base,
    ghidraFolder,
    "Ghidra/Features/Decompiler/os",
  );
  if (process.platform === "win32") {
    await access(path.join(natives, "win_x86_64/decompile.exe"));
    return;
  }
  const dir = path.join(
    natives,
    process.arch === "arm64" ? "mac_arm_64" : "mac_x86_64",
  );
  const target = path.join(dir, "decompile"),
    expected = macDecompilerHashes[process.arch];
  const digest = (data: Buffer) =>
    createHash("sha256").update(data).digest("hex");
  const existing = await readFile(target).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (existing && digest(existing) === expected) {
    await chmod(target, 0o755);
    return;
  }
  const asset = path.join(
    capabilities,
    "plugins/software-engineering/rea/macos",
    "decompile-" + process.arch + ".gz",
  );
  const bytes = gunzipSync(await readFile(asset), {
    maxOutputLength: 32 * 1024 * 1024,
  });
  if (digest(bytes) !== expected) throw Error("macOS 分析组件校验失败。");
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, ".decompile-" + randomUUID());
  try {
    await writeFile(tmp, bytes, { mode: 0o755, flag: "wx" });
    signal.throwIfAborted();
    await rename(tmp, target);
  } finally {
    await rm(tmp, { force: true });
  }
}
export const supportedReleaseEngine = () =>
  Object.hasOwn(jdkHashes, process.platform + "-" + process.arch);

// Run REA and npm with the application's Node runtime, including on a fresh Electron installation.
export function releaseNodeEnvironment(env: NodeJS.ProcessEnv) {
  return {
    ...env,
    ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: "1" }),
  };
}

async function existingJava(env: NodeJS.ProcessEnv) {
  const candidates = [env.JAVA_HOME];
  if (process.platform === "darwin") {
    // Apple java_home can reject "21+" even when a matching JDK is installed.
    const homes = await Promise.all(
      [["-F", "-v", "21"], ["-F"]].map((args) =>
        exec("/usr/libexec/java_home", args, { env, timeout: 4000 }).then(
          (result) => result.stdout.trim(),
          () => undefined,
        ),
      ),
    );
    candidates.push(...homes);
  }
  for (const dir of (env.PATH ?? "")
    .split(path.delimiter)
    .filter((dir) => path.isAbsolute(dir))) {
    const bin = await realpath(
      path.join(dir, process.platform === "win32" ? "javac.exe" : "javac"),
    ).catch(() => null);
    if (bin) candidates.push(path.dirname(path.dirname(bin)));
  }
  for (const home of new Set(candidates)) {
    if (
      !home ||
      !path.isAbsolute(home) ||
      !(await exists(javaBin(home, "javac")))
    )
      continue;
    const release = await readFile(path.join(home, "release"), "utf8").catch(
      () => "",
    );
    const arch =
      process.arch === "arm64" ? /^(aarch64|arm64)$/ : /^(amd64|x86_64|x64)$/;
    if (
      Number(release.match(/^JAVA_VERSION="(\d+)[."+\-]/m)?.[1]) >= 21 &&
      arch.test(release.match(/^OS_ARCH="([^"]+)"/m)?.[1] ?? "")
    )
      return home;
  }
}

class RangeUnsupported extends Error {}
// A full engine is hundreds of MB. Verify each HTTP range, retry interrupted segments, then
// authenticate the assembled official archive before extracting a single file.
async function downloadRanges(
  dist: Distribution,
  archive: string,
  cancel: AbortSignal,
  progress?: (percent: number) => void,
) {
  const size = dist.bytes!,
    part = 1024 * 1024,
    failed = new AbortController();
  const signal = AbortSignal.any([
    cancel,
    failed.signal,
    AbortSignal.timeout(60 * 60_000),
  ]);
  const file = await open(archive, "wx+", 0o600);
  let downloadUrl = dist.url;
  let next = 0,
    received = 0;
  const worker = async () => {
    while (next < size) {
      signal.throwIfAborted();
      const start = next,
        end = Math.min(start + part, size) - 1;
      next = end + 1;
      let position = start;
      for (let attempt = 0; ; attempt++) {
        const request = AbortSignal.any([
          signal,
          AbortSignal.timeout(8 * 60_000),
        ]);
        let response: Response | undefined;
        try {
          response = await fetch(downloadUrl, {
            headers: {
              Range: "bytes=" + position + "-" + end,
              "Accept-Encoding": "identity",
            },
            signal: request,
          });
          if (response.status === 200) throw new RangeUnsupported();
          if (response.status === 401 || response.status === 403)
            downloadUrl = dist.url;
          if (
            response.status !== 206 ||
            new URL(response.url).protocol !== "https:" ||
            response.headers.get("content-range") !==
              "bytes " + position + "-" + end + "/" + size ||
            !response.body
          )
            throw Error("官方安装包未返回预期的数据范围。");
          downloadUrl = response.url;
          for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
            if (position + chunk.length > end + 1)
              throw Error("官方安装包大小不符。");
            let offset = 0;
            while (offset < chunk.length) {
              const { bytesWritten } = await file.write(
                chunk,
                offset,
                chunk.length - offset,
                position,
              );
              if (!bytesWritten) throw Error("无法写入安装包。");
              offset += bytesWritten;
              position += bytesWritten;
              received += bytesWritten;
            }
            progress?.(Math.floor((received / size) * 100));
          }
          if (position !== end + 1) throw Error("官方安装包下载不完整。");
          break;
        } catch (error) {
          await response?.body?.cancel().catch(() => {});
          signal.throwIfAborted();
          if (attempt >= 2 || error instanceof RangeUnsupported) throw error;
          if (position === end + 1) break; // A transport can close after the last byte. The archive digest still has to match.
        }
      }
    }
  };
  try {
    const jobs = Array.from({ length: 6 }, () =>
      worker().catch((error) => {
        failed.abort(error);
        throw error;
      }),
    );
    const settled = await Promise.allSettled(jobs);
    const failure = settled.find((result) => result.status === "rejected");
    if (failure?.status === "rejected")
      throw failed.signal.reason ?? failure.reason;
    const hash = createHash(dist.algorithm);
    for await (const chunk of file.createReadStream({
      start: 0,
      autoClose: false,
    })) {
      signal.throwIfAborted();
      hash.update(chunk);
    }
    if (hash.digest("hex") !== dist.value) throw Error("官方安装包校验失败。");
  } finally {
    await file.close();
  }
}

export async function downloadReleaseArchive(
  dist: Distribution,
  archive: string,
  signal: AbortSignal,
  progress?: (percent: number) => void,
) {
  if (dist.bytes) {
    try {
      await downloadRanges(dist, archive, signal, progress);
      return;
    } catch (error) {
      if (!(error instanceof RangeUnsupported)) throw error;
      signal.throwIfAborted();
      await rm(archive, { force: true });
    }
  }
  const ok = await downloadBinary(
    {
      url: dist.url,
      checksum: { algorithm: dist.algorithm, value: dist.value },
    },
    archive,
    signal,
    60 * 60_000,
    dist.bytes && progress
      ? (bytes) =>
          progress(Math.min(100, Math.floor((100 * bytes) / dist.bytes!)))
      : undefined,
  );
  if (!ok) throw Error("未找到对应版本的官方安装包。");
}

async function unpack(
  dist: Distribution,
  directory: string,
  signal: AbortSignal,
  progress?: (percent: number) => void,
) {
  const work = await mkdtemp(path.join(directory, ".download-"));
  try {
    const archive = path.join(work, "download");
    await downloadReleaseArchive(dist, archive, signal, progress);
    const tar =
      process.platform === "win32"
        ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/tar.exe")
        : "/usr/bin/tar";
    await exec(tar, ["-xf", archive, "-C", directory], {
      signal,
      timeout: 240_000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** Private, versioned installations shared by all conversations and CLI adapters. */
export class ReleaseTools {
  private jobs = new Map<
    ReleaseComponent,
    {
      controller: AbortController;
      result: Promise<void>;
      clients: Set<(percent: number) => void>;
      percent?: number;
    }
  >();
  private readonly root: string;
  private readonly temporary: boolean;
  constructor(
    root: string | null,
    private capabilities: string,
    private env: NodeJS.ProcessEnv = localCliEnvironment(),
    private locateJava = existingJava,
  ) {
    this.temporary = root === null;
    this.root = root ?? path.join(tmpdir(), "selfme-analysis-" + randomUUID());
  }
  async close() {
    const jobs = [...this.jobs.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.allSettled(jobs.map((job) => job.result));
    if (this.temporary) await rm(this.root, { recursive: true, force: true });
  }
  private get engineBase() {
    return path.join(this.root, "ghidra-" + ghidraVersion + "-" + process.arch);
  }
  private get recipe() {
    return path.join(this.capabilities, "plugins/software-engineering/rea");
  }
  private async reaBase() {
    // A security-only lockfile update must invalidate the managed copy even
    // when the upstream CLI version stays the same. Leave user installs alone.
    const digest = createHash("sha256");
    for (const name of ["package.json", "npm-shrinkwrap.json"]) {
      const content = await readFile(path.join(this.recipe, name), "utf8");
      digest.update(content.replaceAll("\r\n", "\n")).update("\0");
    }
    return path.join(
      this.root,
      "rea-" + reaVersion + "-" + digest.digest("hex").slice(0, 16),
    );
  }
  async environment(): Promise<NodeJS.ProcessEnv> {
    const env = { ...this.env };
    delete env.SELFME_REA_ENTRY;
    if (await exists(this.recipe)) {
      const file = path.join(await this.reaBase(), entry);
      if (await exists(file)) env.SELFME_REA_ENTRY = file;
    }
    const base = this.engineBase;
    if (await exists(path.join(base, engineManifest))) {
      env.GHIDRA_INSTALL_DIR = path.join(base, ghidraFolder);
      const home = (await exists(javaBin(privateJava(base), "javac")))
        ? privateJava(base)
        : await this.locateJava(env);
      if (home) {
        env.JAVA_HOME = home;
        env.PATH = path.join(home, "bin") + path.delimiter + (env.PATH ?? "");
      }
    }
    return releaseNodeEnvironment(env);
  }
  async needsJdk() {
    return (
      !(await exists(javaBin(privateJava(this.engineBase), "javac"))) &&
      !(await this.locateJava(this.env))
    );
  }
  async install(
    component: ReleaseComponent,
    signal: AbortSignal,
    progress?: (percent: number) => void,
  ) {
    signal.throwIfAborted();
    let job = this.jobs.get(component);
    if (!job || job.controller.signal.aborted) {
      const controller = new AbortController(),
        clients = new Set<(percent: number) => void>();
      const started = {
        controller,
        clients,
        percent: undefined as number | undefined,
        result: Promise.resolve(),
      };
      started.result = this.prepare(component, controller.signal, (percent) => {
        if (started.percent === percent) return;
        started.percent = percent;
        for (const client of clients) client(percent);
      }).finally(() => {
        if (this.jobs.get(component) === started) this.jobs.delete(component);
      });
      this.jobs.set(component, started);
      job = started;
    }
    const waiting = job,
      notify = (percent: number) => progress?.(percent);
    waiting.clients.add(notify);
    if (waiting.percent !== undefined) notify(waiting.percent);
    const cancelled = Promise.withResolvers<never>();
    const abort = () => cancelled.reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    try {
      await Promise.race([waiting.result, cancelled.promise]);
    } finally {
      signal.removeEventListener("abort", abort);
      waiting.clients.delete(notify);
      if (!waiting.clients.size) waiting.controller.abort();
    }
  }
  private async prepare(
    component: ReleaseComponent,
    signal: AbortSignal,
    progress: (percent: number) => void,
  ) {
    signal.throwIfAborted();
    if (component === "engine" && !supportedReleaseEngine())
      throw Error("当前系统架构没有适配的托管反编译引擎。");
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const destination =
      component === "rea" ? await this.reaBase() : this.engineBase;
    const stage = await mkdtemp(path.join(this.root, "." + component + "-"));
    try {
      if (component === "rea") {
        const env = releaseNodeEnvironment(npmEnvironment(this.env));
        await Promise.all(
          ["package.json", "npm-shrinkwrap.json"].map((name) =>
            copyFile(path.join(this.recipe, name), path.join(stage, name)),
          ),
        );
        const bootstrap = await mkdtemp(path.join(stage, ".npm-"));
        await unpack(npmDist, bootstrap, signal);
        const user = path.join(bootstrap, "user.npmrc"),
          global = path.join(bootstrap, "global.npmrc");
        await Promise.all([writeFile(user, ""), writeFile(global, "")]);
        await exec(
          process.execPath,
          [
            path.join(bootstrap, "package/bin/npm-cli.js"),
            "ci",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--no-progress",
            "--registry=https://registry.npmjs.org/",
            "--userconfig",
            user,
            "--globalconfig",
            global,
            "--cache",
            path.join(bootstrap, "cache"),
          ],
          {
            cwd: stage,
            env,
            signal,
            timeout: 480_000,
            maxBuffer: 1024 * 1024,
            windowsHide: true,
          },
        );
        const version = await exec(
          process.execPath,
          [path.join(stage, entry), "--version"],
          { cwd: stage, env, signal, timeout: 20000 },
        );
        if (version.stdout.trim() !== reaVersion)
          throw Error("安装后的 REA 版本不匹配。");
        await rm(bootstrap, { recursive: true, force: true });
      } else {
        const engineReady = await exists(
          path.join(destination, engineManifest),
        );
        const jdk = await this.needsJdk(),
          platform = process.platform + "-" + process.arch;
        const engineBytes = engineReady ? 0 : ghidraDist.bytes!;
        const weight = jdk
          ? engineBytes / (engineBytes + jdkBytes[platform])
          : 1;
        if (!engineReady) {
          await unpack(ghidraDist, stage, signal, (value) =>
            progress(Math.floor(weight * value)),
          );
          await access(path.join(stage, engineManifest));
        }
        await ensureNativeDecompiler(
          engineReady ? destination : stage,
          this.capabilities,
          signal,
        );
        if (jdk) {
          const arch = process.arch === "arm64" ? "aarch64" : "x64";
          const os = process.platform === "darwin" ? "mac" : "windows";
          const filename =
            "OpenJDK21U-jdk_" +
            arch +
            "_" +
            os +
            "_hotspot_" +
            javaVersion +
            "_" +
            javaBuild +
            (os === "mac" ? ".tar.gz" : ".zip");
          await unpack(
            {
              url:
                "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-" +
                javaVersion +
                "%2B" +
                javaBuild +
                "/" +
                filename,
              algorithm: "sha256",
              value: jdkHashes[platform],
              bytes: jdkBytes[platform],
            },
            stage,
            signal,
            (value) =>
              progress(Math.floor(100 * weight + (1 - weight) * value)),
          );
          await access(javaBin(privateJava(stage), "javac"));
          if (engineReady) {
            signal.throwIfAborted();
            try {
              await rename(
                path.join(stage, javaFolder),
                path.join(destination, javaFolder),
              );
            } catch (error) {
              if (!(await exists(javaBin(privateJava(destination), "javac"))))
                throw error;
            }
          }
        }
        if (engineReady) return;
      }
      signal.throwIfAborted();
      try {
        await rename(stage, destination);
      } catch (error) {
        // Another SelfMe process may have published the complete directory first.
        const expected = component === "rea" ? entry : engineManifest;
        if (!(await exists(path.join(destination, expected)))) throw error;
      }
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
}
