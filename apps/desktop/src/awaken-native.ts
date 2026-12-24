import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

export class AwakenNativeError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

type Pending = {
  timer: NodeJS.Timeout;
  resolve(value: unknown): void;
  reject(reason: Error): void;
};

// One serialized input stream per live session. Control messages are read on
// a separate native thread so an interrupt never waits for a drag to finish.
// Requests are never replayed, even after a process crash.
export class AwakenNativeChannel<T extends object> {
  private child?: ChildProcessWithoutNullStreams;
  private sequence = 0;
  private readonly pending = new Map<number, Pending>();
  private closed = false;
  private generation = 0;
  private draining?: Promise<boolean>;
  private terminated?: Promise<void>;
  whenClosed() {
    return this.terminated ?? Promise.resolve();
  }
  constructor(
    private readonly executable: string,
    private readonly stop: () => void,
    private readonly timeout = 12000,
  ) {}
  private connect() {
    if (this.child) return this.child;
    const child = spawn(this.executable, [], {
      windowsHide: true,
      stdio: "pipe",
      env: {
        ...(process.platform === "win32"
          ? {
              SystemRoot: process.env.SystemRoot,
              TEMP: process.env.TEMP,
              TMP: process.env.TMP,
              LOCALAPPDATA: process.env.LOCALAPPDATA,
            }
          : {}),
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        LANG: process.env.LANG,
      },
    });
    this.child = child;
    this.terminated = new Promise((resolve) =>
      child.once("close", () => resolve()),
    );
    const fail = () => {
      if (this.child === child) this.detach("disconnected");
    };
    child.once("error", fail);
    child.once("close", fail);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    child.stderr.resume();
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (this.child !== child) return;
      try {
        const r = JSON.parse(line);
        if (r.visualStop === true) {
          this.interrupt();
          this.stop();
          return;
        }
        if (!Number.isSafeInteger(r.id) || typeof r.ok !== "boolean")
          return fail();
        const entry = this.pending.get(r.id);
        if (!entry) return; // A late completion from an interrupted turn.
        this.pending.delete(r.id);
        clearTimeout(entry.timer);
        if (r.ok) entry.resolve(r.value);
        else
          entry.reject(
            new AwakenNativeError(
              typeof r.code === "string" ? r.code : "native_error",
            ),
          );
      } catch {
        fail();
      }
    });
    return child;
  }
  async call<R>(request: T): Promise<R> {
    const epoch = this.generation;
    // Wait for the native input lane to drain before observing a new turn.
    // A second stop also invalidates callers which are waiting here.
    if (this.draining && !(await this.draining))
      throw new AwakenNativeError("disconnected");
    if (epoch !== this.generation) throw new AwakenNativeError("cancelled");
    return this.send<R>(request);
  }
  private async send<R>(
    request: T | { operation: "barrier"; through: number },
  ): Promise<R> {
    if (this.closed) throw new AwakenNativeError("cancelled");
    const child = this.connect();
    const id = ++this.sequence;
    const line = JSON.stringify({ ...request, id }) + "\n";
    return new Promise<R>((resolve, reject) => {
      const timer = setTimeout(() => this.detach("timeout"), this.timeout);
      timer.unref();
      this.pending.set(id, {
        timer,
        reject,
        resolve: (value) => resolve(value as R),
      });
      child.stdin.write(line);
    });
  }
  private invalidate(code: string) {
    for (const { timer, reject } of this.pending.values()) {
      clearTimeout(timer);
      reject(new AwakenNativeError(code));
    }
    this.pending.clear();
  }
  interrupt() {
    this.generation++;
    if (!this.child || !this.pending.size || this.draining) return;
    const through = this.sequence;
    this.child.stdin.write(JSON.stringify({ cancelThrough: through }) + "\n");
    this.invalidate("cancelled");
    if (this.closed) return;
    const pending = this.send<{ through: number }>({
      operation: "barrier",
      through,
    }).then(
      (ack) => ack?.through === through,
      () => false,
    );
    this.draining = pending;
    void pending.then((ok) => {
      if (this.draining === pending) this.draining = undefined;
      if (!ok && !this.closed) this.detach("disconnected");
    });
  }
  private detach(reason: string) {
    const child = this.child;
    this.child = undefined;
    this.closed = true;
    this.invalidate(reason);
    if (!child) return;
    // Closing stdin triggers native cleanup, including a matching mouse-up.
    child.stdin.end();
    if (child.exitCode === null && !child.signalCode) {
      const kill = setTimeout(() => child.kill("SIGKILL"), 2400);
      kill.unref();
      child.once("exit", () => clearTimeout(kill));
    }
  }
  close() {
    this.closed = true;
    this.interrupt();
    this.detach("cancelled");
  }
}

// Preflight only. A capability probe never starts observation or requests OS consent.
export async function awakenPermissions(executable: string) {
  const probe = new AwakenNativeChannel<{ operation: "permissions" }>(
    executable,
    () => {},
    5000,
  );
  try {
    const { screen, input } = await probe.call<{
      screen: boolean;
      input: boolean;
    }>({ operation: "permissions" });
    return screen === true && input === true;
  } catch {
    return false;
  } finally {
    probe.close();
  }
}
