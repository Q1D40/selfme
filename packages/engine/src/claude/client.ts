import { executionCapabilities } from "../execution-capabilities.ts";
import { sessionDefaultsForModel } from "../tool-settings.ts";
import { additionalNativePermissionMode } from "../../../contracts/src/permission-modes.ts";
import { mcpToolResult } from "../tool-content.ts";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { randomUUID, type UUID } from "node:crypto";
import { mkdtemp, rm, readFile, realpath, lstat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTwoFilesPatch } from "diff";
import { z } from "zod";
import type {
  Query,
  Options,
  SDKUserMessage,
  SDKMessage,
  ModelInfo,
  HookInput,
  HookJSONOutput,
  PermissionMode,
  PermissionResult,
  CanUseTool,
} from "@anthropic-ai/claude-agent-sdk/core";
import type { AgentClient } from "../agent-client.ts";
import type { Store, NativeItem } from "../store.ts";
import { cliLaunch } from "../cli-process.ts";
import { windowsCliEnvironment } from "../acp/environment.ts";
import { claudeAuthentication } from "./executable.ts";

type ObjectValue = Record<string, unknown>;
const sdkPermissionModes = [
  "default",
  "acceptEdits",
  "plan",
  "bypassPermissions",
];
const object = (v: unknown): ObjectValue =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as ObjectValue) : {};
const text = (v: unknown) => (typeof v === "string" ? v : "");
const items = (v: unknown) => (Array.isArray(v) ? v : []);
const inside = (root: string, target: string) => {
  const r = path.relative(root, target);
  return (
    !r || (!r.startsWith(".." + path.sep) && r !== ".." && !path.isAbsolute(r))
  );
};
const safeName = (name: string) =>
  name.replaceAll(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60);
const nativeId = (id: string) => {
  if (!/^claude:[0-9a-f-]{36}$/i.test(id))
    throw new Error("Claude Code 会话标识无效。");
  return id.slice(7);
};
class Inputs implements AsyncIterable<SDKUserMessage> {
  private queue: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;
  push(message: SDKUserMessage) {
    if (this.closed) throw new Error("Claude Code 输入已结束。");
    this.queue.push(message);
    this.wake?.();
  }
  close() {
    this.closed = true;
    this.wake?.();
  }
  async *[Symbol.asyncIterator]() {
    while (!this.closed) {
      if (this.queue.length) {
        yield this.queue.shift()!;
        continue;
      }
      await new Promise<void>((r) => {
        this.wake = r;
      });
      this.wake = null;
    }
  }
}
interface Session {
  id: string;
  cwd: string;
  params: ObjectValue;
  ephemeral: boolean;
  resume: boolean;
  input: Inputs;
  q: Query | null;
  starting: Promise<void> | null;
  reader: Promise<void> | null;
  turn: {
    id: string;
    status: string;
    pending: Set<string>;
    interrupted: boolean;
    items: Map<string, NativeItem>;
  } | null;
  compacting?: { id: string; turnId?: string };
  compactionMessages: Set<string>;
  messageId: string;
  blocks: Map<number, { id: string; type: string; text: string }>;
  tools: Map<
    string,
    {
      name: string;
      input: ObjectValue;
      before?: string;
      file?: string;
      missing?: boolean;
    }
  >;
  scratch?: string;
  closed: boolean;
}
interface SavedSession {
  schema: 1;
  cwd: string;
  params: ObjectValue;
  turns: Array<{ id: string; status: string; items: NativeItem[] }>;
}
export interface ClaudeClientOptions {
  store: Store;
  query?: typeof import("@anthropic-ai/claude-agent-sdk/core").query;
  authenticate?: (path: string) => Promise<unknown>;
}

/** The official SDK drives the user's CLI; this adapter only normalizes its public events. */
export class ClaudeClient extends EventEmitter implements AgentClient {
  readonly executionCapabilities = executionCapabilities.claude;
  private sdk = import("@anthropic-ai/claude-agent-sdk/core");
  private sessions = new Map<string, Session>();
  private pending = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (e: Error) => void;
      session: Session;
    }
  >();
  private metadata: Session | null = null;
  private models: ModelInfo[] = [];
  private closing = false;
  constructor(
    private readonly executable: string,
    private readonly options: ClaudeClientOptions,
  ) {
    super();
  }
  async connect() {
    this.closing = false;
    await (this.options.authenticate ?? claudeAuthentication)(this.executable);
    await this.metadataSession();
  }
  private async deadline<T>(
    operation: Promise<T>,
    message: string,
    ms = 20000,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(message)), ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  private create(
    cwd: string,
    params: ObjectValue,
    ephemeral: boolean,
    id = `claude:${randomUUID()}`,
    resume = false,
  ): Session {
    const session: Session = {
      id,
      cwd,
      params,
      ephemeral,
      resume,
      input: new Inputs(),
      q: null,
      starting: null,
      reader: null,
      turn: null,
      compactionMessages: new Set(),
      messageId: "",
      blocks: new Map(),
      tools: new Map(),
      closed: false,
    };
    this.sessions.set(id, session);
    return session;
  }
  private async metadataSession() {
    if (this.metadata && !this.metadata.closed) {
      await this.ensure(this.metadata);
      return this.metadata;
    }
    const cwd = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-claude-metadata-")),
    );
    const s = this.create(cwd, {}, true);
    s.scratch = cwd;
    this.metadata = s;
    try {
      await this.ensure(s);
      this.models = await s.q!.supportedModels();
      return s;
    } catch (error) {
      await this.dispose(s);
      this.metadata = null;
      throw error;
    }
  }
  private save(s: Session) {
    if (s.ephemeral) return;
    const prior = object(
      this.options.store.preference("claude.session." + nativeId(s.id)),
    ) as unknown as Partial<SavedSession>;
    const turns = Array.isArray(prior.turns) ? prior.turns : [];
    if (s.turn) {
      const current = {
        id: s.turn.id,
        status: s.turn.status,
        items: [...s.turn.items.values()],
      };
      const index = turns.findIndex((t) => t.id === current.id);
      if (index >= 0) turns[index] = current;
      else turns.push(current);
    }
    // Original activities already live in Store; the adapter retains only the last recovery boundary.
    this.options.store.putPreference("claude.session." + nativeId(s.id), {
      schema: 1,
      cwd: s.cwd,
      params: {
        nativePermissionMode: s.params.nativePermissionMode,
        readOnly: s.params.readOnly,
      },
      turns: turns.slice(-2),
    } satisfies SavedSession);
  }
  private emitNotification(method: string, params: ObjectValue) {
    if (!this.closing) this.emit("notification", { method, params });
  }
  private emitItem(s: Session, item: NativeItem, complete = false) {
    if (!s.turn || s.closed) return;
    s.turn.items.set(item.id, item);
    this.emitNotification(complete ? "item/completed" : "item/started", {
      threadId: s.id,
      turnId: s.turn.id,
      item,
    });
  }
  private requestHost(
    s: Session,
    method: string,
    params: ObjectValue,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (this.closing || s.closed)
      return Promise.reject(new Error("Claude Code 会话已关闭。"));
    const id = `claude-request:${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        this.emitNotification("serverRequest/resolved", {
          threadId: s.id,
          requestId: id,
        });
        reject(new Error("原生请求已取消。"));
      };
      if (signal?.aborted) return reject(new Error("原生请求已取消。"));
      signal?.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        session: s,
        resolve: (value) => {
          signal?.removeEventListener("abort", abort);
          resolve(value);
        },
        reject: (e) => {
          signal?.removeEventListener("abort", abort);
          reject(e);
        },
      });
      this.emit("request", {
        id,
        method,
        params: { ...params, threadId: s.id, turnId: s.turn?.id ?? "" },
      });
    });
  }
  respond(id: string | number, result: unknown) {
    const p = this.pending.get(String(id));
    if (!p) throw new Error("Claude Code 请求已失效。");
    this.pending.delete(String(id));
    p.resolve(result);
  }
  reject(id: string | number, message: string) {
    const p = this.pending.get(String(id));
    if (!p) return;
    this.pending.delete(String(id));
    p.reject(new Error(message));
  }
  private readOnly(s: Session) {
    return (
      s.params.nativePermissionMode === "plan" ||
      s.params.readOnly === true ||
      s.params.sandbox === "read-only" ||
      object(s.params.sandboxPolicy).type === "readOnly"
    );
  }
  private mode(s: Session): PermissionMode | undefined {
    const mode = s.params.nativePermissionMode;
    if (this.readOnly(s)) return mode === "plan" ? "plan" : "default";
    if (
      [
        "default",
        "acceptEdits",
        "plan",
        "dontAsk",
        "bypassPermissions",
        "auto",
      ].includes(text(mode))
    )
      return mode as PermissionMode;
    return undefined;
  }
  private async permission(
    s: Session,
    name: string,
    input: ObjectValue,
    details: Parameters<CanUseTool>[2],
  ): Promise<PermissionResult> {
    if (name === "AskUserQuestion") {
      const questions = items(input.questions).map((raw, index) => {
        const q = object(raw);
        return {
          id: String(index),
          header: text(q.header) || "需要你补充",
          question: text(q.question),
          isOther: true,
          isSecret: false,
          multiSelect: q.multiSelect === true,
          options: items(q.options).map((raw) => {
            const o = object(raw);
            return { label: text(o.label), description: text(o.description) };
          }),
        };
      });
      const response = object(
        await this.requestHost(
          s,
          "item/tool/requestUserInput",
          { itemId: details.toolUseID, questions },
          details.signal,
        ),
      );
      const answers = object(response.answers),
        mapped: ObjectValue = {};
      for (let i = 0; i < questions.length; i++) {
        const answer = items(object(answers[String(i)]).answers).filter(
          (v) => typeof v === "string",
        );
        if (answer.length) mapped[questions[i].question] = answer.join(", ");
      }
      return Object.keys(mapped).length
        ? { behavior: "allow", updatedInput: { ...input, answers: mapped } }
        : { behavior: "deny", message: "用户未提供回答，不能替用户选择。" };
    }
    if (
      details.mcpServer?.source === "sdk" &&
      name.startsWith("mcp__selfme__") &&
      items(s.params.dynamicTools).some(
        (t) => text(object(t).name) === name.slice("mcp__selfme__".length),
      )
    )
      return { behavior: "allow", updatedInput: input };
    const sessionRules =
      details.suggestions
        ?.filter(
          (update) => update.type === "addRules" && update.behavior === "allow",
        )
        .map((update) => ({ ...update, destination: "session" as const })) ??
      [];
    const raw = await this.requestHost(
      s,
      "item/tool/requestApproval",
      {
        itemId: details.toolUseID,
        toolName: name,
        reason:
          details.title ||
          details.decisionReason ||
          `Claude Code 请求执行 ${name}`,
        source: "Claude Code",
        cwd: s.cwd,
        command: name === "Bash" ? text(input.command) : undefined,
        detail: JSON.stringify(input, null, 2),
        nativeTool: { name, input, description: details.description ?? "" },
        availableDecisions: [
          "accept",
          ...(sessionRules.length ? ["acceptForSession"] : []),
          "decline",
        ],
        ...(sessionRules.length ? { sessionRules } : {}),
      },
      details.signal,
    );
    const response = object(raw);
    if (
      response.decision === "accept" ||
      response.decision === "acceptForSession" ||
      object(response.permissions).selfmeAllowed === true
    )
      return {
        behavior: "allow",
        updatedInput: input,
        ...(response.decision === "acceptForSession" && sessionRules.length
          ? { updatedPermissions: sessionRules }
          : {}),
      };
    return {
      behavior: "deny",
      message: "用户未允许这次操作，请按新的约束继续。",
      ...(response.decision === "cancel" ? { interrupt: true } : {}),
    };
  }
  private async boundedFile(
    s: Session,
    file: string,
  ): Promise<string | undefined> {
    try {
      const roots = [
        s.cwd,
        ...items(
          object(s.params.config)["sandbox_workspace_write.writable_roots"],
        ).filter((v): v is string => typeof v === "string"),
      ];
      const resolved = await realpath(file);
      const root = roots.find((root) => inside(root, resolved));
      if (
        !root ||
        path
          .relative(root, resolved)
          .split(path.sep)
          .some(
            (p) =>
              p.startsWith(".") || ["node_modules", "dist", ".git"].includes(p),
          )
      )
        return;
      const st = await lstat(resolved);
      if (!st.isFile() || st.size > 128 * 1024) return;
      const bytes = await readFile(resolved);
      const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (!content.includes("\0")) return content;
    } catch {
      return;
    }
  }
  private async hook(s: Session, event: HookInput): Promise<HookJSONOutput> {
    const h = object(event),
      name = text(h.tool_name),
      id = text(h.tool_use_id),
      input = object(h.tool_input);
    if (!id || !s.turn) return {};
    const ownedTool =
      name.startsWith("mcp__selfme__") &&
      items(s.params.dynamicTools).some(
        (t) => text(object(t).name) === name.slice("mcp__selfme__".length),
      );
    if (h.hook_event_name === "PreToolUse") {
      if (
        h.agent_id &&
        name.startsWith("mcp__selfme__") &&
        ![
          "selfme_context_read",
          "selfme_context_source",
          "selfme_context_history",
          "selfme_project_state",
          "selfme_capability_read",
          "selfme_outline_state",
          "selfme_outline_source",
        ].includes(name.slice("mcp__selfme__".length))
      )
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason:
              "请把结果交回主代理，由主代理核对并提交 SelfMe 工作结果。",
          },
        };
      if (this.readOnly(s)) {
        const file = text(input.file_path) || text(input.notebook_path);
        const write = ["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(
          name,
        );
        if (
          write ||
          (name === "Bash" && input.dangerouslyDisableSandbox === true)
        )
          return {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason:
                "本阶段的项目文件只读；不能修改项目或关闭执行沙箱。",
            },
          };
        if (file && name === "Read") {
          /* Native Read and its own rules remain unchanged. */
        }
      }
      if (ownedTool) return {};
      const file =
        ["Write", "Edit", "MultiEdit"].includes(name) && text(input.file_path)
          ? path.resolve(s.cwd, text(input.file_path))
          : undefined;
      const before = file ? await this.boundedFile(s, file) : undefined;
      let missing = false;
      if (file && before === undefined) {
        try {
          await lstat(file);
        } catch (error) {
          missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        }
      }
      s.tools.set(id, { name, input, before, file, missing });
      this.emitItem(s, this.toolItem(s, id, "inProgress"));
      return {};
    }
    if (
      h.hook_event_name === "PostToolUse" ||
      h.hook_event_name === "PostToolUseFailure"
    ) {
      if (ownedTool) return {};
      if (!s.tools.has(id)) s.tools.set(id, { name, input });
      const failed = h.hook_event_name === "PostToolUseFailure";
      const response = failed
        ? { error: h.error, is_interrupt: h.is_interrupt }
        : h.tool_response;
      const info = s.tools.get(id)!;
      if (!failed && info.file) {
        const after = await this.boundedFile(s, info.file);
        if (
          after !== undefined &&
          (info.before !== undefined || info.missing === true)
        ) {
          const diff = createTwoFilesPatch(
            info.file,
            info.file,
            info.before ?? "",
            after,
          );
          this.emitItem(
            s,
            {
              id,
              type: "fileChange",
              status: "completed",
              source: "claude.native",
              changes: [
                {
                  path: info.file,
                  kind:
                    info.missing === true
                      ? { type: "add" }
                      : { type: "update" },
                  diff,
                  ...(info.missing === true ? { content: after } : {}),
                },
              ],
              native: { tool: name, input, output: response },
            },
            true,
          );
          return {};
        }
      }
      this.emitItem(
        s,
        this.toolItem(s, id, failed ? "failed" : "completed", response),
        true,
      );
      return {};
    }
    return {};
  }
  private toolItem(
    s: Session,
    id: string,
    status: string,
    result?: unknown,
  ): NativeItem {
    const info = s.tools.get(id) ?? { name: "Tool", input: {} };
    const output = object(result);
    if (info.name === "Bash")
      return {
        id,
        type: "commandExecution",
        status,
        command: text(info.input.command),
        cwd: s.cwd,
        summary: text(info.input.description),
        aggregatedOutput: [
          text(output.stdout),
          text(output.stderr),
          text(output.error),
          typeof result === "string" ? result : "",
        ]
          .filter(Boolean)
          .join("\n"),
        ...(typeof output.exitCode === "number"
          ? { exitCode: output.exitCode }
          : {}),
        native: { tool: info.name, input: info.input, output: result },
      };
    return {
      id,
      type: info.name.startsWith("mcp__") ? "mcpToolCall" : "dynamicToolCall",
      status,
      tool: info.name,
      summary:
        info.name === "Read"
          ? `读取 ${text(info.input.file_path)}`
          : info.name === "Grep" || info.name === "Glob"
            ? "查找项目内容"
            : info.name === "WebFetch"
              ? "查看网页"
              : info.name === "WebSearch"
                ? "搜索网页"
                : info.name,
      result: result ?? null,
      success: status === "completed",
      arguments: info.input,
      native: { tool: info.name, input: info.input, output: result },
    };
  }
  private async ensure(s: Session) {
    if (s.closed || this.closing) throw new Error("Claude Code 会话已关闭。");
    if (s.q) return;
    if (s.starting) return s.starting;
    s.starting = this.start(s).finally(() => (s.starting = null));
    return s.starting;
  }
  private async start(s: Session) {
    const sdk = await this.sdk;
    const raw = await sdk.resolveSettings({
      cwd: s.cwd,
      settingSources: ["user", "project", "local"],
    });
    const effective = sdk.filterEscalatingDefaultMode(raw);
    if (s.closed || this.closing) throw new Error("Claude Code 会话已关闭。");
    const mode = this.mode(s);
    const managed: ObjectValue = {};
    for (const [key, value] of Object.entries(object(s.params.config)))
      if (key.startsWith("mcp_servers.")) {
        const server = object(value);
        if (server.enabled === false) continue;
        const name = safeName(key.slice(12));
        if (server.command)
          managed[name] = {
            command: server.command,
            args: server.args ?? [],
            env: server.env,
          };
        else if (server.url)
          managed[name] = {
            type: "http",
            url: server.url,
            headers: server.http_headers,
          };
      }
    const definitions = items(s.params.dynamicTools)
      .map(object)
      .filter((t) => typeof t.name === "string");
    if (definitions.length) {
      const tools = definitions.map((def) => {
        const schema = z.fromJSONSchema(
          def.inputSchema as z.core.JSONSchema.JSONSchema,
        );
        if (!(schema instanceof z.ZodObject))
          throw new Error("SelfMe 工具参数必须是对象。");
        return sdk.tool(
          text(def.name),
          text(def.description),
          schema.shape,
          async (args) => {
            const id = `claude-tool:${randomUUID()}`,
              turnId = s.turn?.id ?? "";
            this.emitItem(s, {
              id,
              type: "dynamicToolCall",
              tool: text(def.name),
              arguments: args,
              status: "inProgress",
            });
            try {
              const response = object(
                await this.requestHost(s, "item/tool/call", {
                  callId: id,
                  tool: def.name,
                  arguments: args,
                }),
              );
              this.emitItem(
                s,
                {
                  id,
                  type: "dynamicToolCall",
                  tool: text(def.name),
                  arguments: args,
                  status: "completed",
                  success: response.success !== false,
                  contentItems: response.contentItems,
                },
                true,
              );
              return mcpToolResult(response.contentItems, response.success);
            } catch (error) {
              this.emitNotification("item/completed", {
                threadId: s.id,
                turnId,
                item: {
                  id,
                  type: "dynamicToolCall",
                  tool: def.name,
                  status: "failed",
                  error: String(error),
                },
              });
              return {
                content: [
                  {
                    type: "text" as const,
                    text:
                      error instanceof Error ? error.message : String(error),
                  },
                ],
                isError: true,
              };
            }
          },
        );
      });
      managed.selfme = sdk.createSdkMcpServer({
        name: "selfme",
        version: "0.1.0",
        tools,
      });
    }
    const readOnly = this.readOnly(s);
    let scratch: string | undefined;
    if (readOnly && !s.ephemeral) {
      scratch = await realpath(
        await mkdtemp(path.join(os.tmpdir(), "selfme-claude-check-")),
      );
      s.scratch = scratch;
    }
    const baseSandbox = object(effective.sandbox),
      baseFilesystem = object(baseSandbox.filesystem);
    const roots = [
      s.cwd,
      ...items(
        object(s.params.config)["sandbox_workspace_write.writable_roots"],
      ).filter((v): v is string => typeof v === "string"),
    ];
    const settings: ObjectValue = {
      ...(s.params.serviceTier !== undefined
        ? { fastMode: s.params.serviceTier === "fast" }
        : {}),
      ...(readOnly
        ? {
            sandbox: {
              ...baseSandbox,
              enabled: true,
              allowUnsandboxedCommands: false,
              filesystem: {
                ...baseFilesystem,
                denyWrite: [...items(baseFilesystem.denyWrite), ...roots],
                allowWrite: [
                  ...items(baseFilesystem.allowWrite),
                  ...(scratch ? [scratch] : []),
                ],
              },
            },
          }
        : {}),
    };
    const hooks = Object.fromEntries(
      ["PreToolUse", "PostToolUse", "PostToolUseFailure"].map((event) => [
        event,
        [
          {
            hooks: [(input: HookInput) => this.hook(s, input)],
            ...(readOnly || event === "PreToolUse"
              ? { onFailure: "block" as const }
              : {}),
          },
        ],
      ]),
    );
    const launch = await cliLaunch(this.executable, []);
    const script = launch.args.at(-1);
    if (s.closed || this.closing) throw new Error("Claude Code 会话已关闭。");
    const opts: Options = {
      cwd: s.cwd,
      pathToClaudeCodeExecutable: script ?? launch.file,
      ...(script
        ? {
            executable: "node" as const,
            executableArgs: launch.args.slice(0, -1),
            spawnClaudeCodeProcess: ({
              args,
              cwd,
              env,
              signal,
            }: Parameters<NonNullable<Options["spawnClaudeCodeProcess"]>>[0]) =>
              spawn(launch.file, args, {
                cwd,
                env: windowsCliEnvironment(env),
                signal,
                windowsHide: true,
                stdio: ["pipe", "pipe", "ignore"],
              }),
          }
        : {}),
      settingSources: ["user", "project", "local"],
      includePartialMessages: true,
      persistSession: !s.ephemeral,
      ...(s.resume
        ? { resume: nativeId(s.id) }
        : { sessionId: nativeId(s.id) }),
      ...(typeof s.params.model === "string" ? { model: s.params.model } : {}),
      ...(typeof object(s.params.config).model_reasoning_effort === "string"
        ? {
            effort: object(s.params.config)
              .model_reasoning_effort as Options["effort"],
          }
        : {}),
      ...(mode ? { permissionMode: mode } : {}),
      allowDangerouslySkipPermissions:
        !readOnly &&
        (mode === "bypassPermissions" ||
          (mode === undefined &&
            object(effective.permissions).defaultMode === "bypassPermissions")),
      ...(typeof s.params.developerInstructions === "string"
        ? {
            systemPrompt: {
              type: "preset",
              preset: "claude_code",
              append: s.params.developerInstructions,
            },
          }
        : {}),
      additionalDirectories: roots.filter((root) => root !== s.cwd),
      ...(Object.keys(settings).length
        ? { settings: JSON.stringify(settings) }
        : {}),
      mcpServers: managed as Options["mcpServers"],
      hooks,
      canUseTool: (name, input, details) =>
        this.permission(s, name, input, details),
      ...(scratch
        ? {
            env: {
              ...process.env,
              TMPDIR: scratch,
              TMP: scratch,
              TEMP: scratch,
              PYTHONDONTWRITEBYTECODE: "1",
              npm_config_cache: path.join(scratch, "npm-cache"),
            },
          }
        : {}),
      onElicitation: async (request, details) => {
        const response = object(
          await this.requestHost(
            s,
            "mcpServer/elicitation/request",
            {
              message: request.message,
              mode: request.mode,
              ...(request.mode === "url"
                ? { url: request.url }
                : { requestedSchema: request.requestedSchema }),
              serverName: request.serverName,
            },
            details.signal,
          ),
        );
        return {
          action:
            response.action === "accept"
              ? "accept"
              : response.action === "cancel"
                ? "cancel"
                : "decline",
          ...(response.content
            ? {
                content: object(response.content) as Record<
                  string,
                  string | number | boolean | string[]
                >,
              }
            : {}),
        };
      },
    };
    if (s.closed || this.closing) throw new Error("Claude Code 会话已关闭。");
    if (
      s.params.backgroundMemory === true ||
      s.params.backgroundText === true
    ) {
      opts.tools = [];
      opts.strictMcpConfig = true;
      opts.plugins = [];
      opts.settings = JSON.stringify({ ...settings, disableAllHooks: true });
      opts.env = {
        ...process.env,
        ...opts.env,
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      };
    }
    const q = (this.options.query ?? sdk.query)({
      prompt: s.input,
      options: opts,
    });
    s.q = q;
    try {
      await this.deadline(
        q.initializationResult(),
        "Claude Code 启动未及时完成，请重新检测。",
      );
      s.reader = this.consume(s, q).catch((error) => {
        if (s.closed || this.closing) return;
        if (s.turn) {
          this.finish(
            s,
            "failed",
            error instanceof Error ? error.message : String(error),
          );
        }
        this.emitNotification("agent/connectionLost", {
          threadId: s.id,
          message: error instanceof Error ? error.message : String(error),
        });
        void this.dispose(s);
      });
    } catch (error) {
      q.close();
      s.q = null;
      throw error;
    }
  }
  private async consume(s: Session, q: Query) {
    for await (const value of q) {
      if (s.closed || this.closing) break;
      this.message(s, value);
    }
    if (!s.closed && !this.closing)
      throw new Error("Claude Code 执行进程已结束。");
  }
  private compaction(s: Session, v: ObjectValue) {
    if (v.type !== "system") return false;
    const started = v.subtype === "status" && v.status === "compacting";
    const completed = v.subtype === "compact_boundary";
    const failed = v.subtype === "status" && v.compact_result === "failed";
    if (!started && !completed && !failed) return false;
    const uuid = text(v.uuid);
    if (
      !uuid ||
      v.parent_tool_use_id ||
      (v.session_id && v.session_id !== nativeId(s.id)) ||
      s.compactionMessages.has(uuid)
    )
      return true;
    s.compactionMessages.add(uuid);
    if (s.compactionMessages.size > 128)
      s.compactionMessages.delete(s.compactionMessages.values().next().value!);

    if (started) {
      if (!s.compacting || s.compacting.turnId !== s.turn?.id) {
        s.compacting = { id: uuid, turnId: s.turn?.id };
        this.emitItem(s, {
          id: uuid,
          type: "contextCompaction",
          status: "inProgress",
        });
      }
      return true;
    }

    const attempt = s.compacting;
    s.compacting = undefined;
    const id = attempt?.id ?? uuid;
    if (s.turn && (!attempt || attempt.turnId === s.turn.id)) {
      this.emitItem(
        s,
        {
          id,
          type: "contextCompaction",
          status: completed ? "completed" : "failed",
        },
        true,
      );
    } else if (completed) {
      // Idle compaction belongs to the native session, not the next visible task.
      this.emitNotification("agent/contextCompacted", { threadId: s.id, id });
    }
    return true;
  }
  private message(s: Session, value: SDKMessage) {
    const v = object(value);
    if (this.compaction(s, v)) return;
    if (!s.turn) return;
    if (v.type === "system" && v.subtype === "api_retry") {
      this.emitNotification("agent/retrying", {
        threadId: s.id,
        turnId: s.turn.id,
        attempt: v.attempt,
        status: v.error_status,
        delayMs: v.retry_delay_ms,
      });
      return;
    }
    if (v.type === "system" && v.subtype === "init") {
      this.emitNotification("agent/configuration", {
        threadId: s.id,
        model: v.model,
        effort: v.effort,
        serviceTier:
          v.fast_mode_state === "on"
            ? "fast"
            : v.fast_mode_state === "off"
              ? "default"
              : undefined,
      });
      return;
    }
    if (v.type === "stream_event" && !v.parent_tool_use_id) {
      const e = object(v.event);
      if (e.type === "message_start") {
        s.messageId = text(object(e.message).id) || text(v.uuid);
        s.blocks.clear();
      }
      if (e.type === "content_block_start") {
        const b = object(e.content_block);
        s.blocks.set(Number(e.index), {
          id: `${s.messageId}:${e.index}`,
          type: text(b.type),
          text: text(b.text),
        });
      }
      if (e.type === "content_block_delta") {
        const b = s.blocks.get(Number(e.index)),
          delta = object(e.delta);
        if (b?.type === "text" && delta.type === "text_delta") {
          b.text += text(delta.text);
          this.emitNotification("item/agentMessage/delta", {
            threadId: s.id,
            turnId: s.turn.id,
            itemId: b.id,
            delta: text(delta.text),
          });
          s.turn.items.set(b.id, {
            id: b.id,
            type: "agentMessage",
            text: b.text,
            status: "inProgress",
          });
        }
      }
      if (e.type === "content_block_stop") {
        const b = s.blocks.get(Number(e.index));
        if (b?.type === "text")
          this.emitItem(
            s,
            {
              id: b.id,
              type: "agentMessage",
              text: b.text,
              status: "completed",
            },
            true,
          );
      }
      return;
    }
    if (v.type === "assistant" && !v.parent_tool_use_id) {
      const message = object(v.message),
        content = items(message.content);
      if (typeof message.model === "string")
        this.emitNotification("agent/configuration", {
          threadId: s.id,
          model: message.model,
        });
      content.forEach((raw, index) => {
        const b = object(raw);
        if (b.type !== "text") return;
        const id = `${text(message.id) || text(v.uuid)}:${index}`;
        this.emitItem(
          s,
          { id, type: "agentMessage", text: text(b.text), status: "completed" },
          true,
        );
      });
      return;
    }
    if (v.type === "user") {
      for (const raw of items(object(v.message).content)) {
        const result = object(raw);
        if (result.type !== "tool_result") continue;
        const id = text(result.tool_use_id),
          info = s.tools.get(id);
        if (!info) continue;
        const content =
          typeof result.content === "string"
            ? result.content
            : items(result.content)
                .map((c) => text(object(c).text))
                .join("\n");
        if (
          !s.turn.items.has(id) ||
          s.turn.items.get(id)?.status === "inProgress"
        )
          this.emitItem(
            s,
            this.toolItem(
              s,
              id,
              result.is_error ? "failed" : "completed",
              content,
            ),
            true,
          );
      }
      return;
    }
    if (v.type === "result") {
      for (const id of items(v.user_message_uuids).length
        ? items(v.user_message_uuids)
        : v.user_message_uuid
          ? [v.user_message_uuid]
          : [...s.turn.pending])
        s.turn.pending.delete(String(id));
      if (!s.turn.pending.size || s.turn.interrupted)
        this.finish(
          s,
          s.turn.interrupted
            ? "interrupted"
            : v.is_error === true
              ? "failed"
              : "completed",
          v.is_error === true
            ? items(v.errors).map(String).join("\n") ||
                text(v.result) ||
                "Claude Code 执行失败。"
            : undefined,
        );
      return;
    }
    if (v.type === "tool_progress") {
      const id = text(v.tool_use_id),
        info = s.tools.get(id);
      if (info?.name === "Bash")
        this.emitNotification("item/commandExecution/outputDelta", {
          threadId: s.id,
          turnId: s.turn.id,
          itemId: id,
          delta: "",
        });
      else if (info) this.emitItem(s, this.toolItem(s, id, "inProgress"));
    }
    if (
      v.type === "system" &&
      ["task_started", "task_progress", "task_notification"].includes(
        text(v.subtype),
      )
    )
      this.emitItem(
        s,
        {
          id: `claude-task:${text(v.task_id) || text(v.uuid)}`,
          type: "dynamicToolCall",
          tool: "Agent",
          summary: text(v.description) || text(v.summary) || "子任务进展",
          status:
            v.subtype === "task_notification"
              ? v.status === "completed"
                ? "completed"
                : "failed"
              : "inProgress",
          native: v,
        },
        v.subtype === "task_notification",
      );
  }
  private finish(s: Session, status: string, error?: string) {
    if (!s.turn || s.turn.status !== "inProgress") return;
    s.turn.status = status;
    for (const item of s.turn.items.values())
      if (item.type === "agentMessage" && item.status === "inProgress")
        this.emitItem(s, { ...item, status: "completed" }, true);
      else if (
        item.type === "contextCompaction" &&
        item.status === "inProgress"
      )
        this.emitItem(s, { ...item, status: "interrupted" }, true);
    this.save(s);
    this.emitNotification("turn/completed", {
      threadId: s.id,
      turn: {
        id: s.turn.id,
        status,
        items: [...s.turn.items.values()],
        error: error ? { message: error } : null,
      },
    });
    s.turn = null;
    s.blocks.clear();
    s.tools.clear();
  }
  private async effective(cwd: string, requestedModel?: string) {
    const sdk = await this.sdk;
    const resolved = sdk.filterEscalatingDefaultMode(
      await sdk.resolveSettings({
        cwd,
        settingSources: ["user", "project", "local"],
      }),
    );
    const raw = object(resolved),
      alias = requestedModel || text(raw.model);
    const model =
      this.models.find((m) => m.resolvedModel === alias) ??
      this.models.find((m) => m.value === alias);
    return {
      model:
        model?.resolvedModel ||
        alias ||
        this.models.find((m) => m.value === "default")?.resolvedModel,
      model_provider: "claude",
      // resolveSettings reports the settings cascade, not the final per-model,
      // environment- and policy-resolved effort/Fast state. Let the native
      // query apply those defaults and record its runtime confirmation instead.
      model_reasoning_effort: null,
      service_tier: null,
      nativePermissionMode: object(raw.permissions).defaultMode ?? "default",
    };
  }
  async request<T = unknown>(method: string, raw: unknown): Promise<T> {
    if (this.closing) throw new Error("Claude Code 连接已结束。");
    const p = object(raw);
    let result: unknown;
    if (method === "account/read") {
      await (this.options.authenticate ?? claudeAuthentication)(
        this.executable,
      );
      result = { account: { type: "native" }, requiresOpenaiAuth: false };
    } else if (method === "model/list") {
      const s = await this.metadataSession();
      this.models = await this.deadline(
        s.q!.supportedModels(),
        "Claude Code 模型列表读取超时。",
      );
      const values = this.models.filter(
        (m) =>
          m.value !== "default" ||
          !this.models.some(
            (other) =>
              other.value !== "default" &&
              other.resolvedModel === m.resolvedModel,
          ),
      );
      const seen = new Set<string>();
      result = {
        data: values
          .filter((m) => {
            const id = m.resolvedModel || m.value;
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
          })
          .map((m) => ({
            model: m.resolvedModel || m.value,
            displayName:
              m.resolvedModel && m.displayName !== m.resolvedModel
                ? `${m.displayName} · ${m.resolvedModel}`
                : m.displayName,
            aliases: this.models
              .filter(
                (alias) =>
                  (alias.resolvedModel || alias.value) ===
                  (m.resolvedModel || m.value),
              )
              .map((alias) => alias.value),
            supportedReasoningEfforts: m.supportedEffortLevels?.map(
              (reasoningEffort) => ({ reasoningEffort }),
            ),
            serviceTiers: m.supportsFastMode
              ? [{ id: "fast", name: "Fast" }]
              : [],
          })),
        nextCursor: null,
      };
    } else if (method === "config/read") {
      const session = await this.metadataSession();
      // Resolve native aliases against the current SDK catalog, not the
      // previous refresh. A concrete model ID always wins over an alias.
      if (!text(p.cwd))
        this.models = await this.deadline(
          session.q!.supportedModels(),
          "Claude Code 模型列表读取超时。",
        );
      result = {
        config: await this.effective(
          text(p.cwd) || this.metadata!.cwd,
          text(p.model) || undefined,
        ),
      };
    } else if (method === "permissions/read") {
      const config = await this.effective(text(p.cwd));
      const mode =
        additionalNativePermissionMode(p.mode, sdkPermissionModes) ??
        (p.mode === "on-request"
          ? "default"
          : p.mode === "full-access"
            ? "bypassPermissions"
            : p.mode === "auto-review"
              ? "auto"
              : text(config.nativePermissionMode) || "default");
      if (p.mode === "auto-review")
        throw new Error("当前尚未核实 Claude Code 自动模式的账号资格。");
      const s = this.create(text(p.cwd), { nativePermissionMode: mode }, true);
      try {
        await this.ensure(s);
        await s.q!.setPermissionMode(mode as PermissionMode);
        result = {
          policy: {
            toolId: "claude",
            nativeMode: mode,
            readOnly: this.readOnly(s),
            sandbox: { type: "externalSandbox" },
            approvalPolicy:
              mode === "bypassPermissions" ? "never" : "on-request",
            approvalsReviewer: "user",
          },
          requirements: { allowedNativeModes: sdkPermissionModes },
        };
      } finally {
        await this.dispose(s);
      }
    } else if (method === "thread/start" || method === "thread/resume") {
      const id =
        method === "thread/resume"
          ? text(p.threadId)
          : `claude:${randomUUID()}`;
      nativeId(id);
      const saved = object(
        this.options.store.preference("claude.session." + nativeId(id)),
      ) as unknown as Partial<SavedSession>;
      if (method === "thread/resume" && saved.schema !== 1)
        throw new Error(
          "未找到 SelfMe 保存的 Claude Code 会话，请新开工作继续，原记录仍可查阅。",
        );
      const prior = this.sessions.get(id);
      if (prior?.turn) throw new Error("Claude Code 会话仍在执行。");
      const params = { ...object(saved.params), ...p };
      // A complete new run configuration replaces prior session overrides.
      // A plain native resume without config still preserves its saved values.
      if (p.config !== undefined && p.serviceTier === undefined)
        delete params.serviceTier;
      if (prior) await this.dispose(prior);
      const s = this.create(
        text(p.cwd) || saved.cwd || "",
        params,
        p.ephemeral === true,
        id,
        method === "thread/resume",
      );
      if (!path.isAbsolute(s.cwd))
        throw new Error("Claude Code 需要明确的工作目录。");
      if (p.ephemeral === true) await this.ensure(s);
      const config = await this.effective(
        s.cwd,
        text(params.model) || undefined,
      );
      this.save(s);
      result = {
        toolId: "claude",
        nativeMode: this.mode(s) ?? config.nativePermissionMode,
        readOnly: this.readOnly(s),
        sandbox: { type: "externalSandbox" },
        approvalPolicy:
          (this.mode(s) ?? config.nativePermissionMode) === "bypassPermissions"
            ? "never"
            : "on-request",
        approvalsReviewer: "user",
        thread: {
          id,
          turns: (saved.turns ?? []).map((t) => ({
            ...t,
            status: t.status === "inProgress" ? "interrupted" : t.status,
          })),
          status: { type: "idle" },
        },
        model: p.model ?? config.model,
        // The actual runtime model arrives with the init or assistant event.
        modelSource: "configuration",
        modelProvider: "claude",
        reasoningEffort:
          object(p.config).model_reasoning_effort ??
          config.model_reasoning_effort,
        serviceTier: p.serviceTier ?? config.service_tier,
        nativePermissionMode: this.mode(s) ?? config.nativePermissionMode,
      };
    } else if (method === "thread/unsubscribe") {
      const s = this.sessions.get(text(p.threadId));
      if (s && s.ephemeral) await this.dispose(s);
      result = { status: "unsubscribed" };
    } else if (method === "thread/read") {
      const s = this.sessions.get(text(p.threadId));
      const saved = object(
        this.options.store.preference(
          "claude.session." + nativeId(text(p.threadId)),
        ),
      ) as unknown as Partial<SavedSession>;
      result = {
        thread: {
          id: p.threadId,
          turns: s?.turn
            ? [
                {
                  id: s.turn.id,
                  status: s.turn.status,
                  items: [...s.turn.items.values()],
                },
              ]
            : (saved.turns ?? []),
          status: { type: s?.turn ? "active" : "idle" },
        },
      };
    } else if (method === "turn/start") {
      let s = this.sessions.get(text(p.threadId));
      if (!s || s.closed) throw new Error("Claude Code 会话尚未恢复。");
      if (s.turn) throw new Error("Claude Code 已有工作正在执行。");
      const previous = JSON.stringify(s.params);
      const defaults = sessionDefaultsForModel(s.params, p.model);
      s.params = {
        ...defaults,
        ...(typeof p.model === "string" ? { model: p.model } : {}),
        ...(p.serviceTier !== undefined ? { serviceTier: p.serviceTier } : {}),
        ...(p.nativePermissionMode
          ? { nativePermissionMode: p.nativePermissionMode }
          : {}),
        ...(p.readOnly !== undefined ? { readOnly: p.readOnly } : {}),
        config: {
          ...object(defaults.config),
          ...(typeof p.effort === "string"
            ? { model_reasoning_effort: p.effort }
            : {}),
        },
      };
      if (s.q && JSON.stringify(s.params) !== previous) {
        const { cwd, params, ephemeral, id } = s;
        await this.dispose(s);
        s = this.create(cwd, params, ephemeral, id, !ephemeral);
      }
      await this.ensure(s);
      const id = randomUUID(),
        uuid = text(p.clientUserMessageId) || randomUUID();
      s.turn = {
        id,
        status: "inProgress",
        pending: new Set([uuid]),
        interrupted: false,
        items: new Map(),
      };
      this.save(s);
      this.emitNotification("turn/started", {
        threadId: s.id,
        turn: { id, status: "inProgress" },
      });
      s.input.push({
        type: "user",
        uuid: uuid as UUID,
        session_id: nativeId(s.id) as UUID,
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: items(p.input)
            .map((i) => text(object(i).text))
            .join("\n"),
        },
      });
      result = { turn: { id, status: "inProgress", items: [], error: null } };
    } else if (method === "turn/steer") {
      const s = this.sessions.get(text(p.threadId));
      if (!s?.turn) throw new Error("Claude Code 当前没有正在执行的工作。");
      const uuid = text(p.clientUserMessageId) || randomUUID();
      s.turn.pending.add(uuid);
      s.input.push({
        type: "user",
        uuid: uuid as UUID,
        session_id: nativeId(s.id) as UUID,
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: items(p.input)
            .map((i) => text(object(i).text))
            .join("\n"),
        },
      });
      result = { turnId: s.turn.id };
    } else if (method === "turn/interrupt") {
      const s = this.sessions.get(text(p.threadId));
      if (s?.turn) {
        s.turn.interrupted = true;
        // Query.interrupt() intentionally leaves queued messages runnable. close()
        // terminates this owned CLI and its input stream, including queued work.
        // The next explicit continuation resumes the persisted native session.
        s.input.close();
        s.q!.close();
        this.finish(s, "interrupted");
        const { cwd, params, ephemeral, id } = s;
        await this.dispose(s);
        this.create(cwd, params, ephemeral, id, !ephemeral);
      }
      result = {};
    } else if (method === "mcpServerStatus/list") {
      const s = p.threadId
        ? this.sessions.get(text(p.threadId))
        : await this.metadataSession();
      if (!s) throw new Error("Claude Code 会话不存在。");
      await this.ensure(s);
      const servers = await this.deadline(
        s.q!.mcpServerStatus(),
        "Claude Code 服务检测超时。",
      );
      result = {
        data: servers.map((server) => ({
          name: server.name,
          ...(server.source ? { source: server.source } : {}),
          runtimeStatus:
            server.status === "pending" ? "starting" : server.status,
          tools: Object.fromEntries(
            (server.tools ?? []).map((t) => [t.name, t]),
          ),
          toolsError: server.error ?? null,
        })),
        nextCursor: null,
      };
    } else throw new Error(`Claude Code 尚不支持此宿主操作：${method}`);
    return result as T;
  }
  private async dispose(s: Session) {
    if (s.closed) return;
    s.closed = true;
    for (const [id, p] of this.pending)
      if (p.session === s) {
        this.pending.delete(id);
        this.emitNotification("serverRequest/resolved", {
          threadId: s.id,
          requestId: id,
        });
        p.reject(new Error("Claude Code 会话已关闭。"));
      }
    s.input.close();
    s.q?.close();
    this.sessions.delete(s.id);
    if (s.scratch) await rm(s.scratch, { recursive: true, force: true });
  }
  async close() {
    if (this.closing) return;
    this.closing = true;
    await Promise.all([...this.sessions.values()].map((s) => this.dispose(s)));
    this.metadata = null;
  }
}
