import { access, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execLocalCli } from "../cli-process.ts";
import { windowsCliEnvironment } from "../acp/environment.ts";
export async function findClaude(
  override?: string,
): Promise<{ path: string; version: string }> {
  const environment =
    process.platform === "win32"
      ? windowsCliEnvironment(process.env)
      : process.env;
  const directories = [
    ...(environment.PATH ?? "")
      .split(path.delimiter)
      .filter((p) => path.isAbsolute(p)),
    path.join(os.homedir(), ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const names =
    process.platform === "win32" ? ["claude.exe", "claude.cmd"] : ["claude"];
  const candidates = override
    ? [override]
    : directories.flatMap((d) => names.map((n) => path.join(d, n)));
  let last = "";
  const seen = new Set<string>();
  for (const candidate of candidates)
    try {
      const p = await realpath(candidate);
      if (seen.has(p)) continue;
      seen.add(p);
      await access(p, constants.X_OK);
      const { stdout } = await execLocalCli(p, ["--version"], {
        timeout: 10000,
        maxBuffer: 16000,
        windowsHide: true,
      });
      const version = stdout.match(
        /^(\d+\.\d+\.\d+(?:[-+][^\s]+)?)\s+\(Claude Code\)/m,
      )?.[1];
      if (!version) {
        last = "检测到程序，但它没有返回 Claude Code 版本。";
        continue;
      }
      return { path: p, version };
    } catch (error) {
      if (override)
        last =
          (error as NodeJS.ErrnoException).code === "ENOENT"
            ? "未找到指定位置的 Claude Code，请检查可执行文件路径。"
            : error instanceof Error
              ? error.message
              : String(error);
    }
  throw new Error(
    last || "未找到本机 Claude Code，请先安装并登录，再重新检测。",
  );
}
export async function claudeAuthentication(executable: string) {
  try {
    const { stdout } = await execLocalCli(executable, ["auth", "status"], {
      timeout: 10000,
      maxBuffer: 64000,
      windowsHide: true,
    });
    const value = JSON.parse(stdout);
    if (value.loggedIn !== true)
      throw new Error(
        "Claude Code 尚未登录，请先在本机完成 claude auth login。",
      );
    return { loggedIn: true };
  } catch (error) {
    if ((error as { code?: unknown }).code === 1)
      throw new Error(
        "Claude Code 尚未登录，请先在本机完成 claude auth login。",
      );
    throw error;
  }
}
