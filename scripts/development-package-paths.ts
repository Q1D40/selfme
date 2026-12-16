import path from "node:path";
import { developmentIdentity } from "../apps/desktop/src/desktop-identity.ts";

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
