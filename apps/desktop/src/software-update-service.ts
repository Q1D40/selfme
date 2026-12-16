import { EventEmitter } from "node:events";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { diagnosticText } from "../../../packages/contracts/src/diagnostic-text.ts";
import {
  emptySoftwareUpdateView,
  type SoftwareUpdateCommand,
  type SoftwareUpdateReply,
} from "../../../packages/contracts/src/software-updates.ts";
import type { SoftwareUpdateView } from "../../../packages/contracts/src/ui-services.ts";

export interface UpdateRelease {
  version: string;
  publishedAt: string;
  summary: string;
  notes: string;
  size: number;
  cached?: boolean;
  previousFailure?: boolean;
}
export interface UpdateProgress {
  percent: number;
  transferred: number;
  total: number;
}
/** Only development builds and legacy browser channels require manual installation. */
export interface UpdateDriver extends EventEmitter {
  readonly manual?: boolean;
  readonly automaticByDefault?: boolean;
  check(): Promise<void>;
  download(): Promise<void>;
  cancel(): Promise<void>;
  install(): void | Promise<void>;
  dispose(): void;
}
export interface UpdateLifecycle {
  canInstall(): string | null;
  prepareInstall(): Promise<void>;
  restoreAfterFailure(): Promise<void>;
}
export function updateError(error: unknown, installing = false): string {
  const e = error as { code?: string; message?: string };
  const text = `${e?.code ?? ""} ${e?.message ?? ""}`;
  if (/UPDATE_LOCATION|EACCES|EPERM|EROFS/.test(text))
    return "无法写入安装位置。请在可写的位置运行 SelfMe，或手动安装。";
  if (/UPDATE_(?:MOUNT|COPY|WRONG_BUNDLE|PREPARE_FAILED)/.test(text))
    return "未能准备新版应用。请重试，或前往 GitHub 手动安装。";
  if (/ERR_UPDATE_SIGNATURE/.test(text))
    return "无法验证新版的发布来源。已停止更新，请前往 GitHub 核对。";
  if (/ERR_UPDATER_NO_COMPATIBLE_PACKAGE/.test(text))
    return "新版暂未提供适合这台电脑的安装包。";
  if (/CHECKSUM|sha512|checksum|digest/i.test(text))
    return "更新文件校验未通过，当前版本保持不变，请重新下载。";
  if (/signature|code.?sign|ShipIt|Squirrel/i.test(text))
    return "系统未能验证更新，当前版本保持不变。请稍后重试。";
  if (/ENOSPC|no space|disk.?full/i.test(text))
    return "可用磁盘空间不足，请清理后重试。";
  if (/404|NO_PUBLISHED|LATEST_VERSION_NOT_FOUND/i.test(text))
    return "更新信息尚未发布，请稍后重试。";
  if (/403|429|rate.?limit/i.test(text))
    return "更新服务暂时限制访问，请稍后重试。";
  if (/ERR_UPDATER|yaml|metadata|version|manifest/i.test(text))
    return "更新信息不完整或无效，请稍后重试。";
  return installing
    ? "未能安装更新，当前版本保持不变。请重试。"
    : "未能连接更新服务，请检查网络后重试。";
}

export class SoftwareUpdateService {
  private view: SoftwareUpdateView;
  private driver: UpdateDriver | null;
  private closed = false;
  private retry?: NodeJS.Timeout;
  private checkJob: Promise<void> | null = null;
  private downloadJob: Promise<void> | null = null;
  private cancelJob: Promise<void> | null = null;
  private installJob: Promise<void> | null = null;
  private saves: Promise<void> = Promise.resolve();
  private listeners: Array<[string, (...args: any[]) => void]> = [];
  private restoring = false;
  constructor(
    private options: {
      version: string;
      preferences: string;
      driver: UpdateDriver | null;
      changed: (view: SoftwareUpdateView) => void;
      lifecycle: UpdateLifecycle;
    },
  ) {
    this.view = emptySoftwareUpdateView(options.version);
    this.driver = options.driver;
    this.view.autoDownload = this.driver?.automaticByDefault ?? true;
    if (this.driver?.manual) {
      this.view.manual = true;
      this.view.autoDownload = false;
    }
    this.listen("available", (release: UpdateRelease) => {
      if (this.view.status !== "checking") return;
      const { cached, previousFailure, ...info } = release;
      this.patch({
        ...info,
        sizeMB: Math.round(release.size / 1024 / 1024),
        status: cached
          ? previousFailure
            ? "install-error"
            : "ready"
          : "available",
        progress: cached ? 100 : 0,
        total: release.size,
        transferred: cached ? release.size : 0,
        error:
          cached && previousFailure
            ? "上次更新未完成。可重试，或前往 GitHub 手动安装。"
            : "",
      });
      if (!cached && this.view.autoDownload) this.beginDownload();
    });
    this.listen("current", () => {
      if (this.view.status === "checking")
        this.patch({ status: "current", error: "" });
    });
    this.listen("progress", (p: UpdateProgress) => {
      if (this.view.status !== "downloading" || this.cancelJob) return;
      this.patch({
        progress: Math.min(100, Math.max(0, p.percent)),
        transferred: Math.max(0, p.transferred),
        total: Math.max(0, p.total),
        ...(p.total > 0 ? { sizeMB: Math.round(p.total / 1024 / 1024) } : {}),
      });
    });
    this.listen("downloaded", () => {
      if (this.view.status === "downloading" && !this.cancelJob)
        this.patch({
          status: "ready",
          progress: 100,
          transferred: this.view.total,
          error: "",
        });
    });
    this.listen("error", (e: unknown) => {
      if (this.view.status === "installing") void this.installFailed(e);
    });
  }
  async start() {
    if (this.driver?.manual) {
      if (!this.closed) this.beginCheck("startup");
      return;
    }
    try {
      const saved = JSON.parse(
        await readFile(this.options.preferences, "utf8"),
      );
      if (typeof saved?.autoDownload === "boolean")
        this.patch({ autoDownload: saved.autoDownload });
    } catch {
      /* Missing or damaged update preferences do not alter application data. */
    }
    if (!this.closed) this.beginCheck("startup");
  }
  read() {
    return structuredClone(this.view);
  }
  private listen(event: string, listener: (...args: any[]) => void) {
    this.listeners.push([event, listener]);
    this.driver?.on(event, listener);
  }
  private patch(patch: Partial<SoftwareUpdateView>) {
    if (this.closed) return;
    this.view = {
      ...this.view,
      ...(patch.error !== undefined ? { errorDetail: undefined } : {}),
      ...patch,
      revision: (this.view.revision ?? 0) + 1,
    };
    this.options.changed(this.read());
  }
  private fail(
    status: "check-error" | "download-error" | "install-error",
    cause: unknown,
  ) {
    const e = cause as { code?: string; message?: string } | undefined;
    const detail = [
      e?.code,
      e?.message ?? (typeof cause === "string" ? cause : ""),
    ]
      .filter(Boolean)
      .join("\n");
    this.patch({
      status,
      error: updateError(cause, status === "install-error"),
      errorDetail: diagnosticText(detail).slice(0, 6000) || undefined,
    });
  }
  private beginCheck(origin: "startup" | "retry" | "manual" = "manual") {
    if (
      this.closed ||
      this.checkJob ||
      this.downloadJob ||
      ["ready", "installing", "install-error"].includes(this.view.status)
    )
      return;
    clearTimeout(this.retry);
    if (!this.driver) {
      this.patch({ status: "unpublished", error: "" });
      return;
    }
    this.patch({
      status: "checking",
      error: "",
      version: "",
      notes: "",
      summary: "",
      publishedAt: "",
      progress: 0,
    });
    this.checkJob = Promise.resolve()
      .then(() => this.driver!.check())
      .catch((e) => {
        if (this.view.status === "checking") {
          const empty =
            /ERR_UPDATER_NO_PUBLISHED_VERSIONS|No published versions on GitHub/.test(
              `${e?.code ?? ""} ${e?.message ?? ""}`,
            );
          if (empty) this.patch({ status: "unpublished", error: "" });
          else if (origin !== "manual" && !this.closed) {
            this.patch({ status: "idle", error: "" });
            if (origin === "startup")
              this.retry = setTimeout(
                () => this.beginCheck("retry"),
                5 * 60_000,
              ).unref();
          } else this.fail("check-error", e);
        }
      })
      .finally(() => {
        this.checkJob = null;
      });
  }
  private beginDownload() {
    if (
      !this.driver ||
      this.downloadJob ||
      this.cancelJob ||
      !["available", "download-error"].includes(this.view.status)
    )
      return;
    this.patch({
      status: "downloading",
      progress: 0,
      transferred: 0,
      error: "",
    });
    this.downloadJob = Promise.resolve()
      .then(() => this.driver!.download())
      .catch((e) => {
        if (!this.cancelJob && this.view.status === "downloading")
          this.fail("download-error", e);
      })
      .finally(() => {
        this.downloadJob = null;
      });
  }
  async command(command: SoftwareUpdateCommand): Promise<SoftwareUpdateReply> {
    try {
      if (this.closed) throw new Error("更新服务已关闭。");
      if (command.type === "action")
        await this.action(command.action, command.enabled);
      return { view: this.read(), result: { ok: true, value: null } };
    } catch (e) {
      return {
        view: this.read(),
        result: {
          ok: false,
          error: e instanceof Error ? e.message : "未能完成更新操作。",
        },
      };
    }
  }
  private async action(action: string, enabled?: boolean) {
    if (this.driver?.manual && action !== "check") {
      if (
        action !== "download" ||
        !["available", "download-error"].includes(this.view.status)
      )
        throw Error("当前没有可下载的更新。");
      const driver = this.driver;
      if (!this.downloadJob)
        this.downloadJob = driver
          .download()
          .then(() => this.patch({ status: "available", error: "" }))
          .catch(() => {
            this.patch({
              status: "download-error",
              error: "未能打开浏览器，请检查默认浏览器后重试。",
            });
          })
          .finally(() => {
            this.downloadJob = null;
          });
      return this.downloadJob;
    }
    if (action === "auto-download") {
      const next = { autoDownload: !!enabled };
      const save = this.saves
        .catch(() => {})
        .then(async () => {
          await mkdir(path.dirname(this.options.preferences), {
            recursive: true,
          });
          const temporary = this.options.preferences + ".tmp";
          await writeFile(temporary, JSON.stringify(next) + "\n", {
            mode: 0o600,
          });
          await rename(temporary, this.options.preferences);
        });
      this.saves = save;
      try {
        await save;
      } catch {
        throw new Error("未能保存更新偏好，请检查可用空间后重试。");
      }
      this.patch(next);
      if (enabled && this.view.status === "available") this.beginDownload();
    } else if (action === "check") this.beginCheck();
    else if (action === "download") {
      if (!["available", "download-error"].includes(this.view.status))
        throw new Error("当前没有可下载的更新。");
      this.beginDownload();
    } else if (action === "cancel") {
      if (!this.driver || this.view.status !== "downloading") return;
      if (!this.cancelJob)
        this.cancelJob = Promise.resolve().then(() => this.driver!.cancel());
      try {
        await this.cancelJob;
        await this.downloadJob;
        this.patch({
          status: "available",
          error: "",
          progress: 0,
          transferred: 0,
        });
      } finally {
        this.cancelJob = null;
      }
    } else if (action === "restart") {
      if (this.installJob) return this.installJob;
      if (
        !this.driver ||
        !["ready", "install-error"].includes(this.view.status)
      )
        throw new Error("更新尚未准备就绪。");
      const blocked = this.options.lifecycle.canInstall();
      if (blocked) throw new Error(blocked);
      this.patch({ status: "installing", error: "" });
      this.installJob = (async () => {
        try {
          await this.options.lifecycle.prepareInstall();
          if (!this.closed) await this.driver!.install();
        } catch (e) {
          await this.installFailed(e);
        }
      })().finally(() => {
        this.installJob = null;
      });
      await this.installJob;
    }
  }
  private async installFailed(e: unknown) {
    if (this.restoring || this.closed) return;
    this.restoring = true;
    try {
      await this.options.lifecycle.restoreAfterFailure();
    } catch {
      e = new Error("运行核心未能恢复，请重新打开应用，已保存的记录仍会保留。");
    } finally {
      this.fail(
        /CHECKSUM/.test(String(e)) ? "download-error" : "install-error",
        e,
      );
      this.restoring = false;
    }
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.retry);
    for (const [event, listener] of this.listeners)
      this.driver?.off(event, listener);
    // Keep a no-op error listener until the owning Electron process exits.
    this.driver?.on("error", () => {});
    await this.driver?.cancel().catch(() => {});
    await this.downloadJob?.catch(() => {});
    this.driver?.dispose();
    await this.saves.catch(() => {});
  }
}
