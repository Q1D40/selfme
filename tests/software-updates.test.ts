import { createSoftwareUpdateClient } from "../packages/contracts/src/software-updates-client.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  SoftwareUpdateService,
  updateError,
  type UpdateDriver,
} from "../apps/desktop/src/software-update-service.ts";
import {
  releaseForUpdate,
  NativeUpdateDriver,
} from "../apps/desktop/src/software-update-driver.ts";
import {
  emptySoftwareUpdateView,
  softwareUpdateCommandSchema,
  updateInstallBlocked,
} from "../packages/contracts/src/software-updates.ts";
import type { AppUpdater } from "electron-updater";
import { testSnapshot, testRun } from "./fixtures/tasks.ts";

const release = {
  version: "0.2.0",
  publishedAt: "2026/11/13",
  summary: "改进对话体验",
  notes: "## 更新\n\n- 改进对话体验",
  size: 1024 * 1024,
};
const tick = () => new Promise<void>((r) => setTimeout(r, 5));
async function until(check: () => boolean) {
  for (let n = 0; n < 150; n++) {
    if (check()) return;
    await tick();
  }
  assert.fail("update state did not settle");
}
class Driver extends EventEmitter implements UpdateDriver {
  checks = 0;
  downloads = 0;
  installs = 0;
  current = false;
  failCheck = false;
  failDownload = false;
  pending: { resolve(): void; reject(e: Error): void } | null = null;
  async check() {
    this.checks++;
    await tick();
    if (this.failCheck) throw new Error("ECONNREFUSED");
    this.emit(this.current ? "current" : "available", release);
  }
  download() {
    this.downloads++;
    return new Promise<void>((resolve, reject) => {
      this.pending = { resolve, reject };
      if (this.failDownload) {
        reject(new Error("sha512 checksum mismatch"));
        this.pending = null;
      }
    });
  }
  complete() {
    this.emit("progress", {
      percent: 100,
      transferred: release.size,
      total: release.size,
    });
    this.emit("downloaded");
    this.pending?.resolve();
    this.pending = null;
  }
  async cancel() {
    this.pending?.reject(new Error("cancelled"));
    this.pending = null;
    await tick();
  }
  install() {
    this.installs++;
  }
  dispose() {}
}
async function setup(driver: Driver | null = new Driver()) {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-update-test-"));
  let busy = false,
    prepared = 0,
    restored = 0;
  const states: string[] = [];
  const options = {
    version: "0.1.0",
    preferences: path.join(root, "updates.json"),
    driver,
    changed: (view: { status: string }) => states.push(view.status),
    lifecycle: {
      canInstall: () => (busy ? "工作尚未结束" : null),
      prepareInstall: async () => {
        prepared++;
      },
      restoreAfterFailure: async () => {
        restored++;
      },
    },
  };
  const service = new SoftwareUpdateService(options);
  const action = (
    action: "check" | "download" | "cancel" | "restart" | "auto-download",
    enabled?: boolean,
  ) =>
    service.command({
      type: "action",
      action,
      ...(enabled !== undefined ? { enabled } : {}),
    });
  return {
    root,
    driver,
    service,
    action,
    options,
    states,
    busy: (v: boolean) => {
      busy = v;
    },
    prepared: () => prepared,
    restored: () => restored,
    async close() {
      await service.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("startup without a release source stays distinct from a confirmed latest version, and preferences survive reopening", async () => {
  const f = await setup(null);
  try {
    await writeFile(path.join(f.root, "user-records"), "keep");
    await f.service.start();
    assert.equal(f.service.read().status, "unpublished");
    assert.ok((await f.action("auto-download", false)).result.ok);
    await f.service.close();
    const next = new SoftwareUpdateService(f.options);
    await next.start();
    assert.equal(next.read().autoDownload, false);
    assert.equal(next.read().currentVersion, "0.1.0");
    assert.equal(
      await readFile(path.join(f.root, "user-records"), "utf8"),
      "keep",
    );
    await next.close();
  } finally {
    await f.close();
  }
});

test("checks coalesce, cancellation settles before retry and a late download event cannot become installable", async () => {
  const f = await setup();
  try {
    await f.action("auto-download", false);
    await f.service.start();
    await f.action("check");
    await f.action("check");
    await until(() => f.service.read().status === "available");
    assert.equal(f.driver!.checks, 1);
    await f.action("download");
    await tick();
    await f.action("cancel");
    f.driver!.emit("downloaded");
    assert.equal(f.service.read().status, "available");
    assert.equal(f.driver!.installs, 0);
    await f.action("download");
    await tick();
    f.driver!.complete();
    await until(() => f.service.read().status === "ready");
    assert.equal(f.driver!.downloads, 2);
  } finally {
    await f.close();
  }
});

test("checksum errors never mark ready; retry, task guard and installation failure retain a usable version", async () => {
  const f = await setup();
  try {
    f.driver!.failDownload = true;
    await f.service.start();
    await until(() => f.service.read().status === "download-error");
    assert.match(f.service.read().error, /校验/);
    assert.equal(f.driver!.installs, 0);
    f.driver!.failDownload = false;
    await f.action("download");
    await tick();
    f.driver!.complete();
    await until(() => f.service.read().status === "ready");
    f.busy(true);
    assert.equal((await f.action("restart")).result.ok, false);
    assert.equal(f.prepared(), 0);
    assert.equal(f.service.read().status, "ready");
    f.busy(false);
    await f.action("restart");
    assert.equal(f.prepared(), 1);
    assert.equal(f.driver!.installs, 1);
    f.driver!.emit("error", new Error("Squirrel code signature rejected"));
    await until(() => f.service.read().status === "install-error");
    assert.equal(f.restored(), 1);
    assert.equal(f.service.read().currentVersion, "0.1.0");
    await f.action("restart");
    assert.equal(f.driver!.installs, 2);
  } finally {
    await f.close();
  }
});

test("a failed startup check retries quietly once and a manual check supersedes that retry", async (t) => {
  for (const manual of [false, true]) {
    const f = await setup();
    let attempts = 0;
    const settle = () => new Promise<void>((done) => setImmediate(done));
    f.driver!.check = async () => {
      attempts++;
      throw Error("ECONNREFUSED");
    };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      await f.service.start();
      await settle();
      assert.equal(attempts, 1);
      t.mock.timers.tick(299_999);
      await settle();
      assert.equal(attempts, 1);
      assert.equal(f.service.read().status, "idle");
      if (manual) {
        await f.action("check");
        await settle();
      }
      t.mock.timers.tick(1);
      await settle();
      assert.equal(attempts, 2);
      assert.equal(f.service.read().status, manual ? "check-error" : "idle");
      t.mock.timers.tick(600_000);
      await settle();
      assert.equal(attempts, 2);
    } finally {
      t.mock.timers.reset();
      await f.close();
    }
  }
});

test("a failed check is retryable and disabling automatic download does not cancel an active transfer", async () => {
  const f = await setup();
  try {
    f.driver!.failCheck = true;
    await f.service.start();
    await until(() => f.service.read().status === "idle");
    assert.equal(f.service.read().error, "");
    await f.action("check");
    await until(() => f.service.read().status === "check-error");
    assert.equal(f.service.read().errorDetail, "ECONNREFUSED");
    f.driver!.failCheck = false;
    await f.action("check");
    await until(() => f.service.read().status === "downloading");
    assert.equal(f.service.read().errorDetail, undefined);
    await f.action("auto-download", false);
    assert.equal(f.service.read().status, "downloading");
    f.driver!.complete();
    await until(() => f.service.read().status === "ready");
    assert.equal(f.driver!.installs, 0);
  } finally {
    await f.close();
  }
});

test("native release metadata requires a matching platform package and SHA-512, with bounded plain display text", () => {
  const sha512 = createHash("sha512").update("file").digest("base64");
  const info = {
    version: "0.2.0",
    releaseDate: "2026-11-13",
    releaseNotes: "## 修复问题\n\n正文",
    files: [
      { url: "SelfMe-arm64.zip", sha512, size: 10 },
      { url: "SelfMe-x64.zip", sha512, size: 20 },
      { url: "SelfMe-arm64.dmg", sha512, size: 30 },
    ],
  };
  assert.equal(releaseForUpdate(info, "darwin", "arm64").size, 10);
  assert.equal(releaseForUpdate(info, "darwin", "x64").size, 20);
  assert.equal(releaseForUpdate(info, "darwin", "arm64").summary, "修复问题");
  assert.throws(() =>
    releaseForUpdate(
      { ...info, files: [{ url: "wrong.dmg", sha512 }] },
      "darwin",
      "arm64",
    ),
  );
  assert.throws(() =>
    releaseForUpdate(
      { ...info, files: [{ url: "SelfMe-arm64.zip", sha512: "broken" }] },
      "darwin",
      "arm64",
    ),
  );
  assert.throws(() => releaseForUpdate(info, "win32", "x64"));
});

test("the native adapter explicitly disables install-on-quit and only reports ready after verified native download", async () => {
  const native = Object.assign(new EventEmitter(), {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    allowDowngrade: true,
    disableDifferentialDownload: false,
    logger: console,
    checkForUpdates: async () => ({ isUpdateAvailable: false }),
    downloadUpdate: async () => {
      native.emit("download-progress", {
        percent: 42,
        total: 100,
        transferred: 42,
      });
      native.emit("update-downloaded");
      return ["file"];
    },
    quitAndInstall: (_silent: boolean, _run: boolean) => {
      installed++;
    },
  });
  let installed = 0,
    ready = 0,
    current = 0;
  const driver = new NativeUpdateDriver(native as unknown as AppUpdater);
  driver.on("error", () => {});
  driver.on("downloaded", () => ready++);
  driver.on("current", () => current++);
  try {
    assert.equal(native.autoInstallOnAppQuit, false);
    assert.equal(native.autoDownload, false);
    assert.equal(native.allowDowngrade, false);
    assert.equal(native.allowPrerelease, false);
    await driver.check();
    assert.equal(current, 1);
    await driver.download();
    assert.equal(ready, 1);
    assert.equal(installed, 0);
    driver.install();
    assert.equal(installed, 1);
  } finally {
    driver.dispose();
  }
});

test("update IPC rejects arbitrary sources and stale replies, preserves failure, and blocks active work or outlines", async () => {
  assert.equal(
    softwareUpdateCommandSchema.safeParse({
      type: "action",
      action: "check",
      url: "https://other.test",
    }).success,
    false,
  );
  assert.equal(
    softwareUpdateCommandSchema.safeParse({
      type: "action",
      action: "auto-download",
    }).success,
    false,
  );
  const client = createSoftwareUpdateClient(async () => ({
    view: { ...emptySoftwareUpdateView(), revision: 1 },
    result: { ok: false, error: "network" },
  }));
  client.accept({
    ...emptySoftwareUpdateView("0.1.0"),
    revision: 3,
    status: "ready",
    version: "0.2.0",
  });
  assert.equal((await client.service.action("check")).ok, false);
  assert.equal(client.service.read().status, "ready");
  assert.equal(client.service.read().currentVersion, "0.1.0");
  const snap = testSnapshot();
  assert.equal(updateInstallBlocked(snap), null);
  snap.runs = [testRun({ status: "running" })];
  assert.match(updateInstallBlocked(snap)!, /暂停/);
  assert.ok(updateInstallBlocked(null));
  assert.doesNotMatch(
    updateError(new Error("secret=sk-private-stack-trace")),
    /secret|private|stack/,
  );
});

test("the real core refuses update shutdown during work and persists an idle application's data before installation", async () => {
  const { Runtime } = await import("../packages/engine/src/runtime.ts");
  const { Store } = await import("../packages/engine/src/store.ts");
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-update-core-"));
  const database = path.join(root, "selfme.sqlite"),
    store = new Store(database);
  const run = testRun({ status: "running" });
  store.putProject({
    id: run.projectId,
    name: "Preserved project",
    path: root,
    createdAt: new Date().toISOString(),
  });
  store.putRun(run);
  store.putPreference("tool-settings.v1", {
    mode: "auto",
    path: "",
    defaults: { model: "inherit", effort: "inherit", speed: "inherit" },
  });
  const runtime = new Runtime(store);
  store.putRun({ ...store.run(run.id), status: "running" });
  try {
    assert.throws(() => runtime.prepareForUpdate(), /暂停/);
    assert.ok(runtime.snapshot().projects.length);
    store.putRun({ ...store.run(run.id), status: "completed" });
    await runtime.prepareForUpdate();
    const restored = new Store(database);
    try {
      assert.equal(restored.projects().length, 1);
      assert.ok(restored.preference("tool-settings.v1"));
    } finally {
      restored.close();
    }
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a GitHub repository with no published releases is not a network failure or a confirmed latest version", async () => {
  const driver = new Driver();
  driver.check = async () => {
    throw new Error("No published versions on GitHub");
  };
  const f = await setup(driver);
  try {
    await f.service.start();
    await until(() => f.service.read().status === "unpublished");
    assert.equal(f.service.read().error, "");
    assert.equal(f.driver!.downloads, 0);
    assert.equal(f.service.read().currentVersion, "0.1.0");
  } finally {
    await f.close();
  }
});

test("native updates prefer the installed architecture over universal packages and URL hints", () => {
  const asset = (url: string, size: number) => ({
    url,
    size,
    sha512: Buffer.alloc(64, 1).toString("base64"),
  });
  const mixed = {
    releaseDate: "2026-12-16",
    version: "0.2.0",
    files: [
      asset("SelfMe-0.2.0-Windows.exe", 621),
      asset(
        "https://example.org/arm64/SelfMe-0.2.0-Windows-x64.exe?file=arm64",
        316,
      ),
      asset("SelfMe-0.2.0-Windows-arm64.exe", 306),
      asset("SelfMe-universal.zip", 501),
      asset("SelfMe-arm64.zip", 264),
      asset("SelfMe-x64.zip", 273),
    ],
  };
  assert.equal(releaseForUpdate(mixed, "win32", "x64").size, 316);
  assert.equal(releaseForUpdate(mixed, "win32", "arm64").size, 306);
  assert.equal(releaseForUpdate(mixed, "darwin", "x64").size, 273);
  assert.equal(releaseForUpdate(mixed, "darwin", "arm64").size, 264);
  for (const arch of ["x64", "arm64"] as const) {
    assert.equal(
      releaseForUpdate(
        { ...mixed, files: mixed.files.slice(0, 1) },
        "win32",
        arch,
      ).size,
      621,
    );
    assert.equal(
      releaseForUpdate(
        { ...mixed, files: mixed.files.slice(3, 4) },
        "darwin",
        arch,
      ).size,
      501,
    );
  }
  assert.throws(
    () => releaseForUpdate(mixed, "win32", "ia32"),
    /NO_COMPATIBLE/,
  );
  assert.throws(
    () =>
      releaseForUpdate(
        { ...mixed, files: [asset("unrecognized.exe", 1)] },
        "win32",
        "x64",
      ),
    /NO_COMPATIBLE/,
  );
});
