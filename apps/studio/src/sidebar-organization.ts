/** Presentation rules shared by navigation and its drag/drop interactions. */
export type SidebarScope =
  "pinned" | "projects" | "conversations" | `conversations:${string}`;
export type SidebarSort = "manual" | "recent";
export type SidebarKind = "project" | "conversation";
export interface SidebarOrdering {
  sort?: Partial<Record<SidebarScope, SidebarSort>>;
  orders?: Partial<Record<SidebarScope, string[]>>;
}
export interface SidebarEntry<T> {
  kind: SidebarKind;
  record: T;
}
export interface SidebarDrop {
  kind: SidebarKind;
  id: string;
  scope: SidebarScope;
  targetKey?: string;
  after?: boolean;
  before?: string | null;
  projectId?: string | null;
}
export function entryKey(entry: {
  kind: SidebarKind;
  record: { id: string };
}): string {
  return `${entry.kind}:${entry.record.id}`;
}
export function stamp(value: string | number | null | undefined): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const parsed = value ? Date.parse(value) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}
export function orderSidebarEntries<
  T extends {
    id: string;
    createdAt: string;
    updatedAt?: string;
    pinnedAt?: string | number | null;
    manualOrder?: number;
    pinnedOrder?: number;
  },
>(
  entries: SidebarEntry<T>[],
  scope: SidebarScope,
  order?: SidebarOrdering,
): SidebarEntry<T>[] {
  const manual = order?.orders?.[scope] ?? [];
  const ranks = new Map(manual.map((key, index) => [key, index]));
  return [...entries].sort((left, right) => {
    if (order?.sort?.[scope] === "recent") {
      const difference =
        stamp(right.record.updatedAt ?? right.record.createdAt) -
        stamp(left.record.updatedAt ?? left.record.createdAt);
      if (difference) return difference;
    }
    const leftRank = ranks.get(entryKey(left));
    const rightRank = ranks.get(entryKey(right));
    if (leftRank !== undefined || rightRank !== undefined)
      return (
        (leftRank ?? Number.MAX_SAFE_INTEGER) -
        (rightRank ?? Number.MAX_SAFE_INTEGER)
      );
    const field = scope === "pinned" ? "pinnedOrder" : "manualOrder";
    const leftOrder = left.record[field],
      rightOrder = right.record[field];
    if (leftOrder !== undefined || rightOrder !== undefined)
      return (
        (leftOrder ?? Number.MAX_SAFE_INTEGER) -
        (rightOrder ?? Number.MAX_SAFE_INTEGER)
      );
    if (scope === "pinned")
      return stamp(right.record.pinnedAt) - stamp(left.record.pinnedAt);
    return 0;
  });
}
export function validSidebarDrop(
  source: { kind: SidebarKind; id: string },
  target: Omit<SidebarDrop, "kind" | "id">,
): boolean {
  if (target.targetKey === `${source.kind}:${source.id}`) return false;
  if (source.kind === "project")
    return target.scope === "projects" || target.scope === "pinned";
  return target.scope !== "projects";
}
/** The outer eight pixels remain sortable even when a project is expanded. */
export function projectDropTarget(
  source: { kind: SidebarKind; id: string },
  project: { id: string; pinnedAt?: string | number | null },
  position: {
    offset: number;
    height: number;
    headingOffset: number;
    headingHeight: number;
  },
): Omit<SidebarDrop, "kind" | "id"> | null {
  const scope = project.pinnedAt ? "pinned" : "projects";
  const edge = Math.min(8, position.height / 4);
  const atEdge =
    position.offset <= edge || position.offset >= position.height - edge;
  if (atEdge || source.kind === "project") {
    const target = {
      scope,
      targetKey: `project:${project.id}`,
      after: position.offset > position.height / 2,
    } as const;
    return validSidebarDrop(source, target) ? target : null;
  }
  if (
    position.headingOffset >= 0 &&
    position.headingOffset <= position.headingHeight
  )
    return { scope: `conversations:${project.id}`, projectId: project.id };
  return null;
}

/** Resolve against the displayed group before mutating any persistent order. */
export function sidebarDropBefore(
  keys: readonly string[],
  sourceKey: string,
  targetKey?: string,
  after = false,
  prepend = false,
): string | null {
  const peers = keys.filter((key) => key !== sourceKey);
  if (!targetKey) return prepend ? (peers[0] ?? null) : null;
  const index = peers.indexOf(targetKey);
  if (index < 0) return null;
  return peers[index + (after ? 1 : 0)] ?? null;
}
