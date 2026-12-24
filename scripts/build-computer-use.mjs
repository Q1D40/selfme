import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildNativeHelper } from "./build-native-helper.mjs";
export { windowsRuntimeNotices } from "./build-native-helper.mjs";

export function buildComputerUse(platform, arch) {
  return buildNativeHelper(
    {
      component: "computer-use",
      program: "SelfMeComputerUse",
      sources: ["ComputerUse.swift"],
    },
    platform,
    arch,
  );
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await buildComputerUse(process.argv[2], process.argv[3]);
