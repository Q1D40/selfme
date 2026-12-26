import { PERSONAL_MEMORY_TOOL_NAME } from "../../../contracts/src/personal-memory.ts";
import { executionCapabilities } from "../execution-capabilities.ts";
import {
  registeredCollaborationTools,
  SessionCollaborationCalls,
} from "../acp/collaboration.ts";
import { sessionDefaultsForModel } from "../tool-settings.ts";
import { mcpToolResult } from "../tool-content.ts";
import { EventEmitter } from "node:events";
import { approvalPresentation } from "../../../contracts/src/approval.ts";
import { additionalNativePermissionMode } from "../../../contracts/src/permission-modes.ts";
import { DISCUSSION_TOOL_NAME } from "../../../contracts/src/discussion-intent.ts";
import { EVOLUTION_INTENT_TOOL_NAME } from "../../../contracts/src/project-evolution.ts";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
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
import { KimiFileChanges } from "./activity.ts";
import { KimiConnection } from "./connection.ts";
import { KimiRequestError } from "./errors.ts";
import { PublicReplyStream } from "../public-reply.ts";
import { NativeSessionUnavailable } from "../native-session.ts";
import { SessionMcp, ACP_QUESTION_TOOL } from "../acp/mcp.ts";

type Value = Record<string, unknown>;
// Only startup-only capabilities require replacing an idle native process.
const nativeSessionShape = (params: Value) =>
  JSON.stringify({
    mode: params.nativePermissionMode || "inherited",
    readOnly: params.readOnly === true,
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
function bridgeCallName(call: Value) {
  if (call.kind && call.kind !== "other") return "";
  const identifiers = [
    call.title,
    call.name,
    object(object(call._meta)["kimi-code"]).toolName,
  ].filter((value) => value !== undefined);
  return identifiers.every((value) => value === identifiers[0])
    ? text(identifiers[0])
    : "";
}
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const nativeId = (id: string) => {
  if (!/^kimi:(?:session_)?[0-9a-f-]{36}$/i.test(id))
    throw new Error("Kimi Code 会话标识无效。");
  return id.slice("kimi:".length);
};
interface Turn {
  id: string;
  status: string;
  items: Map<string, NativeItem>;
  replies: Map<string, PublicReplyStream>;
  collaborationCalls: SessionCollaborationCalls;
}
interface Session {
  id: string;
  nativeId: string;
  cwd: string;
  params: Value;
  rpc: KimiConnection;
  data: Value;
  init: Value;
  ephemeral: boolean;
  closed: boolean;
  turn: Turn | null;
  messageId: string;
  messageText: string;
  calls: Map<string, Value>;
  fileChanges: KimiFileChanges;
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
export interface KimiClientOptions {
  store: Store;
  connection?: (
    executable: string,
    args: string[],
    cwd: string,
  ) => KimiConnection;
}

/** Owns local Kimi processes and maps ACP public events to SelfMe's execution contracts. */
export class KimiClient extends EventEmitter implements AgentClient {
  readonly executionCapabilities = executionCapabilities.kimi;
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
    private options: KimiClientOptions,
  ) {
    super();
    const key = "kimi.bridgeName";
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
      this.options.store.preference("kimi.session." + nativeId(id)),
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
    this.options.store.putPreference("kimi.session." + nativeId(s.id), {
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
  private appendReply(s: Session, sessionId: string, delta: string) {
    if (!s.turn || !delta) return;
    if (sessionId !== s.nativeId) {
      const id = `kimi-child-message:${sessionId}`;
      const previous = object(s.turn.items.get(id));
      const output = text(object(previous.native).text) + delta;
      this.emitItem(s, {
        id,
        type: "mcpToolCall",
        status: "inProgress",
        server: "Kimi Code",
        tool: "子智能体输出",
        arguments: { sessionId },
        summary: "子智能体输出",
        result: { content: [{ type: "text", text: output }] },
        native: { sessionId, parentSessionId: s.nativeId, text: output },
      });
      return;
    }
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
  }
  private flushMessage(s: Session, sessionId = s.nativeId, turnEnded = false) {
    const tail = s.turn?.replies.get(sessionId)?.endMessage(turnEnded);
    if (tail) this.appendReply(s, sessionId, tail);
    if (sessionId !== s.nativeId) return;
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
    for (const sessionId of s.turn.replies.keys())
      this.flushMessage(s, sessionId, true);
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
      return Promise.reject(new Error("Kimi Code 请求已失效。"));
    const id = `kimi-request:${randomUUID()}`;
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
    if (!p) throw new Error("Kimi Code 请求已失效。");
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
  private nativeMode(s: Session) {
    return (
      text(object(s.data.modes).currentModeId) ||
      text(this.modelOption(s, "mode")?.currentValue) ||
      "default"
    );
  }
  private mode(s: Session) {
    return text(s.data.selfmeMode) || this.nativeMode(s);
  }
  private async setOption(s: Session, configId: string, value: string) {
    const result = await s.rpc.request<Value>("session/set_config_option", {
      sessionId: s.nativeId,
      configId,
      value,
    });
    if (Array.isArray(result.configOptions))
      s.data.configOptions = result.configOptions;
    return result;
  }
  private policy(s: Session) {
    return {
      toolId: "kimi",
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
    if (this.closing) throw new Error("Kimi Code 连接已关闭。");
    const resolved = await realpath(cwd);
    // A dedicated process isolates this client's sessions without changing native global settings.
    const args = ["acp"];
    const rpc = (
      this.options.connection ??
      ((exe, flags, dir) => new KimiConnection(exe, flags, dir))
    )(this.executable, args, resolved);
    if (this.closing) throw new Error("Kimi Code 连接已关闭。");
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
      fileChanges: new KimiFileChanges(),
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
      if (this.closing || s.closed) throw new Error("Kimi Code 连接已关闭。");
      if (
        s.init.protocolVersion !== 1 ||
        !["Kimi Code CLI", "kimi-code"].includes(
          text(object(s.init.agentInfo).name),
        )
      )
        throw new Error(
          "本机程序未返回兼容的 Kimi Code ACP 接口，请升级后重试。",
        );
      const mcp: Value[] = [];
      if (list(params.dynamicTools).length) {
        if (
          object(object(s.init.agentCapabilities).mcpCapabilities).http !== true
        )
          throw new Error(
            "当前 Kimi Code 未声明支持 HTTP MCP，无法接入 SelfMe 工具。",
          );
        const dynamic = list(params.dynamicTools).map(object);
        s.collaborationTools = registeredCollaborationTools(
          dynamic,
          `mcp__${this.bridgeName}__`,
        );
        s.bridge = new SessionMcp(
          [
            ...dynamic.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
            })),
            ACP_QUESTION_TOOL,
          ],
          (name, input) => this.ownedTool(s, name, input),
        );
        await s.bridge.start();
        if (this.closing || s.closed) throw new Error("Kimi Code 连接已关闭。");
        mcp.push(s.bridge.descriptor(this.bridgeName));
      }
      for (const [key, raw] of Object.entries(object(params.config)))
        if (key.startsWith("mcp_servers.")) {
          const c = object(raw);
          if (c.enabled === false) continue;
          const name = key.slice(12);
          if (s.bridge && name === this.bridgeName)
            throw Error("当前 MCP 服务名称与 SelfMe 会话工具冲突。");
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
          "当前 Kimi Code 未声明原生会话恢复能力，原记录保留，请升级后继续。",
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
        ...(!id
          ? {
              additionalDirectories: list(
                object(params.config)["sandbox_workspace_write.writable_roots"],
              ).filter(
                (v): v is string => typeof v === "string" && v !== resolved,
              ),
            }
          : {}),
      });

      s.nativeId = id ? nativeId(id) : text(s.data.sessionId);
      s.id = `kimi:${s.nativeId}`;
      nativeId(s.id);
      await s.bridge?.waitUntilLoaded();
      if (this.closing || s.closed) throw new Error("Kimi Code 连接已关闭。");
      s.loading = false;
      await this.configure(s, params);
      this.sessions.set(s.id, s);
      this.save(s);
      return s;
    } catch (e) {
      let missing =
        id && e instanceof KimiRequestError && e.isMissingSession(nativeId(id));
      await this.dispose(s);
      const raw = message(e);
      if (id && missing) throw new NativeSessionUnavailable("kimi", id, raw);
      if (e instanceof KimiRequestError) throw e;
      throw new Error(
        /auth|api.key|credential|login|sign.in/i.test(raw)
          ? `Kimi Code 未能加载本机认证或中转配置，请确认本机 Kimi Code 可以正常使用。\n${raw}`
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
    if (this.closing) throw new Error("Kimi Code 连接已关闭。");
    if (!cwd) {
      if (!this.scratch)
        this.scratch = await realpath(
          await mkdtemp(path.join(os.tmpdir(), "selfme-kimi-metadata-")),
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
      model_provider: "kimi",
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
      (this.readOnly(params) && this.nativeMode(s) !== "plan")
    ) {
      if (
        !list(object(s.data.modes).availableModes)
          .map(object)
          .some((m) => m.id === desiredMode)
      )
        throw new Error("当前 Kimi Code 未提供所选权限模式。");
      await s.rpc.request("session/set_mode", {
        sessionId: s.nativeId,
        modeId: desiredMode,
      });
      s.data.modes = { ...object(s.data.modes), currentModeId: desiredMode };
    }
    s.data.selfmeMode = desiredMode;
    const model = text(params.model);
    if (model && model !== this.selectedModel(s)) {
      await this.setOption(s, "model", model);
      if (this.selectedModel(s) !== model)
        throw new Error("Kimi Code 未确认采用所选模型。");
    }
    const effort =
      text(params.effort) || text(object(params.config).model_reasoning_effort);
    if (effort) {
      const option = this.modelOption(s, "thought_level");
      if (!option || !this.optionValues(option).some((v) => v.value === effort))
        throw new Error("当前 Kimi Code 未声明支持所选思考模式。");
      if (option.currentValue !== effort)
        await this.setOption(s, text(option.id), effort);
      if (this.modelOption(s, "thought_level")?.currentValue !== effort)
        throw new Error("Kimi Code 未确认采用所选思考模式。");
    }
    if (params.serviceTier && params.serviceTier !== "default")
      throw new Error("当前 Kimi Code 未声明支持所选速度模式。");
  }
  private async ownedTool(s: Session, name: string, input: unknown) {
    if (!s.turn || s.closed)
      throw new Error("SelfMe 工具所属的 Kimi Code 工作已经结束。");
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
        itemId: `kimi-question:${randomUUID()}`,
        ...args,
      });
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
    const result = object(
      await this.host(s, "item/tool/call", {
        callId: `kimi-tool:${randomUUID()}`,
        nativeItemId: nativeHostCallId(s.calls.values(), name, input, s.turn),
        tool: name,
        arguments: input,
      }),
    );
    return mcpToolResult(result.contentItems, result.success);
  }
  private async inbound(s: Session, method: string, params: Value) {
    if (!text(params.sessionId) || !s.turn || s.closed)
      throw new Error("Kimi Code 请求没有对应的活动会话。");
    if (method === "session/request_permission") {
      const call = this.scopedCall(
        s,
        text(params.sessionId),
        object(params.toolCall),
      );
      const planReview = list(params.options)
        .map(object)
        .some((o) => /^plan_/.test(text(o.optionId)));
      if (this.readOnly(s.params) && planReview)
        return { outcome: { outcome: "cancelled" } };
      if (
        list(params.options)
          .map(object)
          .some((o) => /^q0_opt_/.test(text(o.optionId)))
      ) {
        const choices = list(params.options)
          .map(object)
          .filter((o) => /^q0_opt_/.test(text(o.optionId)));
        const response = object(
          await this.host(s, "item/tool/requestUserInput", {
            itemId: call.toolCallId,
            questions: [
              {
                id: "q0",
                header: "Kimi Code",
                question: text(call.title) || "请选择",
                isOther: false,
                options: choices.map((o) => ({
                  label: text(o.name),
                  description: "",
                })),
              },
            ],
          }),
        );
        const answer = list(object(object(response.answers).q0).answers)[0];
        const chosen = choices.find((o) => o.name === answer);
        return chosen
          ? { outcome: { outcome: "selected", optionId: chosen.optionId } }
          : { outcome: { outcome: "cancelled" } };
      }
      noteNativePermission(s.turn, call);
      const nativeOptions = list(params.options).map(object);
      const options = nativeOptions.filter(
        (o) => typeof o.optionId === "string" && typeof o.name === "string",
      );
      const name =
        text(object(object(call._meta)["kimi-code"]).toolName) ||
        text(call.name) ||
        text(call.title);
      const conversationTool = [
        DISCUSSION_TOOL_NAME,
        PERSONAL_MEMORY_TOOL_NAME,
        EVOLUTION_INTENT_TOOL_NAME,
      ].find((tool) => name === `mcp__${this.bridgeName}__${tool}`);
      const id = text(call.toolCallId);
      const observed = s.calls.get(id);
      // Kimi can send just a title and call ID in the permission envelope.
      // Require the preceding ACP call in the same native turn to agree.
      const collaborationCall =
        s.turn.collaborationCalls.consume(id, bridgeCallName(call)) &&
        observed &&
        ["pending", "in_progress", "running", "inProgress"].includes(
          text(observed.status),
        ) &&
        (call.rawInput === undefined ||
          isDeepStrictEqual(call.rawInput, observed.rawInput));
      if (
        params.sessionId === s.nativeId &&
        s.bridge &&
        this.sessions.get(s.id) === s &&
        !s.controller.signal.aborted &&
        !planReview &&
        (!call.kind || call.kind === "other") &&
        (collaborationCall ||
          (conversationTool &&
            list(s.params.dynamicTools).some(
              (tool) => object(tool).name === conversationTool,
            )))
      ) {
        // Only the bridge invocation is admitted. Runtime still checks the
        // active task, assignment scope, source evidence and existing policy.
        const once = options.find(
          (option) =>
            option.kind === "allow_once" &&
            (!collaborationCall || option.optionId === "approve_once"),
        );
        // Reject ambiguous IDs even when a duplicate lacks a display label.
        if (
          once &&
          nativeOptions.filter((o) => o.optionId === once.optionId).length === 1
        )
          return { outcome: { outcome: "selected", optionId: once.optionId } };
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
                    ? ["approve_always", "approve_for_session"].includes(
                        text(o.optionId),
                      )
                      ? "session"
                      : "persistent"
                    : "decline",
              label: text(o.name),
              detail: text(o.name),
              nativeOptionId: text(o.optionId),
            },
            "Kimi Code",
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
          reason: planReview ? "按这份计划继续？" : call.title,
          nativeCall: call,
          toolName:
            text(object(object(call._meta)["kimi-code"]).toolName) ||
            text(call.name) ||
            text(call.title),
          source: "Kimi Code",
          cwd: s.cwd,
          detail: planReview
            ? list(call.content)
                .map(object)
                .map((c) =>
                  c.type === "content"
                    ? text(object(c.content).text)
                    : text(c.text),
                )
                .filter(Boolean)
                .join("\n\n")
            : JSON.stringify(call, null, 2),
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
      (text(object(object(params._meta)["kimi-code"]).toolName) ===
        "AskUserQuestion" ||
        text(s.calls.get(text(params.toolCallId))?.title) === "AskUserQuestion")
    ) {
      const properties = Object.entries(
        object(object(params.requestedSchema).properties),
      );
      if (!properties.length || properties.length > 12)
        throw new Error("Kimi Code 提问格式无效。");
      const questions = properties.map(([key, raw]) => {
        const field = object(raw),
          multiple = field.type === "array";
        const choices = list(
          multiple ? object(field.items).anyOf : field.oneOf,
        ).map(object);
        if (!choices.length || choices.some((c) => typeof c.const !== "string"))
          throw new Error("Kimi Code 提问选项无效。");
        return {
          id: key,
          header: text(field.title) || "Kimi Code",
          question:
            text(params.message) ||
            text(field.description) ||
            text(field.title),
          multiSelect: multiple,
          isOther: false,
          options: choices.map((c) => ({
            label: text(c.const),
            description: text(c.description),
          })),
        };
      });
      const response = object(
        await this.host(s, "item/tool/requestUserInput", {
          itemId: text(params.toolCallId) || `kimi-question:${randomUUID()}`,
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
    const sessionId = text(params.sessionId);
    const child = sessionId !== s.nativeId;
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
    if (update.sessionUpdate === "agent_message_chunk") {
      const delta = text(object(update.content).text);
      if (!delta) return;
      let reply = s.turn.replies.get(sessionId);
      if (!reply) {
        reply = new PublicReplyStream();
        s.turn.replies.set(sessionId, reply);
      }
      this.appendReply(s, sessionId, reply.write(delta));
    } else if (
      update.sessionUpdate === "tool_call" ||
      update.sessionUpdate === "tool_call_update"
    ) {
      this.flushMessage(s);
      if (child) this.flushMessage(s, sessionId);
      this.updateCall(s, this.scopedCall(s, sessionId, update));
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
          toolCallId: `kimi-child:${sessionId}:${text(call.toolCallId)}`,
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
    s.turn.collaborationCalls.observe(
      id,
      object(call._meta).selfmeNativeSessionId ? "" : bridgeCallName(call),
      update.sessionUpdate === "tool_call",
      call.status === "completed" ||
        call.status === "failed" ||
        call.status === "cancelled",
    );
    const diffs = list(update.content)
      .map(object)
      .filter((v) => v.type === "diff");
    if (diffs.length) call.selfmeDiffs = diffs;
    s.calls.set(id, call);
    const { item, completed } = acpActivity(call, s.cwd, "kimi", "Kimi Code");
    const observed = s.fileChanges.project(
      call,
      s.cwd,
      list(
        object(s.params.config)["sandbox_workspace_write.writable_roots"],
      ).filter((v): v is string => typeof v === "string"),
    );
    this.emitItem(s, observed || item, completed);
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
      modelProvider: "kimi",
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
    if (this.closing) throw new Error("Kimi Code 连接已关闭。");
    const p = object(raw);
    let result: unknown;
    if (method === "account/read") {
      await this.metadataSession();
      result = { account: { type: "native" }, requiresOpenaiAuth: false };
    } else if (method === "model/list") {
      const s = await this.metadataSession(undefined, [], true);
      const original = this.selectedModel(s);
      const models = this.optionValues(
        this.modelOption(s, "model") ?? {},
      ).filter((m) => text(m.value));
      const data: Value[] = [];
      try {
        for (const m of models) {
          let thinking: Value | undefined;
          if (m.value === this.selectedModel(s))
            thinking = this.modelOption(s, "thought_level");
          else if (models.length <= 12) {
            try {
              await this.setOption(s, "model", text(m.value));
            } catch (error) {
              // A catalog may include a model this session cannot select.
              // Never reuse the previous model's thinking controls for it.
              if (!(error instanceof KimiRequestError) || s.closed) throw error;
              continue;
            }
            if (m.value !== this.selectedModel(s)) continue;
            thinking = this.modelOption(s, "thought_level");
          }
          data.push({
            model: m.value,
            displayName: m.name || m.value,
            isDefault: m.value === original,
            supportsSpeed: false,
            ...(thinking
              ? {
                  reasoningEffortLabel: this.optionValues(thinking).every((e) =>
                    ["on", "off"].includes(text(e.value)),
                  )
                    ? "思考模式"
                    : "推理强度",
                  supportedReasoningEfforts: this.optionValues(thinking).map(
                    (e) => ({
                      reasoningEffort: e.value,
                      displayName:
                        e.value === "on"
                          ? "开启"
                          : e.value === "off"
                            ? "关闭"
                            : e.name || e.value,
                    }),
                  ),
                }
              : {}),
          });
        }
      } finally {
        if (!s.closed && original && original !== this.selectedModel(s))
          await this.setOption(s, "model", original);
      }
      result = { data, nextCursor: null };
    } else if (method === "config/read") {
      const s = await this.metadataSession(text(p.cwd) || undefined, [], true);
      // Resolve thinking against the requested model, never the unrelated CLI default model.
      if (text(p.model)) await this.configure(s, { model: text(p.model) });
      result = { config: this.effective(s) };
    } else if (method === "permissions/read") {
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
        throw new Error("当前 Kimi Code 未声明支持所选权限模式。");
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
        throw new Error("未找到 SelfMe 保存的 Kimi Code 会话，原记录保留。");
      if (id && this.sessions.get(id)?.turn)
        throw new Error("Kimi Code 会话仍在运行。");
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
        if (saved.schema !== 1) throw new Error("Kimi Code 会话记录不存在。");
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
      if (!s || s.closed) throw new Error("Kimi Code 会话尚未恢复。");
      if (s.turn) throw new Error("Kimi Code 已有工作正在执行。");
      await this.configure(s, {
        ...sessionDefaultsForModel(s.params, p.model),
        ...p,
      });
      await s.fileChanges.capture(
        s.cwd,
        list(
          object(s.params.config)["sandbox_workspace_write.writable_roots"],
        ).filter((v): v is string => typeof v === "string"),
      );
      if (s.closed || this.closing) throw new Error("Kimi Code 连接已关闭。");
      s.turn = {
        id: randomUUID(),
        status: "inProgress",
        items: new Map(),
        replies: new Map(),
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
                ? "Kimi Code 拒绝了这次请求。"
                : stopped && r.stopReason !== "cancelled"
                  ? "Kimi Code 已达到本轮执行上限，工作已暂停。"
                  : r.stopReason !== "end_turn" && !stopped
                    ? `Kimi Code 返回未完成状态：${String(r.stopReason)}`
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
        "Kimi Code ACP 暂不支持确认接收执行中的补充输入，将在本轮结束后继续处理。",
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
      throw new Error("当前 Kimi Code ACP 未提供可核实的 MCP 服务状态列表。");
    else throw new Error(`Kimi Code 尚不支持此宿主操作：${method}`);
    return result as T;
  }
  private async dispose(s: Session) {
    if (s.closed) return;
    s.closed = true;
    s.controller.abort();
    for (const [id, p] of this.pending)
      if (p.session === s) {
        this.pending.delete(id);
        p.reject(new Error("Kimi Code 工作已停止。"));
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
