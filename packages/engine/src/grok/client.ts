import { executionCapabilities } from "../execution-capabilities.ts";
import { sessionDefaultsForModel } from "../tool-settings.ts";
import { mcpToolResult } from "../tool-content.ts";
import { EventEmitter } from "node:events";
import { approvalPresentation } from "../../../contracts/src/approval.ts";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  registeredCollaborationTools,
  SessionCollaborationCalls,
} from "../acp/collaboration.ts";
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
import { GrokConnection } from "./connection.ts";
import { GrokRequestError } from "./errors.ts";
import { UncertainCodexRequest } from "../codex/rpc.ts";
import { NativeSessionUnavailable } from "../native-session.ts";
import { SessionMcp, ACP_QUESTION_TOOL } from "../acp/mcp.ts";

type Value = Record<string, unknown>;
// Only startup-only capabilities require replacing an idle native process.
const nativeSessionShape = (params: Value) =>
  JSON.stringify({
    mode:
      params.readOnly === true
        ? "plan"
        : params.nativePermissionMode || "default",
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
const optionValues = (option?: Value) =>
  list(option?.options).flatMap((value) => {
    const entry = object(value);
    return Array.isArray(entry.options) ? entry.options.map(object) : [entry];
  });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const nativeId = (id: string) => {
  if (!/^grok:[a-zA-Z0-9_-]{1,256}$/.test(id))
    throw new Error("Grok Build 会话标识无效。");
  return id.slice("grok:".length);
};
// Grok wraps deferred MCP calls in use_tool. The display title changes
// between notifications; only the structured target identifies the tool.
function wrappedCollaborationName(call: Value) {
  const raw = object(call.rawInput);
  const meta = object(object(call._meta)["x.ai/tool"]);
  if (
    meta.name !== "use_tool" ||
    meta.kind !== "use_tool" ||
    (call.kind !== undefined && call.kind !== "other") ||
    (raw.variant !== undefined && raw.variant !== "MCPTool") ||
    !Object.hasOwn(raw, "tool_input") ||
    !raw.tool_input ||
    typeof raw.tool_input !== "object" ||
    Array.isArray(raw.tool_input)
  )
    return "";
  return text(raw.tool_name);
}
interface Turn {
  id: string;
  status: string;
  items: Map<string, NativeItem>;
  collaborationCalls: SessionCollaborationCalls;
}
interface Session {
  id: string;
  nativeId: string;
  cwd: string;
  params: Value;
  rpc: GrokConnection;
  data: Value;
  init: Value;
  ephemeral: boolean;
  closed: boolean;
  turn: Turn | null;
  messageId: string;
  messageText: string;
  calls: Map<string, Value>;
  bridge: SessionMcp | null;
  collaborationTools: Set<string>;
  loading: boolean;
  controller: AbortController;
}
interface Saved {
  schema: 1;
  cwd: string;
  nativeId: string;
  turns: Array<{ id: string; status: string; items: NativeItem[] }>;
}
export interface GrokClientOptions {
  store: Store;
  connection?: (
    executable: string,
    args: string[],
    cwd: string,
  ) => GrokConnection;
}

/** Owns local Grok processes and maps ACP public events to SelfMe's execution contracts. */
export class GrokClient extends EventEmitter implements AgentClient {
  readonly executionCapabilities = executionCapabilities.grok;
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
  private readonly bridgeName: string;
  constructor(
    private executable: string,
    private options: GrokClientOptions,
  ) {
    super();
    const key = "grok.bridgeName";
    const saved = options.store.preference(key);
    this.bridgeName =
      typeof saved === "string" && /^selfme_[a-f0-9]{16}$/.test(saved)
        ? saved
        : "selfme_" + randomUUID().replaceAll("-", "").slice(0, 16);
    if (saved !== this.bridgeName)
      options.store.putPreference(key, this.bridgeName);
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
      this.options.store.preference("grok.session." + nativeId(id)),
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
    this.options.store.putPreference("grok.session." + nativeId(s.id), {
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
      return Promise.reject(new Error("Grok Build 请求已失效。"));
    const id = `grok-request:${randomUUID()}`;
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
    if (!p) throw new Error("Grok Build 请求已失效。");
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
    return text(s.data.selfmeMode) || "default";
  }
  private policy(s: Session) {
    return {
      toolId: "grok",
      nativeMode: this.mode(s),
      readOnly: this.readOnly(s.params) || this.mode(s) === "plan",
      sandbox: { type: "externalSandbox" },
      approvalPolicy: this.mode(s) === "yolo" ? "never" : "on-request",
      approvalsReviewer: "user",
    };
  }
  private workspaceRules(params: Value) {
    const roots = list(
      object(params.config)["sandbox_workspace_write.writable_roots"],
    ).filter((v): v is string => typeof v === "string");
    return roots.length
      ? "SelfMe 项目的工作目录：\n" +
          roots.join("\n") +
          "\n遵循 Grok Build 的原生权限与审批规则。目录清单不是额外授权。"
      : "";
  }
  private async setOption(s: Session, configId: string, value: string) {
    try {
      return await s.rpc.request<Value>("session/set_config_option", {
        sessionId: s.nativeId,
        configId,
        value,
      });
    } catch (e) {
      // Only retry a rejected wire representation, never a model/configuration decision.
      if (
        !(e instanceof GrokRequestError) ||
        e.code !== -32602 ||
        !/SessionConfigOptionValue/.test(e.detail)
      )
        throw e;
      return s.rpc.request<Value>("session/set_config_option", {
        sessionId: s.nativeId,
        configId,
        value: { value },
      });
    }
  }
  private async open(
    cwd: string,
    params: Value,
    ephemeral: boolean,
    id?: string,
  ) {
    if (this.closing) throw new Error("Grok Build 连接已关闭。");
    const resolved = await realpath(cwd);
    // A dedicated process isolates this client's sessions without changing native global settings.
    const args = ["agent", "--no-leader", "stdio"];
    const rpc = (
      this.options.connection ??
      ((exe, flags, dir) => new GrokConnection(exe, flags, dir))
    )(this.executable, args, resolved);
    if (this.closing) throw new Error("Grok Build 连接已关闭。");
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
      collaborationTools: new Set(),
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
      if (this.closing || s.closed) throw new Error("Grok Build 连接已关闭。");
      // Grok's unified build speaks the same ACP version with grokShell set to false.
      if (s.init.protocolVersion !== 1)
        throw new Error(
          "本机程序未返回兼容的 Grok Build ACP 接口，请升级后重试。",
        );
      const mcp: Value[] = [];
      if (list(params.dynamicTools).length) {
        if (
          object(object(s.init.agentCapabilities).mcpCapabilities).http !== true
        )
          throw new Error(
            "当前 Grok Build 未声明支持 HTTP MCP，无法接入 SelfMe 工具。",
          );
        s.bridge = new SessionMcp(
          [
            ...list(params.dynamicTools)
              .map(object)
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
        if (this.closing || s.closed)
          throw new Error("Grok Build 连接已关闭。");
        s.collaborationTools = registeredCollaborationTools(
          list(params.dynamicTools),
          this.bridgeName + "__",
        );
        mcp.push(s.bridge.descriptor(this.bridgeName));
      }
      for (const [key, raw] of Object.entries(object(params.config)))
        if (key.startsWith("mcp_servers.")) {
          const c = object(raw);
          if (c.enabled === false) continue;
          const name = key.slice(12);
          if (s.bridge && name === this.bridgeName)
            throw new Error("外部 MCP 与本次 SelfMe 工具连接重名。");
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
          "当前 Grok Build 未声明原生会话恢复能力，原记录保留，请升级后继续。",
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
        _meta: {
          ...(id ? { "x.ai/restore_code": false, noReplay: true } : {}),
          ...(params.nativePermissionMode === "yolo"
            ? { yoloMode: true, autoMode: false }
            : {}),
          ...(this.readOnly(params) || params.nativePermissionMode === "default"
            ? { yoloMode: false, autoMode: false }
            : {}),
          rules: this.workspaceRules(params),
        },
      });
      s.data.selfmeMode =
        params.nativePermissionMode === "yolo" ? "yolo" : "default";
      s.nativeId = id ? nativeId(id) : text(s.data.sessionId);
      s.id = `grok:${s.nativeId}`;
      nativeId(s.id);
      await s.bridge?.waitUntilLoaded();
      if (this.closing || s.closed) throw new Error("Grok Build 连接已关闭。");
      s.loading = false;
      await this.configure(s, params);
      this.sessions.set(s.id, s);
      this.save(s);
      return s;
    } catch (e) {
      let missing =
        id && e instanceof GrokRequestError && e.isMissingSession(nativeId(id));
      // A generic filesystem error alone does not establish that native history is gone.
      if (
        id &&
        e instanceof GrokRequestError &&
        ["session/load", "session/resume"].includes(e.method) &&
        e.code === -32603 &&
        e.message === "Path not found."
      ) {
        try {
          await rpc.request("_x.ai/session/state", {
            sessionId: nativeId(id),
            cwd: resolved,
          });
        } catch (stateError) {
          missing =
            stateError instanceof GrokRequestError &&
            stateError.code === -32602 &&
            stateError.detail.trim() === "session not found";
        }
      }
      await this.dispose(s);
      const raw = message(e);
      if (id && missing) throw new NativeSessionUnavailable("grok", id, raw);
      if (e instanceof GrokRequestError) throw e;
      throw new Error(
        /auth|api.key|credential|login|sign.in/i.test(raw)
          ? `Grok Build 未能加载本机认证或中转配置，请确认本机 Grok Build 可以正常使用。\n${raw}`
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
  ): Promise<Session> {
    const result = this.metadataQueue
      .catch(() => {})
      .then(() => this.openMetadataSession(cwd, roots, refresh));
    this.metadataQueue = result;
    return result;
  }
  private async openMetadataSession(
    cwd?: string,
    roots: string[] = [],
    refresh = false,
  ) {
    if (this.closing) throw new Error("Grok Build 连接已关闭。");
    if (!cwd) {
      if (!this.scratch)
        this.scratch = await realpath(
          await mkdtemp(path.join(os.tmpdir(), "selfme-grok-metadata-")),
        );
      cwd = this.scratch;
    }
    const rootKey = JSON.stringify([...roots].sort());
    if (
      !refresh &&
      this.metadata &&
      this.metadata.cwd === cwd &&
      !this.metadata.closed &&
      this.metadata.params.selfmeRootKey === rootKey
    )
      return this.metadata;
    if (this.metadata) await this.dispose(this.metadata);
    this.metadata = await this.open(
      cwd,
      {
        selfmeRootKey: rootKey,
        config: { "sandbox_workspace_write.writable_roots": roots },
      },
      true,
    );
    return this.metadata;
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
      model_provider: "grok",
      model_reasoning_effort:
        text(this.modelOption(s, "thought_level")?.currentValue) || null,
      service_tier: null,
      nativePermissionMode: this.mode(s),
    };
  }
  private async configure(s: Session, params: Value) {
    const desiredMode = this.readOnly(params)
      ? "plan"
      : text(params.nativePermissionMode) || this.mode(s);
    if (
      desiredMode !== this.mode(s) ||
      (desiredMode === "plan" && s.data.selfmeMode !== "plan")
    ) {
      if (desiredMode !== "plan" && desiredMode !== "default")
        throw new Error("权限范围已变化，请恢复会话后重试。");
      await s.rpc.request("session/set_mode", {
        sessionId: s.nativeId,
        modeId: desiredMode,
      });
      s.data.selfmeMode = desiredMode;
    }
    const model = text(params.model);
    if (model && model !== this.selectedModel(s)) {
      const option = this.modelOption(s, "model");
      if (option) {
        const r = await this.setOption(s, text(option.id), model);
        s.data.configOptions = r.configOptions;
      } else {
        await s.rpc.request("session/set_model", {
          sessionId: s.nativeId,
          modelId: model,
        });
        s.data.models = { ...object(s.data.models), currentModelId: model };
      }
      if (this.selectedModel(s) !== model)
        throw new Error("Grok Build 未接受所选模型。");
    }
    const effort =
      text(params.effort) || text(object(params.config).model_reasoning_effort);
    if (effort) {
      const o = this.modelOption(s, "thought_level");
      if (!o || !optionValues(o).some((v) => v.value === effort))
        throw new Error("当前 Grok Build 未声明支持所选推理强度。");
      if (o.currentValue !== effort) {
        const result = await this.setOption(s, text(o.id), effort);
        s.data.configOptions = result.configOptions;
        if (this.modelOption(s, "thought_level")?.currentValue !== effort)
          throw new Error("Grok Build 未确认采用所选推理强度。");
      }
    }
    if (params.serviceTier && params.serviceTier !== "default")
      throw new Error("当前 Grok Build 未声明支持所选速度模式。");
  }
  private async ownedTool(s: Session, name: string, input: unknown) {
    if (!s.turn || s.closed)
      throw new Error("SelfMe 工具所属的 Grok Build 工作已经结束。");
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
        itemId: `grok-question:${randomUUID()}`,
        ...args,
      });
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
    const result = object(
      await this.host(s, "item/tool/call", {
        callId: `grok-tool:${randomUUID()}`,
        nativeItemId: nativeHostCallId(s.calls.values(), name, input, s.turn),
        tool: name,
        arguments: input,
      }),
    );
    return mcpToolResult(result.contentItems, result.success);
  }
  private async inbound(s: Session, method: string, params: Value) {
    if (!text(params.sessionId) || !s.turn || s.closed)
      throw new Error("Grok Build 请求没有对应的活动会话。");
    if (method === "session/request_permission") {
      const call = this.scopedCall(
        s,
        text(params.sessionId),
        object(params.toolCall),
      );
      noteNativePermission(s.turn, call);
      const options = list(params.options)
        .map(object)
        .filter(
          (o) => typeof o.optionId === "string" && typeof o.name === "string",
        );
      const id = text(call.toolCallId);
      const name = wrappedCollaborationName(call);
      const prior = s.calls.get(id);
      const once = list(params.options)
        .map(object)
        .filter((o) => o.optionId === "allow-once");
      // Only the registered bridge call itself can proceed. The host still
      // validates task lineage, evidence and permissions on every operation.
      if (
        s.turn.collaborationCalls.consume(id, name) &&
        s.bridge &&
        this.sessions.get(s.id) === s &&
        !s.controller.signal.aborted &&
        params.sessionId === s.nativeId &&
        object(call._meta)["x.ai/requestingSessionId"] === s.nativeId &&
        prior &&
        wrappedCollaborationName(prior) === name &&
        object(call.rawInput).variant === "MCPTool" &&
        isDeepStrictEqual(prior.rawInput, call.rawInput) &&
        call.title === name &&
        call.kind === "other" &&
        once.length === 1 &&
        once[0].kind === "allow_once" &&
        typeof once[0].name === "string"
      ) {
        return { outcome: { outcome: "selected", optionId: once[0].optionId } };
      }
      const availableDecisions = options.map((o) => ({
        nativeApproval: {
          id: o.optionId,
          ...approvalPresentation(
            {
              kind:
                o.kind === "allow_once"
                  ? "once"
                  : o.kind === "allow_always"
                    ? o.optionId === "allow-edits-session"
                      ? "session"
                      : "persistent"
                    : "decline",
              label: text(o.name),
              detail: text(o.name),
              nativeOptionId: text(o.optionId),
            },
            "Grok Build",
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
          toolName: text(call.name) || text(call.title),
          source: "Grok Build",
          cwd: s.cwd,
          detail: JSON.stringify(call, null, 2),
          availableDecisions,
        }),
      );
      const chosen = object(object(response.decision).nativeApproval);
      return options.some((o) => o.optionId === chosen.id)
        ? { outcome: { outcome: "selected", optionId: chosen.id } }
        : { outcome: { outcome: "cancelled" } };
    }
    if (method === "_x.ai/ask_user_question") {
      const questions = list(params.questions).map(object);
      if (!questions.length || questions.some((q) => !text(q.question)))
        throw new Error("Grok Build 提问格式无效。");
      const response = object(
        await this.host(s, "item/tool/requestUserInput", {
          itemId: text(params.toolCallId) || `grok-question:${randomUUID()}`,
          questions: questions.map((q, index) => ({
            id: `grok-question-${index}`,
            header: "Grok Build",
            question: q.question,
            options: list(q.options)
              .map(object)
              .map((o) => ({
                label: text(o.label),
                description: text(o.description),
              })),
            multiSelect: q.multiSelect === true || q.multi_select === true,
          })),
        }),
      );
      const answered = object(response.answers);
      if (!Object.keys(answered).length) return { outcome: "cancelled" };
      const answers: Value = {},
        annotations: Value = {};
      for (let index = 0; index < questions.length; index++) {
        const q = questions[index],
          values = list(
            object(answered[`grok-question-${index}`]).answers,
          ).filter((v): v is string => typeof v === "string");
        if (!values.length) continue;
        const options = list(q.options)
          .map(object)
          .map((o) => text(o.label));
        const selected = values.filter((v) => options.includes(v)),
          free = values.filter((v) => !options.includes(v));
        answers[text(q.question)] = [
          ...selected,
          ...(free.length ? ["Other"] : []),
        ];
        if (free.length)
          annotations[text(q.question)] = { notes: free.join("\n") };
      }
      return {
        outcome: "accepted",
        answers,
        ...(Object.keys(annotations).length ? { annotations } : {}),
      };
    }
    if (method === "_x.ai/exit_plan_mode") {
      if (this.readOnly(s.params))
        return {
          outcome: "cancelled",
          feedback:
            "SelfMe 当前阶段只允许检查与分析，请报告结果，等待用户另行授权修改。",
        };
      const response = object(
        await this.host(s, "item/tool/requestApproval", {
          itemId: params.toolCallId,
          source: "Grok Build",
          toolName: "执行计划",
          reason: "按这份计划继续执行？",
          detail: text(params.planContent),
          cwd: s.cwd,
          availableDecisions: [
            {
              nativeApproval: {
                id: "approved",
                label: "继续执行",
                detail: "批准当前计划，后续操作仍按原生权限请求许可。",
                kind: "once",
              },
            },
            {
              nativeApproval: {
                id: "cancelled",
                label: "暂不执行",
                detail: "保留计划，不开始实施。",
                kind: "decline",
              },
            },
          ],
        }),
      );
      const approved =
        object(object(response.decision).nativeApproval).id === "approved";
      return { outcome: approved ? "approved" : "cancelled" };
    }
    if (method === "elicitation/create" || method === "_x.ai/mcp/elicit") {
      const response = object(
        await this.host(s, "mcpServer/elicitation/request", {
          ...params,
          ...(object(params.requestedSchema).type
            ? {}
            : { mode: params.mode ?? "form" }),
        }),
      );
      return method === "_x.ai/mcp/elicit"
        ? {
            outcome: ["accept", "decline", "cancel"].includes(
              text(response.action),
            )
              ? response.action
              : "cancel",
            ...(response.content ? { content: response.content } : {}),
          }
        : response;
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
      // Native planning is an inner-agent phase, not a change to the host's permission selection.
      // In particular, a follow-up must not silently leave an agent's own pending plan review.
      s.data.nativePromptMode = update.currentModeId;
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
      const id = `grok-child-message:${String(params.sessionId)}`;
      const previous = object(s.turn.items.get(id));
      const output =
        text(object(previous.native).text) + text(object(update.content).text);
      this.emitItem(s, {
        id,
        type: "mcpToolCall",
        status: "inProgress",
        server: "Grok Build",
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
          toolCallId: `grok-child:${sessionId}:${text(call.toolCallId)}`,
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
    s.turn.collaborationCalls.observe(
      id,
      wrappedCollaborationName(call),
      update.sessionUpdate === "tool_call" &&
        !object(call._meta).selfmeNativeSessionId,
      call.status === "completed" ||
        call.status === "failed" ||
        call.status === "cancelled",
    );
    s.calls.set(id, call);
    const { item, completed } = acpActivity(call, s.cwd, "grok", "Grok Build");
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
      modelProvider: "grok",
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
    if (this.closing) throw new Error("Grok Build 连接已关闭。");
    const p = object(raw);
    let result: unknown;
    if (method === "account/read") {
      await this.metadataSession();
      result = { account: { type: "native" }, requiresOpenaiAuth: false };
    } else if (method === "model/list") {
      const s = await this.metadataSession(undefined, [], true);
      const current = this.selectedModel(s);
      const effortOptions = optionValues(this.modelOption(s, "thought_level"));
      const modelOptions = optionValues(this.modelOption(s, "model"));
      const legacy = list(object(s.data.models).availableModels).map(object);
      const models = legacy.length
        ? legacy
        : modelOptions.map((m): Value => ({ ...m, modelId: m.value }));
      const byId = new Map(modelOptions.map((m) => [text(m.value), m]));
      result = {
        data: models
          .filter((m) => text(m.modelId))
          .map((m) => {
            const isDefault = m.modelId === current;
            const meta = object(m._meta ?? byId.get(text(m.modelId))?._meta);
            // configure() can only set values in the active session's select.
            // Other models need their own explicit capability declaration.
            const efforts = isDefault
              ? effortOptions.map((e) => text(e.value))
              : meta.supportsReasoningEffort === true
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
              isDefault,
              supportsSpeed: false,
              ...(supported.length
                ? { supportedReasoningEfforts: supported }
                : {}),
            };
          }),
        nextCursor: null,
      };
    } else if (method === "config/read") {
      const s = await this.metadataSession(text(p.cwd) || undefined, [], true);
      if (text(p.model)) await this.configure(s, { model: text(p.model) });
      result = { config: this.effective(s) };
    } else if (method === "permissions/read") {
      const s = await this.metadataSession(
        text(p.cwd) || undefined,
        list(p.roots).filter((v): v is string => typeof v === "string"),
      );
      if (p.mode === "auto-review")
        throw new Error("Grok Build 未提供可核实的同等自动审核模式。");
      const mode =
        p.mode === "full-access"
          ? "yolo"
          : p.mode === "on-request"
            ? "default"
            : this.mode(s);
      result = {
        policy: {
          ...this.policy(s),
          nativeMode: mode,
          readOnly: mode === "plan",
          approvalPolicy: mode === "yolo" ? "never" : "on-request",
        },
        requirements: null,
      };
    } else if (method === "thread/start" || method === "thread/resume") {
      const id = method === "thread/resume" ? text(p.threadId) : undefined;
      const saved = id ? this.saved(id) : undefined;
      if (id && saved?.schema !== 1)
        throw new Error("未找到 SelfMe 保存的 Grok Build 会话，原记录保留。");
      if (id && this.sessions.get(id)?.turn)
        throw new Error("Grok Build 会话仍在运行。");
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
        if (saved.schema !== 1) throw new Error("Grok Build 会话记录不存在。");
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
      if (!s || s.closed) throw new Error("Grok Build 会话尚未恢复。");
      if (s.turn) throw new Error("Grok Build 已有工作正在执行。");
      await this.configure(s, {
        ...sessionDefaultsForModel(s.params, p.model),
        ...p,
      });
      s.turn = {
        id: randomUUID(),
        status: "inProgress",
        items: new Map(),
        collaborationCalls: new SessionCollaborationCalls(s.collaborationTools),
      };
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
                ? "Grok Build 拒绝了这次请求。"
                : stopped && r.stopReason !== "cancelled"
                  ? "Grok Build 已达到本轮执行上限，工作已暂停。"
                  : r.stopReason !== "end_turn" && !stopped
                    ? `Grok Build 返回未完成状态：${String(r.stopReason)}`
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
      const s = this.sessions.get(text(p.threadId));
      if (!s?.turn || s.closed || p.expectedTurnId !== s.turn.id)
        throw new Error("原生回合已变化，请核对补充输入。");
      const reply = await s.rpc.request<Value>("_x.ai/interject", {
        sessionId: s.nativeId,
        interjectionId: p.clientUserMessageId,
        text: list(p.input)
          .map(object)
          .map((i) => text(i.text))
          .join("\n"),
      });
      const value = object(reply.result ?? reply);
      if (value.status !== "queued")
        throw new UncertainCodexRequest("Grok Build 未确认接收补充输入。");
      result = value;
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
      throw new Error("当前 Grok Build ACP 未提供可核实的 MCP 服务状态列表。");
    else throw new Error(`Grok Build 尚不支持此宿主操作：${method}`);
    return result as T;
  }
  private async dispose(s: Session) {
    if (s.closed) return;
    s.closed = true;
    s.controller.abort();
    for (const [id, p] of this.pending)
      if (p.session === s) {
        this.pending.delete(id);
        p.reject(new Error("Grok Build 工作已停止。"));
      }
    // Let the native actor finish persistence before terminating its owned transport.
    if (s.nativeId)
      await s.rpc
        .request("session/close", { sessionId: s.nativeId }, 12000)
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
