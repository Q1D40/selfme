import { access, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execLocalCli } from "../cli-process.ts";
import { localCliEnvironment } from "../acp/environment.ts";

export class QwenExecutableNotFound extends Error {}

export async function findQwen(override?: string) {
  const environment = localCliEnvironment();
  const directories = [
    ...(environment.PATH ?? "").split(path.delimiter).filter(path.isAbsolute),
    ...(process.platform === "win32"
      ? [
          path.join(
            process.env.LOCALAPPDATA ??
              path.join(os.homedir(), "AppData", "Local"),
            "qwen-code",
            "bin",
          ),
          path.join(os.homedir(), ".qwen/bin/qwen"),
        ]
      : []),
    path.join(os.homedir(), ".qwen/bin"),
    path.join(os.homedir(), ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const names =
    process.platform === "win32" ? ["qwen.exe", "qwen.cmd"] : ["qwen"];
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
          /^(?:(?:qwen|Qwen Code)\s+)?(\d+\.\d+\.\d+(?:[-+][^\s]+)?)(?:\s+\([^)]*\))?$/m,
        )?.[1];
      if (!version)
        throw new Error("检测到程序，但它没有返回 Qwen Code 版本。");
      return { path: executable, version };
    } catch (error) {
      const missing =
        !found &&
        ["ENOENT", "ENOTDIR"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        );
      if (missing) {
        if (override)
          throw new QwenExecutableNotFound(
            "未找到指定位置的 Qwen Code，请检查可执行文件路径。",
          );
        continue;
      }
      last = error instanceof Error ? error : new Error(String(error));
    }
  }
  if (last) throw last;
  throw new QwenExecutableNotFound(
    "未找到本机 Qwen Code，请先安装，再重新检测。",
  );
}
