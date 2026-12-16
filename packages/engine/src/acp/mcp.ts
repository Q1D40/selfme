import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";

type ObjectValue = Record<string, unknown>;
const object = (v: unknown): ObjectValue =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as ObjectValue) : {};
export const ACP_QUESTION_TOOL = {
  name: "selfme_ask_user",
  description:
    "Ask the user a necessary question using SelfMe's structured question UI. This call waits for their actual answer. Do not invent answers. Continue unrelated work before calling if no answer is needed yet.",
  inputSchema: {
    type: "object",
    required: ["questions"],
    properties: {
      questions: {
        type: "array",
        minItems: 1,
        maxItems: 12,
        items: {
          type: "object",
          required: ["id", "header", "question"],
          properties: {
            id: { type: "string" },
            header: { type: "string" },
            question: { type: "string" },
            options: {
              type: "array",
              items: {
                type: "object",
                required: ["label", "description"],
                properties: {
                  label: { type: "string" },
                  description: { type: "string" },
                },
              },
            },
            isSecret: { type: "boolean" },
            isOther: { type: "boolean" },
          },
        },
      },
    },
  },
};

/** A session-owned loopback MCP endpoint; no executable is installed or global config rewritten. */
export class SessionMcp {
  private server: Server | null = null;
  private loaded = false;
  private readyListeners = new Set<() => void>();
  readonly token = randomBytes(32).toString("hex");
  private stopping = false;
  url = "";
  constructor(
    private tools: ObjectValue[],
    private call: (name: string, args: unknown) => Promise<unknown>,
    private loadError = "CLI 未加载 SelfMe 配套工具，请检查本机工具的 MCP 支持后重试。",
  ) {}
  async start() {
    const server = createServer(async (request, response) => {
      const reply = (value: unknown) => {
        if (!response.destroyed) {
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(JSON.stringify(value));
        }
      };
      if (
        this.stopping ||
        request.headers.authorization !== `Bearer ${this.token}` ||
        request.url !== "/mcp"
      ) {
        response.writeHead(403);
        response.end();
        return;
      }
      if (request.method !== "POST") {
        response.writeHead(405);
        response.end();
        return;
      }
      let id: unknown = null;
      try {
        const parts: Buffer[] = [];
        let size = 0;
        for await (const part of request) {
          size += part.length;
          if (size > 1024 * 1024) throw new Error("工具请求过大。");
          parts.push(part);
        }
        const value = object(JSON.parse(Buffer.concat(parts).toString("utf8")));
        id = value.id ?? null;
        if (value.jsonrpc !== "2.0" || typeof value.method !== "string")
          throw new Error("MCP 请求格式无效。");
        if (!("id" in value)) {
          response.writeHead(202);
          response.end();
          return;
        }
        const params = object(value.params);
        let result: unknown;
        if (value.method === "initialize")
          result = {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "selfme", version: "0.1.0" },
          };
        else if (value.method === "ping") result = {};
        else if (value.method === "tools/list") {
          this.loaded = true;
          for (const notify of this.readyListeners) notify();
          result = { tools: this.tools };
        } else if (value.method === "tools/call") {
          if (
            typeof params.name !== "string" ||
            !this.tools.some((t) => t.name === params.name)
          )
            throw new Error("工具不属于当前会话。");
          result = await this.call(params.name, params.arguments ?? {});
        } else throw new Error("不支持此 MCP 操作。");
        reply({ jsonrpc: "2.0", id, result });
      } catch (error) {
        reply({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        });
      }
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("无法创建 SelfMe 工具连接。");
    this.url = `http://127.0.0.1:${address.port}/mcp`;
  }
  descriptor(name = "selfme") {
    return {
      name,
      type: "http",
      url: this.url,
      headers: [{ name: "Authorization", value: `Bearer ${this.token}` }],
    };
  }
  async waitUntilLoaded(timeoutMs = 10000) {
    if (this.loaded) return;
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.readyListeners.delete(done);
        this.loaded ? resolve() : reject(new Error("SelfMe 工具连接已关闭。"));
      };
      const timer = setTimeout(() => {
        this.readyListeners.delete(done);
        reject(new Error(this.loadError));
      }, timeoutMs);
      this.readyListeners.add(done);
    });
  }
  async close() {
    this.stopping = true;
    for (const notify of this.readyListeners) notify();
    const server = this.server;
    this.server = null;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}
