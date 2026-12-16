import { access, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execLocalCli } from "../cli-process.ts";
import { localCliEnvironment } from "../acp/environment.ts";

export class MiniMaxExecutableNotFound extends Error {}

export async function findMiniMax(override?: string) {
  const environment = localCliEnvironment();
  const directories = [
    ...(environment.PATH ?? "").split(path.delimiter).filter(path.isAbsolute),
    path.join(os.homedir(), ".minimax-code/bin"),
    path.join(os.homedir(), ".minimax-code"),
    path.join(os.homedir(), ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const names =
    process.platform === "win32" ? ["mcode.exe", "mcode.cmd"] : ["mcode"];
  const candidates = override
    ? [override]
    : directories.flatMap((d) => names.map((n) => path.join(d, n)));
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
      const { stdout } = await execLocalCli(executable, ["--version"], {
        timeout: 10000,
        maxBuffer: 16000,
        windowsHide: true,
        env: environment,
      });
      const version = stdout
        .trim()
        .match(
          /^(?:(?:mcode|MiniMax Code(?: CLI)?)\s+)?(\d+\.\d+\.\d+(?:[-+][^\s]+)?)(?:\s+\([^)]*\))?$/m,
        )?.[1];
      if (!version)
        throw new Error("检测到程序，但它没有返回 MiniMax Code 版本。");
      return { path: executable, version };
    } catch (error) {
      const missing =
        !found &&
        ["ENOENT", "ENOTDIR"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        );
      if (missing) {
        if (override)
          throw new MiniMaxExecutableNotFound(
            "未找到指定位置的 MiniMax Code，请检查可执行文件路径。",
          );
        continue;
      }
      last = error instanceof Error ? error : new Error(String(error));
    }
  }
  if (last) throw last;
  throw new MiniMaxExecutableNotFound(
    "未找到本机 MiniMax Code，请先安装，再重新检测。",
  );
}
