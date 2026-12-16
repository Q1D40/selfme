import { existsSync } from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { CancellationToken, type UpdateInfo } from "builder-util-runtime";
import electronUpdater, { type AppUpdater } from "electron-updater";
import type { AppUpdaterEvents } from "electron-updater/out/AppUpdater";
import type { UpdateDriver, UpdateRelease } from "./software-update-service.ts";

export function releaseForUpdate(
  info: Pick<
    UpdateInfo,
    "version" | "files" | "releaseNotes" | "releaseDate" | "releaseName"
  >,
  platform = process.platform,
  arch = process.arch,
): UpdateRelease {
  const files = (info.files ?? []).filter((f) =>
    platform === "darwin"
      ? /\.zip(?:[?#]|$)/i.test(f.url)
      : platform === "win32"
        ? /\.exe(?:[?#]|$)/i.test(f.url)
        : false,
  );
  const filename = (url: string) =>
    url.split(/[?#]/, 1)[0].split("/").at(-1) ?? "";
  if (arch !== "x64" && arch !== "arm64")
    throw new Error("ERR_UPDATER_NO_COMPATIBLE_PACKAGE");
  const exact =
    arch === "arm64" ? /(?:^|[-_.])arm64[-_.]/i : /(?:^|[-_.])x64[-_.]/i;
  const file =
    files.find((f) => exact.test(filename(f.url))) ??
    files.find((f) => {
      const name = filename(f.url);
      return (
        /(?:^|[-_.])universal[-_.]/i.test(name) ||
        (platform === "win32" &&
          /^SelfMe-\d+\.\d+\.\d+-Windows\.exe$/i.test(name))
      );
    });
  if (!file) throw new Error("ERR_UPDATER_NO_COMPATIBLE_PACKAGE");
  if (!file.sha512 || Buffer.from(file.sha512, "base64").length !== 64)
    throw new Error("ERR_UPDATER_NO_CHECKSUM");
  const notes = (
    typeof info.releaseNotes === "string"
      ? info.releaseNotes
      : Array.isArray(info.releaseNotes)
        ? info.releaseNotes.map((r) => r.note).join("\n\n")
        : ""
  ).slice(0, 120000);
  const first = notes
    .split(/\r?\n/)
    .find((line) => line.trim())
    ?.replace(/^\s{0,3}#{1,6}\s*/, "")
    .trim();
  const date = new Date(info.releaseDate ?? "");
  return {
    version: info.version,
    publishedAt: Number.isFinite(date.getTime())
      ? date.toLocaleDateString("zh-CN")
      : "",
    notes,
    summary: (first || info.releaseName || "新版本已发布。").slice(0, 240),
    size: file.size ?? 0,
  };
}

export class NativeUpdateDriver extends EventEmitter implements UpdateDriver {
  private token: CancellationToken | null = null;
  private pending: Promise<void> | null = null;
  private handlers: Array<[keyof AppUpdaterEvents, (...args: any[]) => void]> =
    [];
  constructor(private updater: AppUpdater = electronUpdater.autoUpdater) {
    super();
    // The UI owns automatic downloads and explicit installation. A normal quit
    // must never install a package behind the user's back.
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.disableDifferentialDownload = true;
    updater.logger = null;
    this.listen("download-progress", (p) => this.emit("progress", p));
    this.listen("update-downloaded", () => this.emit("downloaded"));
    this.listen("error", (e) => this.emit("error", e));
  }
  private listen(
    event: keyof AppUpdaterEvents,
    handler: (...args: any[]) => void,
  ) {
    this.handlers.push([event, handler]);
    this.updater.on(event, handler);
  }
  async check() {
    const result = await this.updater.checkForUpdates();
    if (!result) throw new Error("ERR_UPDATER_NOT_PACKAGED");
    if (result.isUpdateAvailable)
      this.emit("available", releaseForUpdate(result.updateInfo));
    else this.emit("current");
  }
  download() {
    if (this.pending) return this.pending;
    const token = (this.token = new CancellationToken());
    this.pending = this.updater
      .downloadUpdate(token)
      .then(() => {})
      .finally(() => {
        this.pending = null;
        this.token = null;
      });
    return this.pending;
  }
  async cancel() {
    this.token?.cancel();
    await this.pending?.catch(() => {});
  }
  install() {
    this.updater.quitAndInstall(false, true);
  }
  dispose() {
    for (const [event, handler] of this.handlers)
      this.updater.off(event, handler);
    this.handlers = [];
  }
}

export function createNativeUpdateDriver(
  packaged: boolean,
  resources: string,
): UpdateDriver | null {
  if (!packaged || !existsSync(path.join(resources, "app-update.yml")))
    return null;
  return new NativeUpdateDriver();
}
