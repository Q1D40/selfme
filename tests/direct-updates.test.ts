import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  desktopTargets,
  installerName,
  localizedReleaseNotes,
  repositorySlug,
} from "../packages/contracts/src/desktop-release.ts";
import {
  DirectUpdateDriver,
  websiteUpdate,
  directUpdate,
} from "../apps/desktop/src/direct-update-driver.ts";
import { SoftwareUpdateService } from "../apps/desktop/src/software-update-service.ts";

const repository = "https://github.com/example/selfme";
const names = [
  "SelfMe-0.10.0-macOS-arm64.dmg",
  "SelfMe-0.10.0-macOS-x64.dmg",
  "SelfMe-0.10.0-Windows-arm64.exe",
  "SelfMe-0.10.0-Windows-x64.exe",
];
const hash = (input: string) =>
  createHash("sha256").update(input).digest("hex");
const sums = names.map((name) => hash(name) + "  " + name + "\n").join("");
const published = {
  tag_name: "v0.10.0",
  draft: false,
  prerelease: false,
  published_at: "2026-12-16T00:00:00Z",
  body: "## English\r\n\r\nImproved startup.\r\n\r\n### Fixes\r\n\r\n- One fix.\r\n## 简体中文\r\n\r\n优化启动。",
  assets: [...names, "SHA256SUMS"]
    .map((name, i) => ({
      name,
      browser_download_url: repository + "/releases/download/v0.10.0/" + name,
      state: "uploaded",
      digest: "sha256:" + hash(name === "SHA256SUMS" ? sums : name),
      size: name === "SHA256SUMS" ? Buffer.byteLength(sums) : 100 + i,
    }))
    .reverse(),
};

test("four independent installers match by version, platform and architecture regardless of order", () => {
  assert.deepEqual(
    desktopTargets.map((t) => installerName("0.10.0", t.platform, t.arch)),
    names,
  );
  for (const [i, { platform, arch }] of desktopTargets.entries()) {
    const next = directUpdate(published, repository, "0.9.9", platform, arch)!;
    assert.equal(
      next.url,
      repository + "/releases/download/v0.10.0/" + names[i],
    );
    assert.equal(next.info.size, 100 + i);
    assert.equal(next.info.publishedAt, "2026-12-16");
    assert.equal(localizedReleaseNotes(next.info.notes, "zh-CN"), "优化启动。");
    assert.equal(
      localizedReleaseNotes(next.info.notes, "en"),
      "Improved startup.\r\n\r\n### Fixes\r\n\r\n- One fix.",
    );
    const rest = published.assets.filter((a) => a.name !== names[i]);
    assert.throws(
      () =>
        directUpdate(
          { ...published, assets: rest },
          repository,
          "0.1.0",
          platform,
          arch,
        ),
      /NO_COMPATIBLE/,
    );
  }
  assert.equal(directUpdate(published, repository, "0.10.0"), null);
  assert.equal(directUpdate(published, repository, "1.0.0"), null);
});

test("direct releases fail closed for ambiguous, untrusted, incomplete or preview assets", () => {
  for (const repo of [
    "http://github.com/example/repo",
    "https://github.com/../..",
    "https://github.com/owner/r?x",
    "https://github.com@bad.invalid/owner/app",
  ])
    assert.throws(() => repositorySlug(repo));
  for (const patch of [
    { draft: true },
    { prerelease: true },
    { tag_name: "v1.2.3-beta.1" },
    { tag_name: "../0.10.0" },
    { tag_name: "v0.010.0" },
    { assets: [...published.assets, ...published.assets] },
  ]) {
    assert.throws(() =>
      directUpdate(
        { ...published, ...patch },
        repository,
        "0.1.0",
        "darwin",
        "x64",
      ),
    );
  }
  for (const patch of [
    { digest: null },
    { digest: "sha256:bad" },
    { size: 0 },
    { state: "open" },
    {
      browser_download_url:
        "https://github.com/another/repo/releases/download/v0.10.0/" + names[0],
    },
  ]) {
    const assets = published.assets.map((asset) => ({ ...asset, ...patch }));
    assert.throws(
      () =>
        directUpdate(
          { ...published, assets },
          repository,
          "0.1.0",
          "darwin",
          "arm64",
        ),
      /INVALID_METADATA/,
    );
  }
  assert.throws(
    () => directUpdate(published, repository, "0.1.0", "linux", "arm64"),
    /NO_COMPATIBLE/,
  );
});

test("all devices require the same complete set and a matching SHA256SUMS", () => {
  const change = (name: string, patch: object) =>
    published.assets.map((a) => (a.name === name ? { ...a, ...patch } : a));
  for (const assets of [
    published.assets.filter((a) => a.name !== "SHA256SUMS"),
    published.assets.filter((a) => a.name !== names[3]),
    change(names[2], { digest: "sha256:" + hash("replacement") }),
    change(names[3], { size: Number.MAX_SAFE_INTEGER + 1 }),
    change("SHA256SUMS", { digest: "sha256:" + hash(sums.trimEnd()) }),
    change("SHA256SUMS", { size: sums.length + 1 }),
    change("SHA256SUMS", { browser_download_url: repository + "/SHA256SUMS" }),
  ]) {
    assert.throws(
      () =>
        directUpdate(
          { ...published, assets },
          repository,
          "0.1.0",
          "darwin",
          "arm64",
        ),
      /INVALID_METADATA/,
    );
  }
});

test("development checks the official site only on demand and validates browser downloads", async (t) => {
  const official = "https://github.com/Q1D40/selfme";
  const update = JSON.parse(
    JSON.stringify(published).replaceAll(repository, official),
  );
  const receipt = {
    revision: "a".repeat(40),
    fingerprint: "b".repeat(64),
    version: "0.10.0",
    update,
  };
  const opens: string[] = [];
  let ok = false;
  let checks = 0;
  const driver = new DirectUpdateDriver(
    official,
    "0.9.9",
    async (url) => {
      if (!ok) throw Error("no default browser");
      opens.push(url);
    },
    async (url, init) => {
      checks++;
      assert.equal(url, "https://selfme.ai/release-state.json");
      assert.equal(init?.redirect, "error");
      return Response.json(receipt);
    },
  );
  const service = new SoftwareUpdateService({
    version: "0.9.9",
    driver,
    preferences: "unused",
    changed() {},
    lifecycle: {
      canInstall: () => assert.fail(),
      prepareInstall: async () => assert.fail(),
      restoreAfterFailure: async () => assert.fail(),
    },
  });
  t.after(() => service.close());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await service.start();
  await service.command({ type: "read" });
  t.mock.timers.tick(24 * 60 * 60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(checks, 0);
  assert.equal(service.read().status, "idle");
  await service.command({ type: "action", action: "check" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(checks, 1);
  assert.equal(service.read().status, "available");
  assert.equal(service.read().version, receipt.version);
  assert.equal(service.read().notes, published.body);
  await service.command({ type: "action", action: "download" });
  assert.equal(service.read().status, "download-error");
  assert.equal(opens.length, 0);
  ok = true;
  await service.command({ type: "action", action: "download" });
  assert.equal(service.read().status, "available");
  assert.deepEqual(opens, [directUpdate(update, official, "0.9.9")!.url]);
  assert.equal(
    websiteUpdate({ ...receipt, update: undefined }, "0.10.0"),
    null,
  );
  for (const bad of [
    { version: "0.10.1" },
    { update: undefined },
    { update: published },
    { revision: "wrong" },
    { update: { ...update, prerelease: true } },
  ])
    assert.throws(
      () => websiteUpdate({ ...receipt, ...bad }, "0.9.9"),
      /INVALID_METADATA/,
    );
});
test("overlapping checks cannot restore a superseded download link", async () => {
  const previous = Promise.withResolvers<Response>();
  let count = 0;
  const driver = new DirectUpdateDriver(
    repository,
    "0.1.0",
    async () => assert.fail(),
    async () =>
      ++count === 1 ? previous.promise : Response.json(null, { status: 404 }),
  );
  const first = driver.check();
  await assert.rejects(driver.check(), /NO_PUBLISHED/);
  previous.resolve(Response.json(published));
  await first;
  await assert.rejects(driver.download(), /NO_COMPATIBLE/);
});

test("the manual channel never auto-downloads, mutates preferences, installs or reuses stale URLs", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "selfme-direct-"));
  const preferences = path.join(dir, "updates.json");
  const saved = '{"autoDownload":true}';
  await writeFile(preferences, saved);
  const opened: string[] = [];
  let publishedStatus = 200;
  const driver = new DirectUpdateDriver(
    repository,
    "0.1.0",
    async (url) => {
      opened.push(url);
    },
    async (url, options) => {
      assert.equal(
        url,
        "https://api.github.com/repos/example/selfme/releases/latest",
      );
      assert.equal(options?.redirect, "error");
      return Response.json(published, { status: publishedStatus });
    },
  );
  const service = new SoftwareUpdateService({
    version: "0.1.0",
    driver,
    preferences,
    changed: () => {},
    lifecycle: {
      canInstall: () => assert.fail(),
      prepareInstall: async () => assert.fail(),
      restoreAfterFailure: async () => assert.fail(),
    },
  });
  t.after(async () => {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  });
  const settle = async () => {
    for (let i = 0; i < 100 && service.read().status === "checking"; ++i)
      await new Promise((r) => setTimeout(r, 5));
  };
  await service.start();
  assert.equal(service.read().manual, true);
  assert.equal(service.read().autoDownload, false);
  assert.equal(service.read().status, "idle");
  await service.command({ type: "action", action: "check" });
  await settle();
  assert.equal(service.read().status, "available");
  assert.equal(
    (
      await service.command({
        type: "action",
        action: "auto-download",
        enabled: true,
      })
    ).result.ok,
    false,
  );
  assert.equal(
    (await service.command({ type: "action", action: "restart" })).result.ok,
    false,
  );
  assert.equal(opened.length, 0);
  assert.equal(
    (await service.command({ type: "action", action: "download" })).result.ok,
    true,
  );
  assert.deepEqual(opened, [directUpdate(published, repository, "0.1.0")!.url]);
  assert.equal(service.read().status, "available");
  assert.equal(await readFile(preferences, "utf8"), saved);
  for (const status of [404, 500]) {
    publishedStatus = status;
    await service.command({ type: "action", action: "check" });
    await settle();
    assert.equal(
      service.read().status,
      status === 404 ? "unpublished" : "check-error",
    );
    assert.equal(
      (await service.command({ type: "action", action: "download" })).result.ok,
      false,
    );
    await assert.rejects(driver.download(), /NO_COMPATIBLE/);
  }
  assert.equal(opened.length, 1);
});
