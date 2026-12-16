import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { AgentToolId } from "../../../packages/contracts/src/ui-services.ts";
import { localCliEnvironment } from "../../../packages/engine/src/acp/environment.ts";
import { cliLaunch } from "../../../packages/engine/src/cli-process.ts";

const execute = promisify(execFile);
const quoteShell = (value: string) =>
  "'" + value.replaceAll("'", "'\\''") + "'";
const encodePowerShell = (source: string) =>
  Buffer.from(source, "utf16le").toString("base64");
const powerShellText = (value: string) =>
  `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(value).toString("base64")}'))`;

export async function openToolTerminal(id: AgentToolId, executable: string) {
  if (!path.isAbsolute(executable) || /[\u0000-\u001f\u007f]/.test(executable))
    throw new Error("请输入可执行文件的绝对路径。");
  // DeepSeek Harness stores provider credentials through its own web profile.
  const args =
    id === "dsh" ? ["web", "--host", "127.0.0.1", "--port", "0"] : [];
  const launcherDirectory = path.dirname(executable);
  if (process.platform === "darwin") {
    const directory = await mkdtemp(path.join(os.tmpdir(), "selfme-terminal-"));
    const script = path.join(directory, "SelfMe.command");
    const extraPath = localCliEnvironment({}).PATH ?? "/usr/bin:/bin";
    const command = [executable, ...args].map(quoteShell).join(" ");
    try {
      await writeFile(
        script,
        [
          "#!/bin/sh",
          `/bin/rm -f ${quoteShell(script)}`,
          `/bin/rmdir ${quoteShell(directory)}`,
          'cd "$HOME" || exit 1',
          `export PATH=${launcherDirectory.includes(":") ? "" : quoteShell(launcherDirectory + ":")}"$PATH":${quoteShell(extraPath)}`,
          "exec " + command,
          "",
        ].join("\n"),
        { flag: "wx", mode: 0o700 },
      );
      await execute("/usr/bin/open", ["-b", "com.apple.Terminal", script], {
        timeout: 12000,
      });
    } catch {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
      throw new Error("未能打开终端，请重试。");
    }
    return;
  }
  if (process.platform === "win32") {
    const environment = localCliEnvironment();
    if (!launcherDirectory.includes(";"))
      environment.PATH = launcherDirectory + ";" + environment.PATH;
    const command = await cliLaunch(executable, args, environment);
    const system = process.env.SystemRoot || process.env.WINDIR;
    if (!system || !path.isAbsolute(system))
      throw new Error("未能打开终端，请重试。");
    const powerShell = path.join(
      system,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    const session = encodePowerShell(
      [
        `$tool = ${powerShellText(command.file)}`,
        `$toolArguments = @(${command.args.map((arg) => `(${powerShellText(arg)})`).join(", ")})`,
        "& $tool @toolArguments",
      ].join("\n"),
    );
    // A separate console gives the native CLI interactive stdio.
    const start = encodePowerShell(
      [
        "$ErrorActionPreference = 'Stop'",
        `Start-Process -FilePath (${powerShellText(powerShell)}) -ArgumentList '-NoLogo -NoExit -EncodedCommand ${session}' -WorkingDirectory (${powerShellText(os.homedir())})`,
      ].join("\n"),
    );
    try {
      await execute(
        powerShell,
        ["-NoProfile", "-NonInteractive", "-EncodedCommand", start],
        {
          env: command.env ?? environment,
          timeout: 12000,
          windowsHide: true,
        },
      );
    } catch {
      throw new Error("未能打开终端，请重试。");
    }
    return;
  }
  throw new Error("当前系统无法打开工具配置终端。");
}
