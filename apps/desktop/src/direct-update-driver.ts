import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { z } from "zod";
import { lstat, unlink } from "node:fs/promises";
import { verifyRelease } from "./update-proof.ts";
import {
  cacheFilename,
  downloadInstaller,
  sweepInstallers,
  validInstaller,
  type Installer,
} from "./update-download.ts";
import {
  checksumList,
  desktopReleaseFeed,
  desktopTargets,
  installerName,
  installerURL,
  repositorySlug,
  selfMeRepository,
  versionParts,
} from "../../../packages/contracts/src/desktop-release.ts";
import type { UpdateDriver, UpdateRelease } from "./software-update-service.ts";

const publishedRelease = z.object({
  tag_name: z.string().regex(/^v\d+\.\d+\.\d+$/),
  draft: z.literal(false),
  prerelease: z.literal(false),
  published_at: z.iso.datetime(),
  body: z.string().max(120000).nullable(),
  assets: z.array(
    z.object({
      name: z.string(),
      state: z.literal("uploaded"),
      browser_download_url: z.string(),
      size: z.number().int().positive(),
      digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    }),
  ),
});

const receipt = z.object({
  revision: z.string().regex(/^[a-f0-9]{40}$/),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  version: z.string().nullable(),
  update: publishedRelease.nullish(),
});

export function websiteUpdate(
  data: unknown,
  current: string,
  publicKey?: string,
) {
  const result = receipt.safeParse(data);
  if (!result.success) throw Error("ERR_UPDATER_INVALID_METADATA");
  const { version, update } = result.data;
  if (version === null && !update)
    throw Error("ERR_UPDATER_NO_PUBLISHED_VERSIONS");
  // Older Pages deployments only reported the public version. That proves
  // equality, but can never supply a download or endorse a different build.
  if (update === undefined && version === current) return null;
  if (!update || update.tag_name !== "v" + version)
    throw Error("ERR_UPDATER_INVALID_METADATA");
  return directUpdate(
    update,
    selfMeRepository,
    current,
    process.platform,
    process.arch,
    publicKey,
  );
}

export function directUpdate(
  data: unknown,
  repository: string,
  current: string,
  platform = process.platform,
  arch = process.arch,
  publicKey?: string,
) {
  const parsed = publishedRelease.safeParse(data);
  if (!parsed.success) throw Error("ERR_UPDATER_INVALID_METADATA");
  const release = parsed.data;
  const version = release.tag_name.slice(1);
  const available = versionParts(version),
    installed = versionParts(current);
  const name = installerName(version, platform, arch);
  const assets = new Map(release.assets.map((asset) => [asset.name, asset]));
  const file = assets.get(name);
  if (!file) throw Error("ERR_UPDATER_NO_COMPATIBLE_PACKAGE");
  if (
    release.assets.length !== desktopTargets.length + 1 ||
    assets.size !== release.assets.length
  )
    throw Error("ERR_UPDATER_INVALID_METADATA");
  const sums = checksumList(
    desktopTargets.map((target) => {
      const asset = assets.get(
        installerName(version, target.platform, target.arch),
      );
      if (
        !asset ||
        asset.browser_download_url !==
          installerURL(repository, version, target.platform, target.arch)
      )
        throw Error("ERR_UPDATER_INVALID_METADATA");
      return { name: asset.name, sha256: asset.digest.slice(7) };
    }),
  );
  const checksum = assets.get("SHA256SUMS");
  if (
    !checksum ||
    checksum.browser_download_url !==
      new URL("SHA256SUMS", file.browser_download_url).href ||
    checksum.size !== Buffer.byteLength(sums) ||
    checksum.digest !==
      "sha256:" + createHash("sha256").update(sums).digest("hex")
  )
    throw Error("ERR_UPDATER_INVALID_METADATA");
  const different = available.findIndex((v, i) => v !== installed[i]);
  if (different === -1 || available[different] < installed[different])
    return null;
  const notes = publicKey
    ? verifyRelease(
        publicKey,
        repository,
        version,
        release.assets
          .filter((asset) => asset.name !== "SHA256SUMS")
          .map((a) => ({
            name: a.name,
            sha256: a.digest.slice(7),
            bytes: a.size,
          })),
        release.body ?? "",
      )
    : release.body?.trim() || "";
  const info: UpdateRelease = {
    version,
    publishedAt: release.published_at.slice(0, 10),
    notes,
    summary: "SelfMe " + version,
    size: file.size,
  };
  const installer: Installer = {
    url: file.browser_download_url,
    version,
    name,
    sha256: file.digest.slice(7),
    bytes: file.size,
  };
  return { url: installer.url, info, installer };
}

interface ManagedUpdates {
  publicKey: string;
  directory: string;
  install: (filename: string, file: Installer) => Promise<void>;
}

/** Dev builds hand off to the browser. Only an explicitly configured release
 * can use the in-app path and it must validate a signed release first. */
export class DirectUpdateDriver extends EventEmitter implements UpdateDriver {
  get manual() {
    return !this.managed;
  }
  readonly automaticByDefault = false;
  private file?: Installer;
  private ready = false;
  private request?: AbortController;
  constructor(
    private repository: string,
    private installed: string,
    private open: (url: string) => Promise<void>,
    private get = fetch,
    private managed?: ManagedUpdates,
  ) {
    super();
  }

  async check() {
    this.request?.abort();
    this.file = undefined;
    this.ready = false;
    const slug = repositorySlug(this.repository);
    const official =
      slug.toLowerCase() === repositorySlug(selfMeRepository).toLowerCase();
    if (this.managed && !this.managed.publicKey)
      throw Error("ERR_UPDATE_SIGNATURE_KEY");
    const controller = (this.request = new AbortController());
    const response = await this.get(
      official
        ? desktopReleaseFeed
        : `https://api.github.com/repos/${slug}/releases/latest`,
      {
        headers: {
          Accept: official ? "application/json" : "application/vnd.github+json",
          "Cache-Control": "no-cache",
        },
        redirect: "error",
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(15000),
        ]),
      },
    );
    if (!official && response.status === 404)
      throw Error("ERR_UPDATER_NO_PUBLISHED_VERSIONS");
    if (!response.ok) throw Error("HTTP " + response.status);
    if (Number(response.headers.get("content-length")) > 1024 * 1024)
      throw Error("ERR_UPDATER_INVALID_METADATA");
    const raw = await response.text();
    if (raw.length > 1024 * 1024) throw Error("ERR_UPDATER_INVALID_METADATA");
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      throw Error("ERR_UPDATER_INVALID_METADATA");
    }
    const next = official
      ? websiteUpdate(data, this.installed, this.managed?.publicKey)
      : directUpdate(
          data,
          this.repository,
          this.installed,
          process.platform,
          process.arch,
          this.managed?.publicKey,
        );
    if (controller.signal.aborted) return;
    if (!next) {
      if (this.managed)
        await sweepInstallers(this.managed.directory).catch(() => {});
      if (!controller.signal.aborted) this.emit("current");
      return;
    }
    let cached = false,
      previousFailure = false;
    if (this.managed) {
      const { directory } = this.managed;
      await sweepInstallers(directory, next.installer);
      const target = cacheFilename(directory, next.installer);
      const marker = target + ".attempt";
      if ((await lstat(marker).catch(() => undefined))?.isFile()) {
        previousFailure = true;
        await unlink(marker);
      }
      cached = await validInstaller(target, next.installer, controller.signal);
    }
    if (controller.signal.aborted) return;
    this.file = next.installer;
    this.ready = cached;
    this.emit(
      "available",
      cached ? { ...next.info, cached, previousFailure } : next.info,
    );
  }

  async download() {
    const file = this.file;
    if (!file) throw Error("ERR_UPDATER_NO_COMPATIBLE_PACKAGE");
    if (!this.managed) return this.open(file.url);
    const controller = (this.request = new AbortController());
    await downloadInstaller(
      this.managed.directory,
      file,
      (p) => this.emit("progress", p),
      controller.signal,
      this.get,
    );
    if (!controller.signal.aborted && this.file === file) {
      this.ready = true;
      this.emit("downloaded");
    }
  }
  async cancel() {
    this.request?.abort();
  }
  install() {
    if (!this.managed) throw Error("ERR_UPDATER_MANUAL_INSTALL");
    if (!this.file || !this.ready) throw Error("ERR_UPDATER_NOT_READY");
    return this.managed.install(
      cacheFilename(this.managed.directory, this.file),
      this.file,
    );
  }
  dispose() {
    this.file = undefined;
    this.ready = false;
    this.request?.abort();
  }
}
