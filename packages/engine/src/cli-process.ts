import { execFile, type ExecFileOptions } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { windowsCliEnvironment } from "./acp/environment.ts";
import {
  readInstallationText,
  windowsVendorLauncher,
} from "./vendor-launchers.ts";

const execute = promisify(execFile);

export function windowsNpmLauncher(shim: string, contents: string) {
  const command = contents.split(/\r?\n/).find((line) => / %\*\s*$/.test(line));
  if (!command || !/^\s*SET dp0=%~dp0\s*$/im.test(contents)) return;
  const target = command.match(/"%dp0%[\\/]([^"\r\n]+)"\s+%\*\s*$/i)?.[1];
  if (!target || path.win32.parse(target).root) return;
  const file = path.win32.resolve(path.win32.dirname(shim), target);
  if (!command.includes('"%_prog%"')) {
    if (
      /^\s*"%dp0%[\\/][^"\r\n]+"\s+%\*\s*$/i.test(command) &&
      /\.(?:exe|com)$/i.test(file)
    )
      return { file, nodeFlags: undefined };
    return;
  }
  const flags = command.match(/"%_prog%"\s+(.*?)"%dp0%/i)?.[1].trim();
  if (
    flags === undefined ||
    !/^\s*SET "_prog=node(?:\.exe)?"\s*$/im.test(contents)
  )
    return;
  const nodeFlags = flags ? flags.split(/\s+/) : [];
  if (nodeFlags.some((arg) => !/^--[\w.=/\\:+-]+$/.test(arg))) return;
  return { file, nodeFlags };
}

/** Resolve recognized Windows shims to the process that owns their stdio. */
export async function cliLaunch(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  file: string;
  args: string[];
  vendor?: "qwen" | "minimax";
  env?: NodeJS.ProcessEnv;
}> {
  if (process.platform !== "win32" || !/\.(?:cmd|bat)$/i.test(file))
    return { file, args };
  const contents = await readInstallationText(file);
  const vendor = contents && (await windowsVendorLauncher(file, contents));
  if (vendor) {
    await Promise.all([access(vendor.file), access(vendor.entry)]);
    let environment: NodeJS.ProcessEnv | undefined;
    if (vendor.environment) {
      const existingRenderer = Object.entries(env).find(
        ([key]) => key.toUpperCase() === "QWEN_TUI_RENDERER",
      )?.[1];
      const overrides = { ...vendor.environment };
      if (existingRenderer) delete overrides.QWEN_TUI_RENDERER;
      const replaced = new Set(Object.keys(overrides));
      environment = {
        ...Object.fromEntries(
          Object.entries(env).filter(
            ([key]) => !replaced.has(key.toUpperCase()),
          ),
        ),
        ...overrides,
      };
    }
    return {
      file: vendor.file,
      args: [vendor.entry, ...args],
      vendor: vendor.tool,
      env: environment,
    };
  }
  const launcher = contents && windowsNpmLauncher(file, contents);
  if (!launcher)
    throw new Error(
      "这个 Windows 启动脚本无法在 SelfMe 中执行，请选择 CLI 的 .exe 文件。",
    );
  await access(launcher.file);
  if (!launcher.nodeFlags) return { file: launcher.file, args };

  const directories = [
    path.dirname(file),
    ...(windowsCliEnvironment(env).PATH ?? "")
      .split(path.delimiter)
      .filter(path.isAbsolute),
  ];
  for (const directory of directories) {
    const node = path.join(directory, "node.exe");
    try {
      await access(node);
      return {
        file: node,
        args: [...launcher.nodeFlags, launcher.file, ...args],
      };
    } catch {
      // Keep looking in the user's PATH, as the npm shim does.
    }
  }
  throw new Error("已找到 CLI 的 npm 入口，但未检测到运行它所需的 Node.js。");
}

export async function execLocalCli(
  file: string,
  args: string[],
  options: ExecFileOptions,
) {
  const env =
    process.platform === "win32"
      ? windowsCliEnvironment(options.env ?? process.env)
      : options.env;
  const command = await cliLaunch(file, args, env);
  return execute(command.file, command.args, {
    ...options,
    env: command.env ?? env,
    encoding: "utf8",
    shell: false,
  });
}
