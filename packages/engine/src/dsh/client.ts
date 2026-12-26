import { executionCapabilities } from "../execution-capabilities.ts";
import { mcpToolResult } from "../tool-content.ts";
import { EventEmitter } from "node:events";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, realpath, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { z } from "zod";
import type { AgentClient } from "../agent-client.ts";
import type { Store, NativeItem } from "../store.ts";
import { SessionMcp, ACP_QUESTION_TOOL } from "../acp/mcp.ts";
import { AcpFileChanges } from "../acp/file-changes.ts";
import { UncertainCodexRequest } from "../codex/rpc.ts";
import { NativeSessionUnavailable } from "../native-session.ts";
import { safeNativeMessage } from "../acp/errors.ts";
import { DshConnection, DshRequestError } from "./connection.ts";
import { DshCatalog, dshRoute, object, text, list } from "./catalog.ts";
import { DshPolicyBridge, DSH_BRIDGE_SOURCE } from "./bridge.ts";
import { dshActivity, dshFileChange } from "./activity.ts";
import { dshComputerConsent } from "../computer-consent.ts";
import { dshSurface } from "./surface.ts";

type Value = Record<string, unknown>;
interface Turn {
  nativeNumber?: number;
  id: string;
  status: string;
  items: Map<string, NativeItem>;
  reason: Value | null;
}
interface Session {
  id: string;
  nativeId: string;
  cwd: string;
  params: Value;
  effective: Value;
  ephemeral: boolean;
  closed: boolean;
  rpc: DshConnection;
  policy: DshPolicyBridge;
  bridge: SessionMcp | null;
  scratch: string;
  turn: Turn | null;
  controller: AbortController;
  calls: Map<string, Value>;
  children: Map<string, string>;
  seen: Set<string>;
  files: AcpFileChanges;
  disposal?: Promise<void>;
}
interface Saved {
  schema: 1;
  cwd: string;
  nativeId: string;
  turns: Array<{ id: string; status: string; items: NativeItem[] }>;
}
const nativeId = (id: string) => {
  if (!/^dsh:[0-9a-f-]{36}$/i.test(id))
    throw new Error("DeepSeek Harness 会话标识无效。");
  return id.slice(4);
};
const errorText = (e: unknown) =>
  safeNativeMessage(e instanceof Error ? e.message : String(e));
const sessionShape = (p: Value) =>
  JSON.stringify({
    model: p.model ?? null,
    effort: p.effort ?? object(p.config).model_reasoning_effort ?? null,
    mode: p.nativePermissionMode ?? null,
    readOnly: p.readOnly === true,
    config: p.config ?? {},
    tools: p.dynamicTools ?? [],
  });

/** Own native SDK sessions; ACP is used only for native metadata, never execution. */
export class DshClient extends EventEmitter implements AgentClient {
  readonly executionCapabilities = executionCapabilities.dsh;
  private sessions = new Map<string, Session>();
  private pending = new Map<
    string,
    {
      session: Session;
      nativeQuestionId?: string;
      resolve: (v: unknown) => void;
      reject: (e: Error) => void;
    }
  >();
  private catalog: DshCatalog;
  private metadata: Session | null = null;
  private metadataQueue: Promise<unknown> = Promise.resolve();
  private opening = new Set<Session>();
  private closing = false;
  private enqueues = new Map<
    string,
    { hash: string; promise: Promise<string> }
  >();
  private scratch = "";
  constructor(
    private executable: string,
    private options: { store: Store },
  ) {
    super();
    this.catalog = new DshCatalog(executable);
  }
  async connect() {
    this.closing = false;
    await this.serial(() => this.metadataSession());
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.metadataQueue.catch(() => {}).then(fn);
    this.metadataQueue = p;
    return p;
  }
  private notify(method: string, params: Value) {
    if (!this.closing) this.emit("notification", { method, params });
  }
  private saved(id: string): Partial<Saved> {
    return object(
      this.options.store.preference("dsh.session." + nativeId(id)),
    ) as Partial<Saved>;
  }
  private save(s: Session) {
    if (s.ephemeral) return;
    const turns = [...(this.saved(s.id).turns ?? [])];
    if (s.turn) {
      const value = {
          id: s.turn.id,
          status: s.turn.status,
          items: [...s.turn.items.values()],
        },
        i = turns.findIndex((t) => t.id === value.id);
      if (i < 0) turns.push(value);
      else turns[i] = value;
    }
    this.options.store.putPreference("dsh.session." + s.nativeId, {
      schema: 1,
      cwd: s.cwd,
      nativeId: s.nativeId,
      turns: turns.slice(-2),
    } satisfies Saved);
  }
  private emitItem(s: Session, item: NativeItem, complete = false) {
    if (!s.turn || s.closed) return;
    s.turn.items.set(item.id, item);
    this.notify(complete ? "item/completed" : "item/started", {
      threadId: s.id,
      turnId: s.turn!.id,
      item,
    });
  }
  private finish(s: Session, status: string, error?: string) {
    if (!s.turn) return;
    for (const item of s.turn.items.values())
      if (["inProgress", "pending"].includes(String(item.status)))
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
  private host(s: Session, method: string, params: Value) {
    if (this.closing || s.closed || !s.turn || s.controller.signal.aborted)
      return Promise.reject(new Error("DeepSeek Harness 请求已失效。"));
    const id = "dsh-request:" + randomUUID(),
      signal = s.controller.signal;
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
        nativeQuestionId: text(params.nativeRequestId) || undefined,
        resolve: (v) => {
          signal.removeEventListener("abort", abort);
          resolve(v);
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
  respond(id: string | number, value: unknown) {
    const p = this.pending.get(String(id));
    if (!p) throw new Error("DeepSeek Harness 请求已失效。");
    this.pending.delete(String(id));
    p.resolve(value);
  }
  reject(id: string | number, reason: string) {
    const p = this.pending.get(String(id));
    if (p) {
      this.pending.delete(String(id));
      p.reject(new Error(reason));
    }
  }
  private readonly(p: Value) {
    return (
      p.readOnly === true ||
      object(p.sandboxPolicy).type === "readOnly" ||
      p.nativePermissionMode === "read-only"
    );
  }
  private policy(s: Session) {
    const p = s.policy.value;
    if (!p) throw new Error("DeepSeek Harness 未返回原生权限。");
    return {
      toolId: "dsh",
      nativeMode: p.preset,
      readOnly: p.sandbox === "read-only",
      sandbox:
        p.sandbox === "read-only"
          ? { type: "readOnly" }
          : p.sandbox === "danger-full-access"
            ? { type: "dangerFullAccess" }
            : { type: "workspaceWrite", writableRoots: [s.cwd, ...p.roots] },
      approvalPolicy: p.approval === "ask" ? "on-request" : "never",
      approvalsReviewer: p.preset === "auto" ? "auto_review" : "user",
    };
  }
  private desiredMode(p: Value) {
    return this.readonly(p) ? "read-only" : text(p.nativePermissionMode);
  }
  private async configure(s: Session, p: Value) {
    const desired = this.desiredMode(p);
    // Both flags are fixed by the SDK handshake. A changed role must resume first.
    if (text(p.model) && p.model !== s.effective.model)
      throw new Error("DeepSeek Harness 会话的模型已变化，请恢复会话后重试。");
    const effort =
      text(p.effort) || text(object(p.config).model_reasoning_effort);
    if (effort && effort !== s.effective.model_reasoning_effort)
      throw new Error(
        "DeepSeek Harness 会话的推理强度已变化，请恢复会话后重试。",
      );
    if (p.serviceTier && p.serviceTier !== "default")
      throw new Error("当前 DeepSeek Harness 未声明所选速度模式。");
    const policy = await s.policy.wait();
    if (desired && desired !== policy.preset) {
      if (!policy.options.some((v) => v.value === desired))
        throw new Error("当前 DeepSeek Harness 未声明所选权限模式。");
      const r = await s.rpc.request<Value>("session/query", {
        sessionId: s.nativeId,
        contentBlocks: [{ type: "text", text: "/permission " + desired }],
      });
      if (
        r.kind !== "command" ||
        object(object(r.execution).result).kind !== "success"
      )
        throw new Error(
          text(object(object(r.execution).result).text) ||
            "DeepSeek Harness 未确认权限变更。",
        );
      await s.policy.wait((v) => v.preset === desired);
    }
    if (this.readonly(p) && (await s.policy.wait()).sandbox !== "read-only")
      throw new Error("DeepSeek Harness 未建立只读边界。");
  }
  private async open(
    cwd: string,
    params: Value,
    ephemeral: boolean,
    id?: string,
  ): Promise<Session> {
    if (this.closing) throw new Error("DeepSeek Harness 已关闭。");
    cwd = await realpath(cwd);
    const config = await this.catalog.configuration(
      cwd,
      text(params.model) || undefined,
    );
    const route = dshRoute(text(config.model), text(config.model_provider));
    const effort =
      text(params.effort) ||
      text(object(params.config).model_reasoning_effort) ||
      text(config.model_reasoning_effort);
    const sid = id ? nativeId(id) : randomUUID(),
      policy = new DshPolicyBridge(sid);
    const scratch = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-dsh-session-")),
    );
    const s = {
      id: "dsh:" + sid,
      nativeId: sid,
      cwd,
      params,
      effective: { ...config, model_reasoning_effort: effort || null },
      ephemeral,
      closed: false,
      policy,
      scratch,
      bridge: null,
      turn: null,
      controller: new AbortController(),
      calls: new Map(),
      children: new Map(),
      seen: new Set(),
      files: new AcpFileChanges("selfme.dsh.fileComparison"),
    } as unknown as Session;
    this.opening.add(s);
    try {
      await policy.start();
      const plugin = path.join(scratch, "native-status.mjs"),
        patch = path.join(scratch, "launch.json");
      await writeFile(plugin, DSH_BRIDGE_SOURCE, { mode: 0o600 });
      const entries: Value[] = [
        {
          id: "selfme-status-" + sid,
          name: plugin,
          config: {
            sessionId: sid,
            endpoint: policy.endpoint,
            token: policy.token,
          },
        },
      ];
      const tools = list(params.dynamicTools).map(object);
      const servers = new Map<string, Value>();
      for (const [key, value] of Object.entries(object(params.config))) {
        const m = /^mcp_servers\.([^.]+)(?:\.(.+))?$/.exec(key);
        if (m) {
          const row = servers.get(m[1]) ?? {};
          if (m[2]) row[m[2]] = value;
          else Object.assign(row, object(value));
          servers.set(m[1], row);
        }
      }
      if (tools.length) {
        s.bridge = new SessionMcp(
          [...tools, ACP_QUESTION_TOOL],
          (name, input) => this.ownedTool(s, name, input),
          "DeepSeek Harness 未加载 SelfMe 配套工具。",
        );
        await s.bridge.start();
        servers.set("selfme", {
          url: s.bridge.url,
          http_headers: { Authorization: "Bearer " + s.bridge.token },
        });
      }
      for (const [serverName, server] of servers) {
        if (server.enabled === false) continue;
        const url = text(server.url);
        entries.push({
          id: "selfme-mcp-" + serverName,
          name: "@deepseek-ai/dsh-mcp-client",
          config: {
            serverName,
            ...(url
              ? {
                  transport: "streamable-http",
                  url,
                  headers: object(server.http_headers),
                }
              : {
                  transport: "stdio",
                  command: server.command,
                  args: server.args ?? [],
                  env: server.env ?? {},
                  cwd,
                }),
            failOnStartupError: !serverName.startsWith("selfme_custom_"),
            toolCallTimeoutMs: 86400000,
          },
        });
      }
      await writeFile(
        patch,
        JSON.stringify([
          ...(await dshSurface(scratch, "sdk", sid)),
          { insert: entries },
        ]),
        {
          mode: 0o600,
        },
      );
      s.rpc = new DshConnection(
        this.executable,
        ["--profile", "web", "--patch", patch],
        cwd,
        {
          cwd,
          ...route,
          ...(effort ? { reasoningEffort: effort } : {}),
          approvalRequests: true,
          capabilities: { userQuestions: true },
        },
      );
      s.rpc.on("request", (r) => {
        void this.inbound(s, r.method, object(r.params))
          .then(
            (v) => s.rpc.respond(r.id, v),
            (e) => s.rpc.reject(r.id, errorText(e)),
          )
          .catch(() => {});
      });
      s.rpc.on("notification", (n) =>
        this.update(s, n.method, object(n.params)),
      );
      s.rpc.on("disconnected", (e) => {
        if (!s.closed && !this.closing) {
          if (this.metadata === s) this.emit("disconnected", e);
          this.finish(s, "interrupted", errorText(e));
          s.closed = true;
          void this.dispose(s).catch(() => {});
        }
      });
      const init = await s.rpc.connect();
      if (object(init.serverInfo).name !== "deepseek-harness-sdk-runtime")
        throw new Error("当前程序没有提供 DeepSeek Harness SDK 接口。");
      if (id) await s.rpc.request("session/resume", { sessionId: sid });
      const working = await s.rpc.request<Value>(
        "session/working-directory/get",
        { sessionId: sid },
      );
      if ((await realpath(text(working.cwd))) !== cwd)
        throw new Error("DeepSeek Harness 恢复的工作目录与本次执行不一致。");
      await policy.wait();
      await this.configure(s, params);
      if (s.bridge) await s.bridge.waitUntilLoaded(10000);
      if (!ephemeral) this.sessions.set(s.id, s);
      this.save(s);
      return s;
    } catch (error) {
      await this.dispose(s);
      if (id && error instanceof DshRequestError && error.isMissingSession(sid))
        throw new NativeSessionUnavailable("dsh", id, error.message);
      throw error;
    } finally {
      this.opening.delete(s);
    }
  }
  private async metadataSession(cwd?: string, refresh = false) {
    if (!cwd) {
      await this.catalog.open();
      if (!this.scratch)
        this.scratch = await realpath(
          await mkdtemp(path.join(os.tmpdir(), "selfme-dsh-metadata-")),
        );
      cwd = this.scratch;
    }
    if (
      !refresh &&
      this.metadata &&
      !this.metadata.closed &&
      this.metadata.cwd === cwd
    )
      return this.metadata;
    if (this.metadata) await this.dispose(this.metadata);
    this.metadata = await this.open(cwd, {}, true);
    return this.metadata;
  }
  private async ownedTool(s: Session, name: string, input: unknown) {
    if (!s.turn || s.closed)
      throw new Error("SelfMe 工具所属的 DeepSeek Harness 工作已经结束。");
    if (name === "selfme_ask_user") {
      const args = z
        .object({
          questions: z
            .array(
              z.object({
                id: z.string().min(1),
                header: z.string(),
                question: z.string().min(1),
                options: z
                  .array(
                    z.object({ label: z.string(), description: z.string() }),
                  )
                  .optional(),
                isSecret: z.boolean().optional(),
                isOther: z.boolean().optional(),
              }),
            )
            .min(1)
            .max(12),
        })
        .parse(input);
      const result = await this.host(s, "item/tool/requestUserInput", {
        itemId: "dsh-question:" + randomUUID(),
        ...args,
      });
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
    const item = {
      id: "dsh-tool:" + randomUUID(),
      type: "dynamicToolCall",
      tool: name,
      arguments: input,
      status: "inProgress",
    };
    this.emitItem(s, item);
    try {
      const result = object(
        await this.host(s, "item/tool/call", {
          callId: item.id,
          tool: name,
          arguments: input,
        }),
      );
      this.emitItem(
        s,
        {
          ...item,
          status: result.success === false ? "failed" : "completed",
          success: result.success !== false,
          contentItems: result.contentItems,
        },
        true,
      );
      return mcpToolResult(result.contentItems, result.success);
    } catch (error) {
      this.emitItem(
        s,
        { ...item, status: "failed", error: errorText(error) },
        true,
      );
      throw error;
    }
  }
  private owns(s: Session, id: string) {
    return id === s.nativeId || s.children.has(id);
  }
  private async inbound(
    s: Session,
    method: string,
    p: Value,
  ): Promise<unknown> {
    if (s.closed || !s.turn || !this.owns(s, text(p.sessionId)))
      throw new Error("DeepSeek Harness 请求不属于当前工作。");
    if (method === "approval/request") {
      if (this.readonly(s.params)) return { outcome: "rejected" };
      const response = object(
        await this.host(s, "item/tool/requestApproval", {
          itemId: text(p.callId) || "dsh-approval:" + randomUUID(),
          tool: text(p.toolName) || "操作",
          summary: text(p.reason) || text(p.toolName),
          cwd: s.cwd,
          nativeTool: { name: text(p.toolName), input: object(p.input) },
          detail: JSON.stringify(p, null, 2),
          source: "dsh.sdk",
          availableDecisions: [
            {
              nativeApproval: {
                id: "allowed-once",
                label: "仅本次",
                detail: "仅允许当前操作。",
                kind: "once",
              },
            },
            {
              nativeApproval: {
                id: "rejected",
                label: "不允许",
                detail: "拒绝当前操作。",
                kind: "decline",
              },
            },
            {
              nativeApproval: {
                id: "cancelled",
                label: "取消",
                detail: "取消当前许可请求。",
                kind: "cancel",
              },
            },
          ],
        }),
      );
      const decision = text(
        object(response.decision).nativeApproval
          ? object(object(response.decision).nativeApproval).id
          : response.decision,
      );
      return {
        outcome: ["allowed-once", "rejected", "cancelled"].includes(decision)
          ? decision
          : "cancelled",
      };
    }
    if (method === "user-question/ask") {
      const questions = list(p.questions).map(object);
      if (!questions.length || questions.length > 12)
        throw new Error("原生问题格式无效。");
      if (
        this.readonly(s.params) &&
        questions.some((q) =>
          ["approval", "plan-review"].includes(text(object(q.intent).kind)),
        )
      )
        return { cancelled: true };
      if (
        questions.some((q) => q.multiSelect === true || q.detail || q.intent)
      ) {
        const computerConsent =
          questions.length === 1 ? dshComputerConsent(questions[0]) : undefined;
        const properties: Value = Object.create(null),
          required: string[] = [];
        const ids = new Set(questions.map((q) => text(q.id))),
          otherKeys = new Map<string, string>();
        for (const q of questions) {
          const id = text(q.id),
            choices = list(q.options).map(object);
          if (!id) throw new Error("原生问题缺少标识。");
          required.push(id);
          if (
            !computerConsent &&
            list(q.options).length &&
            object(q.intent).kind !== "approval"
          ) {
            let other = id + "__other";
            while (ids.has(other)) other += "_";
            ids.add(other);
            otherKeys.set(id, other);
            properties[other] = {
              type: "string",
              title: text(q.question) + " · 补充",
            };
          }
          properties[id] = {
            title: text(q.question),
            ...(q.multiSelect
              ? {
                  type: "array",
                  items: { type: "string", enum: choices.map((c) => c.label) },
                }
              : choices.length
                ? {
                    type: "string",
                    oneOf: choices.map((c) => ({
                      const: c.label,
                      title: c.label,
                      description: c.description ?? "",
                    })),
                  }
                : { type: "string" }),
          };
        }
        const result = object(
          await this.host(s, "mcpServer/elicitation/request", {
            nativeRequestId: text(p.requestId),
            mode: "form",
            serverName: "DeepSeek Harness",
            ...(computerConsent
              ? { selfmeAgentSource: "dsh", computerConsent }
              : {}),
            message:
              questions
                .map((q) => text(q.detail))
                .filter(Boolean)
                .join("\n\n") || "需要补充信息",
            requestedSchema: { type: "object", properties, required },
          }),
        );
        if (result.action !== "accept") return { cancelled: true };
        const content = object(result.content);
        return {
          answers: questions.map((q) => {
            const v = content[text(q.id)],
              other = text(content[otherKeys.get(text(q.id)) || ""]);
            return {
              id: q.id,
              selected: Array.isArray(v)
                ? v
                : typeof v === "string" &&
                    list(q.options).some((o) => object(o).label === v)
                  ? [v]
                  : [],
              ...(typeof v === "string" &&
              !list(q.options).some((o) => object(o).label === v)
                ? { custom: v }
                : other
                  ? { custom: other }
                  : {}),
            };
          }),
        };
      }
      const result = object(
        await this.host(s, "item/tool/requestUserInput", {
          nativeRequestId: text(p.requestId),
          itemId: "dsh-question:" + text(p.requestId),
          questions: questions.map((q) => ({
            id: q.id,
            header: text(q.header) || "需要确认",
            question: q.question,
            options: list(q.options)
              .map(object)
              .map((o) => ({
                label: o.label,
                description: text(o.description),
              })),
          })),
        }),
      );
      const answers = object(result.answers);
      return {
        answers: questions.map((q) => {
          const values = list(object(answers[text(q.id)]).answers).filter(
            (v) => typeof v === "string",
          );
          const selected = values.filter((v) =>
            list(q.options).some((o) => object(o).label === v),
          );
          return {
            id: q.id,
            selected,
            ...(values.some((v) => !selected.includes(v))
              ? {
                  custom: values
                    .filter((v) => !selected.includes(v))
                    .join("\n"),
                }
              : {}),
          };
        }),
      };
    }
    throw new Error("DeepSeek Harness 尚未适配此原生请求：" + method);
  }
  private update(s: Session, method: string, p: Value) {
    if (s.closed) return;
    if (
      method === "subagent.started" &&
      this.owns(s, text(p.parentSessionId))
    ) {
      const child = text(p.childSessionId);
      s.children.set(child, text(p.parentSessionId));
      this.emitItem(s, {
        id: "dsh-child:" + child,
        type: "subAgentActivity",
        status: "inProgress",
        summary: "子智能体工作",
        source: "dsh.sdk",
        nativeSessionId: child,
        parentNativeSessionId: text(p.parentSessionId),
        result: "",
      });
      return;
    }
    if (
      method === "subagent.finished" &&
      s.children.get(text(p.childSessionId)) === text(p.parentSessionId)
    ) {
      const child = text(p.childSessionId),
        previous = s.turn?.items.get("dsh-child:" + child);
      const output = list(p.lastAssistantMessage)
        .map(object)
        .filter((c) => c.type === "text")
        .map((c) => text(c.text))
        .join("");
      if (previous)
        this.emitItem(
          s,
          {
            ...previous,
            status: p.status === "ok" ? "completed" : "failed",
            result: output || previous.result,
            native: { status: p.status, stopReason: p.stopReason },
          },
          true,
        );
      return;
    }
    if (method === "user-question.cancelled") {
      if (!this.owns(s, text(p.sessionId))) return;
      for (const [id, pending] of this.pending) {
        if (
          pending.session === s &&
          pending.nativeQuestionId === text(p.requestId)
        ) {
          this.pending.delete(id);
          pending.reject(new Error("原生问题已取消。"));
          this.notify("serverRequest/resolved", {
            threadId: s.id,
            requestId: id,
          });
        }
      }
      return;
    }
    if (method !== "session.event" || !this.owns(s, text(p.sessionId))) return;
    const event = object(p.event),
      data = object(event.data),
      owner = text(p.sessionId),
      root = owner === s.nativeId;
    if (root && event.type === "compaction/end" && data.turn === null) {
      if (text(data.compactionId) && data.error === undefined)
        this.notify("agent/contextCompacted", {
          threadId: s.id,
          id: "dsh-compaction:" + data.compactionId,
        });
      return;
    }
    if (!s.turn) return;
    const key = owner + ":" + String(event.seq);
    if (s.seen.has(key)) return;
    s.seen.add(key);
    const idPrefix = root ? "" : "child:" + owner + ":";
    if (event.type === "turn/start" && root && typeof data.turn === "number") {
      s.turn.nativeNumber = data.turn;
    } else if (
      event.type === "compaction/start" ||
      event.type === "compaction/end"
    ) {
      if (
        !root ||
        !text(data.compactionId) ||
        s.turn.nativeNumber === undefined ||
        data.turn !== s.turn.nativeNumber
      )
        return;
      const id = "dsh-compaction:" + data.compactionId;
      const prior = s.turn.items.get(id);
      const completed = event.type === "compaction/end";
      if (prior && (!completed || prior.status !== "inProgress")) return;
      const status = !completed
        ? "inProgress"
        : data.error === undefined
          ? "completed"
          : "failed";
      this.emitItem(s, { id, type: "contextCompaction", status }, completed);
    } else if (event.type === "assistant/message" && root) {
      const message = object(data.message),
        value = list(message.content)
          .map(object)
          .filter((v) => v.type === "text")
          .map((v) => text(v.text))
          .join("");
      if (value)
        this.emitItem(
          s,
          {
            id: "dsh-message:" + key,
            type: "agentMessage",
            text: value,
            status: "completed",
          },
          true,
        );
      if (data.usage)
        this.notify("thread/tokenUsage/updated", {
          threadId: s.id,
          turnId: s.turn!.id,
          tokenUsage: { last: data.usage, total: data.usage },
        });
    } else if (event.type === "assistant/message" && !root) {
      const previous = s.turn.items.get("dsh-child:" + owner);
      const output = list(object(data.message).content)
        .map(object)
        .filter((c) => c.type === "text")
        .map((c) => text(c.text))
        .join("");
      if (previous && output)
        this.emitItem(s, {
          ...previous,
          result:
            (text(previous.result) ? text(previous.result) + "\n" : "") +
            output,
        });
    } else if (event.type === "tool/call") {
      let input: unknown = data.arguments;
      try {
        input = JSON.parse(text(data.arguments));
      } catch {}
      const name = text(data.name),
        args = object(input),
        callId = idPrefix + text(data.callId),
        call = {
          toolCallId: callId,
          name,
          title: text(args.description) || name,
          kind:
            name === "bash"
              ? "execute"
              : ["write", "edit", "apply_patch"].includes(name)
                ? "edit"
                : "other",
          rawInput: input,
          status: "in_progress",
        };
      const ownNames = [
        ...list(s.params.dynamicTools)
          .map(object)
          .map((t) => text(t.name)),
        "selfme_ask_user",
      ];
      const owned =
        name.startsWith("mcp__selfme__") &&
        ownNames.includes(name.slice("mcp__selfme__".length));
      s.calls.set(callId, { ...call, selfmeEcho: owned });
      if (owned) return;
      this.emitItem(s, dshActivity(call, s.cwd));
    } else if (event.type === "tool/result") {
      const result = object(data.message),
        callId = idPrefix + text(result.toolCallId ?? result.callId),
        prior = s.calls.get(callId);
      if (!prior || prior.selfmeEcho === true) return;
      const call = {
        ...prior,
        status: result.isError ? "failed" : "completed",
        meta: data.meta,
        rawOutput: result,
        content: list(result.content).map((c) => ({
          type: "content",
          content: c,
        })),
      };
      const file =
        dshFileChange(call, s.cwd) ??
        s.files.project(
          call,
          s.cwd,
          list(
            object(s.params.config)["sandbox_workspace_write.writable_roots"],
          ).filter((v): v is string => typeof v === "string"),
        );
      this.emitItem(s, file ?? dshActivity(call, s.cwd), true);
    } else if (event.type === "turn/end" && root)
      s.turn.reason = object(data.reason);
  }
  private response(s: Session) {
    const p = this.policy(s);
    return {
      thread: {
        id: s.id,
        turns: this.saved(s.id).turns ?? [],
        status: { type: s.turn ? "active" : "idle" },
      },
      model: s.effective.model,
      // The launch route is resolved locally before opening the session.
      modelSource: "configuration",
      modelProvider: s.effective.model_provider,
      reasoningEffort: s.effective.model_reasoning_effort,
      serviceTier: null,
      ...p,
      sandboxPolicy: p.sandbox,
    };
  }
  request<T = unknown>(method: string, raw: unknown): Promise<T> {
    const fn = () => this.handle<T>(method, object(raw));
    return [
      "model/list",
      "config/read",
      "permissions/read",
      "account/read",
      "thread/start",
      "thread/resume",
    ].includes(method)
      ? this.serial(fn)
      : fn();
  }
  private async handle<T>(method: string, p: Value): Promise<T> {
    if (this.closing) throw new Error("DeepSeek Harness 已关闭。");
    let result: unknown;
    if (method === "account/read") {
      await this.metadataSession();
      result = { account: { type: "native" }, requiresOpenaiAuth: false };
    } else if (method === "model/list") result = await this.catalog.models();
    else if (method === "config/read")
      result = {
        config: await this.catalog.configuration(
          text(p.cwd) || undefined,
          text(p.model) || undefined,
        ),
      };
    else if (method === "permissions/read") {
      const s = await this.metadataSession(text(p.cwd) || undefined, true),
        value = await s.policy.wait();
      const mode =
        p.mode === "full-access"
          ? "danger-full-access"
          : p.mode === "on-request"
            ? "workspace-write"
            : p.mode === "auto-review"
              ? "auto"
              : value.preset;
      await this.configure(s, { nativePermissionMode: mode });
      result = {
        policy: this.policy(s),
        requirements: {
          allowedNativeModes: (await s.policy.wait()).options.map(
            (o) => o.value,
          ),
        },
      };
    } else if (method === "thread/start" || method === "thread/resume") {
      const id = method === "thread/resume" ? text(p.threadId) : undefined,
        saved = id ? this.saved(id) : undefined;
      if (id && saved?.schema !== 1)
        throw new Error("SelfMe 中没有这段 DeepSeek Harness 原生会话记录。");
      const old = id ? this.sessions.get(id) : undefined;
      if (old?.turn) throw new Error("DeepSeek Harness 会话仍在运行。");
      if (old && text(p.cwd) && (await realpath(text(p.cwd))) !== old.cwd)
        throw new Error("DeepSeek Harness 恢复的工作目录与本次执行不一致。");
      if (old && !old.closed && sessionShape(old.params) === sessionShape(p)) {
        await this.configure(old, p);
        old.params = p;
        return this.response(old) as T;
      }
      if (old) await this.dispose(old);
      const s = await this.open(
        text(p.cwd) || saved?.cwd || "",
        p,
        p.ephemeral === true,
        id,
      );
      // Temporary work still needs a live binding for prompt and unsubscribe;
      // ephemeral only suppresses durable SelfMe history.
      this.sessions.set(s.id, s);
      result = this.response(s);
    } else if (method === "thread/read") {
      const s = this.sessions.get(text(p.threadId));
      if (s) result = this.response(s);
      else {
        const saved = this.saved(text(p.threadId));
        if (saved.schema !== 1)
          throw new Error("DeepSeek Harness 会话记录不存在。");
        result = {
          thread: {
            id: p.threadId,
            status: { type: "idle" },
            turns: (saved.turns ?? []).map((t) => ({
              ...t,
              status: t.status === "inProgress" ? "interrupted" : t.status,
            })),
          },
        };
      }
    } else if (method === "thread/unsubscribe") {
      const s = this.sessions.get(text(p.threadId));
      if (s) await this.dispose(s);
      result = { status: "unsubscribed" };
    } else if (method === "turn/start") {
      const s = this.sessions.get(text(p.threadId));
      if (!s || s.closed || s.turn)
        throw new Error("DeepSeek Harness 会话尚未就绪。");
      await this.configure(s, { ...s.params, ...p });
      await s.files.capture(
        s.cwd,
        list(
          object(s.params.config)["sandbox_workspace_write.writable_roots"],
        ).filter((v): v is string => typeof v === "string"),
      );
      s.turn = {
        id: randomUUID(),
        status: "inProgress",
        items: new Map(),
        reason: null,
      };
      s.calls.clear();
      s.seen.clear();
      s.controller = new AbortController();
      this.save(s);
      const turn = s.turn.id;
      this.notify("turn/started", {
        threadId: s.id,
        turn: { id: turn, status: "inProgress" },
      });
      const input = list(p.input)
          .map(object)
          .map((v) => text(v.text))
          .join("\n"),
        instructions = text(s.params.developerInstructions);
      void this.run(
        s,
        turn,
        `${instructions ? "SelfMe 工作上下文：\n" + instructions + "\n\n" : ""}${input}`,
        text(p.clientUserMessageId),
      );
      result = {
        turn: { id: turn, status: "inProgress", items: [], error: null },
      };
    } else if (method === "turn/steer") {
      const s = this.sessions.get(text(p.threadId));
      if (
        !s?.turn ||
        s.closed ||
        (p.expectedTurnId && p.expectedTurnId !== s.turn.id)
      )
        throw new Error("DeepSeek Harness 当前回合已改变，补充输入继续排队。");
      const turnId = s.turn.id;
      const accepted = await this.enqueue(
        s,
        list(p.input)
          .map(object)
          .map((v) => text(v.text))
          .join("\n"),
        text(p.clientUserMessageId),
      );
      result = {
        turnId,
        accepted: true,
        nativeMessageId: accepted,
      };
    } else if (method === "turn/interrupt") {
      const s = this.sessions.get(text(p.threadId));
      if (s) {
        s.controller.abort();
        this.finish(s, "interrupted");
        await this.dispose(s);
      }
      result = {};
    } else if (method === "mcpServerStatus/list")
      throw new Error(
        "当前 DeepSeek Harness SDK 未提供完整 MCP 服务状态列表。",
      );
    else throw new Error("DeepSeek Harness 尚未适配此宿主操作：" + method);
    return result as T;
  }
  private enqueue(
    s: Session,
    input: string,
    requestId: string,
  ): Promise<string> {
    const key = s.nativeId + ":" + (requestId || randomUUID()),
      hash = createHash("sha256").update(input).digest("hex"),
      pending = this.enqueues.get(key);
    if (pending)
      return pending.hash === hash
        ? pending.promise
        : Promise.reject(new Error("这条输入标识已用于其他内容。"));
    const operation = this.performEnqueue(s, input, requestId);
    this.enqueues.set(key, { hash, promise: operation });
    void operation
      .finally(() => {
        if (this.enqueues.get(key)?.promise === operation)
          this.enqueues.delete(key);
      })
      .catch(() => {});
    return operation;
  }
  private async performEnqueue(s: Session, input: string, requestId: string) {
    const key = "dsh.input." + s.nativeId + "." + (requestId || randomUUID()),
      hash = createHash("sha256").update(input).digest("hex"),
      saved = object(this.options.store.preference(key));
    if (saved.hash && saved.hash !== hash)
      throw new Error("这条补充标识已用于其他内容。");
    if (saved.messageId) return text(saved.messageId);
    if (saved.state === "pending")
      throw new UncertainCodexRequest(
        "DeepSeek Harness 先前的输入结果尚未核实，不能自动重发。",
      );
    this.options.store.putPreference(key, { state: "pending", hash });
    const r = await s.rpc.request<Value>("session/prompt", {
      sessionId: s.nativeId,
      contentBlocks: [{ type: "text", text: input }],
    });
    if (!text(r.messageId))
      throw new UncertainCodexRequest("DeepSeek Harness 未返回输入接收标识。");
    this.options.store.putPreference(key, {
      state: "accepted",
      hash,
      messageId: r.messageId,
    });
    return text(r.messageId);
  }
  private async run(s: Session, id: string, input: string, requestId: string) {
    try {
      await this.enqueue(s, input, requestId);
      await s.rpc.request("session/wait", { sessionId: s.nativeId }, 0);
      if (s.closed || s.turn?.id !== id) return;
      const reason = s.turn.reason,
        kind = text(reason?.kind);
      if (!reason)
        this.finish(
          s,
          "interrupted",
          "DeepSeek Harness 未返回本轮结束记录，请先核对执行状态。",
        );
      else if (kind === "error")
        this.finish(
          s,
          "failed",
          errorText(
            object(reason?.error).message || "DeepSeek Harness 执行失败。",
          ),
        );
      else if (
        [
          "aborted",
          "cancelled",
          "interrupted",
          "max-tokens",
          "blocked",
        ].includes(kind)
      )
        this.finish(
          s,
          "interrupted",
          kind === "max-tokens"
            ? "DeepSeek Harness 已达到本轮输出上限。"
            : undefined,
        );
      else if (kind === "completed") this.finish(s, "completed");
      else
        this.finish(
          s,
          "interrupted",
          `DeepSeek Harness 返回尚未识别的结束状态：${kind || "未知"}`,
        );
    } catch (e) {
      if (!s.closed && s.turn?.id === id)
        this.finish(
          s,
          e instanceof UncertainCodexRequest ? "interrupted" : "failed",
          errorText(e),
        );
    }
  }
  private dispose(s: Session): Promise<void> {
    return (s.disposal ??= this.disposeSession(s));
  }
  private async disposeSession(s: Session) {
    s.closed = true;
    s.controller.abort();
    if (this.sessions.get(s.id) === s) this.sessions.delete(s.id);
    try {
      if (s.rpc) {
        await s.rpc.request("shutdown", undefined, 10000).catch(() => {});
        await s.rpc.close();
      }
    } finally {
      await s.bridge?.close();
      await s.policy.close();
      await rm(s.scratch, { recursive: true, force: true });
    }
  }
  async close() {
    if (this.closing) return;
    this.closing = true;
    await this.metadataQueue.catch(() => {});
    await Promise.allSettled(
      [
        ...new Set([
          ...this.sessions.values(),
          ...this.opening,
          ...(this.metadata ? [this.metadata] : []),
        ]),
      ].map((s) => this.dispose(s)),
    );
    await this.catalog.close();
    this.metadata = null;
    if (this.scratch) await rm(this.scratch, { recursive: true, force: true });
    this.scratch = "";
  }
}
