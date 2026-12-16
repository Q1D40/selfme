import { access, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execLocalCli } from "../cli-process.ts";
import { localCliEnvironment } from "../acp/environment.ts";
import { releaseVersion } from "../tool-distributions.ts";

export class GrokExecutableNotFound extends Error {}

export async function readGrokVersion(
  executable: string,
  environment = localCliEnvironment(),
) {
  const { stdout } = await execLocalCli(executable, ["--version"], {
    timeout: 10000,
    maxBuffer: 16000,
    windowsHide: true,
    env: environment,
  });
  const match = stdout
    .trim()
    .match(
      /^(?:grok|Grok Build)[ \t]+(\S+)(?:[ \t]+\(([^)\r\n]*)\))?(?:[ \t]+\[[\w-]+\])?$/m,
    );
  const version = releaseVersion(match?.[1]);
  if (!version) throw new Error("检测到程序，但它没有返回 Grok Build 版本。");
  // The unified version and the legacy build used for its Windows helpers can differ.
  const publicVersion = releaseVersion(
    match?.[2]?.match(/,\s*public\s+(\S+)$/)?.[1],
  );
  return { version, publicVersion };
}

export async function findGrok(override?: string) {
  const environment = localCliEnvironment();
  const nativeHome =
    environment.GROK_HOME && path.isAbsolute(environment.GROK_HOME)
      ? environment.GROK_HOME
      : path.join(os.homedir(), ".grok");
  const nativeBin = path.join(nativeHome, "bin");
  const windows = process.platform === "win32";
  const directories = [
    ...(environment.PATH ?? "").split(path.delimiter).filter(path.isAbsolute),
    nativeBin,
    path.join(os.homedir(), ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const names = windows ? ["grok.exe", "grok.cmd"] : ["grok"];
  const candidates = override
    ? [override]
    : [
        ...directories.flatMap((d) => names.map((n) => path.join(d, n))),
        path.join(nativeBin, windows ? "agent-host.exe" : "agent-host"),
      ];
  const seen = new Set<string>();
  let last: Error | undefined;
  for (const candidate of candidates) {
    let found = false;
    try {
      const executable = await realpath(candidate);
      found = true;
      if (seen.has(executable)) continue;
      seen.add(executable);
      await access(executable, constants.X_OK);
      const { version } = await readGrokVersion(executable, environment);
      const help = await execLocalCli(executable, ["agent", "--help"], {
        timeout: 10000,
        maxBuffer: 64000,
        windowsHide: true,
        env: environment,
      });
      if (!/\bstdio\b/.test(help.stdout))
        throw new Error(
          "此程序未提供 Grok Build 的 ACP 接口，请升级 Grok Build 后重试。",
        );
      return { path: executable, version };
    } catch (error) {
      const missing =
        !found &&
        ["ENOENT", "ENOTDIR"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        );
      if (missing) {
        if (override)
          throw new GrokExecutableNotFound(
            "未找到指定位置的 Grok Build，请检查可执行文件路径。",
          );
        continue;
      }
      last = error instanceof Error ? error : new Error(String(error));
    }
  }
  if (last) throw last;
  throw new GrokExecutableNotFound(
    "未找到本机 Grok Build，请先安装，再重新检测。",
  );
}
