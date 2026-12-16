import { spawn } from "node:child_process";

interface BrowserPageOptions {
  profileDirectory?: string;
  /** Used only for owned verification profiles. Ordinary open requests use Launch Services. */
  userDataDirectory?: string;
}

export function browserPageCommand(
  executable: string,
  value: string,
  options: BrowserPageOptions = {},
  platform: NodeJS.Platform = process.platform,
) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol))
    throw Error("Unsupported browser page address.");
  const flags = [
    ...(options.userDataDirectory
      ? [`--user-data-dir=${options.userDataDirectory}`]
      : []),
    ...(options.profileDirectory
      ? [`--profile-directory=${options.profileDirectory}`]
      : []),
  ];
  if (platform === "darwin") {
    const application = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(
      executable,
    )?.[1];
    if (!application) throw Error("Browser application bundle was not found.");
    // Launch Services opens ordinary links without attaching to the browser.
    return {
      command: "/usr/bin/open",
      args: [
        ...(options.userDataDirectory ? ["-n"] : []),
        "-a",
        application,
        url.href,
        ...(flags.length ? ["--args", ...flags] : []),
      ],
      waitForExit: true,
    };
  }
  return {
    command: executable,
    args: [...flags, url.href],
    waitForExit: false,
  };
}

export async function openBrowserPage(
  executable: string,
  url: string,
  options: BrowserPageOptions = {},
) {
  const request = browserPageCommand(executable, url, options);
  const child = spawn(request.command, request.args, {
    shell: false,
    stdio: "ignore",
    detached: true,
    windowsHide: true,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      child.once("error", finish);
      if (request.waitForExit) {
        child.once("exit", (code) =>
          finish(
            code === 0
              ? undefined
              : Error(`Browser page launch failed (${code ?? "interrupted"}).`),
          ),
        );
        timer = setTimeout(
          () => finish(Error("Browser page launch timed out.")),
          10000,
        );
        timer.unref();
      } else child.once("spawn", () => finish());
    });
  } finally {
    child.unref();
  }
}
