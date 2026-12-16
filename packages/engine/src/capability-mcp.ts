import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  UnauthorizedError,
  type OAuthClientProvider,
} from "@modelcontextprotocol/sdk/client/auth.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { CapabilityEntry } from "../../contracts/src/capabilities.ts";
import { secureEndpoint } from "./connector-authorization.ts";

export type McpAuthentication = {
  token?: string;
  provider?: OAuthClientProvider;
};

export class ConnectorAuthorizationRequired extends Error {
  constructor() {
    super("服务要求授权，请检查服务的访问权限。");
  }
}

class ConnectorToolListError extends Error {}

/** Inspect one configured service, independently of the current AI tool. */
export async function listConnectorTools(
  source: NonNullable<CapabilityEntry["source"]>,
  cwd: string,
  cancelled: AbortSignal,
  authentication?: McpAuthentication,
) {
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(15000)]);
  const endpoint =
    source.kind === "http" ? new URL(source.location) : undefined;
  const http = endpoint
    ? new StreamableHTTPClientTransport(endpoint, {
        authProvider: authentication?.provider,
        fetch: (input, init) => {
          const headers = new Headers(init?.headers);
          const url = new URL(input instanceof Request ? input.url : input);
          if (
            authentication &&
            (!secureEndpoint(url) || url.username || url.password)
          )
            throw Error("携带凭据的 MCP 服务需要 HTTPS 或本机地址。");
          if (authentication?.token && url.href === endpoint.href)
            headers.set("Authorization", "Bearer " + authentication.token);
          return fetch(input, {
            ...init,
            redirect: "error",
            headers,
            signal: AbortSignal.any([
              signal,
              ...(init?.signal ? [init.signal] : []),
              ...(init?.method === "DELETE" ? [AbortSignal.timeout(1000)] : []),
            ]),
          });
        },
      })
    : null;
  const transport =
    http ??
    new StdioClientTransport({
      command: source.location,
      cwd,
      stderr: "ignore",
    });
  const client = new Client({ name: "SelfMe", version: "1" });
  const tools: Tool[] = [];
  try {
    signal.throwIfAborted();
    await client.connect(transport, { signal });
    let cursor: string | undefined;
    const seen = new Set<string>();
    const names = new Set<string>();
    do {
      const page = await client.listTools({ cursor }, { signal });
      cursor = page.nextCursor;
      if (
        tools.length + page.tools.length > 1000 ||
        (cursor && (seen.has(cursor) || seen.size >= 100))
      )
        throw new ConnectorToolListError("未能读取完整的服务工具列表。");
      for (const tool of page.tools) {
        if (names.has(tool.name))
          throw new ConnectorToolListError(
            "服务返回的工具名称重复，请检查服务配置。",
          );
        names.add(tool.name);
        tools.push(tool);
      }
      if (cursor) {
        seen.add(cursor);
      }
    } while (cursor);
  } catch (error) {
    if (cancelled.aborted) throw new Error("连接检查已取消。");
    if (signal.aborted) throw new Error("检查服务连接超时。");
    if (error instanceof ConnectorToolListError) throw error;
    if (
      error instanceof UnauthorizedError ||
      (error instanceof StreamableHTTPError &&
        (error.code === 401 || error.code === 403))
    )
      throw new ConnectorAuthorizationRequired();
    throw new Error(
      http
        ? "无法读取服务工具，请检查 MCP 服务地址。"
        : "无法启动或读取本机 MCP 服务。",
      { cause: error },
    );
  } finally {
    await http?.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  }
  if (!tools.length) throw new Error("此服务未提供可调用的工具。");
  return Object.fromEntries(tools.map((tool) => [tool.name, tool]));
}
