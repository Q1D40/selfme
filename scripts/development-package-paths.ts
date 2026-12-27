import path from "node:path";
import { developmentIdentity } from "../apps/desktop/src/desktop-identity.ts";
import { desktopTargets } from "../packages/contracts/src/desktop-release.ts";

export function developmentFolder(platform: string, arch: string) {
  if (!desktopTargets.some((t) => t.platform === platform && t.arch === arch))
    throw Error("Unknown desktop target");
  return (platform === "darwin" ? "mac-" : "win-") + arch;
}

// Repository-relative defaults for the macOS smoke tests. A caller may
// explicitly supply a staged distribution instead of the local build.
export const macDevBundle = path.join(
  "release",
  `mac-${process.arch}`,
  developmentIdentity.name + ".app",
);
export const macDevArchive = path.join(
  macDevBundle,
  "Contents/Resources/app.asar",
);
export const macDevMain = path.join(macDevArchive, "dist/desktop/main.cjs");
export const macDevCapabilities = path.join(
  macDevArchive + ".unpacked",
  "dist/capabilities",
);
