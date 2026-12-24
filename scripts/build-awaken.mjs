import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildNativeHelper } from "./build-native-helper.mjs";

export function buildAwaken(platform, arch) {
  return buildNativeHelper(
    {
      component: "awaken",
      program: "SelfMeAwaken",
      sources: ["AwakenHost.swift", "AwakenDesktop.swift"],
    },
    platform,
    arch,
  );
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await buildAwaken(process.argv[2], process.argv[3]);
