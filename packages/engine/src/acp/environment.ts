import os from "node:os";
import path from "node:path";

function windowsVariable(env: NodeJS.ProcessEnv, variable: string) {
  return (
    env[variable] ??
    Object.entries(env).find(([key]) => key.toUpperCase() === variable)?.[1]
  );
}

export function windowsCliEnvironment(
  inherited: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const directories = (windowsVariable(inherited, "PATH") ?? "")
    .split(";")
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  for (const [variable, subdirectory] of [
    ["APPDATA", "npm"],
    ["PROGRAMFILES", "nodejs"],
    ["LOCALAPPDATA", "Microsoft/WinGet/Links"],
  ] as const) {
    const directory = windowsVariable(inherited, variable);
    if (directory && path.win32.isAbsolute(directory))
      directories.push(path.win32.join(directory, subdirectory));
  }
  const found = new Set<string>();
  const PATH = directories
    .filter((directory) => {
      const key = path.win32.normalize(directory).toLowerCase();
      if (found.has(key)) return false;
      found.add(key);
      return true;
    })
    .join(";");
  return {
    ...Object.fromEntries(
      Object.entries(inherited).filter(([key]) => key.toUpperCase() !== "PATH"),
    ),
    PATH,
  };
}

/** Include standard runtime locations without reading shell or CLI configuration. */
export function localCliEnvironment(
  inherited: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  if (process.platform === "win32") return windowsCliEnvironment(inherited);
  const directories = [
    ...(inherited.PATH ? inherited.PATH.split(path.delimiter) : []),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(os.homedir(), ".local/bin"),
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];
  return {
    ...inherited,
    PATH: [...new Set(directories)].join(path.delimiter),
  };
}
