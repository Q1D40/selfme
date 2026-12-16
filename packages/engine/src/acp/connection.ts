import { EventEmitter } from "node:events";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { ndJsonStream, type AnyMessage } from "@agentclientprotocol/sdk";
import { UncertainCodexRequest } from "../codex/rpc.ts";
import { cliLaunch } from "../cli-process.ts";
import { AcpRequestError, safeNativeMessage } from "./errors.ts";

/** Official ACP framing; preserve native/legacy fields rather than coercing them into a newer schema. */
export class AcpConnection extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private writer: WritableStreamDefaultWriter<AnyMessage> | null = null;
  private pending = new Map<
    number,
    {
      method: string;
      resolve(value: unknown): void;
      reject(error: Error): void;
      timer?: NodeJS.Timeout;
    }
  >();
  private nextId = 1;
  private closing = false;
  private ended = false;
  private stderr = "";
  constructor(
    private executable: string,
    private args: string[],
    private cwd: string,
    private environment: NodeJS.ProcessEnv,
    private agentName: string,
    private requestError: (method: string, error: unknown) => Error = (
      method,
      error,
    ) => new AcpRequestError(method, error, agentName),
    private elicitationCapabilities: unknown = { form: true, url: true },
    private additionalCapabilities: Record<string, unknown> = {},
    private initialization?: { params: unknown },
  ) {
    super();
  }
  async connect() {
    const launch = await cliLaunch(
      this.executable,
      this.args,
      this.environment,
    );
    if (this.closing) throw new Error(`${this.agentName} 连接已关闭。`);
    const child = spawn(launch.file, launch.args, {
      cwd: this.cwd,
      env: launch.env ?? this.environment,
      stdio: "pipe",
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    this.child = child;
    const stream = ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    );
    this.writer = stream.writable.getWriter();
    child.stderr.on("data", (b) => {
      this.stderr = (this.stderr + String(b)).slice(-4000);
    });
    child.stdin.on("error", () => {});
    child.on("error", (error) => this.disconnect(error));
    child.on("exit", (code, signal) =>
      this.disconnect(
        new Error(
          `${this.agentName} 连接已结束（${signal ?? code ?? "未知状态"}）。${this.stderr ? "\n" + safeNativeMessage(this.stderr) : ""}`,
        ),
      ),
    );
    void (async () => {
      const reader = stream.readable.getReader();
      try {
        while (!this.closing) {
          const { value, done } = await reader.read();
          if (done) break;
          const message = value as unknown as Record<string, unknown>;
          if (typeof message.method === "string") {
            const event = {
              method: message.method,
              params: message.params ?? {},
            };
            this.emit("id" in message ? "request" : "notification", {
              ...event,
              ...("id" in message ? { id: message.id } : {}),
            });
          } else if (typeof message.id === "number") {
            const pending = this.pending.get(message.id);
            if (!pending) continue;
            this.pending.delete(message.id);
            clearTimeout(pending.timer);
            if (message.error) {
              pending.reject(this.requestError(pending.method, message.error));
            } else pending.resolve(message.result);
          }
        }
        if (!this.closing)
          this.disconnect(new Error(`${this.agentName} 协议连接已关闭。`));
      } catch (e) {
        this.disconnect(e instanceof Error ? e : new Error(String(e)));
      } finally {
        reader.releaseLock();
      }
    })();
    return this.request<Record<string, unknown>>(
      "initialize",
      this.initialization?.params ?? {
        protocolVersion: 1,
        clientInfo: { name: "selfme", title: "SelfMe", version: "0.1.0" },
        clientCapabilities: {
          ...this.additionalCapabilities,
          session: { compaction: {} },
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          elicitation: this.elicitationCapabilities,
        },
      },
      20000,
    );
  }
  request<T = unknown>(
    method: string,
    params: unknown,
    timeout = 20000,
  ): Promise<T> {
    if (!this.writer || this.ended || this.closing)
      return Promise.reject(new Error(`${this.agentName} 尚未连接。`));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer =
        timeout > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(
                new UncertainCodexRequest(
                  `${this.agentName} 未及时回应 ${method}，执行状态需要核对。`,
                ),
              );
            }, timeout)
          : undefined;
      this.pending.set(id, {
        method,
        resolve: (v) => resolve(v as T),
        reject,
        timer,
      });
      void this.send({ jsonrpc: "2.0", id, method, params }).catch((e) => {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(e);
      });
    });
  }
  async notify(method: string, params: unknown) {
    await this.send({ jsonrpc: "2.0", method, params });
  }
  async respond(id: string | number, result: unknown) {
    await this.send({ jsonrpc: "2.0", id, result });
  }
  async reject(id: string | number, message: string) {
    await this.send({ jsonrpc: "2.0", id, error: { code: -32603, message } });
  }
  private async send(message: unknown) {
    if (!this.writer || this.closing)
      throw new Error(`${this.agentName} 连接已关闭。`);
    await this.writer.write(message as AnyMessage);
  }
  private disconnect(error: Error) {
    if (this.ended) return;
    this.ended = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
    if (!this.closing) this.emit("disconnected", error);
  }
  async close() {
    if (this.closing) return;
    this.closing = true;
    this.disconnect(new Error(`${this.agentName} 连接已停止。`));
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const kill = (signal: NodeJS.Signals) => {
      try {
        if (process.platform !== "win32" && child.pid)
          process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        /* already exited */
      }
    };
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        kill("SIGKILL");
        resolve();
      }, 1800);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      kill("SIGTERM");
    });
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  }
}
