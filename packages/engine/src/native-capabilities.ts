import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { NativeSkillObservation } from "../../contracts/src/capability-runtime.ts";
import type { AgentToolId } from "../../contracts/src/ui-services.ts";
const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
function localPath(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 8192 ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    return null;
  try {
    const result = value.startsWith("file:") ? fileURLToPath(value) : value;
    return path.isAbsolute(result) ? path.normalize(result) : null;
  } catch {
    return null;
  }
}
export function ownedMcpServerName(id: string, toolId: AgentToolId = "codex") {
  if (toolId !== "dsh" && toolId !== "antigravity")
    return `selfme_${id.replaceAll("-", "_")}`;
  const hash = createHash("sha256").update(id).digest("hex");
  // DeepSeek caps the namespace at 32 characters. Keep extra room for the
  // tool name in Antigravity's model-facing qualified function names.
  return toolId === "dsh"
    ? `selfme_custom_${hash.slice(0, 18)}`
    : `selfme_${hash.slice(0, 16)}`;
}

/** Inspect names from an existing public config reply; never copy auth settings. */
export function nativeMcpNames(config: unknown): string[] {
  const value = object(config),
    names = new Set(Object.keys(object(value.mcp_servers)));
  for (const key of Object.keys(value))
    if (key.startsWith("mcp_servers."))
      names.add(key.slice("mcp_servers.".length).split(".")[0]);
  return [...names]
    .filter(
      (n) =>
        n.length > 0 && n.length <= 1000 && !/[\u0000-\u001f\u007f]/.test(n),
    )
    .sort();
}
/** Only consumes metadata supplied for the requested cwd. No native files are opened. */
export function codexSkillInventory(
  value: unknown,
  cwd: string,
): NativeSkillObservation[] | null {
  const rows = object(value).data;
  if (!Array.isArray(rows)) return null;
  const row = rows
    .map(object)
    .find((r) => localPath(r.cwd) === path.normalize(cwd));
  if (!row || !Array.isArray(row.skills)) return null;
  const result: NativeSkillObservation[] = [];
  for (const item of row.skills.slice(0, 5000)) {
    const skill = object(item),
      location = localPath(skill.path);
    if (
      !location ||
      path.basename(location) !== "SKILL.md" ||
      typeof skill.name !== "string" ||
      !skill.name ||
      skill.name.length > 1000 ||
      /[\u0000-\u001f\u007f]/.test(skill.name) ||
      typeof skill.enabled !== "boolean"
    )
      continue;
    result.push({
      name: skill.name,
      description:
        typeof skill.description === "string"
          ? skill.description.slice(0, 2400)
          : "",
      path: location,
      enabled: skill.enabled,
      cwd: path.normalize(cwd),
    });
  }
  return result;
}
