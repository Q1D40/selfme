import { repositorySlug } from "./packages/contracts/src/desktop-release.ts";
import { developmentIdentity as dev } from "./apps/desktop/src/desktop-identity.ts";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
const metadata = JSON.parse(
  await readFile(new URL("./package.json", import.meta.url), "utf8"),
);
const release = JSON.parse(
  await readFile(new URL("./release.json", import.meta.url), "utf8"),
);
if (release.repository !== null) repositorySlug(release.repository);
function localDevelopmentIdentity() {
  if (
    process.platform !== "darwin" ||
    !["package:mac", "package:all"].includes(process.env.npm_lifecycle_event)
  )
    return undefined;
  const { status, stdout } = spawnSync(
    "/usr/bin/security",
    ["find-identity", "-v", "-p", "codesigning"],
    { encoding: "utf8", timeout: 5000 },
  );
  if (status !== 0) return undefined;
  const identities = Array.from(
    stdout.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"Apple Development:/gim),
    (match) => match[1],
  );
  if (identities.length > 1)
    console.warn(
      "发现多个 Apple Development 身份。可设置 SELFME_MAC_DEVELOPMENT_IDENTITY 以沿用同一证书。",
    );
  return identities.length === 1 ? identities[0] : undefined;
}

const developmentIdentity =
  process.env.SELFME_MAC_DEVELOPMENT_IDENTITY?.trim() ||
  localDevelopmentIdentity();
const mac = {
  ...metadata.build.mac,
  icon: "packaging/dev.icns",
  minimumSystemVersion: release.minimumSystem.macos,
  target: ["dir"],
};
if (developmentIdentity) {
  if (developmentIdentity === "-")
    throw new Error("本地权限复验需要 Apple Development 签名身份。");
  Object.assign(mac, {
    type: "development",
    notarize: false,
    timestamp: "none",
    async sign(options) {
      // electron-builder's non-MAS path does not select Apple Development certificates.
      const { signAsync } = await import("@electron/osx-sign");
      await signAsync({ ...options, identity: developmentIdentity });
    },
  });
}
export default {
  ...metadata.build,
  appId: dev.id,
  productName: dev.name,
  files: [
    ...metadata.build.files,
    "dist/desktop/development/awaken-diagnostics.cjs",
  ],
  extraResources: [
    ...metadata.build.extraResources,
    { from: "packaging/dev.png", to: "dev.png" },
  ],
  mac,
  win: {
    ...metadata.build.win,
    icon: "packaging/dev.ico",
    target: ["dir"],
    signExecutable: false,
  },
  publish: null,
  extraMetadata: {
    productName: dev.name,
    selfmeDistribution: {
      channel: "development",
      repository: release.repository,
    },
  },
};
