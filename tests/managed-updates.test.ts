import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, writeFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  directUpdate,
  DirectUpdateDriver,
} from "../apps/desktop/src/direct-update-driver.ts";
import { SoftwareUpdateService } from "../apps/desktop/src/software-update-service.ts";
import { startInstaller } from "../apps/desktop/src/update-install.ts";
import {
  downloadInstaller,
  validInstaller,
  acknowledgeLaunch,
  cacheFilename,
} from "../apps/desktop/src/update-download.ts";
import {
  releasePayload,
  verifyRelease,
} from "../apps/desktop/src/update-proof.ts";
import {
  desktopTargets,
  desktopReleaseFeed,
  selfMeRepository as repo,
  installerName,
  checksumList,
} from "../packages/contracts/src/desktop-release.ts";
import { updateCopy } from "../packages/contracts/src/update-copy.ts";

const version = "1.2.3",
  data = Buffer.alloc(1024 * 99, 42),
  hash = (v: Buffer | string) => createHash("sha256").update(v).digest("hex");
const keys = generateKeyPairSync("ed25519"),
  pub = keys.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
const files = desktopTargets.map((t) => ({
  name: installerName(version, t.platform, t.arch),
  bytes: data.length,
  sha256: hash(data),
}));
const notes =
  "## 简体中文\n\n这是更新摘要。\n\n### 软件更新\n- 现在可以取消下载。\n\n### macOS\n- 屏幕录制。\n\n### Windows\n- Windows 提示。\n\n<!-- selfme-details -->\n\n### 安装说明\n仅适用于网页。\n\n## English\n\nThis is a summary.\n\n### Changes\n- Cancel downloads.";
const signature = sign(
  null,
  releasePayload(repo, version, files, notes),
  keys.privateKey,
).toString("base64");
const body = "<!-- selfme-update-v1:" + signature + " -->\n\n" + notes;
const sums = checksumList(files);
const assets = [
  ...files,
  { name: "SHA256SUMS", bytes: Buffer.byteLength(sums), sha256: hash(sums) },
]
  .map((f) => ({
    name: f.name,
    size: f.bytes,
    state: "uploaded",
    digest: "sha256:" + f.sha256,
    browser_download_url:
      repo + "/releases/download/v" + version + "/" + f.name,
  }))
  .reverse();
const release = {
  tag_name: "v" + version,
  prerelease: false,
  draft: false,
  body,
  assets,
  published_at: "2026-12-17T01:02:03Z",
};
const feed = {
  revision: "c".repeat(40),
  fingerprint: "a".repeat(64),
  version,
  update: release,
};
const installer = directUpdate(
  release,
  repo,
  "1.2.2",
  "darwin",
  "arm64",
  pub,
)!.installer;

test("all four assets and the original five-file feed remain compatible while updates require an independent signature", () => {
  for (const t of desktopTargets) {
    const result = directUpdate(
      release,
      repo,
      "1.2.2",
      t.platform,
      t.arch,
      pub,
    )!;
    assert.equal(
      result.installer.name,
      installerName(version, t.platform, t.arch),
    );
    assert.equal(result.info.notes, notes);
    assert.equal(
      directUpdate(release, repo, "1.2.2", t.platform, t.arch)!.url,
      result.url,
    );
  }
  assert.equal(
    directUpdate(
      { ...release, body: notes },
      repo,
      version,
      "darwin",
      "x64",
      pub,
    ),
    null,
  );
  for (const unsafe of [
    notes,
    body.replace("摘要", "恶意改动"),
    body.replace("downloads", "file"),
    body + "\nmodified",
  ]) {
    assert.throws(
      () =>
        directUpdate(
          { ...release, body: unsafe },
          repo,
          "1.2.2",
          "darwin",
          "x64",
          pub,
        ),
      /SIGNATURE/,
    );
  }
  assert.throws(
    () =>
      directUpdate(
        {
          ...release,
          assets: assets.map((f) =>
            f.name.endsWith("x64.exe") ? { ...f, size: f.size + 1 } : f,
          ),
        },
        repo,
        "1.2.2",
        "darwin",
        "arm64",
        pub,
      ),
    /SIGNATURE/,
  );
  assert.throws(
    () => verifyRelease(pub, repo + "-fork", version, files, body),
    /SIGNATURE/,
  );
  assert.equal(
    verifyRelease(pub, repo, version, files, body.replaceAll("\n", "\r\n"))
      .trim()
      .replaceAll("\r", ""),
    notes,
  );
  assert.throws(
    () =>
      verifyRelease(
        pub,
        repo,
        version,
        files.map((f) => ({ ...f, sha256: "f".repeat(64) })),
        body,
      ),
    /SIGNATURE/,
  );
});

test("settings and dialog split the summary once, select a platform and locale and omit installation boilerplate", () => {
  const cn = updateCopy(body, "zh-CN", "darwin");
  assert.equal(cn.summary, "这是更新摘要。");
  assert.match(cn.body, /macOS/);
  assert.doesNotMatch(cn.body, /Windows|摘要|English|安装说明|selfme-update/);
  const win = updateCopy(notes, "zh-CN", "win32");
  assert.match(win.body, /Windows/);
  assert.doesNotMatch(win.body, /macOS/);
  assert.deepEqual(updateCopy(body, "en", "win32"), {
    summary: "This is a summary.",
    body: "### Changes\n- Cancel downloads.",
  });
  assert.deepEqual(updateCopy("Single line only.", "en", "darwin"), {
    summary: "Single line only.",
    body: "Single line only.",
  });
  assert.equal(
    updateCopy(
      "SelfMe 0.1.1 改进了更新。\n\n- 改进\n\n### 从 0.1.0 升级\n\n其他",
      "zh-CN",
      "darwin",
    ).body,
    "- 改进",
  );
});

test("network redirects, wrong size, interrupted streams, bad checksums and cancellation never leave an executable partial", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "selfme-cache-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bad = Buffer.from(data);
  bad[5] = 17;
  for (const response of [
    Response.redirect("http://objects.githubusercontent.com/path", 302),
    Response.redirect("https://github.com.invalid/test", 302),
    new Response(data, { headers: { "content-length": "3" } }),
    new Response(data.subarray(1)),
    new Response(Buffer.concat([data, data])),
    new Response(bad),
    new Response("forbidden", { status: 403 }),
  ]) {
    let calls = 0;
    await assert.rejects(
      downloadInstaller(
        root,
        installer,
        () => {},
        new AbortController().signal,
        async () => {
          calls++;
          return response;
        },
      ),
    );
    assert.equal(calls, 1);
    assert.deepEqual(await readdir(root), []);
  }
  const ac = new AbortController();
  await assert.rejects(
    downloadInstaller(
      root,
      installer,
      () => ac.abort(),
      ac.signal,
      async () => new Response(data),
    ),
  );
  assert.deepEqual(await readdir(root), []);
  let count = 0;
  const saved = await downloadInstaller(
    root,
    installer,
    (p) => assert.ok(p.percent <= 100),
    new AbortController().signal,
    async (_, options) => {
      assert.equal(options?.redirect, "manual");
      if (!count++)
        return Response.redirect(
          "https://release-assets.githubusercontent.com/example",
        );
      return new Response(data);
    },
  );
  assert.equal(count, 2);
  assert.ok(await validInstaller(saved, installer));
  assert.deepEqual(await readFile(saved), data);
  await writeFile(saved, bad);
  await assert.rejects(
    startInstaller(saved, installer, root, () => assert.fail()),
    /CHECKSUM/,
  );
});

test(
  "the managed service defers transfer until consent, reuses only verified bytes, recovers failures and protects live tasks",
  { skip: !["darwin", "win32"].includes(process.platform) },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "selfme-managed-test-"));
    const directory = path.join(root, "updates");
    let transfers = 0,
      installs = 0,
      busy = true,
      restored = 0;
    const driver = () =>
      new DirectUpdateDriver(
        repo,
        "1.2.2",
        async () => assert.fail(),
        async (url) => {
          if (url === desktopReleaseFeed) return Response.json(feed);
          transfers++;
          return new Response(data);
        },
        {
          publicKey: pub,
          directory,
          install: async (f, info) => {
            assert.ok(await validInstaller(f, info));
            installs++;
            throw Error("UPDATE_LOCATION");
          },
        },
      );
    function make() {
      return new SoftwareUpdateService({
        version: "1.2.2",
        preferences: path.join(root, "pref.json"),
        changed: () => {},
        driver: driver(),
        lifecycle: {
          canInstall: () => (busy ? "busy" : null),
          prepareInstall: async () => {},
          restoreAfterFailure: async () => {
            restored++;
          },
        },
      });
    }
    let service = make();
    t.after(async () => {
      await service.close();
      await rm(root, { recursive: true, force: true });
    });
    const act = (action: "restart" | "download") =>
      service.command({ type: "action", action });
    const until = async (status: string) => {
      for (let i = 0; i < 200; i++) {
        if (service.read().status === status) return;
        await delay(6);
      }
      assert.equal(service.read().status, status);
    };
    await service.start();
    await until("available");
    assert.equal(transfers, 0);
    assert.equal(service.read().autoDownload, false);
    await act("download");
    await until("ready");
    assert.equal(transfers, 1);
    assert.equal((await act("restart")).result.ok, false);
    assert.equal(installs, 0);
    await service.close();
    service = make();
    await service.start();
    await until("ready");
    assert.equal(transfers, 1);
    busy = false;
    await act("restart");
    await until("install-error");
    assert.equal(installs, 1);
    assert.equal(restored, 1);
    await service.close();
    const file = directUpdate(release, repo, "1.2.2")!.installer;
    await writeFile(cacheFilename(directory, file) + ".attempt", "install");
    service = make();
    await service.start();
    await until("install-error");
    assert.equal(installs, 1);
    await service.close();
    await writeFile(cacheFilename(directory, file), "broken");
    service = make();
    await service.start();
    await until("available");
    assert.equal((await act("restart")).result.ok, false);
    await act("download");
    await until("ready");
    assert.equal(transfers, 2);
  },
);

test("only a successful launch of the exact version and architecture consumes the receipt, even offline", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "selfme-receipt-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = cacheFilename(dir, installer);
  const marker = file + ".attempt";
  await writeFile(file, data);
  await writeFile(marker, "install");
  await writeFile(path.join(dir, "keep.dmg"), "unrelated");
  await acknowledgeLaunch(dir, "1.2.2", "darwin", "arm64");
  await acknowledgeLaunch(dir, version, "darwin", "x64");
  await acknowledgeLaunch(dir, version, "win32", "arm64");
  assert.equal((await readdir(dir)).length, 3);
  await acknowledgeLaunch(dir, version, "darwin", "arm64");
  assert.deepEqual(await readdir(dir), ["keep.dmg"]);
});
test("legacy release labels are separated without mixing installation notes or dropping English subjects", () => {
  const text =
    "## 简体中文\n\n摘要。\n\n- **电脑操作**　支持重试。\n\n### 从 0.1.0 升级\n\n安装说明\n\n## English\n\nSelfMe 0.1.1 improves permissions.\n\n- **Updates**  Download again.\n\n### Upgrading from 0.1.0\n\nManual only.";
  assert.deepEqual(updateCopy(text, "en", "darwin"), {
    summary: "SelfMe 0.1.1 improves permissions.",
    body: "### Updates\n\nDownload again.",
  });
  assert.deepEqual(updateCopy(text, "zh-CN", "darwin"), {
    summary: "摘要。",
    body: "### 电脑操作\n\n支持重试。",
  });
});
