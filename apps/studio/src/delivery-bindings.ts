import type {
  Artifact,
  RunView,
  WorkItem,
} from "../../../packages/contracts/src/contracts.ts";

export type DeliveryArtifact = Artifact & { runId: string };

/** The experience reply owns its target's open/re-experience actions. Other
 * native deliveries, including source files and distinct HTML entries, stay. */
export function isExperienceTarget(
  artifact: DeliveryArtifact,
  identity?: string,
): boolean {
  if (!identity || !["preview", "web"].includes(artifact.kind)) return false;
  if (artifact.resourceKey && artifact.resourceKey === identity) return true;
  if (artifact.kind !== "web" || !artifact.url) return false;
  try {
    const target = new URL(identity),
      actual = new URL(artifact.url);
    if (
      !["http:", "https:"].includes(target.protocol) ||
      !["http:", "https:"].includes(actual.protocol)
    )
      return false;
    target.hash = "";
    actual.hash = "";
    return target.href === actual.href;
  } catch {
    return false;
  }
}

/** Only the resource layer can establish that two registered previews are the
 * same HTML entry. Labels, URLs and ports are not reliable resource identities. */
export function canonicalDeliveries(
  artifacts: readonly DeliveryArtifact[],
): DeliveryArtifact[] {
  const records = new Map<string, DeliveryArtifact>();
  for (const artifact of artifacts) {
    const key =
      ["preview", "web"].includes(artifact.kind) && artifact.resourceKey
        ? `resource:${artifact.runId}/${artifact.resourceKey}`
        : `artifact:${artifact.runId}/${artifact.id}`;
    const previous = records.get(key);
    if (!previous) records.set(key, artifact);
    else {
      const preferred =
        previous.kind === "preview"
          ? previous
          : artifact.kind === "preview"
            ? artifact
            : previous;
      records.set(key, {
        ...preferred,
        previewService:
          preferred.previewService ??
          previous.previewService ??
          artifact.previewService,
      });
    }
  }
  return [...records.values()];
}

/** A shared managed server has one current lifecycle control. Old deliveries
 * remain readable, and different HTML entries retain their own open actions. */
export function deliveryServiceOwners(
  runs: readonly RunView[],
  artifacts: readonly DeliveryArtifact[],
  items: readonly WorkItem[],
  evidence: readonly WorkItem[] = items,
): Map<string, string> {
  const owners = new Map<string, string>();
  for (const run of [...runs]
    .reverse()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const placement = deliveryWorkPlacement(run, items, evidence);
    if (!placement || placement.kind === "loading") continue;
    for (const artifact of canonicalDeliveries(
      artifacts.filter((value) => value.runId === run.id),
    )) {
      if (artifact.previewService)
        owners.set(
          artifact.previewService.id,
          `${artifact.runId}/${artifact.id}`,
        );
    }
  }
  return owners;
}

export type DeliveryWorkPlacement =
  | { kind: "message"; messageId: string }
  | { kind: "loading" }
  | { kind: "standalone" }
  | null;

/** Distinguish absent public replies from incomplete evidence. A user work can
 * span several native turns; a partial snapshot must never nominate an older
 * reply or turn an unresolved location into a standalone final delivery. */
export function deliveryWorkPlacement(
  owner: Pick<RunView, "id" | "status" | "itemCount">,
  items: readonly WorkItem[],
  sourceItems: readonly WorkItem[] = items,
): DeliveryWorkPlacement {
  if (owner.status !== "completed") return null;
  const evidence = new Map<string, WorkItem>();
  for (const item of sourceItems)
    if (item.runId === owner.id) evidence.set(item.id, item);
  if (evidence.size < owner.itemCount) return { kind: "loading" };
  const final = [...evidence.values()]
    .filter((item) => item.type === "agentMessage" && item.text.trim())
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .at(-1);
  if (!final) return { kind: "standalone" };
  if (final.status !== "completed") return null;
  return items.some((item) => item.runId === owner.id && item.id === final.id)
    ? { kind: "message", messageId: final.id }
    : null;
}

export function deliveryWorkAnchor(
  owner: Pick<RunView, "id" | "status" | "itemCount">,
  items: readonly WorkItem[],
  sourceItems: readonly WorkItem[] = items,
): string | null {
  const placement = deliveryWorkPlacement(owner, items, sourceItems);
  return placement?.kind === "message" ? placement.messageId : null;
}

/** Changes belong to the user work, independently of registered previews or
 * explanatory documents and of how many native turns the work used. */
export function deliveryChanges(
  runId: string,
  items: readonly WorkItem[],
): WorkItem[] {
  return items.filter(
    (item) => item.status === "completed" && item.runId === runId,
  );
}
