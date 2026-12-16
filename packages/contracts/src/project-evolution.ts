import { z } from "zod";
import type { Conversation, Project, Run } from "./contracts.ts";
import type { ExperienceState } from "./product-experience.ts";

export const EVOLUTION_INTENT_TOOL_NAME = "selfme_project_follow_up";
export const evolutionIntentCallSchema = z
  .object({
    kind: z.enum(["ongoing", "one-off", "request"]),
    inputId: z.string().uuid(),
    quote: z.string().trim().min(1).max(1500),
  })
  .strict();

export interface ProjectEvolutionIntent {
  kind: z.infer<typeof evolutionIntentCallSchema>["kind"];
  inputId: string;
  runId: string;
  conversationId: string;
  executionEpoch: number;
  createdAt: string;
  handled?: true;
}

export function currentEvolutionIntent(
  project: Project,
  conversation: Conversation | undefined,
): ProjectEvolutionIntent | undefined {
  const intent = project.evolutionIntent;
  return intent &&
    !project.internal &&
    !project.removedAt &&
    !project.archivedAt &&
    conversation &&
    conversation.id === intent.conversationId &&
    !conversation.deletedAt &&
    !conversation.archivedAt &&
    conversation.projectId === project.id &&
    (conversation.scopeId ?? conversation.projectId) === project.id &&
    (conversation.executionEpoch ?? 0) === intent.executionEpoch
    ? intent
    : undefined;
}

export function verifiedExperienceRepair(experience: ExperienceState): boolean {
  return (
    experience.status === "completed" &&
    experience.phase === "verify" &&
    !!experience.authorization &&
    experience.selectedFindingIds.length > 0 &&
    experience.selectedFindingIds.every((id) =>
      experience.findings.some(
        (finding) => finding.id === id && finding.status === "resolved",
      ),
    )
  );
}

/** Existing work provides evidence for displaying the entry, never permission to start it. */
export function availableProjectEvolutions(
  projects: readonly Project[],
  conversations: readonly Conversation[],
  runs: readonly Run[],
): Set<string> {
  const owners = new Map(
    conversations.map((conversation) => [conversation.id, conversation]),
  );
  const maintained = new Set<string>();
  for (const run of runs) {
    if (
      run.agent ||
      run.status !== "completed" ||
      !run.experience ||
      !verifiedExperienceRepair(run.experience)
    )
      continue;
    const owner = owners.get(run.conversationId ?? run.id);
    if (
      owner &&
      !owner.archivedAt &&
      !owner.deletedAt &&
      owner.projectId === run.projectId &&
      (owner.scopeId ?? owner.projectId) === run.projectId &&
      (owner.executionEpoch ?? 0) === (run.executionEpoch ?? 0)
    )
      maintained.add(run.projectId);
  }
  return new Set(
    projects
      .filter((project) => {
        if (project.internal || project.removedAt || project.archivedAt)
          return false;
        if (project.evolution?.enabled) return true;
        const intent = currentEvolutionIntent(
          project,
          owners.get(project.evolutionIntent?.conversationId ?? ""),
        );
        return intent ? intent.kind !== "one-off" : maintained.has(project.id);
      })
      .map((project) => project.id),
  );
}

export type EvolutionMode = "confirm" | "automatic";
export type EvolutionTrigger =
  | "enabled"
  | "delivery"
  | "files"
  | "context"
  | "change"
  | "manual"
  | "schedule";
export type EvolutionStatus =
  | "off"
  | "checking"
  | "review"
  | "waiting"
  | "paused"
  | "blocked"
  | "limit"
  | "queued"
  | "awaiting-product";
export const EVOLUTION_SCOPE =
  "围绕项目目标检查成果、发现新机会。是否新增能力或调整方向，由你决定。";
export interface EvolutionRoundResult {
  verified: number;
  open: number;
  suggestions: number;
  implemented?: number;
  rechecked?: number;
  opportunity?: "workflow" | "capability";
  deferred: boolean;
  next: "waiting" | "queued" | "limit";
}

export function evolutionRoundResult(
  run: Pick<Run, "id" | "experience">,
  next: EvolutionRoundResult["next"],
): EvolutionRoundResult | undefined {
  const experience = run.experience;
  if (!experience) return;
  const selected = new Set(experience.selectedFindingIds);
  const observed = new Set(experience.observedFindingIds);
  const related = experience.findings.filter(
    (finding) =>
      selected.has(finding.id) ||
      (experience.observedFindingIds
        ? observed.has(finding.id)
        : finding.originRunIds.includes(run.id)),
  );
  const opportunity = related.find(
    (finding) =>
      finding.id === experience.recommendedOpportunityId &&
      finding.status === "candidate",
  )?.opportunity?.kind;
  const rechecked =
    experience.phase === "discover"
      ? related.filter(
          (finding) =>
            finding.status === "resolved" &&
            finding.verification?.evidence.some(
              (source) => source.runId === run.id,
            ),
        ).length
      : 0;
  const completed = related.filter(
    (finding) => selected.has(finding.id) && finding.status === "resolved",
  );
  const implemented = completed.filter(
    (finding) => finding.kind === "inferred",
  ).length;
  return {
    verified: completed.length,
    open: related.filter(
      (finding) => finding.kind === "reproduced" && finding.status === "open",
    ).length,
    suggestions: related.filter(
      (finding) =>
        finding.kind === "inferred" && finding.status === "candidate",
    ).length,
    ...(rechecked ? { rechecked } : {}),
    ...(implemented ? { implemented } : {}),
    ...(opportunity ? { opportunity } : {}),
    deferred: experience.status === "deferred",
    next,
  };
}
export interface EvolutionReceipt {
  id: string;
  runId: string;
  kind:
    | "enabled"
    | "configured"
    | "waiting"
    | "paused"
    | "limit"
    | "deferred"
    | "blocked";
  text: string;
  createdAt: string;
  result?: EvolutionRoundResult;
}
export interface ProjectEvolution {
  schema: 1;
  schedule?: { enabled: boolean; nextAt: string };
  revision: number;
  projectId: string;
  conversationId: string;
  executionEpoch: number;
  enabled: boolean;
  mode: EvolutionMode;
  status: EvolutionStatus;
  phase?: "discover" | "repair" | "verify";
  reason: string;
  scope: string;
  grant: { runId: string; inputId: string; mode: EvolutionMode };
  runId: string | null;
  cycles: number;
  allowance: number;
  lastVersion: string;
  lastObservedVersion?: string;
  observedFiles?: Array<[path: string, digest: string]>;
  changedPaths?: string[];
  signalRevision: number;
  runSignal: number;
  nextTrigger?: EvolutionTrigger;
  seenContextRevision: number;
  lastDeliveryKey: string;
  settledRunIds: string[];
  deferredIds: string[];
  receipts: EvolutionReceipt[];
  pausedFrom?: EvolutionStatus;
  deletedOwner?: boolean;
}
export interface EvolutionRunOrigin {
  kind: "control" | "cycle";
  projectId: string;
  grantRunId: string;
  grantInputId: string;
  grantMode: EvolutionMode;
  trigger?: EvolutionTrigger;
  round?: number;
}
export function evolutionLabel(
  e: Pick<ProjectEvolution, "status" | "phase">,
): string {
  if (e.status === "checking")
    return e.phase === "repair"
      ? "正在改进"
      : e.phase === "verify"
        ? "正在复验"
        : "正在检查";
  return {
    off: "已关闭",
    review: "待你确认",
    waiting: "等待变化",
    paused: "已暂停",
    blocked: "需要处理",
    limit: "达到工作上限",
    queued: "等待当前工作",
    "awaiting-product": "等待成果",
  }[e.status];
}
export function evolutionIcon(
  status: EvolutionStatus,
): "refresh" | "check-circle" | "alert-circle" | "file" | "pause" {
  return status === "checking" || status === "queued"
    ? "refresh"
    : status === "waiting"
      ? "check-circle"
      : ["review", "blocked", "limit"].includes(status)
        ? "alert-circle"
        : status === "awaiting-product"
          ? "file"
          : "pause";
}
