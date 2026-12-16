import type { ProjectOutlineSummary } from "../../../packages/contracts/src/product-outline.ts";

export interface OutlineReadSelection {
  projectId: string | null;
  contextProjectId: string | null;
  summaries: readonly ProjectOutlineSummary[];
}

/** Opening explicitly observes external files; job updates only read the saved view. */
export function outlineReadPlan(
  previous: OutlineReadSelection | null,
  next: OutlineReadSelection,
): Array<{ projectId: string; checkVersion: boolean }> {
  const ids = new Set(
    [next.projectId, next.contextProjectId].filter((id): id is string => !!id),
  );
  const requests: Array<{ projectId: string; checkVersion: boolean }> = [];
  for (const projectId of ids) {
    if (next.projectId === projectId && previous?.projectId !== projectId) {
      requests.push({ projectId, checkVersion: true });
      continue;
    }
    const previouslyRead =
      previous &&
      [previous.projectId, previous.contextProjectId].includes(projectId);
    const before = previous?.summaries.find(
      (summary) => summary.projectId === projectId,
    );
    const after = next.summaries.find(
      (summary) => summary.projectId === projectId,
    );
    if (!previouslyRead || JSON.stringify(before) !== JSON.stringify(after))
      requests.push({ projectId, checkVersion: false });
  }
  return requests;
}
