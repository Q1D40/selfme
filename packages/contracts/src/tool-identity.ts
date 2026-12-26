/** Normalize known SelfMe MCP wrappers for presentation/correlation; this never grants permission. */
export function ownedToolName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return /^(?:(?:mcp__)?selfme(?:_[a-f0-9]{16})?__|mcp_selfme_)?(selfme_[a-z][a-z0-9_]*)(?:\s+\(selfme(?: MCP Server)?\))?$/.exec(
    value.trim(),
  )?.[1];
}

/** Bare names can also belong to external MCP servers. Only use qualified
 * names for attribution when the caller does not own the server identity. */
export function wrappedSelfMeTool(value: unknown): boolean {
  const tool = ownedToolName(value);
  return !!tool && typeof value === "string" && tool !== value.trim();
}

/** Exclude duplicate code envelopes from memory, without hiding mixed or external work. */
export function isSelfMeBridge(tool: unknown, code: unknown) {
  if (
    tool !== "run_code" ||
    typeof code !== "string" ||
    !code.includes("selfme_")
  )
    return false;
  const calls = [...code.matchAll(/\btools\s*\.\s*([\w$]+)\s*\(/g)];
  return (
    calls.length > 0 &&
    calls.every((call) =>
      /^selfme_(?:creation|capability_read|context_\w+|agents?_\w+|personal_memory|discussions)$/.test(
        ownedToolName(call[1]) ?? "",
      ),
    ) &&
    !/\btools\s*\[|\b(?:fetch|require|import)\s*\(/.test(code)
  );
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Public execution evidence excludes bookkeeping and ACP child replies
 * rendered as MCP events. Inspect protocol identities, never output text. */
export function isInternalActivity(details: Record<string, unknown>): boolean {
  const native = fields(details.native);
  const input = fields(details.arguments);
  const meta = fields(native._meta);
  if (
    typeof native.parentSessionId === "string" &&
    typeof native.sessionId === "string" &&
    typeof native.text === "string"
  )
    return true;
  if (isSelfMeBridge(details.tool, input.code)) return true;
  if (isSelfMeExecutionActivity(details)) return false;
  const ownedServer =
    !details.namespace &&
    (!details.server ||
      (typeof details.server === "string" &&
        /^selfme(?:_[a-f0-9]{16})?$/.test(details.server)));
  const names = [
    details.tool,
    native.toolName,
    native.name,
    native.title,
    input.tool_name,
    fields(native.rawInput).tool_name,
    fields(meta.qwen).toolName,
    fields(meta["qwen-code"]).toolName,
    fields(meta["kimi-code"]).toolName,
    fields(meta.grok).toolName,
    fields(meta.minimax).toolName,
    fields(meta.antigravity).toolName,
  ];
  return names.some(
    (name) => wrappedSelfMeTool(name) || (ownedServer && !!ownedToolName(name)),
  );
}

/** A protocol's UseTool envelope is one inner call, not a second browser action. */
export function nativeToolInput(input: unknown, tool: string): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const value = input as Record<string, unknown>;
  const inner = value.tool_input;
  return ownedToolName(value.tool_name) === ownedToolName(tool) &&
    !!ownedToolName(tool) &&
    inner &&
    typeof inner === "object" &&
    !Array.isArray(inner)
    ? inner
    : input;
}

/** Eligibility of a recorded executor observation; it does not grant a new action or prove task success. */
export function isSelfMeExecutionActivity(details: Record<string, unknown>) {
  if (
    ownedToolName(details.tool) === "selfme_web" &&
    details.source === "selfme.web"
  ) {
    if (!Array.isArray(details.contentItems) || details.status !== "completed")
      return false;
    try {
      const page = JSON.parse(details.contentItems[0]?.text ?? "null");
      return (
        page?.sourceKind === "page" &&
        page.status === "read" &&
        page.httpStatus >= 200 &&
        page.httpStatus < 300 &&
        typeof page.snapshot === "string" &&
        !!page.snapshot.trim()
      );
    } catch {
      return false;
    }
  }
  return (
    ownedToolName(details.tool) === "selfme_browser" &&
    details.source === "selfme.browser"
  );
}
