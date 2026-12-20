/** Normalize known SelfMe MCP wrappers for presentation/correlation; this never grants permission. */
export function ownedToolName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return /^(?:mcp__selfme(?:_[a-f0-9]{16})?__|mcp_selfme_|selfme__)?(selfme_[a-z][a-z0-9_]*)(?:\s+\(selfme(?: MCP Server)?\))?$/.exec(
    value.trim(),
  )?.[1];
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
      /^selfme_(?:creation|capability_read|context_\w+|personal_memory|discussions)$/.test(
        ownedToolName(call[1]) ?? "",
      ),
    ) &&
    !/\btools\s*\[|\b(?:fetch|require|import)\s*\(/.test(code)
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
