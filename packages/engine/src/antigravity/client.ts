import { executionCapabilities } from "../execution-capabilities.ts";
import { sessionDefaultsForModel } from "../tool-settings.ts";
import { additionalNativePermissionMode } from "../../../contracts/src/permission-modes.ts";
import { mcpToolResult } from "../tool-content.ts";
import { EventEmitter } from "node:events";
import { isDeepStrictEqual } from "node:util";
import { approvalPresentation } from "../../../contracts/src/approval.ts";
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
import { ownedToolName } from "../../../contracts/src/tool-identity.ts";
import { z } from "zod";
import type { AgentClient } from "../agent-client.ts";
import type { Store, NativeItem } from "../store.ts";
import { AntigravityConnection } from "./connection.ts";
import { AntigravityRequestError } from "./errors.ts";
import { NativeSessionUnavailable } from "../native-session.ts";
import { AntigravityMcp, ANTIGRAVITY_QUESTION_TOOL } from "./mcp.ts";
import {
  antigravityWorkspaceScope,
  AntigravityWorkspaceAuthority,
  AntigravityWorkspaceConsentRequired,
} from "./workspace.ts";

type Value = Record<string, unknown>;
// Only startup-only capabilities require replacing an idle native process.
const nativeSessionShape = (params: Value) =>
  JSON.stringify({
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
const threadPrefix = "antigravity:";
function nativeId(id: string) {
  const value = id.slice(threadPrefix.length);
  if (!id.startsWith(threadPrefix) || !/^[a-zA-Z0-9_-]{1,256}$/.test(value))
    throw new Error("Antigravity CLI 会话标识无效。");
  return value;
}
function selectOptions(option?: Value) {
  return list(option?.options)
    .map(object)
    .flatMap((entry) =>
      Array.isArray(entry.options) ? entry.options.map(object) : [entry],
    );
}
// SelfMe represents the standard speed as "default". Keep all other ACP IDs intact.
function speedId(value: string) {
  return value === "standard" ? "default" : value;
}
function normalizeCall(call: Value, bridgeName?: string): Value {
  const input = object(call.rawInput);
  const prefix = bridgeName ? `mcp_${bridgeName}_` : "";
  const name = text(call.name);
  // The ACP transport can wrap a bridge call in call_mcp_tool. A display
  // title or a matching tool name alone is never proof of bridge ownership.
  if (name === "call_mcp_tool" && bridgeName) {
    const envelope = call.rawInput ?? call.args;
    const { ServerName, ToolName, Arguments } = object(envelope);
    const mcp = object(object(object(call._meta).antigravity).mcp);
    if (
      ServerName !== bridgeName ||
      !ToolName ||
      ownedToolName(ToolName) !== ToolName ||
      !Arguments ||
      typeof Arguments !== "object" ||
      Array.isArray(Arguments) ||
      (call.args !== undefined && !isDeepStrictEqual(envelope, call.args)) ||
      [mcp.serverName, mcp.server_name].some(
        (v) => v !== undefined && v !== ServerName,
      ) ||
      [mcp.toolName, mcp.tool_name].some(
        (v) => v !== undefined && v !== ToolName,
      )
    )
      return call;
    return { ...call, name: `mcp__selfme__${ToolName}`, rawInput: Arguments };
  }
  const owned =
    prefix &&
    name.startsWith(prefix) &&
    ownedToolName(name.slice(prefix.length));
  if (owned) {
    const { toolSummary: _summary, ...arguments_ } = input;
    return { ...call, name: `mcp__selfme__${owned}`, rawInput: arguments_ };
  }
  if (call.kind === "execute" && typeof input.CommandLine === "string")
    return { ...call, rawInput: { ...input, command: input.CommandLine } };
  return call;
}
interface Turn {
  id: string;
  status: string;
  items: Map<string, NativeItem>;
  revision: number;
  firstResult?: PromptOutcome;
}
type PromptOutcome = { result: Value } | { error: unknown };
interface Session {
  id: string;
  nativeId: string;
  cwd: string;
  params: Value;
  rpc: AntigravityConnection;
  data: Value;
  init: Value;
  ephemeral: boolean;
  closed: boolean;
  turn: Turn | null;
  messageId: string;
  messageText: string;
  calls: Map<string, Value>;
  bridge: AntigravityMcp | null;
  loading: boolean;
  controller: AbortController;
}
interface Saved {
  schema: 1;
  cwd: string;
  nativeId: string;
  turns: Array<{ id: string; status: string; items: NativeItem[] }>;
}
export interface AntigravityClientOptions {
  store: Store;
  managedWorkspaceRoot?: string;
  workspaceOrigin?: (cwd: string) => string | undefined;
  approvedWorkspaces?: Map<string, string>;
  connection?: (
    executable: string,
    args: string[],
    cwd: string,
  ) => AntigravityConnection;
}

/** Owns local Antigravity processes and maps ACP public events to SelfMe's execution contracts. */
export class AntigravityClient extends EventEmitter implements AgentClient {
  readonly executionCapabilities = executionCapabilities.antigravity;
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
  private workspaceAuthority: AntigravityWorkspaceAuthority;
  constructor(
    private executable: string,
    private options: AntigravityClientOptions,
  ) {
    super();
    const key = "antigravity.bridgeName";
    const existingName = text(options.store.preference(key));
    this.bridgeName = /^selfme_[a-f0-9]{16}$/.test(existingName)
      ? existingName
      : `selfme_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    if (this.bridgeName !== existingName)
      options.store.putPreference(key, this.bridgeName);
    this.workspaceAuthority = new AntigravityWorkspaceAuthority(
      options.managedWorkspaceRoot,
      options.approvedWorkspaces,
      options.workspaceOrigin,
    );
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
      this.options.store.preference("antigravity.session." + nativeId(id)),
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
    this.options.store.putPreference("antigravity.session." + nativeId(s.id), {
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
    s.controller.abort();
    this.notify("turn/completed", { threadId: s.id, turn });
  }
  private host(
    s: Session,
    method: string,
    params: Value,
    signal = s.controller.signal,
  ) {
    if (this.closing || s.closed || !s.turn || signal.aborted)
      return Promise.reject(new Error("Antigravity CLI 请求已失效。"));
    const id = `antigravity-request:${randomUUID()}`;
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
    if (!p) throw new Error("Antigravity CLI 请求已失效。");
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
      text(this.modelOption(s, "mode")?.currentValue) ||
      text(object(s.data.modes).currentModeId)
    );
  }
  private availableModes(s: Session) {
    const option = this.modelOption(s, "mode");
    return (
      option
        ? selectOptions(option).map((entry) => text(entry.value))
        : list(object(s.data.modes).availableModes).map((mode) =>
            text(object(mode).id),
          )
    ).filter(Boolean);
  }
  private policy(s: Session) {
    const mode = this.mode(s);
    return {
      toolId: "antigravity",
      nativeMode: mode,
      readOnly: mode === "plan",
      sandbox: { type: "externalSandbox" },
      approvalPolicy: mode === "yolo" ? "never" : "on-request",
      approvalsReviewer: mode === "auto" ? "auto_review" : "user",
    };
  }
  private async resumeNativeSession(
    s: Session,
    params: Value,
    canResume: boolean,
  ) {
    if (!canResume) return s.rpc.request<Value>("session/load", params);
    try {
      return await s.rpc.request<Value>("session/resume", params);
    } catch (error) {
      if (
        !(error instanceof AntigravityRequestError) ||
        !error.suggestsLoad(text(params.sessionId))
      )
        throw error;
      return s.rpc.request<Value>("session/load", params);
    }
  }
  private async open(
    cwd: string,
    params: Value,
    ephemeral: boolean,
    id?: string,
  ) {
    if (this.closing) throw new Error("Antigravity CLI 连接已关闭。");
    const scope = await antigravityWorkspaceScope(
      cwd,
      list(
        object(params.config)["sandbox_workspace_write.writable_roots"],
      ).filter((v): v is string => typeof v === "string"),
    );
    const resolved = scope.cwd;
    const args = ["acp", "--stdio"];
    const roots = scope.directories.filter((value) => value !== resolved);
    if (
      !ephemeral &&
      this.options.managedWorkspaceRoot &&
      !(await this.workspaceAuthority.permits(scope))
    )
      throw new AntigravityWorkspaceConsentRequired(scope);
    for (const root of roots) args.push("--add-dir", root);
    const rpc = (
      this.options.connection ??
      ((exe, flags, dir) => new AntigravityConnection(exe, flags, dir))
    )(this.executable, args, resolved);
    if (this.closing) throw new Error("Antigravity CLI 连接已关闭。");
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
      if (!s.closed && !this.closing && !s.ephemeral)
        this.emit("disconnected", e);
      void this.dispose(s);
    });
    try {
      s.init = await rpc.connect();
      if (this.closing || s.closed)
        throw new Error("Antigravity CLI 连接已关闭。");
      if (
        s.init.protocolVersion !== 1 ||
        !/^antigravity(?: acp server| cli|-cli)?$/i.test(
          text(object(s.init.agentInfo).name),
        )
      )
        throw new Error(
          "本机程序未返回兼容的 Antigravity CLI ACP 接口，请升级后重试。",
        );
      const mcp: Value[] = [];
      if (list(params.dynamicTools).length) {
        // agy 1.5 accepts HTTP servers in session parameters without advertising mcpCapabilities.
        if (
          object(object(s.init.agentCapabilities).mcpCapabilities).http ===
          false
        )
          throw new Error(
            "当前 Antigravity CLI 未声明支持 HTTP MCP，无法接入 SelfMe 工具。",
          );
        s.bridge = new AntigravityMcp(
          [
            ...list(params.dynamicTools)
              .map(object)
              .map((t) => ({
                name: t.name,
                description: t.description,
                inputSchema: t.inputSchema,
              })),
            ANTIGRAVITY_QUESTION_TOOL,
          ],
          (name, input) => this.ownedTool(s, name, input),
        );
        await s.bridge.start();
        if (this.closing || s.closed)
          throw new Error("Antigravity CLI 连接已关闭。");
        mcp.push(s.bridge.descriptor(this.bridgeName));
      }
      for (const [key, raw] of Object.entries(object(params.config)))
        if (key.startsWith("mcp_servers.")) {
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
      const capabilities = object(s.init.agentCapabilities);
      const sessionCapabilities = object(capabilities.sessionCapabilities);
      const canResume = !!sessionCapabilities.resume;
      if (id && !canResume && capabilities.loadSession !== true)
        throw new Error(
          "当前 Antigravity CLI 未声明原生会话恢复能力，原记录保留，请升级后继续。",
        );
      const nativeParams = { cwd: resolved, mcpServers: mcp };
      s.data = id
        ? await this.resumeNativeSession(
            s,
            { ...nativeParams, sessionId: nativeId(id) },
            canResume,
          )
        : await s.rpc.request<Value>("session/new", nativeParams);
      if (id && s.data.sessionId && s.data.sessionId !== nativeId(id))
        throw new Error("Antigravity CLI 返回了不同的原生会话，原记录保留。");
      s.nativeId = id ? nativeId(id) : text(s.data.sessionId);
      s.id = threadPrefix + s.nativeId;
      nativeId(s.id);
      await s.bridge?.waitUntilLoaded();
      if (this.closing || s.closed)
        throw new Error("Antigravity CLI 连接已关闭。");
      s.loading = false;
      await this.configure(s, params);
      this.sessions.set(s.id, s);
      this.save(s);
      return s;
    } catch (e) {
      await this.dispose(s);
      if (
        id &&
        e instanceof AntigravityRequestError &&
        e.isMissingSession(nativeId(id))
      )
        throw new NativeSessionUnavailable("antigravity", id, e.message);
      if (e instanceof AntigravityRequestError && e.authenticationRequired)
        throw new Error(
          "Antigravity CLI 需要认证。请先在终端完成本机认证，再重新检测。",
          { cause: e },
        );
      throw e;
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
    if (this.closing) throw new Error("Antigravity CLI 连接已关闭。");
    if (
      cwd &&
      this.options.managedWorkspaceRoot &&
      !(await this.workspaceAuthority.permits(
        await antigravityWorkspaceScope(cwd, roots),
      ))
    ) {
      cwd = undefined;
      roots = [];
    }
    if (!cwd) {
      if (!this.scratch)
        this.scratch = await realpath(
          await mkdtemp(path.join(os.tmpdir(), "selfme-antigravity-metadata-")),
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
      this.metadata.params.selfmeWorkspaceEpoch ===
        this.workspaceAuthority.epoch
    )
      return this.metadata;
    if (this.metadata) await this.dispose(this.metadata);
    this.metadata = await this.open(
      cwd,
      {
        selfmeRootKey: rootKey,
        selfmeWorkspaceEpoch: this.workspaceAuthority.epoch,
        config: { "sandbox_workspace_write.writable_roots": roots },
      },
      true,
    );
    return this.metadata;
  }
  private modelOption(s: Session, category: string) {
    return list(s.data.configOptions)
      .map(object)
      .find(
        (o) =>
          (o.category === category || o.id === category) && o.type === "select",
      );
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
      model_provider: "antigravity",
      model_reasoning_effort:
        text(this.modelOption(s, "thought_level")?.currentValue) || null,
      service_tier: speedId(text(this.speedOption(s)?.currentValue)) || null,
      nativePermissionMode: this.mode(s),
    };
  }
  private speedOption(s: Session) {
    return this.modelOption(s, "service_tier") ?? this.modelOption(s, "speed");
  }
  private async choose(s: Session, option: Value, value: string) {
    if (option.currentValue === value) return;
    const response = await s.rpc.request<Value>("session/set_config_option", {
      sessionId: s.nativeId,
      configId: option.id,
      value,
    });
    if (!Array.isArray(response.configOptions))
      throw new Error("Antigravity CLI 没有确认所选会话配置。");
    s.data.configOptions = response.configOptions;
    if (
      !list(s.data.configOptions)
        .map(object)
        .some((entry) => entry.id === option.id && entry.currentValue === value)
    )
      throw new Error("Antigravity CLI 没有接受所选会话配置。");
  }
  private modelCapabilities(s: Session) {
    const efforts = selectOptions(this.modelOption(s, "thought_level"))
      .filter((o) => text(o.value))
      .map((o) => ({
        reasoningEffort: text(o.value),
        displayName: text(o.name),
      }));
    const tiers = selectOptions(this.speedOption(s))
      .filter((o) => text(o.value))
      .map((o) => ({
        id: speedId(text(o.value)),
        name: text(o.name) || text(o.value),
      }));
    // The shared picker always offers Standard. Do not advertise a speed
    // switch if the ACP session has no mapped standard setting to return to.
    const supportsSpeed =
      tiers.some((o) => o.id === "default") &&
      tiers.some((o) => o.id !== "default");
    return {
      supportsSpeed,
      ...(supportsSpeed ? { serviceTiers: tiers } : {}),
      ...(efforts.length ? { supportedReasoningEfforts: efforts } : {}),
    };
  }
  private modelCatalog(s: Session) {
    // A catalogue read must never change a CLI's selected model, even in a
    // metadata session. Never infer reasoning tiers from a model name.
    const active = this.selectedModel(s);
    const legacy = list(object(s.data.models).availableModels).map(object);
    const byId = new Map(legacy.map((entry) => [text(entry.modelId), entry]));
    const options = selectOptions(this.modelOption(s, "model"));
    const values = options.length ? options : legacy;
    return {
      data: values.flatMap((entry) => {
        const id = text(entry.value) || text(entry.modelId);
        if (!id) return [];
        const same = byId.get(id);
        const meta = object(entry._meta ?? same?._meta);
        const effortIds =
          id !== active && meta.supportsReasoningEffort === true
            ? list(meta.reasoningEfforts)
                .map(
                  (e) => text(object(e).id) || text(object(e).value) || text(e),
                )
                .filter(Boolean)
            : [];
        return [
          {
            model: id,
            displayName: text(entry.name) || text(same?.name) || id,
            isDefault: id === active,
            ...(id === active
              ? this.modelCapabilities(s)
              : {
                  supportsSpeed: false,
                  ...(effortIds.length
                    ? {
                        supportedReasoningEfforts: [...new Set(effortIds)].map(
                          (reasoningEffort) => ({ reasoningEffort }),
                        ),
                      }
                    : {}),
                }),
          },
        ];
      }),
      nextCursor: null,
    };
  }
  private async configure(s: Session, params: Value) {
    const desiredMode = this.readOnly(params)
      ? "plan"
      : text(params.nativePermissionMode);
    if (desiredMode && desiredMode !== this.mode(s)) {
      if (!this.availableModes(s).includes(desiredMode))
        throw new Error("当前 Antigravity CLI 未提供所选原生权限模式。");
      const option = this.modelOption(s, "mode");
      if (option) await this.choose(s, option, desiredMode);
      else {
        await s.rpc.request("session/set_mode", {
          sessionId: s.nativeId,
          modeId: desiredMode,
        });
        s.data.modes = { ...object(s.data.modes), currentModeId: desiredMode };
      }
    }
    const model = text(params.model);
    if (model && model !== this.selectedModel(s)) {
      const option = this.modelOption(s, "model");
      if (option) await this.choose(s, option, model);
      else {
        await s.rpc.request("session/set_model", {
          sessionId: s.nativeId,
          modelId: model,
        });
        s.data.models = { ...object(s.data.models), currentModelId: model };
      }
      if (this.selectedModel(s) !== model)
        throw new Error("Antigravity CLI 未接受所选模型。");
    }
    const effort =
      text(params.effort) || text(object(params.config).model_reasoning_effort);
    if (effort) {
      const o = this.modelOption(s, "thought_level");
      if (!o || !selectOptions(o).some((v) => v.value === effort))
        throw new Error("当前 Antigravity CLI 未声明支持所选推理强度。");
      await this.choose(s, o, effort);
    }
    const speed = text(params.serviceTier);
    if (speed) {
      const option = this.speedOption(s);
      const native = selectOptions(option).find(
        (o) => speedId(text(o.value)) === speed,
      );
      if (option && native) await this.choose(s, option, text(native.value));
      else if (speed !== "default" || option)
        throw new Error("当前 Antigravity CLI 未声明支持所选速度模式。");
    }
  }
  private async ownedTool(s: Session, name: string, input: unknown) {
    if (!s.turn || s.closed)
      throw new Error("SelfMe 工具所属的 Antigravity CLI 工作已经结束。");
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
        itemId: `antigravity-question:${randomUUID()}`,
        ...args,
      });
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
    const result = object(
      await this.host(s, "item/tool/call", {
        callId: `antigravity-tool:${randomUUID()}`,
        nativeItemId: nativeHostCallId(s.calls.values(), name, input, s.turn),
        tool: name,
        arguments: input,
      }),
    );
    return mcpToolResult(result.contentItems, result.success);
  }
  private async inbound(s: Session, method: string, params: Value) {
    if (params.sessionId !== s.nativeId || !s.turn || s.closed)
      throw new Error("Antigravity CLI 请求没有对应的活动会话。");
    if (method === "session/request_permission") {
      const rawCall = object(params.toolCall);
      const call = normalizeCall(
        rawCall,
        s.bridge ? this.bridgeName : undefined,
      );
      noteNativePermission(s.turn, call);
      const meta = object(object(call._meta).antigravity);
      const mcp = object(meta.mcp);
      const name = text(call.name) || text(meta.toolName);
      const isWrapper = text(rawCall.name) === "call_mcp_tool";
      const matchesBridge =
        mcp.serverName === this.bridgeName ||
        mcp.server_name === this.bridgeName;
      // An inconsistent envelope must not fall back to stale metadata.
      const ownedName = ownedToolName(
        !isWrapper && matchesBridge
          ? (mcp.toolName ?? mcp.tool_name)
          : rawCall.name !== call.name
            ? name
            : undefined,
      );
      if (
        s.bridge &&
        ownedName &&
        (list(s.params.dynamicTools)
          .map(object)
          .some((t) => t.name === ownedName) ||
          ownedName === "selfme_ask_user")
      ) {
        const option = list(params.options)
          .map(object)
          .find((o) => o.kind === "allow_once");
        if (option)
          return {
            outcome: { outcome: "selected", optionId: option.optionId },
          };
      }
      const options = list(params.options)
        .map(object)
        .filter(
          (o) =>
            typeof o.optionId === "string" &&
            typeof o.name === "string" &&
            [
              "allow_once",
              "allow_always",
              "reject_once",
              "reject_always",
            ].includes(text(o.kind)),
        );
      if (!options.length) return { outcome: { outcome: "cancelled" } };
      const availableDecisions = options.map((o) => ({
        nativeApproval: {
          id: o.optionId,
          ...approvalPresentation(
            {
              kind:
                o.kind === "allow_once"
                  ? "once"
                  : o.kind === "allow_always"
                    ? object(o._meta).persistent === true
                      ? "persistent"
                      : "session"
                    : "decline",
              label: text(o.name),
              detail: text(o.name),
              nativeOptionId: text(o.optionId),
            },
            "Antigravity CLI",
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
          source: "Antigravity CLI",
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
    if (method === "elicitation/create") {
      const nativeQuestion =
        s.calls.get(text(params.toolCallId))?.name === "ask_question";
      const response = object(
        await this.host(s, "mcpServer/elicitation/request", {
          ...params,
          ...(nativeQuestion ? { selfmeAgentSource: "antigravity" } : {}),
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
      params.sessionId !== s.nativeId
    )
      return;
    const update = object(params.update);
    if (update.sessionUpdate === "config_option_update") {
      s.data.configOptions = update.configOptions;
      return;
    }
    if (update.sessionUpdate === "current_mode_update") {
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
    if (update.sessionUpdate === "usage_update") {
      const total = object(update.usage);
      this.notify("thread/tokenUsage/updated", {
        threadId: s.id,
        turnId: s.turn.id,
        tokenUsage: {
          ...total,
          modelContextWindow: update.size,
          used: update.used,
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
      this.updateCall(s, update);
    } else if (update.sessionUpdate === "plan") {
      this.notify("turn/plan/updated", {
        threadId: s.id,
        turnId: s.turn.id,
        plan: update.entries,
      });
    }
  }
  private updateCall(s: Session, update: Value) {
    const id = text(update.toolCallId);
    if (!id || !s.turn) return;
    const previous = s.calls.get(id) ?? {};
    const merged = { ...previous, ...update };
    const call = normalizeCall(merged, s.bridge ? this.bridgeName : undefined);
    const diffs = list(update.content)
      .map(object)
      .filter((v) => v.type === "diff")
      .map((diff) => ({ ...diff, oldText: diff.oldText ?? null }));
    if (diffs.length) call.selfmeDiffs = diffs;
    s.calls.set(id, call);
    const { item, completed } = acpActivity(
      call,
      s.cwd,
      "antigravity",
      "Antigravity CLI",
    );
    if (
      item.type === "mcpToolCall" &&
      s.bridge &&
      (merged.name !== call.name ||
        (update.name === undefined &&
          s.turn.items.get(id)?.server === "selfme")) &&
      ownedToolName(call.name)
    ) {
      item.server = "selfme";
      item.tool = ownedToolName(call.name);
    }
    if (item.type === "commandExecution") {
      const output = object(call.rawOutput);
      if (typeof output.output === "string")
        item.aggregatedOutput = output.output.replace(
          /^Created At: [^\n]*\nCompleted At: [^\n]*\nCommand exited with code [^\n]*\n\nCommand output:\r?\n/,
          "",
        );
    }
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
      modelProvider: "antigravity",
      reasoningEffort: config.model_reasoning_effort,
      serviceTier: config.service_tier,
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
  private prompt(s: Session, text: string) {
    return s.rpc.request<Value>(
      "session/prompt",
      {
        sessionId: s.nativeId,
        prompt: [{ type: "text", text }],
      },
      0,
    );
  }
  private settlePrompt(s: Session, turn: Turn, outcome: PromptOutcome) {
    if (s.closed || s.turn !== turn) return;
    if ("error" in outcome) {
      this.finish(s, "failed", message(outcome.error));
      return;
    }
    const result = outcome.result;
    if (result.usage)
      this.notify("thread/tokenUsage/updated", {
        threadId: s.id,
        turnId: turn.id,
        tokenUsage: { last: result.usage, total: result.usage },
      });
    switch (result.stopReason) {
      case "end_turn": {
        // ACP can end normally while the executor reports a transport/model
        // error as an unquoted trailing native warning in the message stream.
        const warning =
          /(?:^|\r?\n)[ \t]*⚠\uFE0F?[ \t]+(agent executor error:[ \t]*(?:generating and executing:|could not resolve model name)[^\r\n]*(?:\r?\n[ \t]*,[ \t]*(?:Status|Details):[^\r\n]*)*)\s*$/i.exec(
            s.messageText,
          ) ??
          // Match only standalone gateway diagnostics for this request.
          // A warning about a payment in the user's task is still an answer.
          /^\s*⚠\uFE0F?[ \t]+((?:账[户号]|帐户)余额不足以支付本次请求[，,]请充值后重试[。！!]?|Insufficient credits for this request[.!]?)\s*$/i.exec(
            s.messageText,
          );
        if (warning) {
          s.messageText = s.messageText.slice(0, warning.index).trimEnd();
          this.finish(s, "failed", warning[1]);
        } else this.finish(s, "completed");
        break;
      }
      case "cancelled":
        this.finish(s, "interrupted");
        break;
      case "max_tokens":
      case "max_turn_requests":
        this.finish(
          s,
          "interrupted",
          "Antigravity CLI 已达到本轮执行上限，工作已暂停。",
        );
        break;
      case "refusal":
        this.finish(s, "failed", "Antigravity CLI 拒绝了这次请求。");
        break;
      default:
        this.finish(s, "failed", "Antigravity CLI 未确认本轮已完成。");
    }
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
    if (this.closing) throw new Error("Antigravity CLI 连接已关闭。");
    const p = object(raw);
    let result: unknown;
    if (method === "workspace/prepare") {
      const scope = await antigravityWorkspaceScope(
        text(p.cwd),
        list(p.roots).filter((v): v is string => typeof v === "string"),
      );
      if (
        !this.options.managedWorkspaceRoot ||
        (await this.workspaceAuthority.permits(scope))
      )
        return { ready: true, key: scope.key } as T;
      result = { ready: false, ...this.workspaceAuthority.challenge(scope) };
    } else if (method === "workspace/respond") {
      await this.workspaceAuthority.respond(
        text(p.requestId),
        p.accept === true,
      );
      if (this.metadata) await this.dispose(this.metadata);
      this.metadata = null;
      result = {};
    } else if (method === "account/read") {
      await this.metadataSession();
      result = { account: { type: "native" }, requiresOpenaiAuth: false };
    } else if (method === "model/list") {
      result = this.modelCatalog(
        await this.metadataSession(undefined, [], true),
      );
    } else if (method === "config/read") {
      const s = await this.metadataSession(text(p.cwd) || undefined, [], true);
      if (text(p.model)) await this.configure(s, { model: text(p.model) });
      result = {
        config: this.effective(s),
        ...(!text(p.cwd) && !text(p.model)
          ? { modelCatalog: this.modelCatalog(s) }
          : {}),
      };
    } else if (method === "permissions/read") {
      const s = await this.metadataSession(
        text(p.cwd) || undefined,
        list(p.roots).filter((v): v is string => typeof v === "string"),
      );
      // A metadata-only session outside the selected workspace cannot
      // establish full-access eligibility for that workspace.
      const availableModes = this.availableModes(s).filter(
        (id) => id !== "yolo" || !text(p.cwd) || s.cwd !== this.scratch,
      );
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
        throw new Error("当前 Antigravity CLI 未提供所选权限模式。");
      const changing = mode !== this.mode(s);
      try {
        if (changing) await this.configure(s, { nativePermissionMode: mode });
        result = {
          policy: this.policy(s),
          requirements: { allowedNativeModes: availableModes },
        };
      } finally {
        if (changing) {
          if (this.metadata === s) this.metadata = null;
          await this.dispose(s);
        }
      }
    } else if (method === "thread/start" || method === "thread/resume") {
      const id = method === "thread/resume" ? text(p.threadId) : undefined;
      const saved = id ? this.saved(id) : undefined;
      if (id && saved?.schema !== 1)
        throw new Error(
          "未找到 SelfMe 保存的 Antigravity CLI 会话，原记录保留。",
        );
      if (id && this.sessions.get(id)?.turn)
        throw new Error("Antigravity CLI 会话仍在运行。");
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
        if (saved.schema !== 1)
          throw new Error("Antigravity CLI 会话记录不存在。");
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
      if (!s || s.closed) throw new Error("Antigravity CLI 会话尚未恢复。");
      if (s.turn) throw new Error("Antigravity CLI 已有工作正在执行。");
      await this.configure(s, {
        ...sessionDefaultsForModel(s.params, p.model),
        ...p,
      });
      const turn = {
        id: randomUUID(),
        status: "inProgress",
        items: new Map(),
        revision: 0,
      } as Turn;
      s.turn = turn;
      s.calls.clear();
      s.controller = new AbortController();
      this.save(s);
      const turnId = turn.id;
      this.notify("turn/started", {
        threadId: s.id,
        turn: { id: turnId, status: "inProgress" },
      });
      const instructions = text(s.params.developerInstructions);
      const context = instructions
        ? "SelfMe 工作上下文：\n" +
          instructions +
          "\n必要提问使用 selfme_ask_user 取得真实回答。\n\n"
        : "";
      const input = list(p.input)
        .map(object)
        .map((i) => text(i.text))
        .join("\n");
      const settle = (outcome: PromptOutcome) => {
        turn.firstResult = outcome;
        if (turn.revision === 0) this.settlePrompt(s, turn, outcome);
      };
      void this.prompt(s, context + input).then(
        (result) => settle({ result }),
        (error) => settle({ error }),
      );
      result = {
        turn: { id: turnId, status: "inProgress", items: [], error: null },
      };
    } else if (method === "turn/steer") {
      const s = this.sessions.get(text(p.threadId));
      const turn = s?.turn;
      if (
        !s ||
        !turn ||
        s.closed ||
        p.expectedTurnId !== turn.id ||
        turn.revision !== 0
      )
        throw new Error("当前原生回合已变化，请核对这条调整。");
      const input = list(p.input)
        .map(object)
        .map((i) => text(i.text))
        .join("\n");
      if (!input.trim()) throw new Error("补充内容不能为空。");
      // agy closes the first ACP request when another prompt joins the running exchange.
      // Only the reply to the added prompt confirms that the new input was processed.
      turn.revision = 1;
      let receipt: Value;
      try {
        receipt = await this.prompt(s, input);
      } catch (error) {
        turn.revision = 0;
        if (turn.firstResult) this.settlePrompt(s, turn, turn.firstResult);
        throw error;
      }
      const accepted =
        !s.closed &&
        s.turn === turn &&
        ["end_turn", "max_tokens", "max_turn_requests"].includes(
          text(receipt.stopReason),
        );
      this.settlePrompt(s, turn, { result: receipt });
      result = { turnId: turn.id, accepted };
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
      throw new Error(
        "当前 Antigravity CLI ACP 未提供可核实的 MCP 服务状态列表。",
      );
    else throw new Error(`Antigravity CLI 尚不支持此宿主操作：${method}`);
    return result as T;
  }
  private async dispose(s: Session) {
    if (s.closed) return;
    s.closed = true;
    s.controller.abort();
    for (const [id, p] of this.pending)
      if (p.session === s) {
        this.pending.delete(id);
        p.reject(new Error("Antigravity CLI 工作已停止。"));
      }
    await s.rpc.close();
    await s.bridge?.close();
    this.sessions.delete(s.id);
  }
  async close() {
    if (this.closing) return;
    this.closing = true;
    this.workspaceAuthority.discardPending();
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
