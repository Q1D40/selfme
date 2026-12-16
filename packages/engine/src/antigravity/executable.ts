import { access, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execLocalCli } from "../cli-process.ts";
import { localCliEnvironment } from "../acp/environment.ts";
import { safeNativeMessage } from "../acp/errors.ts";

export class AntigravityExecutableNotFound extends Error {}

export async function findAntigravity(override?: string) {
  const environment = localCliEnvironment();
  const directories = [
    ...(environment.PATH ?? "").split(path.delimiter).filter(path.isAbsolute),
    path.join(os.homedir(), ".local", "bin"),
    ...(process.platform === "win32"
      ? [
          path.join(
            process.env.LOCALAPPDATA ??
              path.join(os.homedir(), "AppData", "Local"),
            "agy",
            "bin",
          ),
        ]
      : []),
  ];
  const names = process.platform === "win32" ? ["agy.exe", "agy.cmd"] : ["agy"];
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
        .match(/^(?:Antigravity CLI\s+)?(\d+\.\d+\.\d+(?:[-+][^\s]+)?)$/m)?.[1];
      if (!version)
        throw new Error("检测到程序，但它没有返回 Antigravity CLI 版本。");
      const help = await execLocalCli(executable, ["acp", "--help"], {
        timeout: 10000,
        maxBuffer: 64000,
        windowsHide: true,
        env: environment,
      });
      const usage = `${String(help.stdout)}\n${String(help.stderr)}`;
      // Windows help includes the executable suffix, e.g. "agy.exe acp [flags]".
      if (
        !/(?:^|[\s\\/:"'])agy(?:\.exe|\.cmd)?[ \t]+acp(?=$|[\s:])/im.test(usage)
      )
        throw new Error(
          "此程序未提供 Antigravity CLI 的 ACP 接口，请升级 Antigravity CLI 后重试。",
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
          throw new AntigravityExecutableNotFound(
            "未找到指定位置的 Antigravity CLI，请检查可执行文件路径。",
          );
        continue;
      }
      const cause = error as NodeJS.ErrnoException;
      last = new Error(safeNativeMessage(cause.message ?? String(error)));
    }
  }
  if (last) throw last;
  throw new AntigravityExecutableNotFound(
    "未找到本机 Antigravity CLI，请先安装，再重新检测。",
  );
}
