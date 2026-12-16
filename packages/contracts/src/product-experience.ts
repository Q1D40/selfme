import { z } from "zod";

const text = z.string().trim().min(1).max(6000);
const identity = z.string().trim().min(1).max(500);
const opportunityDetail = z.string().trim().min(1).max(1200);
const opportunityRequestSchema = z
  .object({
    runId: z.string().uuid(),
    inputId: z.string().uuid(),
    quote: z.string().trim().min(1).max(800),
  })
  .strict();
const experienceOpportunitySchema = z
  .object({
    kind: z.enum(["workflow", "capability"]),
    goal: opportunityDetail,
    existingApproach: opportunityDetail,
    benefit: opportunityDetail,
    validation: opportunityDetail,
    requests: z.array(opportunityRequestSchema).max(6).optional(),
  })
  .strict();
export type OpportunityRequest = z.infer<typeof opportunityRequestSchema>;
export const experienceEvidenceSchema = z
  .object({
    runId: z.string().uuid(),
    itemId: identity,
    turnId: identity,
    label: z.string().trim().min(1).max(240),
    quote: text,
    kind: z.enum(["interaction", "test", "inspection", "observation"]),
    target: z.string().max(16000).optional(),
  })
  .strict();
export type ExperienceEvidence = z.infer<typeof experienceEvidenceSchema>;
export const experienceFindingInputSchema = z
  .object({
    key: z.string().trim().min(1).max(160),
    kind: z.enum(["reproduced", "inferred"]),
    title: z.string().trim().min(1).max(240),
    description: text,
    steps: z.array(z.string().trim().min(1).max(1200)).max(20),
    expected: text,
    actual: text,
    evidence: z.array(experienceEvidenceSchema).min(1).max(12),
    featureIds: z.array(identity).max(20).optional(),
    priorFindingId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "同一项目、同一对象的旧问题，或同一项目的同一个改进机会。仅在确认为同一行为时复用已有 ID。",
      ),
    opportunity: experienceOpportunitySchema
      .optional()
      .describe(
        "仅用于有具体使用目标与验收办法的 inferred 建议。requests 引用 followUp.requests 中可回查的用户原话；测试与模拟证据继续放在 evidence。",
      ),
  })
  .strict();
export const experienceCheckSchema = z
  .object({
    id: identity,
    findingId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "复验时关联本项核对的已选发现。对采纳的新建议，新增效果和受影响既有行为的核对都使用同一建议 ID。发现阶段可关联同一成果已有的复现记录。无关的检查不填写。关联检查需通过才算解决。",
      ),
    label: z.string().trim().min(1).max(240),
    status: z.enum(["passed", "failed", "unavailable"]),
    detail: text,
    evidence: z.array(experienceEvidenceSchema).max(12),
    featureId: identity.optional(),
    outlineCheckId: identity.optional(),
    purpose: z
      .enum(["outcome", "regression"])
      .optional()
      .describe(
        "复验采纳的新建议时，outcome 检查新增行为，regression 检查继续保留的原有行为。",
      ),
  })
  .strict();
export type ExperienceCheck = z.infer<typeof experienceCheckSchema>;
export type ExperiencePhase = "discover" | "repair" | "verify";
export type ExperienceStatus =
  "running" | "review" | "paused" | "failed" | "completed" | "deferred";
export interface ExperienceFinding extends Omit<
  z.infer<typeof experienceFindingInputSchema>,
  "priorFindingId"
> {
  id: string;
  fingerprint: string;
  artifactIdentity: string;
  status: "open" | "candidate" | "repairing" | "resolved" | "deferred";
  verification?: ExperienceCheck;
  decision?: {
    kind: "accepted" | "deferred";
    source: { conversationId: string; messageId: string; actor: "user" };
    sourceVersion: string;
  };

  firstSeenAt: string;
  updatedAt: string;
  originRunIds: string[];
  observedSourceVersion?: string;
  verificationSourceVersion?: string;
  /** The issue was reproduced again after a verified result. */
  regressed?: true;
  /** The core already selected this opportunity for an inline recommendation. */
  recommendedAt?: string;
}
export interface DiscoveryInquiry {
  question: string;
  trigger: "manual" | "delivery" | "change" | "reference" | "schedule";
  sourceVersion: string;
  sources: Array<{
    kind: "project" | "experience" | "reference" | "network";
    label: string;
    detail: string;
    url?: string;
  }>;
  capabilities: Array<{
    id: string;
    name: string;
    section: string;
    version: string;
    available: boolean;
    status: string;
  }>;
}
export interface ExperienceCheckpoint {
  inquiry?: DiscoveryInquiry;
  intent?: "planning" | "exploration";
  id: string;
  phase: ExperiencePhase;
  status: ExperienceStatus;
  revision: number;
  turnId: string | null;
  messageId: string | null;
  summary: string;
  findings: ExperienceFinding[];
  checks: ExperienceCheck[];
  changes: string[];
  at: string;
  mode?: "confirm" | "automatic";
  observedFindingIds?: string[];
  recommendedOpportunityId?: string;
}
export const experienceReportSchema = z
  .object({
    basisRevision: z.number().int().positive(),
    phase: z.enum(["discover", "repair", "verify"]),
    token: z.string().uuid(),
    experienced: z.boolean(),
    summary: text,
    inquiry: z
      .object({ question: z.string().trim().min(1).max(1200) })
      .strict()
      .optional(),
    findings: z.array(experienceFindingInputSchema).max(24),
    checks: z.array(experienceCheckSchema).max(40),
    changes: z.array(z.string().trim().min(1).max(1200)).max(40),
    continuation: z
      .object({
        action: z.literal("complete-authorized-work"),
        summary: text,
        evidence: z.array(experienceEvidenceSchema).min(1).max(12),
      })
      .strict()
      .optional()
      .describe(
        "仅用于中断实施后的只读现场核对：实际证据表明原授权工作尚未完成，需要接回剩余实施。不是验证通过，不授权新范围；未知或工具不可用时不能填写。",
      ),
    outline: z
      .object({
        revision: z.number().int().nonnegative(),
        sourceVersion: identity,
      })
      .strict()
      .optional(),
  })
  .strict();
export type ExperienceReport = z.infer<typeof experienceReportSchema>;
export interface ExperienceState {
  inquiry?: DiscoveryInquiry;
  intent?: "planning" | "exploration";
  schema: 1;
  id: string;
  targetRunId: string;
  artifactId: string;
  artifactIdentity: string;
  targetKind?: "file" | "folder" | "preview" | "web";
  title: string;
  mode: "confirm" | "automatic";
  status: ExperienceStatus;
  phase: ExperiencePhase;
  revision: number;
  token: string;
  scope: string;
  summary: string;
  findings: ExperienceFinding[];
  checks: ExperienceCheck[];
  changes: string[];
  selectedFindingIds: string[];
  observedFindingIds?: string[];
  recommendedOpportunityId?: string;
  /** Project paths observed to change since the previous continuous check. */
  changedPaths?: string[];
  authorization?: {
    kind?: "proposal";
    sourceVersion?: string;
    scope?: string;
    verifyExisting?: boolean;
    sourceInputId: string;
    createdAt: string;
    findingIds: string[];
  };
  failure?: string;
  startedAt: string;
  updatedAt: string;
  turnId: string | null;
  messageId: string | null;
  history: ExperienceCheckpoint[];
  /** Internal, immutable observation basis. Never grants additional work. */
  scopeVersion?: string;
  pendingReport?: { turnId: string; report: ExperienceReport };
  reportInvalidated?: boolean;
  /** One additional read-only attempt when an adopted change supplied only partial proof. */
  verificationFollowUp?: true;
  /** Explicit resume of interrupted implementation first inspects the current
   * workspace read-only. A cited continuation may resume the same authorization. */
  recovery?: { phase: "repair"; sourceVersion: string };
}
export interface ExperienceLedger {
  schema: 1;
  revision: number;
  findings: ExperienceFinding[];
}

/** A prior round's failed finding is history, not a failure of this verify turn.
 * Core validates these evidence references before accepting a report. */
export function experienceCurrentFailedChecks(
  state: {
    phase: ExperiencePhase;
    turnId: string | null;
    checks: readonly ExperienceCheck[];
  },
  selectedFindingIds: readonly string[],
): ExperienceCheck[] {
  if (state.phase !== "verify" || !state.turnId) return [];
  const selected = new Set(selectedFindingIds);
  return state.checks.filter(
    (check) =>
      check.status === "failed" &&
      !!check.findingId &&
      selected.has(check.findingId) &&
      check.evidence.some(
        (evidence) =>
          evidence.turnId === state.turnId &&
          ["test", "interaction"].includes(evidence.kind),
      ),
  );
}
