import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  CallToolResultSchema,
  ErrorCode,
  McpError,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  disconnectedTencentDocs,
  tencentDocsMcpEndpoint,
  tencentDocsToken,
  type TencentDocsConnectionView,
  type TencentDocsConnectorCommand,
} from "../../contracts/src/tencent-docs-connector.ts";
import type { ConnectorCredentialStorage } from "./connector-credentials.ts";

const toolInput = z
  .object({
    operation: z.enum(["file_tools", "tools", "describe", "call"]),
    query: z.string().trim().max(150).optional(),
    page: z.number().int().positive().max(100).optional(),
    tool: z.string().trim().min(1).max(200).optional(),
    arguments: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const connectFirst = "请先在连接器中连接腾讯文档。";
const authFailed = "腾讯文档个人 Token 无效或已失效，请重新获取。";
const networkFailed = "暂时无法连接腾讯文档，请检查网络后重试。";
const invalidArguments = "腾讯文档拒绝了工具参数，请核对后重试。";
const toolUnavailable = "腾讯文档未提供这项工具。";
const fileQueryScopes = new Map([
  ["manage.folder_list", "指定文件夹的子项，范围和分页以接口返回为准。"],
  ["query_space_node", "指定空间或目录的节点，可能包括文件夹、文件与链接。"],
  ["query_space_list", "当前账号可访问的空间列表。"],
  ["manage.search_file", "当前关键词和筛选条件的匹配文件。total 是匹配数量。"],
  ["search_space_file", "指定空间内符合关键词的文档。"],
  ["manage.recent_online_file", "最近浏览的文档列表。"],
]);
const knownReadTools = new Set([
  "get_content",
  "manage.query_file_info",
  "manage.query_folder_meta",
]);
const isReadOnly = (tool: Tool) =>
  fileQueryScopes.has(tool.name) ||
  knownReadTools.has(tool.name) ||
  tool.annotations?.readOnlyHint === true;

class TencentDocsError extends Error {
  constructor(
    message: string,
    readonly authorization = false,
  ) {
    super(message);
  }
}

function serviceError(error: unknown): TencentDocsError {
  if (error instanceof TencentDocsError) return error;
  const message = error instanceof Error ? error.message : "";
  if (/\b400007\b/.test(message))
    return new TencentDocsError("腾讯文档提示当前账号的会员权限不足。");
  if (
    error instanceof UnauthorizedError ||
    (error instanceof StreamableHTTPError && error.code === 401) ||
    /\b400006\b/.test(message)
  )
    return new TencentDocsError(authFailed, true);
  if (error instanceof StreamableHTTPError && error.code === 403)
    return new TencentDocsError("腾讯文档拒绝了访问，请检查账号和文档权限。");
  if (error instanceof McpError && error.code === ErrorCode.MethodNotFound)
    return new TencentDocsError(toolUnavailable);
  if (
    (error instanceof McpError && error.code === ErrorCode.InvalidParams) ||
    (error instanceof StreamableHTTPError &&
      (error.code === 400 || error.code === 422))
  )
    return new TencentDocsError(invalidArguments);
  return new TencentDocsError(networkFailed);
}

function redact<T>(value: T, token: string): T {
  if (typeof value === "string")
    return value.replaceAll(token, "[已隐藏]") as T;
  if (Array.isArray(value))
    return value.map((item) => redact(item, token)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key.replaceAll(token, "[已隐藏]"),
        redact(item, token),
      ]),
    ) as T;
  return value;
}

export class TencentDocsConnector {
  private state: TencentDocsConnectionView = { ...disconnectedTencentDocs };
  private token: string | null = null;
  private tools: Tool[] = [];
  private credentialScope = new AbortController();
  private lifetime = new AbortController();
  private queue = Promise.resolve();

  constructor(
    private readonly storage: ConnectorCredentialStorage,
    private readonly publish: (availabilityChanged: boolean) => void,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  view() {
    return { ...this.state, hasToken: this.token !== null };
  }

  private show(state: TencentDocsConnectionView) {
    const changed =
      (state.status === "connected") !== (this.state.status === "connected");
    this.state = state;
    if (!this.lifetime.signal.aborted) this.publish(changed);
  }

  private enqueue(action: () => Promise<void>) {
    const result = this.queue.then(async () => {
      this.lifetime.signal.throwIfAborted();
      await action();
    });
    this.queue = result.catch(() => {});
    return result;
  }

  restore() {
    return this.enqueue(async () => {
      try {
        const saved = await this.storage.read();
        if (saved === null) return;
        const token = tencentDocsToken.safeParse(saved);
        if (!token.success) throw new TencentDocsError(authFailed, true);
        this.token = token.data;
        await this.verify(token.data, false);
      } catch (error) {
        if (this.state.status === "disconnected") {
          const failure =
            error instanceof TencentDocsError
              ? error
              : new TencentDocsError("无法读取本机保存的腾讯文档 Token。");
          this.show({
            status: failure.authorization ? "reauthorize" : "unavailable",
            toolCount: 0,
            error: failure.message,
          });
        }
      }
    });
  }

  command(input: TencentDocsConnectorCommand) {
    return this.enqueue(async () => {
      if (input.action === "disconnect") {
        await this.storage.clear();
        this.credentialScope.abort();
        this.credentialScope = new AbortController();
        this.token = null;
        this.tools = [];
        this.show({ ...disconnectedTencentDocs });
      } else if (input.action === "connect") {
        await this.verify(tencentDocsToken.parse(input.token), true);
      } else {
        if (!this.token) throw new TencentDocsError(connectFirst);
        await this.verify(this.token, false);
      }
    });
  }

  private async withClient<T>(
    token: string,
    operate: (client: Client, signal: AbortSignal) => Promise<T>,
    scope: AbortSignal = this.lifetime.signal,
  ) {
    const signal = AbortSignal.any([
      scope,
      this.lifetime.signal,
      AbortSignal.timeout(18000),
    ]);
    const transport = new StreamableHTTPClientTransport(
      new URL(tencentDocsMcpEndpoint),
      {
        requestInit: { headers: { Authorization: token }, redirect: "error" },
        fetch: (input, init) => {
          const url = input instanceof Request ? input.url : input.toString();
          if (url !== tencentDocsMcpEndpoint)
            throw new TencentDocsError(networkFailed);
          return this.fetcher(input, {
            ...init,
            redirect: "error",
            signal: AbortSignal.any([
              signal,
              ...(init?.signal ? [init.signal] : []),
              ...(init?.method === "DELETE" ? [AbortSignal.timeout(700)] : []),
            ]),
          });
        },
      },
    );
    const client = new Client({ name: "SelfMe", version: "1" });
    try {
      signal.throwIfAborted();
      await client.connect(transport, { signal });
      return await operate(client, signal);
    } finally {
      if (transport.sessionId)
        await transport.terminateSession().catch(() => {});
      await client.close().catch(() => {});
    }
  }

  private async verify(token: string, save: boolean) {
    const previous = this.state;
    this.show({ status: "checking", toolCount: previous.toolCount });
    try {
      const tools = await this.withClient(token, async (client, signal) => {
        const tools = new Map<string, Tool>();
        let cursor: string | undefined;
        for (let page = 0; page < 30; page++) {
          const response = await client.listTools({ cursor }, { signal });
          for (const tool of response.tools) tools.set(tool.name, tool);
          cursor = response.nextCursor;
          if (!cursor) {
            if (!tools.size)
              throw new TencentDocsError("腾讯文档未返回可用工具。");
            return [...tools.values()];
          }
        }
        throw new TencentDocsError("腾讯文档工具列表未能完整加载。");
      });
      this.lifetime.signal.throwIfAborted();
      if (save) {
        await this.storage.write(token).catch(() => {
          throw new TencentDocsError("系统未能安全保存腾讯文档 Token。");
        });
      }
      if (this.token !== token) {
        this.credentialScope.abort();
        this.credentialScope = new AbortController();
      }
      this.token = token;
      this.tools = tools;
      this.show({ status: "connected", toolCount: tools.length });
    } catch (error) {
      const failure = serviceError(error);
      this.show(
        save && previous.status === "connected" && this.token !== token
          ? { ...previous, error: failure.message }
          : {
              status: failure.authorization ? "reauthorize" : "unavailable",
              toolCount: 0,
              error: failure.message,
            },
      );
      throw failure;
    }
  }

  async use(raw: unknown, readOnly: boolean) {
    const token = this.token;
    if (!token || this.state.status !== "connected")
      throw new TencentDocsError(this.state.error ?? connectFirst);
    const parsed = toolInput.safeParse(raw);
    if (!parsed.success) throw new TencentDocsError("腾讯文档工具参数无效。");
    const input = parsed.data;
    const tools = readOnly ? this.tools.filter(isReadOnly) : this.tools;
    const describe = (tool: Tool) => ({
      name: tool.name,
      ...(tool.description
        ? { description: redact(tool.description, token).slice(0, 250) }
        : {}),
      readOnly: isReadOnly(tool),
    });
    if (input.operation === "file_tools") {
      const available = new Map(tools.map((tool) => [tool.name, tool]));
      return redact(
        {
          tools: [...fileQueryScopes].flatMap(([name, resultScope]) => {
            const tool = available.get(name);
            return tool
              ? [
                  {
                    ...describe(tool),
                    inputSchema: tool.inputSchema,
                    resultScope,
                  },
                ]
              : [];
          }),
          guidance:
            "统计文件数时，按用户指定的范围完整分页、区分文件与文件夹并按文件 ID 去重。仅有关键词、最近浏览或单个目录结果时，只报告该范围，说明账号总数还无法确认。",
        },
        token,
      );
    }
    if (input.operation === "tools") {
      const query = input.query?.toLowerCase();
      const matches = query
        ? tools.filter((tool) =>
            `${tool.name} ${tool.title ?? ""} ${tool.description ?? ""}`
              .toLowerCase()
              .includes(query),
          )
        : tools;
      const page = input.page ?? 1;
      const offset = (page - 1) * 12;
      return redact(
        {
          total: matches.length,
          tools: matches.slice(offset, offset + 12).map(describe),
          nextPage: matches.length > offset + 12 ? page + 1 : null,
        },
        token,
      );
    }
    const tool = this.tools.find((value) => value.name === input.tool);
    if (!tool) throw new TencentDocsError(toolUnavailable);
    if (readOnly && !isReadOnly(tool))
      throw new TencentDocsError("当前只读任务可查询腾讯文档。");
    const resultScope = fileQueryScopes.get(tool.name);
    if (input.operation === "describe") {
      return redact(
        {
          ...describe(tool),
          inputSchema: tool.inputSchema,
          ...(resultScope ? { resultScope } : {}),
        },
        token,
      );
    }
    const args = input.arguments ?? {};
    if (
      tool.name === "manage.search_file" &&
      (typeof args.search_key !== "string" || !args.search_key.trim())
    )
      throw new TencentDocsError("请输入要在腾讯文档中搜索的关键词。");

    const scope = this.credentialScope.signal;
    let dispatched = false;
    try {
      const result = (await this.withClient(
        token,
        (client, signal) => {
          dispatched = true;
          return client.callTool(
            { name: tool.name, arguments: args },
            CallToolResultSchema,
            { signal },
          );
        },
        scope,
      )) as CallToolResult;
      scope.throwIfAborted();
      const text = redact(
        result.content.flatMap((part) =>
          part.type === "text" ? [part.text] : [],
        ),
        token,
      );
      const responseCode =
        result.structuredContent?.code ?? result.structuredContent?.errcode;
      if (
        responseCode === 400006 ||
        responseCode === 400007 ||
        responseCode === "400006" ||
        responseCode === "400007"
      )
        throw serviceError(new Error(String(responseCode)));
      if (result.isError) {
        const message = text.join("\n").slice(0, 1000);
        if (/\b40000[67]\b/.test(message))
          throw serviceError(new Error(message));
        throw new TencentDocsError(
          message.trim().slice(0, 350) || "腾讯文档未能完成请求。",
        );
      }
      const value = {
        ...(resultScope ? { resultScope } : {}),
        content: text,
        ...(result.structuredContent
          ? { data: redact(result.structuredContent, token) }
          : {}),
      };
      return JSON.stringify(value).length > 90000
        ? {
            ...(resultScope ? { resultScope } : {}),
            content: text.join("\n").slice(0, 70000),
            truncated: true,
          }
        : value;
    } catch (error) {
      if (scope.aborted) throw new TencentDocsError("腾讯文档连接已变更。");
      const failure = serviceError(error);
      if (failure.authorization)
        this.show({
          status: "reauthorize",
          toolCount: 0,
          error: failure.message,
        });
      if (dispatched && !isReadOnly(tool) && failure.message === networkFailed)
        throw new TencentDocsError(
          "腾讯文档的变更结果尚未确认。核对当前文档后再决定是否继续。",
        );
      throw failure;
    }
  }

  async close() {
    this.lifetime.abort();
    this.credentialScope.abort();
    await this.queue;
    this.token = null;
    this.tools = [];
  }
}
