import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { EventEmitter } from "node:events";
import { executionCapabilities } from "../execution-capabilities.ts";
import { cliLaunch } from "../cli-process.ts";
import { windowsCliEnvironment } from "../acp/environment.ts";

export interface ServerRequest {
  id: string | number;
  method: string;
  params: Record<string, unknown>;
}
export interface Notification {
  method: string;
  params: Record<string, unknown>;
}

/** A lost acknowledgement must never be treated as evidence that work did not happen. */
export class UncertainCodexRequest extends Error {}

/** JSONL transport for the user's executable; no model API or credentials live here. */
export class CodexRPC extends EventEmitter {
  readonly executionCapabilities = executionCapabilities.codex;
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private closing = false;
  private stderr = "";
  private closePromise: Promise<void> | null = null;

  constructor(
    private readonly executable: string,
    private readonly args = ["app-server", "--listen", "stdio://"],
  ) {
    super();
  }

  async connect(): Promise<void> {
    if (this.child) return;
    await this.closePromise;
    this.closing = false;
    this.stderr = "";
    const env =
      process.platform === "win32"
        ? windowsCliEnvironment(process.env)
        : undefined;
    const launch = await cliLaunch(this.executable, this.args, env);
    if (this.closing) throw new Error("Codex 连接已关闭。");
    const child = spawn(launch.file, launch.args, {
      env,
      stdio: "pipe",
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    this.child = child;
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(line) as Record<string, unknown>;
      } catch {
        this.emit("diagnostic", "Codex 返回了无法解析的协议消息。");
        return;
      }
      if ("method" in message) {
        const event = {
          method: String(message.method),
          params: (message.params ?? {}) as Record<string, unknown>,
        };
        if ("id" in message) this.emit("request", { ...event, id: message.id });
        else this.emit("notification", event);
      } else if (typeof message.id === "number") {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) {
          const error = message.error as { message?: string };
          pending.reject(new Error(error.message ?? "Codex 拒绝了这次请求。"));
        } else pending.resolve(message.result);
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-10000);
    });
    child.stdin.on("error", () => {
      /* exit/error reports own the connection failure. */
    });
    child.on("error", (error) => this.disconnected(error));
    child.on("exit", (code, signal) => {
      lines.close();
      this.disconnected(
        new Error(
          `Codex 连接已结束（${signal ?? code ?? "未知状态"}）。${this.stderr ? "\n" + this.stderr.slice(-1800) : ""}`,
        ),
      );
    });
    try {
      await this.request(
        "initialize",
        {
          clientInfo: { name: "selfme", title: "SelfMe", version: "0.1.0" },
          capabilities: { experimentalApi: true, requestAttestation: false },
        },
        15000,
      );
      this.send({ method: "initialized", params: {} });
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  request<T = unknown>(
    method: string,
    params: unknown,
    timeoutMs = 60000,
  ): Promise<T> {
    if (!this.child || this.child.exitCode !== null || this.closing)
      return Promise.reject(new Error("Codex 尚未连接。"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new UncertainCodexRequest(
            `Codex 未及时回应 ${method}；执行状态需要重新核对。`,
          ),
        );
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      try {
        this.send({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  respond(id: string | number, result: unknown): void {
    this.send({ id, result });
  }
  reject(id: string | number, message: string): void {
    this.send({ id, error: { code: -32601, message } });
  }

  private send(message: unknown): void {
    if (!this.child || this.child.stdin.destroyed)
      throw new Error("Codex 连接不可写。");
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  private disconnected(error: Error): void {
    const wasConnected = this.child !== null;
    this.child = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    if (wasConnected && !this.closing) this.emit("disconnected", error);
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closePromise = this.closeChild().finally(() => {
      this.closePromise = null;
    });
    return this.closePromise;
  }

  private async closeChild(): Promise<void> {
    this.closing = true;
    const child = this.child;
    if (!child) return;
    this.child = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Codex 连接已关闭。"));
    }
    this.pending.clear();
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) {
        resolve();
        return;
      }
      let timer: NodeJS.Timeout;
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      child.once("exit", done);
      timer = setTimeout(() => {
        try {
          if (process.platform !== "win32" && child.pid)
            process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
        resolve();
      }, 4000);
      try {
        if (process.platform !== "win32" && child.pid)
          process.kill(-child.pid, "SIGTERM");
        else child.kill("SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    });
  }
}
