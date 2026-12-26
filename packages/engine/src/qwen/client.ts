import { mcpToolResult } from "../tool-content.ts";
import {
  executionCapabilities,
  QWEN_READ_TOOLS,
  READONLY_SELFME_TOOLS,
} from "../execution-capabilities.ts";
import { EventEmitter } from "node:events";
import { approvalPresentation } from "../../../contracts/src/approval.ts";
import { additionalNativePermissionMode } from "../../../contracts/src/permission-modes.ts";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  acpCompaction,
  acpActivity,
  nativeHostCallId,
  noteNativePermission,
  recordAcpItem,
} from "../acp/activity.ts";
import { z } from "zod";
import type { AgentClient } from "../agent-client.ts";
import type { Store, NativeItem } from "../store.ts";
import { QwenConnection } from "./connection.ts";
import { QwenRequestError } from "./errors.ts";
import { NativeSessionUnavailable } from "../native-session.ts";
import { SessionMcp, ACP_QUESTION_TOOL } from "../acp/mcp.ts";

type Value = Record<string, unknown>;
// Only startup-only capabilities require replacing an idle native process.
const nativeSessionShape = (params: Value) =>
  JSON.stringify({
    mode: params.nativePermissionMode || "inherited",
    readOnly: params.readOnly === true,
    backgroundText: params.backgroundText === true,
    model: params.model ?? null,
    effort:
      params.effort ?? object(params.config).model_reasoning_effort ?? null,
    roots:
      object(params.config)["sandbox_workspace_write.writable_roots"] ?? [],
    mcp: Object.entries(object(params.config))
      .filter(([key]) => key.startsWith("mcp_servers."))
      .sort(([a], [b]) => a.localeCompare(b)),
    tools: params.dynamicTools ?? [],
  });
const object = (v: unknown): Value =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Value) : {};
const text = (v: unknown) => (typeof v === "string" ? v : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** The restricted native tool set stays fixed; only one offered read is presented for consent. */
function readonlyApproval(call: Value): boolean {
  const meta = object(call._meta);
  const name =
    text(object(meta.qwen).toolName) ||
    text(object(meta["qwen-code"]).toolName) ||
    text(call.name);
  if (!QWEN_READ_TOOLS.some((tool) => tool === name)) return false;
  const input = object(call.rawInput),
    kind = text(call.kind);
  if (name === "WebFetch") {
    if (kind && kind !== "fetch") return false;
    if (
      typeof input.url !== "string" ||
      input.body != null ||
      input.headers != null ||
      input.data != null
    )
      return false;
    try {
      const url = new URL(input.url);
      return (
        ["http:", "https:"].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        (!input.method ||
          ["GET", "HEAD"].includes(text(input.method).toUpperCase()))
      );
    } catch {
      return false;
    }
  }
  if (name === "Read")
    return (
      (!kind || kind === "read") &&
      !!(text(input.file_path) || text(input.path))
    );
  return (!kind || kind === "search") && !!text(input.pattern);
}
const nativeId = (id: string) => {
  if (!/^qwen:[0-9a-f-]{36}$/i.test(id))
    throw new Error("Qwen Code 会话标识无效。");
  return id.slice("qwen:".length);
};
interface Turn {
  id: string;
  status: string;
  items: Map<string, NativeItem>;
}
interface Session {
  id: string;
  nativeId: string;
  cwd: string;
  params: Value;
  rpc: QwenConnection;
  data: Value;
  init: Value;
  ephemeral: boolean;
  closed: boolean;
  turn: Turn | null;
  messageId: string;
  messageText: string;
  calls: Map<string, Value>;
  bridge: SessionMcp | null;
  loading: boolean;
  controller: AbortController;
}
interface Saved {
  schema: 1;
  cwd: string;
  nativeId: string;
  turns: Array<{ id: string; status: string; items: NativeItem[] }>;
}
export interface QwenClientOptions {
  store: Store;
  connection?: (
    executable: string,
    args: string[],
    cwd: string,
  ) => QwenConnection;
}

/** Owns local Qwen processes and maps ACP public events to SelfMe's execution contracts. */
export class QwenClient extends EventEmitter implements AgentClient {
  readonly executionCapabilities = executionCapabilities.qwen;
  private sessions = new Map<string, Session>();
  private pending = new Map<
    string,
    {
      session: Session;
      resolve(value: unknown): void;
      reject(error: Error): void;
    }
  >();
  private metadata: Session | null = null;
  private metadataQueue: Promise<unknown> = Promise.resolve();
  private metadataRequests: Promise<unknown> = Promise.resolve();
  private opening = new Set<Session>();
  private scratch = "";
  private closing = false;
  constructor(
    private executable: string,
    private options: QwenClientOptions,
  ) {
    super();
  }
  async connect() {
    this.closing = false;
    await this.metadataSession();
  }
  private notify(method: string, params: Value) {
    if (!this.closing) this.emit("notification", { method, params });
  }
  private saved(id: string): Partial<Saved> {
    return object(
      this.options.store.preference("qwen.session." + nativeId(id)),
    ) as Partial<Saved>;
  }
  private save(s: Session) {
    if (s.ephemeral) return;
    const previous = this.saved(s.id);
    const turns = [...(previous.turns ?? [])];
    if (s.turn) {
      const value = {
        id: s.turn.id,
        status: s.turn.status,
        items: [...s.turn.items.values()],
      };
      const index = turns.findIndex((t) => t.id === value.id);
      if (index < 0) turns.push(value);
      else turns[index] = value;
    }
    this.options.store.putPreference("qwen.session." + nativeId(s.id), {
      schema: 1,
      cwd: s.cwd,
      nativeId: s.nativeId,
      turns: turns.slice(-2),
    } satisfies Saved);
  }
  private emitItem(s: Session, item: NativeItem, complete = false) {
    if (!s.turn || s.closed) return;
    if (!recordAcpItem(s.turn.items, item, complete)) return;
    this.notify(complete ? "item/completed" : "item/started", {
      threadId: s.id,
      turnId: s.turn.id,
      item,
    });
  }
  private flushMessage(s: Session) {
    if (s.messageId && s.turn)
      this.emitItem(
        s,
        {
          id: s.messageId,
          type: "agentMessage",
          text: s.messageText,
          status: "completed",
        },
        true,
      );
    s.messageId = "";
    s.messageText = "";
  }
  private finish(s: Session, status: string, error?: string) {
    if (!s.turn) return;
    this.flushMessage(s);
    for (const item of s.turn.items.values())
      if (item.status === "inProgress" || item.status === "pending")
        this.emitItem(
          s,
          { ...item, status: status === "completed" ? "unknown" : status },
          true,
        );
    s.turn.status = status;
    this.save(s);
    const turn = {
      id: s.turn.id,
      status,
      ...(error ? { error: { message: error } } : {}),
    };
    s.turn = null;
    this.notify("turn/completed", { threadId: s.id, turn });
  }
  private host(
    s: Session,
    method: string,
    params: Value,
    signal = s.controller.signal,
  ) {
    if (this.closing || s.closed || !s.turn || signal.aborted)
      return Promise.reject(new Error("Qwen Code 请求已失效。"));
    const id = `qwen-request:${randomUUID()}`;
    return new Promise<unknown>((resolve, reject) => {
      const abort = () => {
        if (!this.pending.delete(id)) return;
        this.notify("serverRequest/resolved", {
          threadId: s.id,
          requestId: id,
        });
        reject(new Error("原生请求已取消。"));
      };
      signal.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        session: s,
        resolve: (value) => {
          signal.removeEventListener("abort", abort);
          resolve(value);
        },
        reject: (e) => {
          signal.removeEventListener("abort", abort);
          reject(e);
        },
      });
      this.emit("request", {
        id,
        method,
        params: { ...params, threadId: s.id, turnId: s.turn!.id },
      });
    });
  }
  respond(id: string | number, result: unknown) {
    const p = this.pending.get(String(id));
    if (!p) throw new Error("Qwen Code 请求已失效。");
    this.pending.delete(String(id));
    p.resolve(result);
  }
  reject(id: string | number, reason: string) {
    const p = this.pending.get(String(id));
    if (p) {
      this.pending.delete(String(id));
      p.reject(new Error(reason));
    }
  }
  private readOnly(params: Value) {
    return (
      params.readOnly === true ||
      params.sandbox === "read-only" ||
      object(params.sandboxPolicy).type === "readOnly"
    );
  }
  private mode(s: Session) {
    return (
      text(object(s.data.modes).currentModeId) ||
      text(this.modelOption(s, "mode")?.currentValue) ||
      "default"
    );
  }
  private policy(s: Session) {
    return {
      toolId: "qwen",
      nativeMode: this.mode(s),
      readOnly: this.readOnly(s.params) || this.mode(s) === "plan",
      sandbox: { type: "externalSandbox" },
      approvalPolicy: this.mode(s) === "yolo" ? "never" : "on-request",
      approvalsReviewer: "user",
    };
  }
  private async open(
    cwd: string,
    params: Value,
    ephemeral: boolean,
    id?: string,
  ) {
    if (this.closing) throw new Error("Qwen Code 连接已关闭。");
    const resolved = await realpath(cwd);
    // A dedicated process isolates this client's sessions without changing native global settings.
    const args = ["--acp"];
    if (params.backgroundText === true) {
      if (
        list(params.dynamicTools).length ||
        Object.keys(object(params.config)).some((k) =>
          k.startsWith("mcp_servers."),
        )
      )
        throw Error("Text-only background sessions cannot load tools.");
      args.push(
        "--tools",
        "",
        "--strict-mcp-config",
        "--mcp-config",
        '{"mcpServers":{}}',
        "--settings",
        JSON.stringify({ disableAllHooks: true }),
      );
    }
    if (this.readOnly(params) && params.backgroundText !== true) {
      args.push(
        "--tools",
        ...QWEN_READ_TOOLS,
        "--strict-mcp-config",
        "--mcp-config",
        '{"mcpServers":{}}',
        "--settings",
        JSON.stringify({ disableAllHooks: true }),
      );
      const managed = list(params.dynamicTools)
        .map(object)
        .map((t) => text(t.name))
        .filter((name) => READONLY_SELFME_TOOLS.has(name));
      for (const name of managed)
        args.push("--allowed-tools", `mcp__selfme__${name}`);
    }
    if (text(params.model)) args.push("--model", text(params.model));
    const effort =
      text(params.effort) || text(object(params.config).model_reasoning_effort);
    if (effort) args.push("--reasoning-effort", effort);
    if (params.nativePermissionMode || this.readOnly(params)) {
      const requested = text(params.nativePermissionMode);
      const mode =
        this.readOnly(params) && requested !== "plan" ? "default" : requested;
      const flags: Record<string, string> = {
        default: "default",
        acceptEdits: "accept_edits",
        plan: "plan",
        auto: "auto",
        dontAsk: "dont_ask",
        yolo: "bypass_permissions",
      };
      if (!flags[mode]) throw new Error("Qwen Code 原生权限模式无效。");
      args.push("--permission-mode", flags[mode]);
    }
    const rpc = (
      this.options.connection ??
      ((exe, flags, dir) => new QwenConnection(exe, flags, dir))
    )(this.executable, args, resolved);
    if (this.closing) throw new Error("Qwen Code 连接已关闭。");
    const s: Session = {
      id: id ?? "",
      nativeId: id ? nativeId(id) : "",
      cwd: resolved,
      params,
      rpc,
      data: {},
      init: {},
      ephemeral,
      closed: false,
      turn: null,
      messageId: "",
      messageText: "",
      calls: new Map(),
      bridge: null,
      loading: true,
      controller: new AbortController(),
    };
    this.opening.add(s);
    rpc.on("notification", (n: { method: string; params: unknown }) => {
      try {
        this.update(s, n.method, object(n.params));
      } catch (e) {
        this.finish(s, "failed", message(e));
      }
    });
    rpc.on(
      "request",
      (r: { id: string | number; method: string; params: unknown }) => {
        void this.inbound(s, r.method, object(r.params))
          .then(
            (result) => rpc.respond(r.id, result),
            (e) => rpc.reject(r.id, message(e)),
          )
          .catch(() => {});
      },
    );
    rpc.on("disconnected", (e: Error) => {
      // Each native session owns its process. Its failure must not stop sibling sessions.
      if (!s.closed && !this.closing && !s.ephemeral)
        this.finish(s, "failed", e.message);
      void this.dispose(s);
    });
    try {
      s.init = await rpc.connect();
      if (this.closing || s.closed) throw new Error("Qwen Code 连接已关闭。");
      if (
        s.init.protocolVersion !== 1 ||
        text(object(s.init.agentInfo).name) !== "qwen-code"
      )
        throw new Error(
          "本机程序未返回兼容的 Qwen Code ACP 接口，请升级后重试。",
        );
      const mcp: Value[] = [];
      if (list(params.dynamicTools).length) {
        if (
          object(object(s.init.agentCapabilities).mcpCapabilities).http !== true
        )
          throw new Error(
            "当前 Qwen Code 未声明支持 HTTP MCP，无法接入 SelfMe 工具。",
          );
        s.bridge = new SessionMcp(
          [
            ...list(params.dynamicTools)
              .map(object)
              .filter(
                (t) =>
                  !this.readOnly(params) ||
                  READONLY_SELFME_TOOLS.has(text(t.name)),
              )
              .map((t) => ({
                name: t.name,
                description: t.description,
                inputSchema: t.inputSchema,
              })),
            ACP_QUESTION_TOOL,
          ],
          (name, input) => this.ownedTool(s, name, input),
        );
        await s.bridge.start();
        if (this.closing || s.closed) throw new Error("Qwen Code 连接已关闭。");
        mcp.push(s.bridge.descriptor());
      }
      for (const [key, raw] of Object.entries(object(params.config)))
        if (!this.readOnly(params) && key.startsWith("mcp_servers.")) {
          const c = object(raw);
          if (c.enabled === false) continue;
          const name = key.slice(12);
          if (typeof c.url === "string")
            mcp.push({ name, type: "http", url: c.url, headers: [] });
          else if (typeof c.command === "string")
            mcp.push({
              name,
              command: c.command,
              args: list(c.args),
              env: Object.entries(object(c.env)).map(([name, value]) => ({
                name,
                value: String(value),
              })),
            });
        }
      if (id && object(s.init.agentCapabilities).loadSession !== true)
        throw new Error(
          "当前 Qwen Code 未声明原生会话恢复能力，原记录保留，请升级后继续。",
        );
      const resumeMethod =
        id &&
        "resume" in object(object(s.init.agentCapabilities).sessionCapabilities)
          ? "session/resume"
          : "session/load";
      s.data = await rpc.request<Value>(id ? resumeMethod : "session/new", {
        ...(id ? { sessionId: nativeId(id) } : {}),
        cwd: resolved,
        mcpServers: mcp,
        additionalDirectories: list(
          object(params.config)["sandbox_workspace_write.writable_roots"],
        ).filter((v): v is string => typeof v === "string" && v !== resolved),
      });

      s.nativeId = id ? nativeId(id) : text(s.data.sessionId);
      s.id = `qwen:${s.nativeId}`;
      nativeId(s.id);
      await s.bridge?.waitUntilLoaded();
      if (this.closing || s.closed) throw new Error("Qwen Code 连接已关闭。");
      s.loading = false;
      await this.configure(s, params);
      this.sessions.set(s.id, s);
      this.save(s);
      return s;
    } catch (e) {
      let missing =
        id && e instanceof QwenRequestError && e.isMissingSession(nativeId(id));
      await this.dispose(s);
      const raw = message(e);
      if (id && missing) throw new NativeSessionUnavailable("qwen", id, raw);
      if (e instanceof QwenRequestError) throw e;
      throw new Error(
        /auth|api.key|credential|login|sign.in/i.test(raw)
          ? `Qwen Code 未能加载本机认证或中转配置，请确认本机 Qwen Code 可以正常使用。\n${raw}`
          : raw,
      );
    } finally {
      this.opening.delete(s);
    }
  }
  private metadataSession(
    cwd?: string,
    roots: string[] = [],
    refresh = false,
    model?: string,
  ): Promise<Session> {
    const result = this.metadataQueue
      .catch(() => {})
      .then(() => this.openMetadataSession(cwd, roots, refresh, model));
    this.metadataQueue = result;
    return result;
  }
  private async openMetadataSession(
    cwd?: string,
    roots: string[] = [],
    refresh = false,
    model?: string,
  ) {
    if (this.closing) throw new Error("Qwen Code 连接已关闭。");
    if (!cwd) {
      if (!this.scratch)
        this.scratch = await realpath(
          await mkdtemp(path.join(os.tmpdir(), "selfme-qwen-metadata-")),
        );
      cwd = this.scratch;
    }
    const rootKey = JSON.stringify([...roots].sort());
    if (
      !refresh &&
      this.metadata &&
      this.metadata.cwd === cwd &&
      !this.metadata.closed &&
      this.metadata.params.selfmeRootKey === rootKey &&
      this.metadata.params.model === model
    )
      return this.metadata;
    if (this.metadata) await this.dispose(this.metadata);
    this.metadata = await this.open(
      cwd,
      {
        selfmeRootKey: rootKey,
        ...(model ? { model } : {}),
        config: { "sandbox_workspace_write.writable_roots": roots },
      },
      true,
    );
    return this.metadata;
  }
  private optionValues(option: Value) {
    return list(option.options).flatMap((v) => {
      const o = object(v);
      return Array.isArray(o.options) ? o.options.map(object) : [o];
    });
  }
  private modelOption(s: Session, category: string) {
    return list(s.data.configOptions)
      .map(object)
      .find((o) => o.category === category && o.type === "select");
  }
  private selectedModel(s: Session) {
    return (
      text(this.modelOption(s, "model")?.currentValue) ||
      text(object(s.data.models).currentModelId)
    );
  }
  private effective(s: Session) {
    return {
      model: this.selectedModel(s) || undefined,
      model_provider: "qwen",
      model_reasoning_effort:
        text(this.modelOption(s, "thought_level")?.currentValue) || null,
      service_tier: null,
      nativePermissionMode: this.mode(s),
    };
  }
  private async configure(s: Session, params: Value) {
    if (this.readOnly(params) && !this.readOnly(s.params))
      throw new Error("只读任务需要独立的受限工具会话，不能沿用普通执行进程。");
    const desiredMode = this.readOnly(s.params)
      ? text(s.params.nativePermissionMode) === "plan"
        ? "plan"
        : "default"
      : text(params.nativePermissionMode);
    if (desiredMode && desiredMode !== this.mode(s)) {
      if (
        !list(object(s.data.modes).availableModes)
          .map(object)
          .some((m) => m.id === desiredMode)
      )
        throw new Error("当前 Qwen Code 未提供所选权限模式。");
      await s.rpc.request("session/set_mode", {
        sessionId: s.nativeId,
        modeId: desiredMode,
      });
      s.data.modes = { ...object(s.data.modes), currentModeId: desiredMode };
    }
    const model = text(params.model);
    if (model && model !== this.selectedModel(s))
      throw new Error(
        "Qwen Code 未采用所选模型，请核对本机 Qwen 支持的模型 ID。",
      );
    const effort =
      text(params.effort) || text(object(params.config).model_reasoning_effort);
    if (effort) {
      const o = this.modelOption(s, "thought_level");
      if (
        !o ||
        !this.optionValues(o).some((v) => v.value === effort) ||
        o.currentValue !== effort
      )
        throw new Error("当前 Qwen Code 未确认采用所选推理强度。");
    }
    if (params.serviceTier && params.serviceTier !== "default")
      throw new Error("当前 Qwen Code 未声明支持所选速度模式。");
  }
  private async ownedTool(s: Session, name: string, input: unknown) {
    if (this.readOnly(s.params) && !READONLY_SELFME_TOOLS.has(name))
      throw new Error("该工具未开放给当前独立只读任务。");
    if (!s.turn || s.closed)
      throw new Error("SelfMe 工具所属的 Qwen Code 工作已经结束。");
    if (name === "selfme_ask_user") {
      const schema = z.object({
        questions: z
          .array(
            z.object({
              id: z.string().min(1).max(80),
              header: z.string().min(1).max(120),
              question: z.string().min(1).max(12000),
              options: z
                .array(
                  z.object({
                    label: z.string().min(1).max(200),
                    description: z.string().max(2000),
                  }),
                )
                .max(20)
                .optional(),
              isSecret: z.boolean().optional(),
              isOther: z.boolean().optional(),
            }),
          )
          .min(1)
          .max(12),
      });
      const args = schema.parse(input);
      const result = await this.host(s, "item/tool/requestUserInput", {
        itemId: `qwen-question:${randomUUID()}`,
        ...args,
      });
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
    const result = object(
      await this.host(s, "item/tool/call", {
        callId: `qwen-tool:${randomUUID()}`,
        nativeItemId: nativeHostCallId(s.calls.values(), name, input, s.turn),
        tool: name,
        arguments: input,
      }),
    );
    return mcpToolResult(result.contentItems, result.success);
  }
  private async inbound(s: Session, method: string, params: Value) {
    if (!text(params.sessionId) || !s.turn || s.closed)
      throw new Error("Qwen Code 请求没有对应的活动会话。");
    if (method === "session/request_permission") {
      // Restricted sessions never turn an unavailable write/command into an approval opportunity.
      const call = this.scopedCall(
        s,
        text(params.sessionId),
        object(params.toolCall),
      );
      const restricted = this.readOnly(s.params);
      if (restricted && !readonlyApproval(call))
        return { outcome: { outcome: "cancelled" } };
      noteNativePermission(s.turn, call);
      const options = list(params.options)
        .map(object)
        .filter(
          (o) => typeof o.optionId === "string" && typeof o.name === "string",
        )
        .filter(
          (o) =>
            !restricted ||
            ["allow_once", "reject_once", "reject_always"].includes(
              text(o.kind),
            ),
        );
      if (restricted && !options.some((o) => o.kind === "allow_once"))
        return { outcome: { outcome: "cancelled" } };
      const availableDecisions = options.map((o) => ({
        nativeApproval: {
          id: o.optionId,
          ...approvalPresentation(
            {
              kind:
                o.kind === "allow_once"
                  ? "once"
                  : o.kind === "allow_always"
                    ? o.optionId === "proceed_always"
                      ? "session"
                      : "persistent"
                    : "decline",
              label: text(o.name),
              detail: text(o.name),
              nativeOptionId: text(o.optionId),
            },
            "Qwen Code",
            {
              ...call,
              _selfmeOptionMeta: o._meta,
              _selfmePermissionMeta: params._meta,
            },
          ),
        },
      }));
      const response = object(
        await this.host(s, "item/tool/requestApproval", {
          itemId: call.toolCallId,
          reason: call.title,
          nativeCall: call,
          toolName:
            text(object(object(call._meta)["qwen-code"]).toolName) ||
            text(call.name) ||
            text(call.title),
          source: "Qwen Code",
          cwd: s.cwd,
          verifiedReadOnlyRequest: restricted,
          detail: JSON.stringify(call, null, 2),
          availableDecisions,
        }),
      );
      const chosen = object(object(response.decision).nativeApproval);
      return options.some((o) => o.optionId === chosen.id)
        ? { outcome: { outcome: "selected", optionId: chosen.id } }
        : { outcome: { outcome: "cancelled" } };
    }
    if (
      method === "elicitation/create" &&
      text(object(object(params._meta)["qwen-code"]).toolName) ===
        "AskUserQuestion"
    ) {
      const properties = Object.entries(
        object(object(params.requestedSchema).properties),
      );
      if (!properties.length || properties.length > 12)
        throw new Error("Qwen Code 提问格式无效。");
      const questions = properties.map(([key, raw]) => {
        const field = object(raw),
          multiple = field.type === "array";
        const choices = list(
          multiple ? object(field.items).anyOf : field.oneOf,
        ).map(object);
        if (!choices.length || choices.some((c) => typeof c.const !== "string"))
          throw new Error("Qwen Code 提问选项无效。");
        return {
          id: key,
          header: text(field.title) || "Qwen Code",
          question:
            text(field.description) ||
            text(field.title) ||
            text(params.message),
          multiSelect: multiple,
          options: choices.map((c) => ({
            label: text(c.const),
            description: text(c.description),
          })),
        };
      });
      const response = object(
        await this.host(s, "item/tool/requestUserInput", {
          itemId: text(params.toolCallId) || `qwen-question:${randomUUID()}`,
          questions,
        }),
      );
      const content: Value = {};
      for (const q of questions) {
        const answers = list(
          object(object(response.answers)[q.id]).answers,
        ).filter((v): v is string => typeof v === "string");
        if (!answers.length) return { action: "cancel" };
        content[q.id] = q.multiSelect ? answers : answers[0];
      }
      return { action: "accept", content };
    }
    if (method === "elicitation/create") {
      const response = object(
        await this.host(s, "mcpServer/elicitation/request", {
          ...params,
          ...(object(params.requestedSchema).type
            ? {}
            : { mode: params.mode ?? "form" }),
        }),
      );
      return response;
    }
    throw new Error(`SelfMe 未声明支持此 ACP 客户端操作：${method}`);
  }
  private update(s: Session, method: string, params: Value) {
    if (
      method !== "session/update" ||
      s.closed ||
      s.loading ||
      !text(params.sessionId)
    )
      return;
    const update = object(params.update);
    const child = params.sessionId !== s.nativeId;
    if (update.sessionUpdate === "config_option_update") {
      if (child) return;
      s.data.configOptions = update.configOptions;
      return;
    }
    if (update.sessionUpdate === "current_mode_update") {
      if (child) return;
      s.data.modes = {
        ...object(s.data.modes),
        currentModeId: update.currentModeId,
      };
      return;
    }
    if (!s.turn) return;
    const compaction = acpCompaction(
      update,
      params.sessionId === s.nativeId,
      s.turn.items,
    );
    if (compaction) {
      this.emitItem(s, compaction, compaction.status !== "inProgress");
      return;
    }
    if (child && update.sessionUpdate === "agent_message_chunk") {
      const id = `qwen-child-message:${String(params.sessionId)}`;
      const previous = object(s.turn.items.get(id));
      const output =
        text(object(previous.native).text) + text(object(update.content).text);
      this.emitItem(s, {
        id,
        type: "mcpToolCall",
        status: "inProgress",
        server: "Qwen Code",
        tool: "子智能体输出",
        arguments: { sessionId: params.sessionId },
        summary: "子智能体输出",
        result: { content: [{ type: "text", text: output }] },
        native: {
          sessionId: params.sessionId,
          parentSessionId: s.nativeId,
          text: output,
        },
      });
      return;
    }
    if (update.sessionUpdate === "agent_message_chunk") {
      const delta = text(object(update.content).text);
      if (!delta) return;
      if (!s.messageId) {
        s.messageId = randomUUID();
        this.emitItem(s, {
          id: s.messageId,
          type: "agentMessage",
          text: "",
          status: "inProgress",
        });
      }
      s.messageText += delta;
      this.notify("item/agentMessage/delta", {
        threadId: s.id,
        turnId: s.turn.id,
        itemId: s.messageId,
        delta,
      });
      s.turn.items.set(s.messageId, {
        id: s.messageId,
        type: "agentMessage",
        text: s.messageText,
        status: "inProgress",
      });
    } else if (
      update.sessionUpdate === "tool_call" ||
      update.sessionUpdate === "tool_call_update"
    ) {
      this.flushMessage(s);
      this.updateCall(s, this.scopedCall(s, text(params.sessionId), update));
    } else if (update.sessionUpdate === "plan") {
      if (child) return;
      this.notify("turn/plan/updated", {
        threadId: s.id,
        turnId: s.turn.id,
        plan: update.entries,
      });
    }
  }
  private scopedCall(s: Session, sessionId: string, call: Value): Value {
    return sessionId === s.nativeId
      ? call
      : {
          ...call,
          toolCallId: `qwen-child:${sessionId}:${text(call.toolCallId)}`,
          _meta: {
            ...object(call._meta),
            selfmeNativeSessionId: sessionId,
            selfmeNativeToolCallId: call.toolCallId,
          },
        };
  }
  private updateCall(s: Session, update: Value) {
    const id = text(update.toolCallId);
    if (!id || !s.turn) return;
    const previous = s.calls.get(id) ?? {},
      call = { ...previous, ...update };
    const diffs = list(update.content)
      .map(object)
      .filter((v) => v.type === "diff");
    if (diffs.length) call.selfmeDiffs = diffs;
    s.calls.set(id, call);
    const { item, completed } = acpActivity(call, s.cwd, "qwen", "Qwen Code");
    this.emitItem(s, item, completed);
  }
  private response(s: Session) {
    const config = this.effective(s);
    return {
      ...this.policy(s),
      thread: {
        id: s.id,
        turns: this.savedOrEmpty(s),
        status: { type: s.turn ? "active" : "idle" },
      },
      model: config.model,
      modelProvider: "qwen",
      reasoningEffort: config.model_reasoning_effort,
      serviceTier: null,
    };
  }
  private savedOrEmpty(s: Session) {
    return s.ephemeral
      ? []
      : (this.saved(s.id).turns ?? []).map((t) => ({
          ...t,
          status: t.status === "inProgress" ? "interrupted" : t.status,
        }));
  }
  request<T = unknown>(method: string, raw: unknown): Promise<T> {
    if (
      [
        "account/read",
        "model/list",
        "config/read",
        "permissions/read",
      ].includes(method)
    ) {
      const operation = this.metadataRequests
        .catch(() => {})
        .then(() => this.handleRequest<T>(method, raw));
      this.metadataRequests = operation;
      return operation;
    }
    return this.handleRequest<T>(method, raw);
  }
  private async handleRequest<T = unknown>(
    method: string,
    raw: unknown,
  ): Promise<T> {
    if (this.closing) throw new Error("Qwen Code 连接已关闭。");
    const p = object(raw);
    let result: unknown;
    if (method === "account/read") {
      await this.metadataSession();
      result = { account: { type: "native" }, requiresOpenaiAuth: false };
    } else if (method === "model/list") {
      const s = await this.metadataSession(undefined, [], true);
      const legacy = list(object(s.data.models).availableModels).map(object);
      const modelOptions = this.optionValues(
        this.modelOption(s, "model") ?? {},
      );
      const models = legacy.length
        ? legacy
        : modelOptions.map((entry): Value => ({
            ...entry,
            modelId: entry.value,
          }));
      const byId = new Map(
        modelOptions.map((entry) => [text(entry.value), entry]),
      );
      result = {
        data: models
          .filter((m) => text(m.modelId))
          .map((m) => {
            const current = m.modelId === this.selectedModel(s);
            // Only the active session reports its actual options. For other
            // models, trust their own capability declarations, never the active one.
            const option = current && this.modelOption(s, "thought_level");
            const meta = object(m._meta ?? byId.get(text(m.modelId))?._meta);
            const efforts = option
              ? this.optionValues(option).map((e) => text(e.value))
              : !current && meta.supportsReasoningEffort === true
                ? list(meta.reasoningEfforts).map(
                    (e) =>
                      text(object(e).id) || text(object(e).value) || text(e),
                  )
                : [];
            const supported = [...new Set(efforts.filter(Boolean))].map(
              (reasoningEffort) => ({ reasoningEffort }),
            );
            return {
              model: m.modelId,
              displayName: m.name || m.modelId,
              isDefault: current,
              supportsSpeed: false,
              ...(supported.length
                ? { supportedReasoningEfforts: supported }
                : {}),
            };
          }),
        nextCursor: null,
      };
    } else if (method === "config/read")
      result = {
        config: this.effective(
          await this.metadataSession(
            text(p.cwd) || undefined,
            [],
            true,
            text(p.model) || undefined,
          ),
        ),
      };
    else if (method === "permissions/read") {
      const s = await this.metadataSession(
        text(p.cwd) || undefined,
        list(p.roots).filter((v): v is string => typeof v === "string"),
        true,
      );
      const availableModes = list(object(s.data.modes).availableModes)
        .map(object)
        .map((m) => text(m.id));
      const mode =
        additionalNativePermissionMode(p.mode, availableModes) ??
        (p.mode === "full-access"
          ? "yolo"
          : p.mode === "auto-review"
            ? "auto"
            : p.mode === "on-request"
              ? "default"
              : this.mode(s));
      if (!availableModes.includes(mode))
        throw new Error("当前 Qwen Code 未声明支持所选权限模式。");
      if (mode !== this.mode(s))
        await this.configure(s, { nativePermissionMode: mode });
      result = {
        policy: {
          ...this.policy(s),
          nativeMode: mode,
          readOnly: mode === "plan",
          approvalPolicy: mode === "yolo" ? "never" : "on-request",
        },
        requirements: { allowedNativeModes: availableModes },
      };
    } else if (method === "thread/start" || method === "thread/resume") {
      const id = method === "thread/resume" ? text(p.threadId) : undefined;
      const saved = id ? this.saved(id) : undefined;
      if (id && saved?.schema !== 1)
        throw new Error("未找到 SelfMe 保存的 Qwen Code 会话，原记录保留。");
      if (id && this.sessions.get(id)?.turn)
        throw new Error("Qwen Code 会话仍在运行。");
      const existing = id ? this.sessions.get(id) : undefined;
      if (
        existing &&
        !existing.closed &&
        !existing.ephemeral &&
        p.ephemeral !== true &&
        (!p.cwd || (await realpath(text(p.cwd))) === existing.cwd) &&
        nativeSessionShape(existing.params) === nativeSessionShape(p)
      ) {
        const previous = existing.params;
        try {
          existing.params = p;
          await this.configure(existing, p);
          return this.response(existing) as T;
        } catch (error) {
          existing.params = previous;
          throw error;
        }
      }
      if (id && this.sessions.get(id))
        await this.dispose(this.sessions.get(id)!);
      const s = await this.open(
        text(p.cwd) || saved?.cwd || "",
        p,
        p.ephemeral === true,
        id,
      );
      result = this.response(s);
    } else if (method === "thread/read") {
      const s = this.sessions.get(text(p.threadId));
      if (s) result = this.response(s);
      else {
        const saved = this.saved(text(p.threadId));
        if (saved.schema !== 1) throw new Error("Qwen Code 会话记录不存在。");
        result = {
          thread: {
            id: p.threadId,
            turns: (saved.turns ?? []).map((t) => ({
              ...t,
              status: t.status === "inProgress" ? "interrupted" : t.status,
            })),
            status: { type: "idle" },
          },
        };
      }
    } else if (method === "thread/unsubscribe") {
      const s = this.sessions.get(text(p.threadId));
      if (s) await this.dispose(s);
      result = { status: "unsubscribed" };
    } else if (method === "turn/start") {
      const s = this.sessions.get(text(p.threadId));
      if (!s || s.closed) throw new Error("Qwen Code 会话尚未恢复。");
      if (s.turn) throw new Error("Qwen Code 已有工作正在执行。");
      await this.configure(s, { ...s.params, ...p });
      s.turn = { id: randomUUID(), status: "inProgress", items: new Map() };
      s.calls.clear();
      s.controller = new AbortController();
      this.save(s);
      const turnId = s.turn.id;
      this.notify("turn/started", {
        threadId: s.id,
        turn: { id: turnId, status: "inProgress" },
      });
      const instructions = text(s.params.developerInstructions);
      const prompt = [
        {
          type: "text",
          text: `${instructions ? "SelfMe 工作上下文：\n" + instructions + "\n必要提问使用原生 AskUserQuestion 或 selfme_ask_user 取得真实回答。\n\n" : ""}${list(
            p.input,
          )
            .map(object)
            .map((i) => text(i.text))
            .join("\n")}`,
        },
      ];
      void s.rpc
        .request<Value>("session/prompt", { sessionId: s.nativeId, prompt }, 0)
        .then(
          (r) => {
            if (s.closed || s.turn?.id !== turnId) return;
            this.notify("thread/tokenUsage/updated", {
              threadId: s.id,
              turnId,
              tokenUsage: { last: r.usage, total: r.usage },
              native: r._meta,
            });
            const stopped =
              r.stopReason === "cancelled" ||
              r.stopReason === "max_tokens" ||
              r.stopReason === "max_turn_requests";
            this.finish(
              s,
              stopped
                ? "interrupted"
                : r.stopReason === "end_turn"
                  ? "completed"
                  : "failed",
              r.stopReason === "refusal"
                ? "Qwen Code 拒绝了这次请求。"
                : stopped && r.stopReason !== "cancelled"
                  ? "Qwen Code 已达到本轮执行上限，工作已暂停。"
                  : r.stopReason !== "end_turn" && !stopped
                    ? `Qwen Code 返回未完成状态：${String(r.stopReason)}`
                    : undefined,
            );
          },
          (e) => {
            if (!s.closed && s.turn?.id === turnId)
              this.finish(s, "failed", message(e));
          },
        );
      result = {
        turn: { id: turnId, status: "inProgress", items: [], error: null },
      };
    } else if (method === "turn/steer") {
      // ACP has no acknowledged interjection endpoint in this version. Runtime queues safely.
      throw new Error(
        "Qwen Code ACP 暂不支持确认接收执行中的补充输入，将在本轮结束后继续处理。",
      );
    } else if (method === "turn/interrupt") {
      const s = this.sessions.get(text(p.threadId));
      if (s?.turn) {
        s.controller.abort();
        await s.rpc
          .notify("session/cancel", { sessionId: s.nativeId })
          .catch(() => {});
        this.finish(s, "interrupted");
        await this.dispose(s);
      }
      result = {};
    } else if (method === "mcpServerStatus/list")
      throw new Error("当前 Qwen Code ACP 未提供可核实的 MCP 服务状态列表。");
    else throw new Error(`Qwen Code 尚不支持此宿主操作：${method}`);
    return result as T;
  }
  private async dispose(s: Session) {
    if (s.closed) return;
    s.closed = true;
    s.controller.abort();
    for (const [id, p] of this.pending)
      if (p.session === s) {
        this.pending.delete(id);
        p.reject(new Error("Qwen Code 工作已停止。"));
      }
    // Let the native actor finish persistence before terminating its owned transport.
    if (s.nativeId)
      await s.rpc
        .request("session/close", { sessionId: s.nativeId }, 12000)
        .catch(() => {});
    if (s.ephemeral && s.cwd === this.scratch && s.nativeId)
      await s.rpc
        .request("session/delete", { sessionId: s.nativeId }, 5000)
        .catch(() => {});
    await s.rpc.close();
    await s.bridge?.close();
    this.sessions.delete(s.id);
  }
  async close() {
    if (this.closing) return;
    this.closing = true;
    await Promise.allSettled(
      [
        ...new Set([
          ...this.sessions.values(),
          ...this.opening,
          ...(this.metadata ? [this.metadata] : []),
        ]),
      ].map((s) => this.dispose(s)),
    );
    await this.metadataQueue.catch(() => {});
    this.metadata = null;
    if (this.scratch) await rm(this.scratch, { recursive: true, force: true });
    this.scratch = "";
  }
}
