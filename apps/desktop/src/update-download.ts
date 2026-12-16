import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { UpdateProgress } from "./software-update-service.ts";
import { installerName } from "../../../packages/contracts/src/desktop-release.ts";
import type { UpdateFile } from "./update-proof.ts";

export interface Installer extends UpdateFile {
  version: string;
  url: string;
}
export const cacheFilename = (directory: string, file: Installer) =>
  path.join(directory, file.sha256 + "-" + file.name);

async function ensureDirectory(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const entry = await lstat(directory);
  if (
    !entry.isDirectory() ||
    (process.platform !== "win32" &&
      (entry.mode & 0o022 || entry.uid !== process.getuid?.()))
  )
    throw Error("ERR_UPDATER_DIRECTORY");
}

export async function validInstaller(
  filename: string,
  file: UpdateFile,
  signal?: AbortSignal,
) {
  const stat = await lstat(filename).catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return null;
  });
  if (!stat?.isFile() || stat.size !== file.bytes || stat.nlink !== 1)
    return false;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename, { signal }))
    hash.update(chunk);
  return hash.digest("hex") === file.sha256;
}

// Only clean files created by this updater. Never descend into directories or links.
export async function sweepInstallers(directory: string, keep?: Installer) {
  await ensureDirectory(directory);
  const active = keep && path.basename(cacheFilename(directory, keep));
  for (const f of await readdir(directory, { withFileTypes: true })) {
    if (
      !f.isFile() ||
      !/^[a-f0-9]{64}-SelfMe-\d+\.\d+\.\d+-(?:macOS|Windows)-(?:x64|arm64)\.(?:dmg|exe)(?:\.attempt|\.[a-f0-9-]{36}\.part)?$/.test(
        f.name,
      ) ||
      f.name === active ||
      f.name === active + ".attempt"
    )
      continue;
    await unlink(path.join(directory, f.name)).catch(() => {});
  }
}

async function fetchInstaller(
  get: typeof fetch,
  url: string,
  signal: AbortSignal,
) {
  let next = new URL(url);
  for (let i = 0; i < 4; i++) {
    if (
      next.protocol !== "https:" ||
      next.username ||
      next.password ||
      next.port ||
      !(i === 0
        ? next.hostname === "github.com"
        : [
            "release-assets.githubusercontent.com",
            "objects.githubusercontent.com",
            "github-releases.githubusercontent.com",
          ].includes(next.hostname))
    )
      throw Error("ERR_UPDATER_REDIRECT");
    const response = await get(next.href, {
      redirect: "manual",
      headers: { "Accept-Encoding": "identity" },
      credentials: "omit",
      signal,
    });
    if (response.status === 200) return response;
    await response.body?.cancel().catch(() => {});
    const location = response.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(response.status) || !location)
      throw Error("HTTP " + response.status);
    next = new URL(location, next);
  }
  throw Error("ERR_UPDATER_REDIRECT");
}

export async function downloadInstaller(
  directory: string,
  file: Installer,
  progress: (value: UpdateProgress) => void,
  abort: AbortSignal,
  get = fetch,
) {
  await ensureDirectory(directory);
  const target = cacheFilename(directory, file);
  if (await validInstaller(target, file, abort)) return target;
  await unlink(target).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  const partial = target + "." + randomUUID() + ".part";
  const stalled = new AbortController();
  const signal = AbortSignal.any([
    abort,
    stalled.signal,
    AbortSignal.timeout(60 * 60_000),
  ]);
  const timer = setTimeout(() => stalled.abort(), 45_000).unref();
  let created = false;
  try {
    const response = await fetchInstaller(get, file.url, signal);
    const length = response.headers.get("content-length");
    if (!response.body || (length !== null && Number(length) !== file.bytes)) {
      await response.body?.cancel().catch(() => {});
      throw Error("ERR_UPDATE_CHECKSUM_SIZE");
    }
    const digest = createHash("sha256");
    let transferred = 0,
      last = 0;
    const measure = new Transform({
      transform(chunk: Buffer, _, done) {
        timer.refresh();
        transferred += chunk.length;
        if (transferred > file.bytes)
          return done(Error("ERR_UPDATE_CHECKSUM_SIZE"));
        digest.update(chunk);
        const now = Date.now();
        if (now - last >= 130 || transferred === file.bytes) {
          last = now;
          progress({
            percent: (transferred / file.bytes) * 100,
            transferred,
            total: file.bytes,
          });
        }
        done(null, chunk);
      },
    });
    const output = await open(partial, "wx", 0o600);
    created = true;
    try {
      await pipeline(
        Readable.fromWeb(
          response.body as import("node:stream/web").ReadableStream<Uint8Array>,
        ),
        measure,
        output.createWriteStream(),
        { signal },
      );
    } finally {
      await output.close();
    }
    if (transferred !== file.bytes || digest.digest("hex") !== file.sha256)
      throw Error("ERR_UPDATE_CHECKSUM");
    signal.throwIfAborted();
    await rename(partial, target);
    created = false;
    return target;
  } finally {
    clearTimeout(timer);
    stalled.abort();
    if (created) await unlink(partial).catch(() => {});
  }
}

// Confirm the running version only after its window has loaded. This works
// offline and does not depend on when the website next reports a new release.
export async function acknowledgeLaunch(
  directory: string,
  version: string,
  platform = process.platform,
  arch = process.arch,
) {
  const suffix = "-" + installerName(version, platform, arch) + ".attempt";
  await ensureDirectory(directory);
  for (const marker of await readdir(directory, { withFileTypes: true })) {
    if (
      !marker.isFile() ||
      !/^[a-f0-9]{64}$/.test(marker.name.slice(0, 64)) ||
      marker.name.slice(64) !== suffix
    )
      continue;
    // Removing the marker acknowledges launch. The regular sweep can retry
    // cleanup if NSIS still has the downloaded file open on Windows.
    await unlink(path.join(directory, marker.name));
    const pkg = path.join(directory, marker.name.slice(0, -8));
    if ((await lstat(pkg).catch(() => null))?.isFile())
      await unlink(pkg).catch(() => {});
  }
}
