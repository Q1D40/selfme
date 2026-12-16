import type { CapabilityEntry } from "../../../packages/contracts/src/capabilities.ts";

export type CapabilityResourceValue = NonNullable<
  CapabilityEntry["displayResources"]
>[number];
type Reference = Exclude<CapabilityResourceValue, string> & { url: string };

export type CapabilityFileLabel = { name: string; directory?: string };

export function capabilityFileLabels(
  paths: readonly string[],
): Map<string, CapabilityFileLabel> {
  const counts = new Map<string, number>();
  const files = [...new Set(paths)].map((path) => {
    const parts = path.split(/[\\/]/);
    const name = parts.pop() || path;
    const key = name.normalize("NFC").toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { path, name, key, directory: parts.join("/") };
  });
  return new Map(
    files.map(({ path, name, key, directory }) => [
      path,
      {
        name,
        directory:
          (counts.get(key) ?? 0) > 1 && directory ? directory : undefined,
      },
    ]),
  );
}

function referenceIdentity(url: string) {
  try {
    const parsed = new URL(url);
    if (!parsed.hash) parsed.hash = "";
    return parsed.href;
  } catch {
    return url.trim();
  }
}

/** Keep declared local readers intact; coalesce only identical destinations. */
export function capabilityResourceGroups(
  entry: CapabilityEntry,
  documentationTitle = "官方文档",
) {
  const local: CapabilityResourceValue[] = [],
    references: Reference[] = [];
  const seen = new Set<string>();
  function add(reference: Reference) {
    const identity = referenceIdentity(reference.url);
    if (seen.has(identity)) return;
    seen.add(identity);
    references.push(reference);
  }
  for (const resource of entry.displayResources ?? entry.resources) {
    if (typeof resource !== "string" && resource.url)
      add({ ...resource, url: resource.url });
    else local.push(resource);
  }
  if (entry.documentation)
    add({ title: documentationTitle, url: entry.documentation });
  return { local, references };
}
