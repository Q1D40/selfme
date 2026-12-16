import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  unknownExecutionCapabilities,
  type ExecutionCapabilities,
} from "./execution-capabilities.ts";
import type { AgentToolId } from "../../contracts/src/ui-services.ts";
import {
  agentToolName,
  isAgentToolId,
  nativeThreadTool,
} from "../../contracts/src/ui-services.ts";

/** Engine session/turn events. Codex uses RPC; other adapters translate native SDK events here. */
export interface AgentClient extends EventEmitter {
  readonly executionCapabilities?: ExecutionCapabilities;
  connect(): Promise<void>;
  request<T = unknown>(
    method: string,
    params: unknown,
    timeoutMs?: number,
  ): Promise<T>;
  respond(id: string | number, result: unknown): void;
  reject(id: string | number, message: string): void;
  close(): Promise<void>;
}
export const threadTool = nativeThreadTool;
export class AgentRouter extends EventEmitter implements AgentClient {
  private clients = new Map<AgentToolId, AgentClient>();
  private bindings = new Map<AgentToolId, () => void>();
  private requests = new Map<
    string,
    {
      client: AgentClient;
      id: string | number;
      toolId: AgentToolId;
      method: string;
      params: Record<string, unknown>;
    }
  >();
  has(id: AgentToolId, client?: AgentClient) {
    return client ? this.clients.get(id) === client : this.clients.has(id);
  }
  get(id: AgentToolId) {
    return this.clients.get(id);
  }
  support(id: AgentToolId): ExecutionCapabilities {
    return structuredClone(
      this.clients.get(id)?.executionCapabilities ??
        unknownExecutionCapabilities,
    );
  }
  set(id: AgentToolId, client: AgentClient) {
    this.remove(id);
    this.clients.set(id, client);
    const notification = (message: {
      method: string;
      params: Record<string, unknown>;
    }) => {
      if (!this.has(id, client)) return;
      let params = message.params;
      if (message.method === "serverRequest/resolved") {
        const pending = [...this.requests].find(
          ([, r]) => r.client === client && r.id === params.requestId,
        );
        if (pending) {
          params = { ...params, requestId: pending[0] };
          this.requests.delete(pending[0]);
        }
      }
      this.emit("notification", { ...message, params, toolId: id });
    };
    const request = (request: {
      id: string | number;
      method: string;
      params: Record<string, unknown>;
    }) => {
      if (!this.has(id, client)) return;
      // Transport retries of the same outstanding native request share one
      // decision. Once resolved, the native id can legitimately be used again.
      const existing = [...this.requests].find(
        ([, r]) => r.client === client && r.id === request.id,
      );
      if (existing) {
        const [key, prior] = existing;
        if (
          prior.method !== request.method ||
          !isDeepStrictEqual(prior.params, request.params)
        ) {
          this.requests.delete(key);
          try {
            client.reject(
              request.id,
              "原生请求标识被用于不同内容，未授予许可，请重新发起请求。",
            );
          } finally {
            this.emit("notification", {
              method: "serverRequest/resolved",
              params: { threadId: prior.params.threadId, requestId: key },
              toolId: id,
            });
          }
        }
        return;
      }
      const key = `selfme:${id}:${randomUUID()}`;
      const params = structuredClone(request.params);
      this.requests.set(key, {
        client,
        id: request.id,
        toolId: id,
        method: request.method,
        params,
      });
      this.emit("request", { ...request, params, id: key, toolId: id });
    };
    const disconnected = (error: Error) => {
      if (this.has(id, client)) this.emit("disconnected", error, id);
    };
    client.on("notification", notification);
    client.on("request", request);
    client.on("disconnected", disconnected);
    this.bindings.set(id, () => {
      client.off("notification", notification);
      client.off("request", request);
      client.off("disconnected", disconnected);
    });
  }
  remove(id: AgentToolId) {
    const client = this.clients.get(id);
    this.bindings.get(id)?.();
    this.bindings.delete(id);
    this.clients.delete(id);
    for (const [key, r] of this.requests)
      if (r.toolId === id) this.requests.delete(key);
    return client;
  }
  scoped(id: AgentToolId) {
    return {
      request: <T = unknown>(
        method: string,
        params: unknown,
        timeout?: number,
      ) =>
        this.request<T>(
          method,
          { ...(params as Record<string, unknown>), agentTool: id },
          timeout,
        ),
    };
  }
  async connect() {
    await Promise.all([...this.clients.values()].map((c) => c.connect()));
  }
  request<T = unknown>(
    method: string,
    raw: unknown,
    timeoutMs?: number,
  ): Promise<T> {
    const params = { ...(raw as Record<string, unknown>) };
    const id = isAgentToolId(params.agentTool)
      ? params.agentTool
      : threadTool(params.threadId);
    delete params.agentTool;
    const client = this.clients.get(id);
    if (!client)
      return Promise.reject(new Error(`${agentToolName(id)} 尚未连接。`));
    return client.request<T>(method, params, timeoutMs);
  }
  respond(id: string | number, result: unknown) {
    const r = this.requests.get(String(id));
    if (!r) throw new Error("原生请求已失效。");
    r.client.respond(r.id, result);
    this.requests.delete(String(id));
  }
  reject(id: string | number, message: string) {
    const r = this.requests.get(String(id));
    if (!r) return;
    r.client.reject(r.id, message);
    this.requests.delete(String(id));
  }
  async close() {
    const clients = [...this.clients.values()];
    for (const id of [...this.clients.keys()]) this.remove(id);
    this.requests.clear();
    await Promise.allSettled(clients.map((c) => c.close()));
  }
}
