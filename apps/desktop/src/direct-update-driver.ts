import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { z } from "zod";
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

export function websiteUpdate(data: unknown, current: string) {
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
  return directUpdate(update, selfMeRepository, current);
}

export function directUpdate(
  data: unknown,
  repository: string,
  current: string,
  platform = process.platform,
  arch = process.arch,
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
  const info: UpdateRelease = {
    version,
    publishedAt: release.published_at.slice(0, 10),
    notes: release.body?.trim() || "",
    summary: "SelfMe " + version,
    size: file.size,
  };
  return { url: file.browser_download_url, info };
}

/** Direct downloads are handed to the browser only on a user click. Never install in-process. */
export class DirectUpdateDriver extends EventEmitter implements UpdateDriver {
  readonly manual = true;
  private url: string | null = null;
  private request?: AbortController;
  constructor(
    private repository: string,
    private installed: string,
    private open: (url: string) => Promise<void>,
    private get = fetch,
  ) {
    super();
  }

  async check() {
    this.request?.abort();
    this.url = null;
    const slug = repositorySlug(this.repository);
    const official =
      slug.toLowerCase() === repositorySlug(selfMeRepository).toLowerCase();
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
      ? websiteUpdate(data, this.installed)
      : directUpdate(data, this.repository, this.installed);
    if (controller.signal.aborted) return;
    if (!next) return void this.emit("current");
    this.url = next.url;
    this.emit("available", next.info);
  }

  async download() {
    if (!this.url) throw Error("ERR_UPDATER_NO_COMPATIBLE_PACKAGE");
    await this.open(this.url);
  }
  async cancel() {
    this.request?.abort();
  }
  install() {
    throw Error("ERR_UPDATER_MANUAL_INSTALL");
  }
  dispose() {
    this.url = null;
    this.request?.abort();
  }
}
