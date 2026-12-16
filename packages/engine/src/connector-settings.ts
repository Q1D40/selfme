import { randomBytes, randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { RendererCommand } from "../../contracts/src/contracts.ts";
import type {
  ConnectorCheck,
  ConnectorDetails,
} from "../../contracts/src/capability-editor.ts";
import {
  ConnectorAuthorizationRequired,
  listConnectorTools,
} from "./capability-mcp.ts";
import type { CapabilityService } from "./capabilities.ts";
import type { ConnectorCredentialStorage } from "./connector-credentials.ts";
import {
  beginConnectorAuthorization,
  refreshConnectorToken,
  secretToken,
  secureEndpoint,
  type ConnectorSecret,
} from "./connector-authorization.ts";

type Save = Extract<RendererCommand, { type: "capabilities.connector.save" }>;
type Vault = (id: string) => ConnectorCredentialStorage;
type Attached = {
  id: string;
  credential: string;
  url: string;
  path: string;
  secret: ConnectorSecret;
  refresh?: Promise<boolean>;
};
type Attempt = { close(): void; result?: ConnectorCheck; error?: Error };

function addressOf(value: string) {
  let url: URL;
  try {
    url = new URL(value);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash ||
      [...url.searchParams.keys()].some((key) =>
        /^(token|access_token|api[_-]?key|authorization|secret)$/i.test(key),
      )
    )
      throw Error();
  } catch {
    throw Error("请填写 MCP 服务地址，并在授权时单独提供凭据。");
  }
  return url;
}

export class ConnectorSettings {
  private server?: Server;
  private opening?: Promise<Server>;
  private readonly attempts = new Map<string, Attempt>();
  private readonly routes = new Map<string, Attached>();
  private readonly lifetime = new AbortController();
  private readonly checks = new Map<string, AbortController>();
  private readonly waiting = new Set<string>();
  private readonly restoring = new Map<string, Promise<void>>();
  constructor(
    private readonly capabilities: CapabilityService,
    private readonly cwd: string,
    private readonly vault?: Vault,
    private readonly changed: () => void = () => {},
  ) {}

  endpoint(id: string, credential: string) {
    const route = this.routes.get(id);
    const address = this.server?.address() as AddressInfo | undefined;
    return route?.credential === credential && address
      ? `http://127.0.0.1:${address.port}${route.path}`
      : undefined;
  }

  private async secret(credential: string) {
    const raw = await this.vault?.(credential).read();
    if (!raw) throw Error("此设备需要重新授权该连接器。");
    const secret = JSON.parse(raw) as ConnectorSecret;
    if (!secretToken(secret)) throw Error("此设备需要重新授权该连接器。");
    return secret;
  }

  /** List tools only. Never start a local command or open an authorization window on launch. */
  async restore() {
    for (const id of this.capabilities.connectorsToRestore())
      this.waiting.add(id);
    const worker = async () => {
      while (this.waiting.size) {
        const id = this.waiting.values().next().value!;
        await this.restoreOne(id);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(4, this.waiting.size) }, worker),
    );
  }

  private restoreOne(id: string) {
    if (!this.waiting.delete(id)) return this.restoring.get(id);
    const done = this.check(id)
      .then(
        () => {},
        () => {
          /* The connector stores the result for a manual retry. */
        },
      )
      .finally(() => {
        this.restoring.delete(id);
        this.changed();
      });
    this.restoring.set(id, done);
    return done;
  }

  // A restored draft may reference a connector before its startup check finishes.
  // Other conversations should not have to wait for slow or offline servers.
  get isRestoring() {
    return this.waiting.size > 0 || this.restoring.size > 0;
  }

  async prepare(referenced: string[]) {
    await Promise.all(
      [...new Set(referenced)].map((id) => this.restoreOne(id)),
    );
  }

  async check(id: string, revision?: number) {
    this.lifetime.signal.throwIfAborted();
    if (
      revision !== undefined &&
      revision !== this.capabilities.snapshot().revision
    )
      throw Error("能力配置已有变化，请按当前状态重试。");
    this.waiting.delete(id);
    this.checks.get(id)?.abort();
    const controller = new AbortController();
    this.checks.set(id, controller);
    const signal = AbortSignal.any([this.lifetime.signal, controller.signal]);
    try {
      return await this.capabilities.connect(
        id,
        revision,
        signal,
        async (source) => {
          if (source.kind === "http") addressOf(source.location);
          const credential = this.capabilities.connectorCredential(id);
          if (!credential) return listConnectorTools(source, this.cwd, signal);
          const secret =
            this.routes.get(id)?.secret ??
            (await this.secret(credential).catch(() => {
              throw new ConnectorAuthorizationRequired();
            }));
          signal.throwIfAborted();
          await this.openRelay();
          signal.throwIfAborted();
          const route = this.attach(id, source.location, credential, secret);
          const inspect = () =>
            listConnectorTools(source, this.cwd, signal, {
              token: secretToken(route.secret),
            });
          try {
            return await inspect();
          } catch (cause) {
            signal.throwIfAborted();
            if (
              !(cause instanceof ConnectorAuthorizationRequired) ||
              !(await this.refresh(route))
            )
              throw cause;
            signal.throwIfAborted();
            return inspect();
          }
        },
      );
    } catch (error) {
      if (controller.signal.aborted)
        throw Error("能力配置已有变化，请按当前状态重试。");
      if (!signal.aborted && !this.capabilities.availability(id).available)
        this.routes.delete(id);
      throw error;
    } finally {
      if (this.checks.get(id) === controller) this.checks.delete(id);
    }
  }

  async save(command: Save): Promise<ConnectorCheck> {
    this.lifetime.signal.throwIfAborted();
    const url = addressOf(command.details.address);
    const details = { ...command.details, address: url.href };
    const current = command.id
      ? this.capabilities.editableConnector(command.id)
      : undefined;
    const source = { kind: "http" as const, location: url.href };
    if (!command.authorization && current?.source?.location === url.href) {
      const id = this.capabilities.saveConnector(
        command.id,
        details,
        command.expectedRevision,
      );
      return { state: "saved", id };
    }
    if (command.authorization?.kind === "browser")
      return this.authorize(command, details);
    const token =
      command.authorization?.kind === "token"
        ? command.authorization.token
        : undefined;
    if (token && !secureEndpoint(url))
      throw Error("携带凭据的 MCP 服务需要 HTTPS 或本机地址。");
    try {
      const tools = await listConnectorTools(
        source,
        this.cwd,
        this.lifetime.signal,
        token ? { token } : undefined,
      );
      return await this.commit(
        command,
        details,
        Object.keys(tools).length,
        token ? { kind: "token", token } : undefined,
      );
    } catch (cause) {
      if (cause instanceof ConnectorAuthorizationRequired)
        return { state: "authorization" };
      throw cause;
    }
  }

  private async authorize(
    command: Save,
    details: ConnectorDetails,
  ): Promise<ConnectorCheck> {
    if (!this.vault) throw Error("此设备暂时无法保存连接器授权。");
    if (this.attempts.size >= 3) throw Error("请先完成或取消其他连接器授权。");
    const flow = await beginConnectorAuthorization(
      details.address,
      this.lifetime.signal,
    );
    const source = { kind: "http" as const, location: details.address };
    try {
      const challenge = await listConnectorTools(
        source,
        this.cwd,
        flow.signal,
        {
          provider: flow.provider,
        },
      ).then(
        () => false,
        (cause) => {
          if (cause instanceof ConnectorAuthorizationRequired && flow.url())
            return true;
          throw Error(
            "此 MCP 服务无法完成浏览器授权。可尝试使用服务提供的访问令牌。",
            { cause },
          );
        },
      );
      if (!challenge)
        throw Error("服务允许直接连接，未发起浏览器授权。也可以填写访问令牌。");
      const attemptId = randomUUID();
      const attempt: Attempt = { close: flow.close };
      this.attempts.set(attemptId, attempt);
      void (async () => {
        try {
          await flow.complete();
          const token = secretToken(flow.secret);
          const tools = await listConnectorTools(
            source,
            this.cwd,
            flow.signal,
            { token },
          );
          flow.signal.throwIfAborted();
          attempt.result = await this.commit(
            command,
            details,
            Object.keys(tools).length,
            flow.secret,
            flow.signal,
          );
        } catch (cause) {
          attempt.error =
            cause instanceof ConnectorAuthorizationRequired
              ? Error("此 MCP 服务未授予访问所需权限。")
              : cause instanceof Error
                ? cause
                : Error("无法完成连接器授权。");
        } finally {
          flow.close();
          const release = setTimeout(
            () => this.attempts.delete(attemptId),
            30000,
          );
          release.unref();
        }
      })();
      return { state: "authorizing", attemptId, url: flow.url()! };
    } catch (cause) {
      flow.close();
      throw cause;
    }
  }

  authorization(
    id: string,
    action: "status" | "cancel",
  ): ConnectorCheck | undefined {
    const attempt = this.attempts.get(id);
    if (action === "cancel") {
      attempt?.close();
      this.attempts.delete(id);
      return attempt?.result;
    }
    if (!attempt) throw Error("授权已结束，请重新发起。");
    if (attempt.error || attempt.result) this.attempts.delete(id);
    if (attempt.error) throw attempt.error;
    return attempt.result ?? { state: "pending" };
  }

  private async commit(
    command: Save,
    details: ConnectorDetails,
    tools: number,
    secret?: ConnectorSecret,
    signal = this.lifetime.signal,
  ): Promise<ConnectorCheck> {
    const credential = secret ? randomUUID() : undefined;
    const vault = credential && this.vault?.(credential);
    if (secret && !vault) throw Error("此设备暂时无法保存连接器授权。");
    const prior = command.id
      ? this.capabilities.connectorCredential(command.id)
      : undefined;
    try {
      if (secret && vault) {
        await this.openRelay();
        await vault.write(JSON.stringify(secret));
      }
      signal.throwIfAborted();
      const id = this.capabilities.saveConnector(
        command.id,
        details,
        command.expectedRevision,
        { tools, credential },
      );
      this.disconnect(id);
      if (secret && credential)
        this.attach(id, details.address, credential, secret);
      if (prior)
        await this.vault?.(prior)
          .clear()
          .catch(() => {});
      return { state: "connected", id, tools };
    } catch (cause) {
      if (vault) await vault.clear().catch(() => {});
      throw cause;
    }
  }

  disconnect(id: string) {
    this.waiting.delete(id);
    this.checks.get(id)?.abort();
    this.routes.delete(id);
  }

  async remove(id: string, credential?: string) {
    this.disconnect(id);
    if (credential)
      await this.vault?.(credential)
        .clear()
        .catch(() => {});
  }

  private attach(
    id: string,
    url: string,
    credential: string,
    secret: ConnectorSecret,
  ) {
    const current = this.routes.get(id);
    if (current?.credential === credential) return current;
    const route: Attached = {
      id,
      url,
      credential,
      secret,
      path: "/mcp/" + randomBytes(32).toString("hex"),
    };
    this.routes.set(id, route);
    return route;
  }

  private async refresh(route: Attached) {
    if (route.secret.kind !== "oauth") return false;
    const secret = route.secret;
    if (!route.refresh)
      route.refresh = (async () => {
        const updated = await refreshConnectorToken(
          secret,
          route.url,
          this.lifetime.signal,
        );
        if (updated && [...this.routes.values()].includes(route)) {
          await this.vault?.(route.credential).write(JSON.stringify(secret));
        }
        return updated;
      })().finally(() => {
        route.refresh = undefined;
      });
    return route.refresh;
  }

  private async openRelay() {
    this.lifetime.signal.throwIfAborted();
    if (this.server) return this.server;
    if (!this.opening) {
      const server = createServer((request, response) => {
        void this.relay(request, response).catch(() => {
          if (response.headersSent) response.destroy();
          else response.writeHead(502).end();
        });
      });
      this.opening = new Promise<Server>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          if (this.lifetime.signal.aborted) {
            server.close();
            reject(this.lifetime.signal.reason);
          } else {
            this.server = server;
            resolve(server);
          }
        });
      }).finally(() => {
        this.opening = undefined;
      });
    }
    return this.opening;
  }

  private async relay(request: IncomingMessage, response: ServerResponse) {
    const route = [...this.routes.values()].find(
      (item) => item.path === request.url,
    );
    const address = this.server?.address() as AddressInfo | undefined;
    if (
      !route ||
      !address ||
      request.headers.host !== `127.0.0.1:${address.port}` ||
      request.headers.origin
    ) {
      response.writeHead(404).end();
      return;
    }
    const method = request.method ?? "";
    if (!["GET", "POST", "DELETE"].includes(method)) {
      response.writeHead(405).end();
      return;
    }
    const client = new AbortController();
    response.on("close", () => client.abort());
    const signal = AbortSignal.any([
      client.signal,
      this.lifetime.signal,
      AbortSignal.timeout(120000),
    ]);
    const body: Buffer[] = [];
    let length = 0;
    if (method === "POST")
      for await (const chunk of request) {
        length += chunk.length;
        if (length > 8 * 1024 * 1024) {
          response.writeHead(413).end();
          return;
        }
        body.push(Buffer.from(chunk));
      }
    const headers = new Headers();
    for (const name of [
      "content-type",
      "accept",
      "mcp-session-id",
      "mcp-protocol-version",
      "last-event-id",
    ]) {
      const value = request.headers[name];
      if (typeof value === "string") headers.set(name, value);
    }
    let sentToken: string | undefined;
    const send = () => {
      if (this.routes.get(route.id) !== route) throw Error("连接已断开。");
      const token = secretToken(route.secret);
      sentToken = token;
      if (!token) throw Error("请重新授权此连接器。");
      headers.set("Authorization", "Bearer " + token);
      return fetch(route.url, {
        method,
        headers,
        body: method === "POST" ? Buffer.concat(body) : undefined,
        redirect: "error",
        signal,
      });
    };
    let result = await send();
    if (
      result.status === 401 &&
      this.routes.get(route.id) === route &&
      route.secret.kind === "oauth" &&
      ((!!secretToken(route.secret) &&
        sentToken !== secretToken(route.secret)) ||
        (await this.refresh(route)))
    ) {
      await result.body?.cancel();
      result = await send();
    }
    // A 403 on a specific tool can be a scope restriction. A final 401
    // rejects the credential itself. Late replies must not revoke a replacement.
    // A refused OAuth refresh can clear the cached tokens altogether.
    const currentToken = secretToken(route.secret);
    if (
      result.status === 401 &&
      this.routes.get(route.id) === route &&
      (!currentToken || sentToken === currentToken)
    ) {
      this.disconnect(route.id);
      this.capabilities.connectorFailed(
        route.id,
        new ConnectorAuthorizationRequired().message,
      );
      this.changed();
    }
    const outgoing: Record<string, string> = {};
    for (const name of ["content-type", "mcp-session-id", "cache-control"]) {
      const value = result.headers.get(name);
      if (value) outgoing[name] = value;
    }
    response.writeHead(result.status, outgoing);
    if (!result.body) response.end();
    else
      await pipeline(
        Readable.fromWeb(
          result.body as import("node:stream/web").ReadableStream,
        ),
        response,
      );
  }

  async close() {
    this.lifetime.abort();
    this.waiting.clear();
    this.routes.clear();
    this.attempts.clear();
    await Promise.allSettled(this.restoring.values());
    if (!this.server) return;
    const server = this.server;
    this.server = undefined;
    await new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
  }
}
