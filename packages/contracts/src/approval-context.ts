import { ownedToolName, nativeToolInput } from "./tool-identity.ts";
import type { PendingPrompt } from "./contracts.ts";

type Value = Record<string, unknown>;
const object = (v: unknown): Value =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Value) : {};
const text = (v: unknown) => (typeof v === "string" ? v : "");
function parsed(value: unknown): Value {
  if (typeof value !== "string") return {};
  try {
    return object(JSON.parse(value));
  } catch {
    // Older records prepend the native reason to the serialized tool call.
    const start = value.indexOf("\n{");
    if (start >= 0)
      try {
        return object(JSON.parse(value.slice(start + 1)));
      } catch {
        /* plain native text */
      }
    return {};
  }
}

/** Additional structured scope hints can narrow an approval, never create one.
 * Check every supplied path, even when the primary operation is a command. */
export function approvalScopePaths(params: Value) {
  const call = object(params.nativeCall ?? parsed(params.detail));
  const tool = object(params.nativeTool);
  const inputs = [
    params,
    call,
    call.args,
    call.rawInput,
    tool.input,
    nativeToolInput(
      tool.input ?? call.rawInput,
      text(tool.name) || text(call.name),
    ),
  ].map(object);
  const paths = inputs
    .flatMap((i) => [
      i.grantRoot,
      i.cwd,
      i.workingDirectory,
      i.file_path,
      i.filePath,
      i.path,
      i.Path,
      ...[
        ...(Array.isArray(i.locations) ? i.locations : []),
        ...(Array.isArray(i.content) ? i.content : []),
      ].map((entry) => object(entry).path),
    ])
    .map(text)
    .filter(Boolean);
  return [...new Set(paths)];
}

/** Uses structured native fields. Titles/commands are never parsed into grants. */
export function approvalContext(params: Value): {
  operation?: PendingPrompt["operation"];
  command?: string;
} {
  const tool = object(params.nativeTool);
  const call = object(params.nativeCall ?? parsed(params.detail));
  const meta = object(call._meta);
  const metadataName = Object.values(meta)
    .map(object)
    .map((v) => text(v.toolName))
    .find(Boolean);
  const name =
    text(tool.name) ||
    metadataName ||
    text(call.name) ||
    text(params.toolName) ||
    text(params.tool);
  const input = object(nativeToolInput(tool.input ?? call.rawInput, name));
  const command = text(params.command) || text(input.command);
  const urls = Array.isArray(input.urls) ? input.urls : [input.url];
  const targets = urls.filter((v): v is string => {
    if (typeof v !== "string") return false;
    try {
      return ["http:", "https:"].includes(new URL(v).protocol);
    } catch {
      return false;
    }
  });
  if (ownedToolName(name) === "selfme_web")
    return { operation: { kind: "tool", name: "selfme_web", targets } };
  if (ownedToolName(name) === "selfme_browser")
    return { operation: { kind: "tool", name: "selfme_browser", targets } };
  // Fetch has a known read operation; an arbitrary MCP name/kind isn't proof of it.
  const nativeName = name.toLowerCase().replaceAll("_", "");
  if (
    ["webfetch", "fetchurl", "webfetchtool"].includes(nativeName) &&
    targets.length &&
    targets.length === urls.length &&
    (!input.method ||
      ["GET", "HEAD"].includes(text(input.method).toUpperCase())) &&
    input.body == null &&
    input.data == null &&
    input.headers == null
  )
    return { operation: { kind: "web-read", name, targets } };
  if (command)
    return {
      command,
      operation: { kind: "command", name: name || "command", targets: [] },
    };
  const file =
    text(input.file_path) || text(input.path) || text(input.filePath);
  const fileTargets = [
    file,
    ...(Array.isArray(call.content)
      ? call.content
          .map(object)
          .filter((entry) => entry.type === "diff")
          .map((entry) => text(entry.path))
      : []),
  ].filter(Boolean);
  if (
    fileTargets.length &&
    [
      "read",
      "readfile",
      "write",
      "writefile",
      "edit",
      "editfile",
      "multiedit",
    ].includes(nativeName)
  )
    return {
      operation: { kind: "file", name, targets: [...new Set(fileTargets)] },
    };
  return name ? { operation: { kind: "tool", name, targets: [] } } : {};
}

/** Old persisted prompts can be presented with the same context without migration. */
export function promptApprovalContext(prompt: PendingPrompt) {
  if (prompt.operation)
    return { operation: prompt.operation, command: prompt.command };
  return approvalContext({ detail: prompt.detail, command: prompt.command });
}

/** Only explicitly offered once approvals of known web reads can be combined. */
export function webApprovalGroupKey(prompt: PendingPrompt): string | null {
  return prompt.kind === "command" &&
    promptApprovalContext(prompt).operation?.kind === "web-read" &&
    prompt.choices?.some((c) => c.kind === "once") &&
    prompt.choices.some((c) => c.kind === "decline")
    ? JSON.stringify([prompt.turnId, prompt.revision, prompt.source])
    : null;
}

export function approvalGroups(prompts: PendingPrompt[]): PendingPrompt[][] {
  const groups: PendingPrompt[][] = [];
  const readGroups = new Map<string, PendingPrompt[]>();
  for (const prompt of prompts) {
    const key = webApprovalGroupKey(prompt);
    if (!key) {
      groups.push([prompt]);
      continue;
    }
    let group = readGroups.get(key);
    if (!group || group.length >= 8) {
      group = [];
      readGroups.set(key, group);
      groups.push(group);
    }
    group.push(prompt);
  }
  return groups;
}
