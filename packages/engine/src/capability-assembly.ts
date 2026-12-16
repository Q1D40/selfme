import { createHash } from "node:crypto";
import type {
  CapabilityAssembly,
  CapabilityMethodCandidate,
  CapabilityMethodChoice,
} from "../../contracts/src/capability-runtime.ts";

export interface NativeMethodReference {
  bindingId: string;
  name: string;
  sourceHash: string;
  contentHash: string;
  available: boolean;
}
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Selects discovery entries. It never invokes a tool or grants additional access. */
export function assembleMethods(input: {
  revision: number;
  methods: CapabilityMethodCandidate[];
  native?: NativeMethodReference[];
  query?: string;
  conflicts?: CapabilityAssembly["conflicts"];
}): CapabilityAssembly {
  const query = (input.query ?? "").trim().toLocaleLowerCase(),
    groups = new Map<string, CapabilityMethodCandidate[]>(),
    omitted: CapabilityAssembly["omitted"] = [];
  for (const method of input.methods) {
    if (!method.readable) {
      omitted.push({ id: method.id, reason: "method-unreadable" });
      continue;
    }
    // Equal text or equal names alone do not establish equivalence. The file,
    // contents and all resource-reading boundaries must agree.
    const key =
      method.sourceHash && method.contentHash && method.scopeHash
        ? hash([method.sourceHash, method.contentHash, method.scopeHash])
        : method.id;
    const group = groups.get(key) ?? [];
    group.push(method);
    groups.set(key, group);
  }
  const methods: CapabilityAssembly["methods"] = [],
    choices: CapabilityMethodChoice[] = [];
  for (const group of groups.values()) {
    const selected = group[0];
    const native =
      !selected.externalResources && selected.sourceHash && selected.contentHash
        ? (input.native ?? []).filter(
            (n) =>
              n.available &&
              n.sourceHash === selected.sourceHash &&
              n.contentHash === selected.contentHash,
          )
        : [];
    // Ambiguous native paths/names retain the SelfMe reader instead of guessing.
    const reference = native.length === 1 ? native[0] : undefined;
    const choice: CapabilityMethodChoice = {
      id: selected.id,
      aliases: group.map((m) => ({ id: m.id, name: m.name })),
      provider: reference ? "native" : "selfme",
      reason: reference
        ? "shared-native-method"
        : group.length > 1
          ? "same-source-method"
          : "selfme-method",
      ...(reference
        ? { nativeBindingId: reference.bindingId, nativeName: reference.name }
        : {}),
      ...(selected.sourceHash ? { sourceHash: selected.sourceHash } : {}),
      ...(selected.scopeHash ? { scopeHash: selected.scopeHash } : {}),
      ...(selected.contentHash ? { contentHash: selected.contentHash } : {}),
    };
    choices.push(choice);
    omitted.push(
      ...group
        .slice(1)
        .map((m) => ({ id: m.id, reason: "duplicate-method" as const })),
    );
    if (
      !query ||
      group.some((m) =>
        (m.id + " " + m.name + " " + m.description)
          .toLocaleLowerCase()
          .includes(query),
      )
    )
      methods.push({ ...selected, selection: choice });
  }
  const body = {
    policyVersion: 1 as const,
    configurationRevision: input.revision,
    query,
    methods,
    choices,
    omitted,
    conflicts: input.conflicts ?? [],
  };
  return {
    ...body,
    createdAt: new Date().toISOString(),
    fingerprint: hash(body),
  };
}
