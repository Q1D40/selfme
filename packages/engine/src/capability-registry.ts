import { createHash, randomUUID } from "node:crypto";
import type {
  CapabilityBinding,
  CapabilityDefinition,
  CapabilityInvocation,
  CapabilityRegistration,
  CapabilityRuntimeView,
  CapabilityScope,
  CapabilitySession,
  CapabilityAssembly,
  CapabilityAssemblyRecord,
  NativeSkillObservation,
} from "../../contracts/src/capability-runtime.ts";
import type { AgentToolId } from "../../contracts/src/ui-services.ts";
import type { CapabilityService } from "./capabilities.ts";
import type { Store, NativeItem } from "./store.ts";
import { ownedMcpServerName } from "./native-capabilities.ts";

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: unknown;
}
const now = () => new Date().toISOString();
const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
export const capabilityHash = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(value)) ?? "undefined")
    .digest("hex");
const coreId = (name: string) => `selfme:tool:${name}`;

/** Owns registration and receipts, not the CLI's native tool dispatch. */
export class CapabilityRegistry {
  readonly runtimeId = randomUUID();
  private sessions = new Map<string, CapabilitySession>();
  private closed = false;
  private unsubscribe: () => void;
  constructor(
    private store: Store,
    private capabilities: CapabilityService,
  ) {
    // A saved observation cannot make a connection live in a new process.
    store.transaction(() => {
      for (const row of store.db
        .prepare("SELECT data FROM capability_sessions WHERE state='active'")
        .all()) {
        const session = JSON.parse(String(row.data)) as CapabilitySession;
        this.endSession(session, "runtime-restarted");
      }
    });
    this.unsubscribe = capabilities.subscribe(() => this.refresh());
    this.refresh();
  }
  private saveSession(session: CapabilitySession) {
    this.store.db
      .prepare(
        "INSERT INTO capability_sessions(id,work_id,state,data) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,data=excluded.data",
      )
      .run(
        session.id,
        session.scope.workId,
        session.state,
        JSON.stringify(session),
      );
  }
  private definition(
    value: Omit<CapabilityDefinition, "revision">,
  ): CapabilityDefinition {
    const { entryId: _alias, ...identity } = value;
    const revision = capabilityHash(identity),
      existing = this.store.db
        .prepare(
          "SELECT data FROM capability_definitions WHERE id=? AND revision=?",
        )
        .get(value.id, revision);
    if (existing) return JSON.parse(String(existing.data));
    const definition = { ...value, revision };
    this.store.db
      .prepare(
        "INSERT INTO capability_definitions(id,revision,data) VALUES(?,?,?)",
      )
      .run(value.id, revision, JSON.stringify(definition));
    return definition;
  }
  private bindings(sessionId: string): CapabilityBinding[] {
    return this.store.db
      .prepare(
        "SELECT data FROM capability_bindings WHERE session_id=? ORDER BY rowid",
      )
      .all(sessionId)
      .map((r) => JSON.parse(String(r.data)) as CapabilityBinding);
  }
  private saveBinding(binding: CapabilityBinding) {
    this.store.db
      .prepare(
        "INSERT INTO capability_bindings(id,session_id,definition_id,definition_revision,data) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      )
      .run(
        binding.id,
        binding.sessionId,
        binding.definitionId,
        binding.definitionRevision,
        JSON.stringify(binding),
      );
  }
  private bind(
    session: CapabilitySession,
    definition: CapabilityDefinition,
    value: Omit<
      CapabilityBinding,
      | "id"
      | "sessionId"
      | "definitionId"
      | "definitionRevision"
      | "configurationRevision"
      | "updatedAt"
    >,
  ) {
    const binding: CapabilityBinding = {
      ...value,
      id: `binding:${capabilityHash([session.id, definition.id, definition.revision, value.interface, value.connectionHash])}`,
      sessionId: session.id,
      definitionId: definition.id,
      definitionRevision: definition.revision,
      configurationRevision: session.configurationRevision,
      updatedAt: now(),
    };
    this.saveBinding(binding);
    return binding;
  }
  current(kind: CapabilityScope["kind"], workId: string) {
    return [...this.sessions.values()].find(
      (s) =>
        s.state === "active" &&
        s.scope.kind === kind &&
        s.scope.workId === workId,
    );
  }
  open(
    scope: CapabilityScope,
    threadId: string | null,
    tools: readonly ToolDefinition[],
    options?: { reservedMcpNames: string[] },
  ): CapabilitySession {
    if (this.closed) throw Error("能力登记已关闭。");
    if (new Set(tools.map((t) => t.name)).size !== tools.length)
      throw Error("工具声明存在重名，不能建立不明确的运行绑定。");
    const toolContractHash = capabilityHash(
      [...tools].sort((a, b) => a.name.localeCompare(b.name)),
    );
    const current = this.current(scope.kind, scope.workId);
    if (
      current &&
      current.threadId === threadId &&
      current.toolContractHash === toolContractHash &&
      (!options ||
        capabilityHash(current.reservedMcpNames ?? []) ===
          capabilityHash(options.reservedMcpNames)) &&
      capabilityHash(current.scope) === capabilityHash(scope)
    )
      return structuredClone(current);
    return this.store.transaction(() => {
      if (current) this.endSession(current, "scope-changed");
      const session: CapabilitySession = {
        id: `capability-session:${randomUUID()}`,
        runtimeId: this.runtimeId,
        scope: structuredClone(scope),
        threadId,
        configurationRevision: this.capabilities.snapshot().revision,
        toolContractHash,
        state: "active",
        mcpInventory: "unknown",
        skillInventory: "unknown",
        skillRevision: 0,
        reservedMcpNames: options?.reservedMcpNames ?? [],
        createdAt: now(),
      };
      this.sessions.set(session.id, session);
      this.saveSession(session);
      for (const tool of tools) {
        const definition = this.definition({
          id: coreId(tool.name),
          kind: "tool",
          owner: "selfme",
          source: "core",
          name: tool.name,
          description: tool.description,
          version: null,
          contractHash: capabilityHash(tool.inputSchema),
        });
        this.bind(session, definition, {
          placement: "core",
          executor: "selfme",
          interface: { kind: "selfme-tool", name: tool.name },
          availability: "available",
          basis: "local",
        });
      }
      this.refreshSession(
        session,
        this.capabilities.registrations(session.scope.locale),
      );
      this.store.event(
        scope.kind === "run" ? scope.workId : null,
        "capability.session.opened",
        { sessionId: session.id, scope, threadId },
      );
      return structuredClone(session);
    });
  }
  private active(id: string): CapabilitySession {
    const session = this.sessions.get(id);
    if (
      !session ||
      session.state !== "active" ||
      session.runtimeId !== this.runtimeId
    )
      throw Error("这次能力绑定已失效，请按当前工作重新接续。");
    return session;
  }
  private refreshSession(
    session: CapabilitySession,
    registrations: CapabilityRegistration[],
  ) {
    const old = this.bindings(session.id),
      keep = new Set<string>();
    session.configurationRevision = this.capabilities.snapshot().revision;
    for (const r of registrations) {
      const definition = this.definition(r.definition),
        previous = old.find(
          (b) =>
            b.entryId === r.definition.entryId &&
            b.definitionId === definition.id &&
            b.definitionRevision === definition.revision &&
            b.connectionHash === r.connectionHash &&
            b.availability !== "expired",
        );
      // Service declarations and observations from a different thread confer no availability here.
      const service = r.interface.kind === "mcp";
      const blocked =
        !!r.definition.entryId &&
        !!session.reservedMcpNames?.includes(
          ownedMcpServerName(r.definition.entryId, session.scope.toolId),
        );
      const availability = r.disabled
        ? "disabled"
        : blocked && service
          ? "unavailable"
          : service
            ? r.connectionHash
              ? previous && previous.availability !== "disabled"
                ? previous.availability
                : "unknown"
              : "unavailable"
            : r.available
              ? "available"
              : "unavailable";
      const binding = this.bind(session, definition, {
        placement: r.placement,
        executor: r.executor,
        interface: r.interface,
        entryId: r.definition.entryId,
        ...(r.connectionHash ? { connectionHash: r.connectionHash } : {}),
        ...(previous?.lastObservation
          ? { lastObservation: previous.lastObservation }
          : {}),
        availability,
        basis: service
          ? previous && availability !== "disabled"
            ? previous.basis
            : "declaration"
          : "local",
        reason:
          blocked && service
            ? "native-server-name-conflict"
            : service && r.connectionHash && availability === "unknown"
              ? "awaiting-session-observation"
              : r.reason,
      });
      keep.add(binding.id);
    }
    const updated = this.bindings(session.id);
    for (const b of old) {
      if (b.entryId && !keep.has(b.id))
        this.saveBinding({
          ...b,
          availability: "expired",
          updatedAt: now(),
          reason: "definition-removed-or-changed",
        });
      // A connector's tool binding cannot outlive its configuration or enable state.
      if (
        ["mcp", "native-activity"].includes(b.interface.kind) &&
        b.interface.name &&
        b.placement === "cli-injected"
      ) {
        const connector = updated.find(
          (c) =>
            c.interface.kind === "mcp" &&
            !c.interface.name &&
            keep.has(c.id) &&
            c.availability !== "expired" &&
            c.definitionId === this.definitionParent(b),
        );
        if (
          !connector ||
          connector.availability !== "available" ||
          connector.connectionHash !== b.connectionHash
        )
          this.saveBinding({
            ...b,
            availability: "expired",
            updatedAt: now(),
            reason: "connection-changed",
          });
      }
      if (!b.entryId && b.interface.kind === "method") {
        const parentId = this.definitionParent(b);
        if (
          !updated.some(
            (p) =>
              p.definitionId === parentId &&
              p.entryId &&
              keep.has(p.id) &&
              p.availability === "available",
          )
        )
          this.saveBinding({
            ...b,
            availability: "expired",
            updatedAt: now(),
            reason: "method-unavailable",
          });
      }
    }
    this.saveSession(session);
  }
  private definitionParent(binding: CapabilityBinding): string | undefined {
    const row = this.store.db
      .prepare(
        "SELECT data FROM capability_definitions WHERE id=? AND revision=?",
      )
      .get(binding.definitionId, binding.definitionRevision);
    return row
      ? (JSON.parse(String(row.data)) as CapabilityDefinition).parentId
      : undefined;
  }
  refresh() {
    if (this.closed) return;
    const registrations = this.capabilities.registrations("zh-CN");
    let english: typeof registrations | undefined;
    this.store.transaction(() => {
      for (const registration of registrations)
        this.definition(registration.definition);
      for (const session of this.sessions.values())
        if (session.state === "active")
          this.refreshSession(
            session,
            session.scope.locale === "en"
              ? (english ??= this.capabilities.registrations("en"))
              : registrations,
          );
    });
  }
  /** MCP discovery is scoped to the exact session that supplied the list. */
  observeMcp(
    sessionId: string,
    servers: Array<Record<string, unknown>>,
    expectedRevision: number,
    onlyServer?: string,
  ) {
    const session = this.sessions.get(sessionId);
    if (
      !session ||
      session.state !== "active" ||
      session.configurationRevision !== expectedRevision
    )
      return;
    this.store.transaction(() => {
      const bindings = this.bindings(sessionId).filter(
          (b) =>
            !onlyServer ||
            b.interface.server === onlyServer ||
            (b.entryId &&
              ownedMcpServerName(b.entryId, session.scope.toolId) ===
                onlyServer),
        ),
        keep = new Set<string>();
      for (const b of bindings)
        if (b.interface.kind === "mcp" && b.interface.name)
          this.saveBinding({
            ...b,
            availability: "expired",
            reason: "inventory-replaced",
            updatedAt: now(),
            lastObservation: {
              available: false,
              at: now(),
              reason: "not-in-current-inventory",
            },
          });
      for (const server of servers) {
        if (typeof server.name !== "string" || !server.name) continue;
        if (onlyServer && server.name !== onlyServer) continue;
        const tools = object(server.tools),
          usable =
            (!Object.hasOwn(server, "runtimeStatus") ||
              server.runtimeStatus === "connected") &&
            !server.toolsError &&
            Object.keys(tools).length > 0,
          connector = bindings.find(
            (b) =>
              b.entryId &&
              b.connectionHash &&
              ownedMcpServerName(b.entryId, session.scope.toolId) ===
                server.name &&
              !session.reservedMcpNames?.includes(String(server.name)) &&
              b.availability !== "expired",
          );
        if (connector) {
          if (connector.availability === "disabled") continue;
          this.saveBinding({
            ...connector,
            availability: usable ? "available" : "unavailable",
            basis: "observation",
            updatedAt: now(),
            reason: usable ? undefined : "service-not-usable",
            lastObservation: { available: usable, at: now() },
          });
          keep.add(connector.id);
        }
        if (!usable) continue;
        for (const [name, metadata] of Object.entries(tools)) {
          // SDK/bridge introspection can also list the host functions already registered above.
          if (
            server.name === "selfme" &&
            server.source === "sdk" &&
            bindings.some(
              (b) =>
                b.interface.kind === "selfme-tool" && b.interface.name === name,
            )
          )
            continue;
          const m = object(metadata),
            definition = this.definition({
              id: connector
                ? `selfme:tool:${connector.definitionId}:${capabilityHash(name)}`
                : `cli:${session.scope.toolId}:mcp:${capabilityHash([server.name, name])}`,
              kind: "tool",
              owner: connector ? "selfme" : "cli",
              source: connector ? "custom" : "native",
              name,
              description:
                typeof m.description === "string"
                  ? m.description.slice(0, 2400)
                  : "",
              version: null,
              ...(connector ? { parentId: connector.definitionId } : {}),
              ...(Object.hasOwn(m, "inputSchema")
                ? { contractHash: capabilityHash(m.inputSchema) }
                : {}),
            });
          const b = this.bind(session, definition, {
            placement: connector ? "cli-injected" : "cli-native",
            executor: "cli",
            interface: { kind: "mcp", server: server.name, name },
            availability: "available",
            basis: "observation",
            lastObservation: { available: true, at: now() },
            ...(connector ? { connectionHash: connector.connectionHash } : {}),
          });
          keep.add(b.id);
        }
      }
      for (const b of bindings)
        if (
          b.entryId &&
          b.connectionHash &&
          !session.reservedMcpNames?.includes(
            ownedMcpServerName(b.entryId, session.scope.toolId),
          ) &&
          b.availability !== "disabled" &&
          b.availability !== "expired" &&
          !keep.has(b.id)
        )
          this.saveBinding({
            ...b,
            availability: "unavailable",
            basis: "observation",
            updatedAt: now(),
            reason: "service-not-in-session-inventory",
            lastObservation: {
              available: false,
              at: now(),
              reason: "service-not-in-session-inventory",
            },
          });
      session.mcpInventory = "observed";
      this.saveSession(session);
    });
  }
  observeSkills(
    sessionId: string,
    skills: NativeSkillObservation[],
    expectedRevision: number,
    expectedSkillRevision = 0,
  ) {
    const session = this.sessions.get(sessionId);
    if (
      !session ||
      session.state !== "active" ||
      session.configurationRevision !== expectedRevision ||
      (session.skillRevision ?? 0) !== expectedSkillRevision
    )
      return;
    if (skills.some((skill) => skill.cwd !== session.scope.cwd)) return;
    const owned = this.capabilities.registrations(session.scope.locale);
    this.store.transaction(() => {
      for (const b of this.bindings(sessionId))
        if (b.interface.kind === "native-skill")
          this.saveBinding({
            ...b,
            availability: "expired",
            reason: "skill-inventory-replaced",
            updatedAt: now(),
          });
      for (const skill of skills) {
        if (skill.cwd !== session.scope.cwd) continue;
        // Only SelfMe-owned sources are read to establish a content version.
        const same = owned.find((r) => r.methodSource?.path === skill.path),
          definition = this.definition({
            id: `cli:${session.scope.toolId}:skill:${capabilityHash(skill.path)}`,
            kind: "skill",
            owner: "cli",
            source: "native",
            name: skill.name,
            description: skill.description,
            version: null,
            methodSourceHash: same?.definition.methodSourceHash,
            ...(same?.definition.contentHash
              ? { contentHash: same.definition.contentHash }
              : {}),
          });
        this.bind(session, definition, {
          placement: "cli-native",
          executor: "cli",
          interface: {
            kind: "native-skill",
            name: skill.name,
            path: skill.path,
          },
          availability: skill.enabled ? "available" : "disabled",
          basis: "observation",
          lastObservation: { available: skill.enabled, at: now() },
        });
      }
      session.skillInventory = "observed";
      this.saveSession(session);
    });
  }
  invalidateSkills(toolId: AgentToolId) {
    if (this.closed) return;
    for (const session of this.sessions.values())
      if (session.scope.toolId === toolId) {
        session.skillInventory = "unknown";
        session.skillRevision = (session.skillRevision ?? 0) + 1;
        this.saveSession(session);
        for (const b of this.bindings(session.id))
          if (b.interface.kind === "native-skill")
            this.saveBinding({
              ...b,
              availability: "expired",
              reason: "native-skills-changed",
              updatedAt: now(),
            });
      }
  }
  activeSessions(toolId: AgentToolId) {
    return structuredClone(
      [...this.sessions.values()].filter((s) => s.scope.toolId === toolId),
    );
  }
  assembly(sessionId: string, query = ""): CapabilityAssembly {
    const session = this.active(sessionId),
      refs = [];
    for (const binding of this.bindings(sessionId)) {
      if (
        binding.interface.kind !== "native-skill" ||
        binding.availability !== "available"
      )
        continue;
      const row = this.store.db
        .prepare(
          "SELECT data FROM capability_definitions WHERE id=? AND revision=?",
        )
        .get(binding.definitionId, binding.definitionRevision);
      const d = row
        ? (JSON.parse(String(row.data)) as CapabilityDefinition)
        : undefined;
      if (d?.methodSourceHash && d.contentHash)
        refs.push({
          bindingId: binding.id,
          name: binding.interface.name ?? d.name,
          sourceHash: d.methodSourceHash,
          contentHash: d.contentHash,
          available: true,
        });
    }
    return this.capabilities.assemble({
      locale: session.scope.locale,
      query,
      toolId: session.scope.toolId,
      native: refs,
      reservedMcpNames: session.reservedMcpNames,
    });
  }
  recordAssembly(
    sessionId: string,
    assembly: CapabilityAssembly,
    stage: CapabilityAssemblyRecord["stage"],
  ) {
    this.active(sessionId);
    const id = `assembly:${capabilityHash([sessionId, stage, assembly.fingerprint])}`,
      value: CapabilityAssemblyRecord = { ...assembly, id, sessionId, stage },
      saved = this.store.db
        .prepare("SELECT data FROM capability_assemblies WHERE id=?")
        .get(id);
    if (saved)
      return JSON.parse(String(saved.data)) as CapabilityAssemblyRecord;
    this.store.db
      .prepare(
        "INSERT INTO capability_assemblies(id,session_id,data) VALUES(?,?,?)",
      )
      .run(id, sessionId, JSON.stringify(value));
    return value;
  }
  selectForCall(
    invocation: CapabilityInvocation,
    query: string,
    stage: "catalog" | "method-read",
  ) {
    const plan = this.assembly(invocation.sessionId, query),
      record = this.recordAssembly(invocation.sessionId, plan, stage);
    const current = this.invocation(invocation.id)!;
    this.saveInvocation({ ...current, selectionId: record.id });
    return {
      assembly: record,
      invocation: { ...current, selectionId: record.id },
    };
  }
  private saveInvocation(value: CapabilityInvocation) {
    this.store.db
      .prepare(
        "INSERT INTO capability_invocations(id,session_id,binding_id,status,data) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,data=excluded.data",
      )
      .run(
        value.id,
        value.sessionId,
        value.bindingId,
        value.status,
        JSON.stringify(value),
      );
  }
  private invocation(id: string): CapabilityInvocation | undefined {
    const row = this.store.db
      .prepare("SELECT data FROM capability_invocations WHERE id=?")
      .get(id);
    return row ? JSON.parse(String(row.data)) : undefined;
  }
  beginCall(
    sessionId: string,
    tool: string,
    turnId: string,
    callId: string,
    actorThreadId: string,
    args: unknown,
  ): CapabilityInvocation {
    const session = this.active(sessionId),
      binding = this.bindings(sessionId).find(
        (b) =>
          b.interface.kind === "selfme-tool" &&
          b.interface.name === tool &&
          b.availability === "available",
      );
    if (!binding) throw Error("当前工作没有提供这个 SelfMe 工具。");
    const id = `invocation:${capabilityHash([sessionId, turnId, actorThreadId, callId])}`;
    if (this.invocation(id))
      throw Error("这项工具调用已受理，不重复执行；请核对已有结果。");
    const invocation: CapabilityInvocation = {
      id,
      sessionId,
      bindingId: binding.id,
      definitionId: binding.definitionId,
      definitionRevision: binding.definitionRevision,
      kind: "tool",
      origin: "selfme",
      turnId,
      actorThreadId,
      callId,
      inputHash: capabilityHash(args),
      configurationRevision: session.configurationRevision,
      status: "running",
      startedAt: now(),
    };
    this.saveInvocation(invocation);
    return invocation;
  }
  completeCall(id: string, success: boolean, value: unknown) {
    if (this.closed) return;
    const invocation = this.invocation(id);
    if (!invocation || !["running", "unknown"].includes(invocation.status))
      return;
    this.saveInvocation({
      ...invocation,
      status: success ? "completed" : "failed",
      completedAt: now(),
      result: { success, hash: capabilityHash(value), verified: false },
    });
  }
  recordMethod(
    sessionId: string,
    parent: CapabilityInvocation,
    loaded: {
      id: string;
      name: string;
      version: string;
      source: string;
      sha256: string;
    },
  ) {
    const session = this.active(sessionId),
      entry = this.capabilities.get(loaded.id),
      definition = this.definition({
        id: this.capabilities.resourceDefinitionId(loaded.id, loaded.source),
        kind: "resource",
        owner: "selfme",
        source:
          entry.source || entry.packageId?.startsWith("custom-")
            ? "custom"
            : "builtin",
        name: loaded.name,
        version: loaded.version,
        description: "实际读取的方法或配套资源",
        parentId: this.capabilities.definitionId(entry),
        contentHash: loaded.sha256,
      }),
      binding = this.bind(session, definition, {
        placement: "cli-injected",
        executor: "selfme",
        interface: { kind: "method", name: loaded.id },
        availability: "available",
        basis: "local",
      });
    const invocation: CapabilityInvocation = {
      id: `method:${parent.id}`,
      sessionId,
      bindingId: binding.id,
      definitionId: definition.id,
      definitionRevision: definition.revision,
      kind: "method",
      origin: "selfme",
      turnId: parent.turnId,
      actorThreadId: parent.actorThreadId,
      callId: parent.callId,
      parentInvocationId: parent.id,
      configurationRevision: session.configurationRevision,
      ...(parent.selectionId ? { selectionId: parent.selectionId } : {}),
      status: "completed",
      startedAt: now(),
      completedAt: now(),
      result: {
        success: true,
        hash: loaded.sha256,
        source: loaded.source,
        verified: false,
      },
    };
    this.saveInvocation(invocation);
    return invocation;
  }
  observeItem(
    sessionId: string,
    turnId: string,
    item: NativeItem,
    completed: boolean,
  ) {
    const session = this.sessions.get(sessionId);
    if (!session || session.state !== "active") return;
    if (
      ![
        "mcpToolCall",
        "dynamicToolCall",
        "commandExecution",
        "fileChange",
        "webSearch",
      ].includes(item.type)
    )
      return;
    const rawTool =
        typeof item.tool === "string"
          ? item.tool
          : typeof object(item.native).tool === "string"
            ? String(object(item.native).tool)
            : item.type,
      qualified =
        item.type === "mcpToolCall"
          ? /^mcp__([A-Za-z0-9_-]+?)__(.+)$/.exec(rawTool)
          : null,
      name = qualified?.[2] ?? rawTool,
      server =
        qualified?.[1] ??
        (typeof item.server === "string" ? item.server : undefined),
      bindings = this.bindings(sessionId);
    // Host execution is recorded at the actual handler, not duplicated by CLI display events.
    if (
      (!server || server === "selfme") &&
      bindings.some(
        (b) =>
          b.interface.kind === "selfme-tool" &&
          (b.interface.name === name ||
            `mcp__selfme__${b.interface.name}` === name),
      )
    )
      return;
    const matches = bindings.filter(
      (b) =>
        b.interface.kind === "mcp" &&
        b.interface.name &&
        ((server &&
          b.interface.server === server &&
          b.interface.name === name) ||
          (!server &&
            `mcp__${b.interface.server}__${b.interface.name}` === name)),
    );
    const available = matches.filter((b) => b.availability === "available");
    // A late native receipt can still belong to an expired injected binding.
    let binding =
      available.length === 1
        ? available[0]
        : matches.length === 1
          ? matches[0]
          : undefined;
    if (!binding) {
      const owners = bindings.filter((b) => {
        if (!b.entryId || !b.connectionHash) return false;
        const owned = ownedMcpServerName(b.entryId, session.scope.toolId);
        return (
          !session.reservedMcpNames?.includes(owned) &&
          (server ? server === owned : name.startsWith(`mcp__${owned}__`))
        );
      });
      const connector = owners.length === 1 ? owners[0] : undefined,
        actualServer = connector
          ? ownedMcpServerName(connector.entryId!, session.scope.toolId)
          : server,
        actualName =
          !server && connector
            ? name.slice(`mcp__${actualServer}__`.length)
            : name;
      const definition = this.definition({
        id: connector
          ? `selfme:tool:${connector.definitionId}:${capabilityHash(actualName)}`
          : `cli:${session.scope.toolId}:activity:${capabilityHash([item.type, server, name])}`,
        kind: "tool",
        owner: connector ? "selfme" : "cli",
        source: connector ? "custom" : "native",
        name: actualName,
        ...(connector ? { parentId: connector.definitionId } : {}),
        description: "CLI 实际活动；未提供可独立调用的工具契约",
        version: null,
      });
      binding = this.bind(session, definition, {
        placement: connector ? "cli-injected" : "cli-native",
        executor: "cli",
        interface: {
          kind: "native-activity",
          name: actualName,
          ...(actualServer ? { server: actualServer } : {}),
        },
        availability:
          connector?.availability === "disabled" ? "disabled" : "unknown",
        basis: "observation",
        ...(connector ? { connectionHash: connector.connectionHash } : {}),
        reason: "activity-does-not-declare-a-callable-interface",
      });
    }
    const id = `native:${capabilityHash([sessionId, turnId, item.id])}`,
      previous = this.invocation(id);
    if (previous && previous.status !== "running") return;
    const result = object(item.result),
      failed =
        item.success === false ||
        result.isError === true ||
        item.status === "failed" ||
        !!item.error ||
        (typeof item.exitCode === "number" && item.exitCode !== 0),
      cancelled =
        item.status === "cancelled" ||
        item.status === "canceled" ||
        item.status === "interrupted",
      success =
        typeof item.success === "boolean"
          ? item.success
          : typeof item.exitCode === "number"
            ? item.exitCode === 0
            : binding.connectionHash &&
                item.type === "mcpToolCall" &&
                item.status === "completed" &&
                (Object.hasOwn(result, "structuredContent") ||
                  (Array.isArray(result.content) && result.content.length > 0))
              ? true
              : null;
    this.saveInvocation({
      id,
      sessionId,
      bindingId: previous?.bindingId ?? binding.id,
      definitionId: previous?.definitionId ?? binding.definitionId,
      definitionRevision:
        previous?.definitionRevision ?? binding.definitionRevision,
      kind: "tool",
      origin: "native",
      turnId,
      actorThreadId: session.threadId ?? "",
      callId: item.id,
      configurationRevision:
        previous?.configurationRevision ?? session.configurationRevision,
      status: completed
        ? cancelled
          ? "cancelled"
          : failed
            ? "failed"
            : "completed"
        : "running",
      startedAt: previous?.startedAt ?? now(),
      ...(completed
        ? {
            completedAt: now(),
            result: {
              success: cancelled ? false : failed ? false : success,
              hash: capabilityHash(item),
              itemId: item.id,
              verified: false as const,
            },
          }
        : {}),
    });
  }
  private endSession(session: CapabilitySession, reason: string) {
    if (session.state !== "active") return;
    session.state = "closed";
    session.closedAt = now();
    session.closeReason = reason;
    this.saveSession(session);
    this.sessions.delete(session.id);
    for (const binding of this.bindings(session.id))
      this.saveBinding({
        ...binding,
        availability: "expired",
        updatedAt: now(),
        reason,
      });
    for (const row of this.store.db
      .prepare(
        "SELECT data FROM capability_invocations WHERE session_id=? AND status='running'",
      )
      .all(session.id)) {
      const invocation = JSON.parse(String(row.data)) as CapabilityInvocation;
      this.saveInvocation({
        ...invocation,
        status: "unknown",
        result: { success: null, verified: false, reason },
      });
    }
  }
  endWork(kind: CapabilityScope["kind"], workId: string, reason: string) {
    const session = this.current(kind, workId);
    if (session) this.store.transaction(() => this.endSession(session, reason));
  }
  disconnected(toolId: AgentToolId) {
    if (this.closed) return;
    this.store.transaction(() => {
      for (const session of this.sessions.values())
        if (session.scope.toolId === toolId)
          this.endSession(session, "cli-disconnected");
    });
  }
  view(workId?: string): CapabilityRuntimeView {
    const sessions = this.store.db
        .prepare(
          `SELECT data FROM capability_sessions${workId ? " WHERE work_id=?" : ""} ORDER BY rowid`,
        )
        .all(...(workId ? [workId] : []))
        .map((r) => JSON.parse(String(r.data)) as CapabilitySession),
      ids = new Set(sessions.map((s) => s.id)),
      bindings = this.store.db
        .prepare("SELECT data FROM capability_bindings ORDER BY rowid")
        .all()
        .map((r) => JSON.parse(String(r.data)) as CapabilityBinding)
        .filter((b) => ids.has(b.sessionId)),
      versions = new Set(
        bindings.map((b) => `${b.definitionId}\0${b.definitionRevision}`),
      );
    return {
      sessions,
      bindings,
      definitions: this.store.db
        .prepare("SELECT data FROM capability_definitions ORDER BY rowid")
        .all()
        .map((r) => JSON.parse(String(r.data)) as CapabilityDefinition)
        .filter((d) => !workId || versions.has(`${d.id}\0${d.revision}`)),
      invocations: this.store.db
        .prepare("SELECT data FROM capability_invocations ORDER BY rowid")
        .all()
        .map((r) => JSON.parse(String(r.data)) as CapabilityInvocation)
        .filter((i) => ids.has(i.sessionId)),
      assemblies: this.store.db
        .prepare("SELECT data FROM capability_assemblies ORDER BY rowid")
        .all()
        .map((r) => JSON.parse(String(r.data)) as CapabilityAssemblyRecord)
        .filter((a) => ids.has(a.sessionId)),
    };
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe();
    this.store.transaction(() => {
      for (const session of this.sessions.values())
        this.endSession(session, "runtime-closed");
    });
  }
}
