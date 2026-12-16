import { z } from "zod";
import { contextSourceSchema, type ContextSource } from "./project-context.ts";
import type { AgentToolId } from "./ui-services.ts";

/** A whole delegated task, not an alternative to the CLI's native tool loop. */
export const actionProposalSchema = z
  .object({
    key: z.string().trim().min(1).max(120),
    replacesActionId: z.string().uuid().optional(),
    basisRunRevision: z.number().int().positive(),
    basisProjectRevision: z.number().int().nonnegative(),
    objective: z.string().trim().min(1).max(2000),
    task: z.string().trim().min(1).max(12000),
    verification: z.string().trim().min(1).max(6000),
    sources: z.array(contextSourceSchema).min(1).max(12),
  })
  .strict();
export type ActionProposal = z.infer<typeof actionProposalSchema>;

export const actionResultSchema = z
  .object({
    actionId: z.string().uuid(),
    dispatchId: z.string().uuid(),
    outcome: z.enum(["succeeded", "failed", "blocked", "unknown"]),
    summary: z.string().trim().min(1).max(6000),
    evidence: z.array(contextSourceSchema).max(20),
  })
  .strict();
export type ActionResult = z.infer<typeof actionResultSchema>;
export type ActionPhase = "execute" | "verify" | "reconcile";
export interface ActionBasis {
  runRevision: number;
  projectRevision: number;
  projectId: string;
  conversationId: string;
  cwd: string;
  executionEpoch: number;
  toolId: AgentToolId;
  configurationHash: string;
  permissionHash: string;
  capabilityRevision: number;
}
export interface ActionEvidence {
  source: ContextSource;
  hash: string;
  turnId?: string;
  type: string;
}
export interface ActionDispatch {
  id: string;
  phase: ActionPhase;
  basis: ActionBasis;
  status: "dispatching" | "running" | "completed" | "unknown" | "cancelled";
  threadId: string;
  turnId: string | null;
  sessionId: string;
  createdAt: string;
  completedAt?: string;
  report?: ActionResult & { invocationId: string; sources: ActionEvidence[] };
}
export interface HarnessAction {
  id: string;
  runId: string;
  proposal: ActionProposal;
  proposalHash: string;
  proposalTurnId: string;
  invocationId: string;
  basis: ActionBasis;
  sources: ActionEvidence[];
  priorProposals?: Array<{
    proposal: ActionProposal;
    proposalHash: string;
    proposalTurnId: string;
    invocationId: string;
    basis: ActionBasis;
    sources: ActionEvidence[];
    dispatches?: ActionDispatch[];
    invalidatedAt: string;
  }>;
  status:
    | "proposed"
    | "accepted"
    | "executing"
    | "review-pending"
    | "reviewing"
    | "uncertain"
    | "reconciling"
    | "verified"
    | "failed"
    | "blocked"
    | "stale"
    | "cancelled";
  dispatches: ActionDispatch[];
  createdAt: string;
  updatedAt: string;
  reason?: string;
}
export interface ActionAssignment {
  actionId: string;
  dispatchId: string;
  phase: ActionPhase;
  objective: string;
  task: string;
  verification: string;
  basis: ActionBasis;
  previousResults: Array<{
    phase: ActionPhase;
    status: ActionDispatch["status"];
    turnId: string | null;
    report?: Pick<ActionResult, "outcome" | "summary"> & {
      evidence: Array<Pick<ContextSource, "runId" | "type" | "id">>;
    };
  }>;
}
