import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { unlink, writeFile } from "node:fs/promises";
import { validInstaller, type Installer } from "./update-download.ts";

export async function startInstaller(
  filename: string,
  file: Installer,
  resources: string,
  quit: () => void,
) {
  if (!(await validInstaller(filename, file)))
    throw Error("ERR_UPDATE_CHECKSUM");
  const marker = filename + ".attempt";
  await writeFile(marker, "install\n", { mode: 0o600, flag: "wx" });
  try {
    if (process.platform === "win32") {
      // Use the installed NSIS update route. Keep the installer visible and
      // allow Windows to present any system prompts.
      const child = spawn(filename, ["--updated", "--force-run"], {
        detached: true,
        stdio: "ignore",
        cwd: path.dirname(filename),
      });
      await once(child, "spawn");
      child.unref();
    } else if (process.platform === "darwin") {
      await prepareMacUpdate(
        path.join(resources, "update", "SelfMeUpdate"),
        filename,
        file,
      );
    } else throw Error("ERR_UPDATER_NO_COMPATIBLE_PACKAGE");
    quit();
  } catch (e) {
    await unlink(marker).catch(() => {});
    throw e;
  }
}

// The helper verifies and stages while the parent is alive. Only a successful
// handshake AND parent exit allow it to swap bundles. An ordinary quit never does.
async function prepareMacUpdate(
  helper: string,
  filename: string,
  file: Installer,
) {
  const child = spawn(
    helper,
    [filename, file.version, file.sha256, String(process.pid)],
    {
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      cwd: path.dirname(filename),
      env: {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        SELFME_DATA_DIR: process.env.SELFME_DATA_DIR,
      },
    },
  );
  let detail = "";
  child.stderr.on("data", (chunk) => {
    if (detail.length < 256) detail += String(chunk);
  });
  await new Promise<void>((resolve, reject) => {
    let done = false;
    const timeout = setTimeout(() => {
      fail();
      child.kill();
    }, 180_000);
    function fail(e?: Error) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      const code = detail.match(/UPDATE_[A-Z_]+/)?.[0];
      reject(Error(code || e?.message || "UPDATE_PREPARE_FAILED"));
    }
    child.once("error", fail);
    child.stdin.on("error", fail);
    child.once("exit", () => fail());
    child.stdout.setEncoding("utf8");
    let message = "";
    child.stdout.on("data", (chunk) => {
      message += chunk;
      if (done || !message.includes("\n")) return;
      if (message.trim() !== "READY") {
        fail();
        child.kill();
        return;
      }
      child.stdin.end("INSTALL\n", () => {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        resolve();
      });
    });
  });
}
