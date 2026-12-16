import type { Project } from "../../../packages/contracts/src/contracts.ts";
import {
  outlineFeatures,
  type ProjectOutlineView,
} from "../../../packages/contracts/src/product-outline.ts";
import type { ExperienceFinding } from "../../../packages/contracts/src/product-experience.ts";

/** Project-owned records are projected for the canonical workbench renderer, never copied into another queue. */
export function improvementFindings(
  project?: Project,
  outline?: ProjectOutlineView,
) {
  const features = outlineFeatures(outline?.snapshot ?? null);
  return (project?.experience?.findings ?? []).map((finding) => {
    const sourceVersion = finding.verification
      ? finding.verificationSourceVersion
      : finding.observedSourceVersion;
    return {
      id: finding.id,
      title: finding.title,
      key: finding.key,
      kind: finding.kind === "inferred" ? "suggestion" : "issue",
      state: finding.status,
      impact: finding.description,
      featureIds: finding.featureIds ?? [],
      features: features
        .filter((feature) => finding.featureIds?.includes(feature.id))
        .map((feature) => ({ id: feature.id, title: feature.title })),
      verification: {
        status: finding.verification?.status ?? "pending",
        summary: finding.verification?.detail ?? "",
      },
      historical:
        !!outline?.currentVersion && sourceVersion !== outline.currentVersion,
    };
  });
}

/** An old message may borrow current navigation references, while its outcome and evidence remain historical. */
export function findingFeatures(
  finding: ExperienceFinding,
  project?: Project,
  outline?: ProjectOutlineView,
) {
  const ids =
    finding.featureIds ??
    project?.experience?.findings.find((item) => item.id === finding.id)
      ?.featureIds ??
    [];
  return outlineFeatures(outline?.snapshot ?? null)
    .filter((feature) => ids.includes(feature.id))
    .map((feature) => ({ id: feature.id, title: feature.title }));
}
