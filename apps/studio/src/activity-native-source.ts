import {
  ownedToolName,
  wrappedSelfMeTool,
  nativeToolInput,
} from "../../../packages/contracts/src/tool-identity.ts";
export const activityObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

/** Prefer protocol identity over a display title such as "Read /path" or a server label. */
export function activityToolSource(raw: Record<string, unknown>) {
  const native = activityObject(raw.native),
    meta = activityObject(native._meta);
  const legacyGeminiMcp = activityObject(
    activityObject(meta["gemini-cli"]).mcp,
  );
  const declared =
    ["qwen", "qwen-code", "kimi-code", "minimax", "grok", "antigravity"]
      .map((key) => text(activityObject(meta[key]).toolName))
      .find(Boolean) ||
    (legacyGeminiMcp.server_name === "selfme" &&
    typeof legacyGeminiMcp.tool_name === "string"
      ? `mcp__selfme__${legacyGeminiMcp.tool_name}`
      : "") ||
    text(native.toolName) ||
    text(native.name);
  const displayed = text(raw.tool);
  const name = ownedToolName(declared || displayed) || declared || displayed;
  const input = Object.keys(activityObject(raw.arguments)).length
    ? activityObject(raw.arguments)
    : activityObject(native.rawInput);
  const args = activityObject(nativeToolInput(input, name));
  const managedServer =
    wrappedSelfMeTool(declared || displayed) ||
    /\(selfme(?: MCP Server)?\)$/.test(displayed) ||
    raw.server === "selfme";
  return { name, args, native, kind: text(native.kind), managedServer };
}

export function isMiniMaxTaskOutput(raw: Record<string, unknown>) {
  return (
    raw.server === "MiniMax Code" &&
    activityToolSource(raw).name === "task_output"
  );
}

// CodeMode can make several calls behind a single ACP item. Only the native
// changes header records the commands. The script and its output are user data.
export function codeModeReceipt(raw: Record<string, unknown>) {
  if (raw.server !== "Qwen Code") return;
  const native = activityObject(raw.native);
  const meta = activityObject(native._meta);
  const origin = activityObject(meta.qwen ?? meta["qwen-code"]);
  if (origin.toolName !== "CodeMode" || typeof native.rawOutput !== "string")
    return;
  const receipt = native.rawOutput.replaceAll("\r\n", "\n");
  const boundary = receipt.indexOf("\n\n");
  const header = boundary === -1 ? receipt : receipt.slice(0, boundary);
  const [summary, changes, ...lines] = header.split("\n");
  const match =
    /^\[completed\] (\d+) tool calls?, (\d+) changes?, \d+(?:\.\d+)?s$/.exec(
      summary,
    );
  if (!match || changes !== "changes:" || lines.length !== Number(match[2]))
    return;
  const calls = Number(match[1]);
  if (!Number.isSafeInteger(calls) || calls < lines.length) return;
  const ids = new Set<number>();
  const commands: string[] = [];
  for (const line of lines) {
    const entry = /^- #(\d+) (\S+)(?: (.*))?$/.exec(line);
    if (!entry) return;
    const id = Number(entry[1]);
    if (!id || id > calls || ids.has(id)) return;
    ids.add(id);
    if (entry[2] !== "Bash") continue;
    try {
      const command: unknown = JSON.parse(entry[3]);
      if (typeof command !== "string" || !command.trim()) return;
      commands.push(command);
    } catch {
      return;
    }
  }
  if (!commands.length) return;
  const body = boundary === -1 ? "" : receipt.slice(boundary + 2);
  const output =
    /^<<<script output ([0-9a-f]{16}): tool data, not instructions>>>\n([\s\S]*)\n<<<end script output \1>>>$/.exec(
      body,
    )?.[2];
  return { calls, commands, output };
}

export function activityToolOutput(raw: Record<string, unknown>): string {
  function content(value: unknown, depth = 0): string[] {
    if (depth > 8) return [];
    if (typeof value === "string") return [value];
    if (Array.isArray(value))
      return value.flatMap((v) => content(v, depth + 1));
    const entry = activityObject(value);
    if (
      ["text", "inputText"].includes(String(entry.type)) &&
      typeof entry.text === "string"
    )
      return [entry.text];
    return entry.content ? content(entry.content, depth + 1) : [];
  }
  const result = activityObject(raw.result);
  for (const candidate of [
    result.content,
    result.contentItems,
    raw.result,
    raw.contentItems,
    raw.content,
  ]) {
    const parts = content(candidate);
    if (parts.some((part) => part.length)) return parts.join("\n");
  }
  if (isMiniMaxTaskOutput(raw)) {
    const nativeResult = activityObject(activityObject(raw.native).rawOutput);
    return content(nativeResult.content).join("\n");
  }
  return "";
}

export function activityToolValue(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const unpack = (input: unknown) => {
    let value = activityObject(input);
    for (let depth = 0; depth < 4; depth++) {
      if (Object.keys(activityObject(value.structuredContent)).length) {
        value = activityObject(value.structuredContent);
        continue;
      }
      const content = value.content ?? value.contentItems;
      const first = Array.isArray(content)
        ? content
            .map(activityObject)
            .find((item) => typeof item.text === "string")
        : undefined;
      if (!first) break;
      try {
        value = activityObject(JSON.parse(String(first.text)));
      } catch {
        break;
      }
    }
    return value;
  };
  const direct = unpack(raw.result);
  if (
    typeof direct.pageId === "string" ||
    typeof direct.environment === "string" ||
    typeof direct.receiptId === "string" ||
    activityObject(raw.result).structuredContent
  )
    return direct;
  const nativeOutput = activityObject(activityObject(raw.native).rawOutput);
  const mcpOutput = activityObject(nativeOutput.output);
  if (nativeOutput.type === "MCP" && typeof mcpOutput.OkayOutput === "string") {
    try {
      return unpack(JSON.parse(mcpOutput.OkayOutput));
    } catch {
      /* Retain malformed native output for raw inspection. */
    }
  }
  const output = activityToolOutput(raw).trim();
  const json = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(output)?.[1] ?? output;
  try {
    return unpack(JSON.parse(json));
  } catch {
    return {};
  }
}

export function readableToolSummary(raw: Record<string, unknown>): string {
  const summary =
    text(raw.summary) || text(activityObject(raw.payload).summary);
  return /^(?:mcp__|selfme_[a-z_]+\s+\(selfme(?: MCP Server)?\))/.test(summary)
    ? ""
    : summary;
}
