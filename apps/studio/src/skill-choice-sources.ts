import {
  capabilityNameKey,
  isPluginSkill,
  type CapabilityEntry,
} from "../../../packages/contracts/src/capabilities.ts";

export function skillChoiceSources(
  entries: readonly CapabilityEntry[],
  tr: (text: string) => string,
  choices = entries,
): Map<string, string> {
  const groups = new Map<string, CapabilityEntry[]>();
  for (const entry of choices) {
    if (entry.section !== "skills" || entry.internal) continue;
    const name =
      entry.source || isPluginSkill(entry) ? entry.name : tr(entry.name);
    const key = capabilityNameKey(name);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const sources = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const entry of group) {
      const plugin = entry.packageId ? byId.get(entry.packageId) : undefined;
      const source = plugin
        ? plugin.source
          ? plugin.name
          : tr(plugin.name)
        : entry.publisher || (entry.source ? tr("自定义") : "SelfMe");
      sources.set(entry.id, source);
    }
  }
  return sources;
}
