import { fork } from "node:child_process";
import { access, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { Server } from "node:net";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const host = "127.0.0.1";

if (process.send) {
  // The delivered program starts normally. Report its actual bound listener
  // over the inherited channel, without trusting its stdout or a supplied URL.
  const listen = Server.prototype.listen;
  Server.prototype.listen = function (...args) {
    const [first, second] = args;
    const binding = typeof first === "object" && first !== null ? first : { port: first, host: second };
    if (!(binding.port === 0 || binding.port === "0") || binding.host !== host)
      throw Error("The test app must honor HOST=127.0.0.1 and PORT=0.");
    this.once("listening", () => {
      const address = this.address();
      if (address?.address === host) process.send({
        port: address.port, pid: process.pid,
        node: process.versions.node, platform: process.platform + "-" + process.arch,
      });
    });
    return Reflect.apply(listen, this, args);
  };
  process.on("disconnect", () => process.exit(1));
} else {
  const dir = await realpath(process.argv[2] ?? "");
  if (!/^selfme-app-check-[a-zA-Z0-9]+$/.test(path.basename(dir)))
    throw Error("Missing prepared SelfMe app check.");
  const root = await realpath(path.join(dir, "source"));
  const data = await realpath(path.join(dir, "data"));
  const { entry, apiOrigin } = JSON.parse(await readFile(path.join(dir, "plan.json"), "utf8"));
  const entryPath = await realpath(path.resolve(root, entry));
  if (root !== path.join(dir, "source") || data !== path.join(dir, "data") ||
      !entryPath.startsWith(root + path.sep) || !/\.(?:mjs|cjs|js)$/i.test(entryPath))
    throw Error("The app check must run the prepared source.");
  if (apiOrigin !== undefined && !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(apiOrigin))
    throw Error("The app check requires a local HTTP fixture.");
  const has = name => access(path.join(dir, name)).then(() => true, () => false);
  const publish = async (name, value) => {
    const target = path.join(dir, name + ".json");
    await writeFile(target + ".tmp", JSON.stringify(value), { flag: "wx", mode: 0o600 });
    await rename(target + ".tmp", target);
  };
  const failure = message => publish("failure", { message }).catch(() => {});
  const deadline = Date.now() + 150_000;
  let child, ended;
  let interrupted = false;
  process.on("SIGINT", () => { interrupted = true; });
  process.on("SIGTERM", () => { interrupted = true; });
  const stopped = async () => interrupted || Date.now() > deadline || await has("stop") || !(await has("plan.json"));

  async function start(phase) {
    child = fork(entryPath, [], {
      cwd: root,
      env: { HOST: host, PORT: "0", DATA_DIR: data, ...(apiOrigin && { SELFME_TEST_API_URL: apiOrigin }),
        ...(process.platform === "win32" && { SystemRoot: process.env.SystemRoot }) },
      execArgv: [
        "--permission", "--allow-fs-read=" + root, "--allow-fs-read=" + data,
        "--allow-fs-read=" + script, "--allow-fs-write=" + data,
        ...(process.allowedNodeEnvironmentFlags.has("--allow-net") ? ["--allow-net"] : []),
        "--import", import.meta.url,
      ],
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const guest = child;
    let connection;
    let exited = false;
    ended = new Promise(resolve => {
      guest.once("exit", () => { exited = true; resolve(); });
      guest.once("error", () => { exited = true; resolve(); });
    });
    guest.on("message", message => {
      if (message?.pid === guest.pid && Number.isInteger(message.port) &&
          message.port > 1023 && message.port <= 65535) connection ??= message;
    });
    let ready = false;
    const startupDeadline = Date.now() + 14_000;
    while (!(await stopped())) {
      if (exited) throw Error("process-exited");
      if (connection && !ready) {
        await publish("ready-" + phase, connection);
        ready = true;
      }
      if (!ready && Date.now() > startupDeadline) throw Error("startup-timeout");
      if (ready && phase === 1 && await has("restart")) return true;
      await wait(70);
    }
    return false;
  }

  async function stop() {
    if (!child) return;
    const guest = child;
    child = undefined;
    guest.kill("SIGTERM");
    if (await Promise.race([ended.then(() => true), wait(600, false, { ref: false })])) return;
    guest.kill("SIGKILL");
    await ended;
  }

  try {
    if (Number(process.versions.node.split(".")[0]) < 24) throw Error("node-version");
    // A second submission of the same command cannot claim an active check.
    await writeFile(path.join(dir, "claimed"), String(process.pid), { flag: "wx", mode: 0o600 });
    if (await start(1)) {
      await stop();
      if (!(await stopped())) await start(2);
    }
  } catch (error) {
    if (error?.code === "EEXIST") process.exitCode = 1;
    else {
      await failure(error.message);
      process.exitCode = 1;
    }
  } finally {
    await stop();
    if (process.exitCode !== 1 || await has("failure.json")) await publish("stopped", {}).catch(() => {});
  }
}
