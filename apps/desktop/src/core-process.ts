import path from "node:path";
import { randomUUID } from "node:crypto";
import { Runtime } from "../../../packages/engine/src/runtime.ts";
import { Store } from "../../../packages/engine/src/store.ts";
import { NativeComputerDriver } from "../../../packages/engine/src/computer-driver.ts";
import { capabilityResourceRoot } from "../../../packages/engine/src/capability-resources.ts";
import type {
  Reply,
  Snapshot,
} from "../../../packages/contracts/src/contracts.ts";
import type { AppLocale } from "../../../packages/contracts/src/language.ts";
import {
  displayLease,
  type LeaseResult,
} from "../../../packages/contracts/src/display-lease.ts";
import type { ConnectorCredentialStorage } from "../../../packages/engine/src/connector-credentials.ts";
import type { PublicRender } from "../../../packages/engine/src/public-research.ts";

interface ParentPort {
  on(name: "message", handler: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}
const port = (process as NodeJS.Process & { parentPort: ParentPort })
  .parentPort;
if (!port || !process.env.SELFME_DATA_DIR)
  throw new Error("运行核心需要由 SelfMe 桌面宿主启动。");
const vaultRequests = new Map<string, (ok: boolean, value: unknown) => void>();
function connectorVault(
  connector: "github" | "tencentDocs" | "custom",
  service: string,
  credential?: string,
): ConnectorCredentialStorage {
  const request = (action: "read" | "write" | "clear", value?: string) => {
    const id = randomUUID();
    return new Promise<string | null>((resolve, reject) => {
      const fail = () =>
        reject(new Error(`系统未能完成 ${service} 授权的安全存储操作。`));
      const timer = setTimeout(() => {
        vaultRequests.delete(id);
        fail();
      }, 30000);
      vaultRequests.set(id, (ok, result) => {
        clearTimeout(timer);
        if (ok && (result === null || typeof result === "string"))
          resolve(result);
        else fail();
      });
      port.postMessage({
        type: "connector-credentials",
        connector,
        id,
        action,
        value,
        credential,
      });
    });
  };
  return {
    read: () => request("read"),
    write: async (value) => {
      await request("write", value);
    },
    clear: async () => {
      await request("clear");
    },
  };
}
const renderReplies = new Map<
  string,
  (value: Awaited<ReturnType<PublicRender>> | null) => void
>();
const renderPublicPage: PublicRender = (url, signal) =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const id = randomUUID();
    const cancel = () => {
      renderReplies.delete(id);
      port.postMessage({ type: "web-render.cancel", id });
      reject(Error("网页读取已结束。"));
    };
    signal.addEventListener("abort", cancel, { once: true });
    renderReplies.set(id, (value) => {
      signal.removeEventListener("abort", cancel);
      renderReplies.delete(id);
      if (value) resolve(value);
      else reject(Error("无法读取动态网页。"));
    });
    port.postMessage({ type: "web-render", id, url });
  });
let appLocale: AppLocale =
  process.env.SELFME_APP_LOCALE === "zh-CN" ? "zh-CN" : "en";
const runtime = new Runtime(
  new Store(path.join(process.env.SELFME_DATA_DIR, "selfme.sqlite")),
  {
    executable: process.env.SELFME_CODEX_PATH,
    appLocale: () => appLocale,
    automaticOutlines: true,
    renderPublicPage,
    projectFollowUpIntake: true,
    capabilityRoot: capabilityResourceRoot(__dirname),
    github: { storage: connectorVault("github", "GitHub") },
    tencentDocs: { storage: connectorVault("tencentDocs", "腾讯文档") },
    customConnectorCredentials: (credential) =>
      connectorVault("custom", "MCP", credential),
    computer:
      process.env.SELFME_COMPUTER_HELPER &&
      (process.platform === "darwin" || process.platform === "win32")
        ? new NativeComputerDriver(
            process.platform,
            process.env.SELFME_COMPUTER_HELPER,
          )
        : undefined,
  },
);
let screenRevision = 0;
void runtime
  .setScreenWorkState({
    locked: process.env.SELFME_SCREEN_LOCKED === "1",
    pauseTasks: process.env.SELFME_PAUSE_TASKS_WHILE_LOCKED === "1",
  })
  .catch(console.error);
void runtime.computerUse?.refresh();
function sendSnapshot(
  type: "ready" | "snapshot",
  snapshot = runtime.snapshot(),
) {
  port.postMessage({ type, snapshot, screenRevision });
}
runtime.on("snapshot", (snapshot: Snapshot) =>
  sendSnapshot("snapshot", snapshot),
);
let shuttingDown = false;
port.on("message", (event) => {
  const envelope = event.data as {
    id?: unknown;
    type?: unknown;
    command?: unknown;
    locked?: unknown;
    pauseTasks?: unknown;
    revision?: unknown;
    locale?: unknown;
    ok?: unknown;
    value?: unknown;
    backup?: unknown;
  };
  if (envelope.type === "web-render.reply" && typeof envelope.id === "string") {
    renderReplies.get(envelope.id)?.(
      envelope.value as Awaited<ReturnType<PublicRender>> | null,
    );
    return;
  }
  if (
    envelope?.type === "connector-credentials.reply" &&
    typeof envelope.id === "string"
  ) {
    const resolve = vaultRequests.get(envelope.id);
    vaultRequests.delete(envelope.id);
    resolve?.(envelope.ok === true, envelope.value);
    return;
  }
  if (envelope?.type === "outline-observe") {
    if (!shuttingDown) runtime.observeProjectOutlines();
    return;
  }
  if (envelope?.type === "app-locale") {
    if (
      !shuttingDown &&
      (envelope.locale === "zh-CN" || envelope.locale === "en")
    )
      appLocale = envelope.locale;
    return;
  }
  if (envelope?.type === "screen-lock") {
    if (
      !shuttingDown &&
      typeof envelope.locked === "boolean" &&
      typeof envelope.pauseTasks === "boolean" &&
      typeof envelope.revision === "number" &&
      Number.isSafeInteger(envelope.revision) &&
      envelope.revision > screenRevision
    ) {
      screenRevision = envelope.revision;
      void runtime
        .setScreenWorkState({
          locked: envelope.locked,
          pauseTasks: envelope.pauseTasks,
        })
        .catch(console.error);
      sendSnapshot("snapshot");
    }
    return;
  }
  if (!envelope || typeof envelope.id !== "string") return;
  if (envelope.type === "display-lease") {
    const request = displayLease.safeParse(envelope.command);
    const result: LeaseResult =
      !request.success || shuttingDown
        ? { ok: false, error: "closed" }
        : request.data.type === "release"
          ? (runtime.computerUse?.releaseDisplay(request.data.id) ?? {
              ok: true,
            })
          : (runtime.computerUse?.reserveDisplay(request.data.id) ?? {
              ok: true,
            });
    port.postMessage({
      type: "display-lease.reply",
      id: envelope.id,
      value: result,
    });
    return;
  }
  if (envelope.type === "backup-lock" && typeof envelope.locked === "boolean") {
    const ready = shuttingDown
      ? Promise.reject(Error("运行核心正在退出。"))
      : runtime.setBackupLock(envelope.locked);
    void ready.then(
      () =>
        port.postMessage({ id: envelope.id, reply: { ok: true, value: null } }),
      (error) =>
        port.postMessage({
          id: envelope.id,
          reply: {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          },
        }),
    );
    return;
  }
  if (envelope.type === "prepare-update") {
    if (shuttingDown) {
      port.postMessage({
        id: envelope.id,
        reply: { ok: false, error: "运行核心正在退出。" },
      });
      return;
    }
    try {
      const prepared = runtime.prepareForUpdate(envelope.backup === true);
      shuttingDown = true;
      void prepared
        .then(() => {
          port.postMessage({
            id: envelope.id,
            reply: { ok: true, value: null },
          });
          process.exit(0);
        })
        .catch(() => {
          port.postMessage({
            id: envelope.id,
            reply: { ok: false, error: "未能保存当前记录，请重开应用后重试。" },
          });
          process.exit(1);
        });
    } catch (error) {
      port.postMessage({
        id: envelope.id,
        reply: {
          ok: false,
          error: error instanceof Error ? error.message : "当前不能重启更新。",
        },
      });
    }
    return;
  }
  if (envelope.type === "shutdown") {
    if (shuttingDown) return;
    shuttingDown = true;
    void runtime
      .close()
      .then(() => {
        port.postMessage({ id: envelope.id, reply: { ok: true, value: null } });
        process.exit(0);
      })
      .catch((error) => {
        port.postMessage({
          id: envelope.id,
          reply: { ok: false, error: String(error) },
        });
        process.exit(1);
      });
    return;
  }
  if (shuttingDown) return;
  void runtime
    .command(envelope.command)
    .then((value) => {
      const reply: Reply<unknown> = { ok: true, value };
      port.postMessage({ id: envelope.id, reply });
    })
    .catch((error) =>
      port.postMessage({
        id: envelope.id,
        reply: {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        },
      }),
    );
});
const restoredTools = runtime.restoreTools();
void runtime.restoreGitHub();
void runtime.restoreTencentDocs();
sendSnapshot("ready");
runtime.observeProjectOutlines();
void restoredTools;
