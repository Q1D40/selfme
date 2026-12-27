import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createPackage, listPackage } from "@electron/asar";
import { finished } from "node:stream/promises";
import { windowsRuntimeNotices } from "./build-computer-use.mjs";
import {
  sourceDocuments,
  verifyDistribution,
} from "./distribution-documents.mjs";
import { afterExtract, afterPack } from "./packaging-hooks.mjs";

async function fixture(platform = "darwin") {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-packaging-"));
  const appOutDir = path.join(root, "release", "unpacked");
  const resources = (name = "SelfMe.app") =>
    platform === "darwin"
      ? path.join(appOutDir, name, "Contents", "Resources")
      : path.join(appOutDir, "resources");
  await mkdir(resources("Electron.app"), { recursive: true });
  const context = {
    appOutDir,
    outDir: path.dirname(appOutDir),
    electronPlatformName: platform,
    packager: {
      info: { framework: { distMacOsAppName: "Electron.app" } },
      getResourcesDir: () => resources(),
    },
  };
  return {
    root,
    context,
    resources,
    async archive(
      withMetadata = false,
      { omitLicense = false, renderer } = {},
    ) {
      const source = path.join(root, "source");
      await mkdir(source);
      await writeFile(path.join(source, "package.json"), '{"main":"main.cjs"}');
      await writeFile(path.join(source, "main.cjs"), 'console.log("SelfMe");');
      const directory = platform === "darwin" ? resources() : appOutDir;
      for (const name of ["LICENSE.electron.txt", "LICENSES.chromium.html"]) {
        await writeFile(path.join(directory, name), name);
      }
      const runtime = path.join(source, "node_modules", "@demo", "runtime");
      await mkdir(runtime, { recursive: true });
      await writeFile(
        path.join(runtime, "package.json"),
        JSON.stringify({
          name: "@demo/runtime",
          version: "1.0.0",
        }),
      );
      if (!omitLicense) {
        await writeFile(path.join(runtime, "LICENSE"), "Runtime license");
        await writeFile(path.join(runtime, "NOTICE.md"), "Runtime credit");
      }
      const ui = path.join(source, "dist", "renderer");
      await mkdir(ui, { recursive: true });
      const extra = path.join(ui, "pdf-preview", "extra");
      await mkdir(extra, { recursive: true });
      await writeFile(path.join(extra, "LICENSE_FONT"), "Font rights");
      await writeFile(
        path.join(ui, "renderer-licenses.json"),
        JSON.stringify(
          renderer ?? [
            {
              name: "@demo/runtime",
              version: "1.0.0",
              text: "Runtime license",
            },
            { name: "preview", version: "2.0.0", text: "Preview license" },
          ],
        ),
      );
      if (withMetadata)
        await writeFile(path.join(source, ".DS_Store"), "Finder");
      const archive = path.join(resources(), "app.asar");
      const writing = await createPackage(source, archive);
      // asar 3 returns its ending write stream before the final chunk is flushed.
      // Snapshot the completed fixture, not an archive still growing on disk.
      if (writing && typeof writing.on === "function") await finished(writing);
      return archive;
    },
    async close() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("打包清理发生在完整性计算前，保留真实资源且不遍历框架外的符号链接", async () => {
  const f = await fixture();
  try {
    const extracted = f.resources("Electron.app");
    await writeFile(
      path.join(extracted, "default_app.asar"),
      "Electron example",
    );
    await writeFile(path.join(extracted, "icon.icns"), "SelfMe icon");
    await writeFile(
      path.join(extracted, "LICENSE.electron.txt"),
      "Electron license",
    );
    await writeFile(path.join(extracted, ".DS_Store"), "Finder");
    await writeFile(path.join(f.context.outDir, ".DS_Store"), "Finder");
    const outside = path.join(f.root, "outside");
    await mkdir(outside);
    await writeFile(path.join(outside, ".DS_Store"), "Outside this build");
    await symlink(outside, path.join(extracted, "external"), "dir");
    await afterExtract(f.context);
    await afterExtract(f.context);
    assert.ok(!(await readdir(extracted)).includes("default_app.asar"));
    assert.ok(!(await readdir(extracted)).includes(".DS_Store"));
    assert.ok(!(await readdir(f.context.outDir)).includes(".DS_Store"));
    assert.equal(
      await readFile(path.join(outside, ".DS_Store"), "utf8"),
      "Outside this build",
    );
    assert.equal(
      await readFile(path.join(extracted, "LICENSE.electron.txt"), "utf8"),
      "Electron license",
    );
    await rename(
      path.join(f.context.appOutDir, "Electron.app"),
      path.join(f.context.appOutDir, "SelfMe.app"),
    );
    const archive = await f.archive();
    const original = await readFile(archive);
    await writeFile(path.join(f.resources(), ".DS_Store"), "Finder");
    await afterPack(f.context);
    await verifyDistribution({ resources: [f.resources()] });
    assert.deepEqual(await readFile(archive), original);
    assert.equal(
      await readFile(path.join(f.resources(), "icon.icns"), "utf8"),
      "SelfMe icon",
    );
    assert.ok(!(await readdir(f.resources())).includes(".DS_Store"));
    assert.ok(listPackage(archive).includes("/main.cjs"));
    const text = await readFile(
      path.join(f.resources(), "THIRD_PARTY_NOTICES.txt"),
      "utf8",
    );
    assert.equal(text.match(/Runtime license/g)?.length, 1);
    for (const expected of [
      "@demo/runtime@1.0.0",
      "Runtime credit",
      "preview@2.0.0",
      "Preview license",
      "BSD 3-Clause License",
      "Lucide Icons",
      "ISC License",
      "Noto Sans SC (embedded PDF subsets)",
      "SIL OPEN FONT LICENSE Version 1.1",
      "dist/renderer/pdf-preview/extra/LICENSE_FONT",
      "Font rights",
    ])
      assert.ok(text.includes(expected));
  } finally {
    await f.close();
  }
});

test("签名前拒绝重现的默认示例、内嵌元数据或缺失真实应用，不修改app.asar", async () => {
  const f = await fixture("win32");
  try {
    await afterExtract(f.context);
    await assert.rejects(afterPack(f.context), /ENOENT|缺少真实/);
    const archive = await f.archive(true);
    const original = await readFile(archive);
    await assert.rejects(afterPack(f.context), /Finder 元数据/);
    assert.deepEqual(await readFile(archive), original);
    await writeFile(
      path.join(f.resources(), "default_app.asar"),
      "Electron example",
    );
    await assert.rejects(afterPack(f.context), /默认示例仍在包内/);
    assert.deepEqual(await readFile(archive), original);
  } finally {
    await f.close();
  }
});

test("非macOS资源路径同样清理默认示例并保留正式archive", async () => {
  const f = await fixture("win32");
  try {
    await writeFile(
      path.join(f.resources(), "default_app.asar"),
      "Electron example",
    );
    await afterExtract(f.context);
    const archive = await f.archive();
    const original = await readFile(archive);
    const helper = path.join(f.resources(), "computer-use");
    const notices = path.join(helper, "THIRD_PARTY_NOTICES.txt");
    await mkdir(helper);
    await assert.rejects(afterPack(f.context), /THIRD_PARTY_NOTICES/);
    await writeFile(notices, " ");
    await assert.rejects(afterPack(f.context), /运行库声明为空/);
    await writeFile(notices, "Runtime credits");
    await afterPack(f.context);
    await verifyDistribution({ resources: [f.resources()] });
    assert.deepEqual(await readFile(archive), original);
    assert.ok(!(await readdir(f.resources())).includes("default_app.asar"));
    await writeFile(path.join(f.resources(), "LICENSE"), "MIT");
    await assert.rejects(
      verifyDistribution({ resources: [f.resources()] }),
      /LICENSE/,
    );
  } finally {
    await f.close();
  }
});

test("发行声明独立校验，跨库允许换行差异，拦截缺项、条款改写和品牌规则漂移", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-documents-"));
  try {
    const sources = await sourceDocuments();
    const metadata = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    );
    const lock = JSON.parse(
      await readFile(new URL("../package-lock.json", import.meta.url), "utf8"),
    );
    assert.equal(lock.packages[""].license, metadata.license);
    await writeFile(path.join(root, "package.json"), JSON.stringify(metadata));
    for (const name of [
      "LICENSE",
      "TRADEMARK.md",
      "PRIVACY.md",
      "THIRD_PARTY.md",
    ]) {
      await writeFile(
        path.join(root, name),
        sources[name].replace(/\r?\n/g, "\r\n"),
      );
    }
    await sourceDocuments(root);
    await verifyDistribution({ site: root });
    await writeFile(path.join(root, "TRADEMARK.md"), "Different policy");
    await assert.rejects(verifyDistribution({ site: root }), /TRADEMARK\.md/);
    await writeFile(
      path.join(root, "LICENSE"),
      sources.LICENSE + "Additional terms",
    );
    await assert.rejects(sourceDocuments(root), /MIT/);
    await writeFile(path.join(root, "LICENSE"), sources.LICENSE);
    await writeFile(path.join(root, "THIRD_PARTY.md"), "   ");
    await assert.rejects(sourceDocuments(root), /THIRD_PARTY\.md/);
    await writeFile(
      path.join(root, "THIRD_PARTY.md"),
      sources["THIRD_PARTY.md"],
    );
    await rm(path.join(root, "PRIVACY.md"));
    await assert.rejects(sourceDocuments(root), /PRIVACY\.md/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("未附许可的依赖及空界面清单无法通过签名前检查", async () => {
  for (const [options, reason] of [
    [{ omitLicense: true }, /@demo\/runtime@1\.0\.0/],
    [{ renderer: [] }, /界面构建缺少/],
    [
      { renderer: [{ name: "pdfjs-dist", version: "1.0.0", text: "PDF" }] },
      /pdf-preview\/LICENSE/,
    ],
    [
      { renderer: [{ name: "preview", version: "2.0.0", text: " " }] },
      /preview@2\.0\.0/,
    ],
  ]) {
    const f = await fixture("win32");
    try {
      await f.archive(false, options);
      await assert.rejects(afterPack(f.context), reason);
      assert.ok(
        !(await readdir(f.resources())).includes("THIRD_PARTY_NOTICES.txt"),
      );
    } finally {
      await f.close();
    }
  }
});

test("Windows 仅保留随电脑操作程序分发的运行库声明，构建路径不进入成品", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "selfme-runtime-"));
  try {
    const runtime = {
      NuGetPackageId: "Sample",
      NuGetPackageVersion: "1",
      PackageDirectory: dir,
    };
    const sdk = {
      ...runtime,
      NuGetPackageId: "Microsoft.Windows.SDK.NET.Ref",
      PackageDirectory: path.join(dir, "sdk"),
      DestinationSubPath: "WinRT.Runtime.dll",
    };
    const packs = {
      ResolvedRuntimePack: [
        runtime,
        sdk,
        { ...runtime, NuGetPackageId: "Unused" },
      ],
      RuntimePackAsset: [runtime, runtime, sdk],
    };
    await mkdir(sdk.PackageDirectory);
    const spec = path.join(
      sdk.PackageDirectory,
      "microsoft.windows.sdk.net.ref.nuspec",
    );
    await writeFile(
      spec,
      "<copyright>SDK owner</copyright><licenseUrl>https://example.org/terms</licenseUrl>",
    );
    await writeFile(path.join(dir, "LICENSE.TXT"), "Sample rights");
    await writeFile(path.join(dir, "THIRD-PARTY-NOTICES.TXT"), "Other credits");
    const text = await windowsRuntimeNotices(packs);
    assert.ok(!text.includes(dir) && !text.includes("Unused"));
    assert.equal(text.match(/Sample rights/g)?.length, 1);
    for (const item of [
      "Other credits",
      "SDK owner",
      "WinRT.Runtime.dll",
      "https://example.org/terms",
      "https://learn.microsoft.com/en-us/legal/windows-sdk/redist#microsoftwindowssdknetref",
    ])
      assert.ok(text.includes(item));
    await assert.rejects(
      windowsRuntimeNotices({
        ...packs,
        RuntimePackAsset: [{ ...sdk, DestinationSubPath: "Unreviewed.dll" }],
      }),
      /Windows SDK/,
    );
    for (const NuGetPackageId of [
      "Microsoft.NETCore.App.Runtime.win-x64",
      "Microsoft.WindowsDesktop.App.Runtime.win-arm64",
    ]) {
      const publish = (NuGetPackageVersion) => {
        const pack = { ...runtime, NuGetPackageId, NuGetPackageVersion };
        return windowsRuntimeNotices({
          ResolvedRuntimePack: [pack],
          RuntimePackAsset: [pack],
        });
      };
      await assert.rejects(publish("10.0.15"), /10\.0\.16/);
      await assert.rejects(publish("10.0.9"), /10\.0\.16/);
      await publish("10.0.16");
      await publish("10.0.17");
    }
    await writeFile(spec, "<copyright>SDK owner</copyright>");
    await assert.rejects(
      windowsRuntimeNotices(packs),
      /Microsoft\.Windows\.SDK/,
    );
    await assert.rejects(
      windowsRuntimeNotices({ ...packs, RuntimePackAsset: [] }),
      /运行库清单/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Awaken overlay ships on both channels and session diagnostics only ship in Dev", async (t) => {
  const { checkAwakenArchive } = await import("./build-release.mjs");
  const dir = await mkdtemp(path.join(os.tmpdir(), "selfme-awaken-asar-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "app");
  const desktop = path.join(root, "dist", "desktop");
  await mkdir(desktop, { recursive: true });
  async function archive(name) {
    const file = path.join(dir, name + ".asar");
    await createPackage(root, file);
    return file;
  }
  const main = path.join(desktop, "main.cjs");
  await writeFile(main, "void 0");
  const missing = await archive("missing");
  for (const channel of ["direct", "development"])
    assert.throws(() => checkAwakenArchive(missing, channel), /preload/);
  await writeFile(path.join(desktop, "awaken-hud-preload.cjs"), "void 0");
  const direct = await archive("direct");
  checkAwakenArchive(direct, "direct");
  assert.throws(() => checkAwakenArchive(direct, "development"), /diagnostic/);
  await writeFile(main, 'const folder = "awaken-dev"');
  const inline = await archive("inline");
  assert.throws(() => checkAwakenArchive(inline, "direct"), /diagnostic/);
  await writeFile(main, "void 0");
  const development = path.join(desktop, "development");
  await mkdir(development);
  await writeFile(path.join(development, "awaken-diagnostics.cjs"), "void 0");
  const dev = await archive("development");
  checkAwakenArchive(dev, "development");
  assert.throws(() => checkAwakenArchive(dev, "direct"), /diagnostic/);
});

test("release builds exclude local credentials and native update feeds", async () => {
  const { directBuildEnvironment, releaseConfig } =
    await import("./build-release.mjs");
  const env = {
    PATH: "keep",
    APPLE_ID: "unused",
    WIN_CSC_LINK: "unused",
    CSC_LINK: "unused",
    GITHUB_TOKEN: "unused",
    SELFME_MAC_DEVELOPMENT_IDENTITY: "unused",
  };
  directBuildEnvironment(env);
  assert.deepEqual(env, { PATH: "keep", CSC_IDENTITY_AUTO_DISCOVERY: "false" });
  const mac = releaseConfig("darwin");
  const win = releaseConfig("win32");
  for (const config of [mac, win]) {
    assert.equal(config.publish, null);
    assert.equal(config.extraMetadata.selfmeDistribution.channel, "direct");
    assert.notEqual(config.directories.output, path.resolve("release"));
    assert.equal(config.electronDist, undefined);
  }
  assert.equal(mac.mac.identity, "-");
  assert.equal(mac.mac.sign, undefined);
  assert.equal(mac.mac.notarize, false);
  assert.deepEqual(mac.mac.target, ["dmg"]);
  assert.equal(win.win.signExecutable, false);
  assert.equal(win.nsis.buildUniversalInstaller, false);
  assert.equal(win.nsis.deleteAppDataOnUninstall, false);
});

test("public builds use the declared OS requirements and reject unsupported versions", async () => {
  const { checkSystemRequirements, releaseConfig } =
    await import("./build-release.mjs");
  const { minimumSystem } = JSON.parse(
    await readFile(new URL("../release.json", import.meta.url), "utf8"),
  );
  checkSystemRequirements(minimumSystem);
  assert.equal(
    releaseConfig("darwin").mac.minimumSystemVersion,
    minimumSystem.macos,
  );
  assert.throws(() => checkSystemRequirements(null), /minimumSystem.macos/);
  for (const value of [
    null,
    undefined,
    11,
    "latest",
    "11+",
    "0",
    " 11",
    "10.00",
  ]) {
    assert.throws(
      () => checkSystemRequirements({ macos: "14.0", windows: value }),
      /minimumSystem.windows/,
    );
    assert.throws(
      () => checkSystemRequirements({ macos: value, windows: "11" }),
      /minimumSystem.macos/,
    );
  }
  assert.throws(
    () => checkSystemRequirements({ macos: "13.6", windows: "11" }),
    /minimumSystem.macos/,
  );
  assert.throws(
    () => checkSystemRequirements({ macos: "14.0", windows: "10.0.19041" }),
    /minimumSystem.windows/,
  );
  checkSystemRequirements({ macos: "14.0", windows: "11" });
  checkSystemRequirements({ macos: "15.1", windows: "11" });
});

test("staging rejects partial, stale, mixed or altered four-platform candidates", async (t) => {
  const { assemble } = await import("./build-release.mjs");
  const { createHash } = await import("node:crypto");
  const { desktopTargets, installerName } =
    await import("../packages/contracts/src/desktop-release.ts");
  const { version } = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-artifact-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = "build-a";
  const intel = installerName(version, "darwin", "x64");
  for (const platform of ["darwin", "win32"]) {
    const out = path.join(root, platform);
    await mkdir(out);
    const files = [];
    for (const target of desktopTargets.filter(
      (t) => t.platform === platform,
    )) {
      const name = installerName(version, target.platform, target.arch);
      files.push({
        ...target,
        name,
        sha256: createHash("sha256").update(name).digest("hex"),
      });
      if (name !== intel) await writeFile(path.join(out, name), name);
    }
    await writeFile(
      path.join(out, "verified.json"),
      JSON.stringify({ version, source, files }),
    );
  }
  await assert.rejects(assemble(root, source, false), /ENOENT/);
  await writeFile(path.join(root, "darwin", intel), intel);
  await assert.rejects(assemble(root, "different", false), /Stale/);
  const output = await assemble(root, source, false);
  assert.equal((await readdir(output)).length, 5);
  await assemble(root, source, true);
  await assemble(path.join(root, "no-cache"), source, true, root);
  await assert.rejects(assemble(root, "different", true), /Stale/);
  await writeFile(path.join(output, "latest.yml"), "extra");
  await assert.rejects(assemble(root, source, true), /Unexpected/);
  await rm(path.join(output, "latest.yml"));
  await writeFile(path.join(output, "SHA256SUMS"), "bad hash");
  await assert.rejects(assemble(root, source, true), /SHA256SUMS/);
  await writeFile(path.join(output, intel), "altered");
  await assert.rejects(assemble(root, source, true), /verification failed/);
  await writeFile(path.join(root, "darwin", intel), "changed");
  await assert.rejects(assemble(root, source, false), /verification failed/);
});

test("development directories and candidate installers never overlap", async () => {
  const { developmentPath } = await import("./build-development.mjs");
  const { desktopTargets } =
    await import("../packages/contracts/src/desktop-release.ts");
  const config = (await import("../electron-builder.config.mjs")).default;
  const { desktopIdentity } =
    await import("../apps/desktop/src/desktop-identity.ts");
  const dev = desktopIdentity(
    true,
    config.extraMetadata.selfmeDistribution.channel,
  );
  const official = desktopIdentity(true, "direct");
  const { build } = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  assert.equal(dev, desktopIdentity(false));
  assert.equal(official, desktopIdentity(true));
  assert.equal(dev.directory, "SelfMe-dev");
  assert.equal(official.directory, "SelfMe");
  assert.notEqual(dev.id, official.id);
  assert.notEqual(dev.name, official.name);
  assert.equal(config.appId, dev.id);
  assert.equal(config.productName, dev.name);
  assert.equal(config.extraMetadata.productName, dev.name);
  assert.equal(build.appId, official.id);
  assert.equal(build.productName, official.name);
  for (const os of ["mac", "win"]) {
    assert.notEqual(config[os].icon, build[os].icon);
    await readFile(new URL("../" + config[os].icon, import.meta.url));
  }
  assert.ok(config.extraResources.some((file) => file.to === "dev.png"));
  assert.ok(!build.extraResources.some((file) => file.to === "dev.png"));
  assert.equal(config.publish, null);
  assert.equal(config.extraMetadata.selfmeDistribution.channel, "development");
  assert.deepEqual(config.mac.target, ["dir"]);
  assert.deepEqual(config.win.target, ["dir"]);
  const paths = desktopTargets.map((t) =>
    path.basename(developmentPath(t.platform, t.arch)),
  );
  assert.deepEqual(paths.sort(), [
    "mac-arm64",
    "mac-x64",
    "win-arm64",
    "win-x64",
  ]);
  assert.throws(() => developmentPath("darwin", "../candidates"));
});

test("release preflight checks installed Dev archives without requiring or replacing local builds", async (t) => {
  const { verifyLocalDevelopment } = await import("./build-release.mjs");
  const { developmentIdentity: dev } =
    await import("../apps/desktop/src/desktop-identity.ts");
  const { version } = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url)),
  );
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-dev-preflight-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fixture = path.join(root, "src");
  const source = "current";
  async function writeArchive(name, pkgVersion, stamp) {
    const resources = path.join(
      root,
      name,
      name.startsWith("mac-")
        ? dev.name + ".app/Contents/Resources"
        : "resources",
    );
    await mkdir(resources, { recursive: true });
    await writeFile(
      path.join(fixture, "package.json"),
      JSON.stringify({
        name: "selfme",
        productName: dev.name,
        version: pkgVersion,
        selfmeDistribution: { channel: "development", source: stamp },
      }),
    );
    const writing = await createPackage(
      fixture,
      path.join(resources, "app.asar"),
    );
    if (writing && typeof writing.on === "function") await finished(writing);
  }
  await verifyLocalDevelopment(root, source);
  assert.deepEqual(await readdir(root), []);
  await mkdir(fixture);
  await writeArchive("mac-arm64", version, source);
  await verifyLocalDevelopment(root, source);
  await writeArchive("mac-x64", "previous", source);
  await assert.rejects(
    verifyLocalDevelopment(root, source),
    /mac-x64.*package:mac/,
  );
  await writeArchive("win-arm64", version, "older-source");
  await writeArchive("win-x64", version);
  await assert.rejects(
    verifyLocalDevelopment(root, source),
    /mac-x64, win-arm64, win-x64.*package:all/,
  );
  await writeArchive("mac-x64", version, source);
  await assert.rejects(
    verifyLocalDevelopment(root, source),
    /win-arm64, win-x64.*package:win/,
  );
  await writeArchive("win-arm64", version, source);
  await writeArchive("win-x64", version, source);
  await verifyLocalDevelopment(root, source);
});

test("a failed replacement restores earlier development packages and keeps unrelated folders", async (t) => {
  const { installDevelopment } = await import("./build-development.mjs");
  const temp = await mkdtemp(path.join(os.tmpdir(), "selfme-dev-rollback-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const staging = path.join(temp, "new");
  const old = path.join(temp, "old");
  const backup = path.join(temp, "backup");
  const source = path.join(temp, "src");
  const foreign = path.join(temp, "foreign");
  for (const name of [
    staging,
    backup,
    source,
    foreign,
    path.join(old, "resources"),
  ])
    await mkdir(name, { recursive: true });
  await writeFile(
    path.join(source, "package.json"),
    JSON.stringify({ name: "selfme" }),
  );
  const writing = await createPackage(
    source,
    path.join(old, "resources/app.asar"),
  );
  if (writing && typeof writing.on === "function") await finished(writing);
  await writeFile(path.join(old, "keep"), "old");
  await writeFile(path.join(staging, "keep"), "new");
  const item = { from: staging, to: old, mac: false };
  await assert.rejects(
    installDevelopment(
      [
        item,
        {
          from: path.join(temp, "absent"),
          to: path.join(temp, "second"),
          mac: false,
        },
      ],
      backup,
    ),
    /ENOENT/,
  );
  assert.equal(await readFile(path.join(old, "keep"), "utf8"), "old");
  assert.equal(await readFile(path.join(staging, "keep"), "utf8"), "new");
  await assert.rejects(installDevelopment([{ ...item, to: foreign }], backup));
  assert.deepEqual(await readdir(foreign), []);
  await installDevelopment([item], backup);
  assert.equal(await readFile(path.join(old, "keep"), "utf8"), "new");
});
