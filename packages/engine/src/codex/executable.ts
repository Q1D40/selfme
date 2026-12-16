import { access, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execLocalCli } from "../cli-process.ts";
import { windowsCliEnvironment } from "../acp/environment.ts";

export function codexSearchDirectories(
  platform: NodeJS.Platform,
  environment: NodeJS.ProcessEnv,
  homeDirectory: string,
): string[] {
  const windows = platform === "win32";
  const paths = windows ? path.win32 : path.posix;
  const searchPath = environment.PATH ?? (windows ? environment.Path : "");
  const directories = (searchPath ?? "")
    .split(paths.delimiter)
    .filter((directory) => paths.isAbsolute(directory));

  if (windows) {
    const installDirectory = environment.CODEX_INSTALL_DIR;
    if (installDirectory && paths.isAbsolute(installDirectory))
      directories.push(installDirectory);
    const localAppData = environment.LOCALAPPDATA;
    if (localAppData && paths.isAbsolute(localAppData))
      directories.push(
        paths.join(localAppData, "Programs", "OpenAI", "Codex", "bin"),
      );
  } else {
    directories.push("/opt/homebrew/bin", "/usr/local/bin");
  }

  directories.push(paths.join(homeDirectory, ".local", "bin"));
  return directories;
}

export async function findCodex(
  override?: string,
): Promise<{ path: string; version: string }> {
  const names =
    process.platform === "win32" ? ["codex.exe", "codex.cmd"] : ["codex"];
  const environment =
    process.platform === "win32"
      ? windowsCliEnvironment(process.env)
      : process.env;
  const candidates = override
    ? [override]
    : codexSearchDirectories(
        process.platform,
        environment,
        os.homedir(),
      ).flatMap((directory) => names.map((name) => path.join(directory, name)));
  const visited = new Set<string>();
  let lastError: string | null = null;
  for (const candidate of candidates) {
    try {
      const resolved = await realpath(candidate);
      if (visited.has(resolved)) continue;
      visited.add(resolved);
      await access(resolved, constants.X_OK);
      const { stdout } = await execLocalCli(resolved, ["--version"], {
        timeout: 10000,
        windowsHide: true,
        maxBuffer: 16000,
      });
      const version = stdout.match(/codex-cli\s+(\S+)/)?.[1];
      if (!version) {
        lastError = "检测到程序，但它没有返回 Codex CLI 版本。";
        continue;
      }
      return { path: resolved, version };
    } catch (error) {
      if (override && (error as NodeJS.ErrnoException).code === "ENOENT")
        lastError = "未找到指定位置的 Codex，请检查可执行文件路径。";
      else if (override)
        lastError = error instanceof Error ? error.message : String(error);
    }
  }
  throw new Error(
    lastError ?? "未找到本机 Codex。请先安装并完成 CLI 登录，再重新检测。",
  );
}
