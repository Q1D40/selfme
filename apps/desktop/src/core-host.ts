import { app, utilityProcess, type UtilityProcess } from "electron";
import { existsSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type {
  CoreCommand,
  CommandResult,
  Reply,
  Snapshot,
} from "../../../packages/contracts/src/contracts.ts";
import type { AppLocale } from "../../../packages/contracts/src/language.ts";
import type { ScreenWorkState } from "../../../packages/contracts/src/screen-work.ts";
import { ConnectorVault } from "./connector-vault.ts";
import { handleCoreStderr } from "./core-diagnostics.ts";
import { createPublicRenderer } from "./public-page-renderer.ts";
import type {
  DisplayLease,
  LeaseResult,
} from "../../../packages/contracts/src/display-lease.ts";

export function computerHelperPath(entrypoint: string) {
  return path.join(
    app.isPackaged
      ? path.join(process.resourcesPath, "computer-use")
      : path.resolve(
          path.dirname(entrypoint),
          "../computer-use",
          process.platform,
          process.arch,
        ),
    process.platform === "win32"
      ? "SelfMeComputerUse.exe"
      : "SelfMeComputerUse",
  );
}

export class CoreHost extends EventEmitter {
  private readonly displayRequests = new Map<
    string,
    (reply: LeaseResult) => void
  >();
  private child: UtilityProcess;
  private pending = new Map<
    string,
    { resolve: (reply: Reply<CommandResult>) => void; timer: NodeJS.Timeout }
  >();
  private lastSnapshot: Snapshot | null = null;
  private screenRevision = 0;
  private snapshotScreenRevision = 0;
  private closed = false;
  private renders = new Map<string, AbortController>();
  private closePromise: Promise<void> | null = null;
  readonly ready: Promise<void>;

  constructor(
    entrypoint: string,
    dataDirectory: string,
    private screen: ScreenWorkState,
    private appLocale: AppLocale,
  ) {
    super();
    const vaults = {
      github: new ConnectorVault(
        path.join(dataDirectory, "github-authorization.bin"),
        "GitHub",
      ),
      tencentDocs: new ConnectorVault(
        path.join(dataDirectory, "tencent-docs-authorization.bin"),
        "腾讯文档",
      ),
    };
    const customVaults = new Map<string, ConnectorVault>();
    const helper = computerHelperPath(entrypoint);
    this.child = utilityProcess.fork(entrypoint, [], {
      serviceName: "SelfMe Core",
      stdio: "pipe",
      env: {
        ...process.env,
        SELFME_DATA_DIR: dataDirectory,
        SELFME_APP_LOCALE: appLocale,
        SELFME_COMPUTER_HELPER: existsSync(helper) ? helper : "",
        SELFME_SCREEN_LOCKED: screen.locked ? "1" : "0",
        SELFME_PAUSE_TASKS_WHILE_LOCKED: screen.pauseTasks ? "1" : "0",
      },
    });
    const renderPublicPage = createPublicRenderer();
    let resolveReady: () => void;
    let rejectReady: (error: Error) => void;
    this.ready = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    // A cold Rosetta / Windows-on-Arm launch may spend the entire native
    // deadline translating Electron before the utility process runs any JS.
    const startupTimer = setTimeout(
      () => rejectReady(new Error("运行核心没有及时启动。")),
      app.runningUnderARM64Translation ? 90000 : 15000,
    );
    this.child.on(
      "message",
      (message: {
        type?: string;
        id?: string;
        reply?: Reply<CommandResult>;
        snapshot?: Snapshot;
        screenRevision?: number;
        connector?: unknown;
        credential?: unknown;
        action?: unknown;
        value?: unknown;
        url?: unknown;
      }) => {
        if (
          message.type === "web-render.cancel" &&
          typeof message.id === "string"
        ) {
          this.renders.get(message.id)?.abort();
          return;
        }
        if (
          message.type === "display-lease.reply" &&
          typeof message.id === "string"
        ) {
          this.displayRequests.get(message.id)?.(message.value as LeaseResult);
          return;
        }
        if (
          message.type === "web-render" &&
          typeof message.id === "string" &&
          typeof message.url === "string"
        ) {
          const id = message.id;
          if (this.closed || this.renders.has(id) || this.renders.size >= 3) {
            if (!this.closed)
              this.child.postMessage({
                type: "web-render.reply",
                id,
                value: null,
              });
            return;
          }
          const controller = new AbortController();
          this.renders.set(id, controller);
          void renderPublicPage(message.url, controller.signal)
            .catch(() => null)
            .then((value) => {
              if (!this.closed && !controller.signal.aborted)
                this.child.postMessage({ type: "web-render.reply", id, value });
            })
            .catch(() => {})
            .finally(() => this.renders.delete(id));
          return;
        }
        if (
          message.type === "connector-credentials" &&
          typeof message.id === "string"
        ) {
          const id = message.id;
          const reply = (value: string | null, ok: boolean) => {
            try {
              this.child.postMessage({
                type: "connector-credentials.reply",
                id,
                ok,
                value,
              });
            } catch {
              /* The core may have exited while the keychain was busy. */
            }
          };
          let vault: ConnectorVault | undefined;
          if (
            message.connector === "github" ||
            message.connector === "tencentDocs"
          )
            vault = vaults[message.connector];
          else if (
            message.connector === "custom" &&
            typeof message.credential === "string" &&
            /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(
              message.credential,
            )
          ) {
            const key = message.credential;
            vault =
              customVaults.get(key) ??
              new ConnectorVault(
                path.join(
                  dataDirectory,
                  "connector-authorization",
                  key + ".bin",
                ),
                "MCP",
                65536,
              );
            customVaults.set(key, vault);
          }
          if (!vault) {
            reply(null, false);
            return;
          }
          void vault.command(message.action, message.value).then(
            (value) => reply(value, true),
            () => reply(null, false),
          );
          return;
        }
        if (message.type === "ready") {
          clearTimeout(startupTimer);
          this.lastSnapshot = message.snapshot!;
          this.snapshotScreenRevision = message.screenRevision ?? 0;
          resolveReady();
        }
        if (message.type === "snapshot" && message.snapshot) {
          this.lastSnapshot = message.snapshot;
          this.snapshotScreenRevision = message.screenRevision ?? 0;
          this.emit("snapshot", message.snapshot);
        }
        if (message.id && message.reply) {
          const request = this.pending.get(message.id);
          if (request) {
            clearTimeout(request.timer);
            this.pending.delete(message.id);
            request.resolve(message.reply);
          }
        }
      },
    );
    if (this.child.stderr) {
      handleCoreStderr(this.child.stderr, app.isPackaged, (line) =>
        console.error("[SelfMe Core]", line),
      );
    }
    this.child.on("exit", (code) => {
      for (const done of this.displayRequests.values())
        done({ ok: false, error: "closed" });
      for (const render of this.renders.values()) render.abort();
      clearTimeout(startupTimer);
      if (!this.closed) {
        rejectReady(new Error(`运行核心已退出（${code}）。`));
        this.emit(
          "crashed",
          `运行核心已退出（${code}）。重新打开应用可以读取已保存的记录。`,
        );
      }
      this.closed = true;
      for (const request of this.pending.values()) {
        clearTimeout(request.timer);
        request.resolve({
          ok: false,
          error: "运行核心连接已结束。",
          uncertain: true,
        });
      }
      this.pending.clear();
    });
  }

  displayLease(command: DisplayLease): Promise<LeaseResult> {
    if (this.closed || (!this.screenStateCurrent && command.type !== "release"))
      return Promise.resolve({ ok: false, error: "closed" });
    const id = randomUUID();
    return new Promise((resolve) => {
      const done = (value: LeaseResult) => {
        clearTimeout(timer);
        this.displayRequests.delete(id);
        resolve(value);
      };
      const timer = setTimeout(
        () => done({ ok: false, error: "timeout" }),
        10000,
      );
      this.displayRequests.set(id, done);
      try {
        this.child.postMessage({ type: "display-lease", id, command });
      } catch {
        done({ ok: false, error: "closed" });
      }
    });
  }

  async send(command: CoreCommand): Promise<Reply<CommandResult>> {
    await this.ready;
    if (this.closed) return { ok: false, error: "运行核心已关闭。" };
    return this.request(
      { command },
      command.type === "computer.permissions.request" ? 150000 : 75000,
    );
  }

  private request(
    payload: Record<string, unknown>,
    timeoutMs = 75000,
  ): Promise<Reply<CommandResult>> {
    const id = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({
          ok: false,
          error: "请求尚未得到确认。请先查看当前状态，避免重复发起工作。",
          uncertain: true,
        });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      this.child.postMessage({ id, ...payload });
    });
  }

  cachedSnapshot(): Snapshot | null {
    return this.lastSnapshot;
  }
  observeProjectOutlines() {
    if (!this.closed) this.child.postMessage({ type: "outline-observe" });
  }
  setAppLocale(locale: AppLocale) {
    if (this.closed || locale === this.appLocale) return;
    this.appLocale = locale;
    this.child.postMessage({ type: "app-locale", locale });
  }
  setScreenWorkState(screen: ScreenWorkState) {
    if (
      this.closed ||
      (screen.locked === this.screen.locked &&
        screen.pauseTasks === this.screen.pauseTasks)
    )
      return;
    this.screen = screen;
    this.child.postMessage({
      type: "screen-lock",
      ...screen,
      revision: ++this.screenRevision,
    });
  }
  get screenStateCurrent() {
    return this.snapshotScreenRevision === this.screenRevision;
  }
  isClosed() {
    return this.closed;
  }
  async setBackupLock(locked: boolean) {
    await this.ready;
    if (this.closed) throw Error("运行核心已关闭。");
    const reply = await this.request({ type: "backup-lock", locked });
    if (!reply.ok) throw Error(reply.error);
  }
  async prepareUpdate(backup = false): Promise<void> {
    await this.ready;
    if (this.closed) throw new Error("运行核心已关闭。");
    const reply = await this.request({ type: "prepare-update", backup });
    if (!reply.ok) throw new Error(reply.error);
    this.closed = true;
    this.closePromise = Promise.resolve();
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    if (this.closed) return Promise.resolve();
    this.closePromise = this.closeCore();
    return this.closePromise;
  }
  private async closeCore(): Promise<void> {
    this.closed = true;
    for (const render of this.renders.values()) render.abort();
    const result = await Promise.race([
      this.request({ type: "shutdown" }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 12000)),
    ]);
    if (!result) this.child.kill();
  }
}
