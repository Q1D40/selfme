import { z } from "zod";

const uuid = z.string().uuid();
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const version = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const kind = z.enum([
  "decision",
  "question",
  "finding",
  "proposal",
  "experience",
]);
const scope = z.enum(["project", "conversation"]);
const reference = z.object({ id: uuid, version }).strict();

export const contextSourceSchema = z
  .object({
    runId: uuid,
    type: z.enum(["input", "item"]),
    id: z.string().min(1).max(500),
    quote: z
      .string()
      .min(1)
      .max(12000)
      .refine((v) => !!v.trim(), "来源摘录不能为空。"),
  })
  .strict();
export type ContextSource = z.infer<typeof contextSourceSchema>;

export const contextChangeSchema = z
  .object({
    targetId: uuid.nullable(),
    targetVersion: version.nullable(),
    kind,
    scope,
    topic: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(6000),
    applicability: z.string().trim().max(1600).optional(),
    basedOn: z.array(reference).max(20).optional(),
  })
  .strict()
  .refine((v) => (v.targetId === null) === (v.targetVersion === null), {
    message: "更新既有记录时必须同时给出身份与版本。",
  });
export type ContextChange = z.infer<typeof contextChangeSchema>;
export const contextUpdateSchema = contextChangeSchema
  .safeExtend({ source: contextSourceSchema })
  .strict();
export type ContextUpdate = z.infer<typeof contextUpdateSchema>;
export const contextRetireSchema = z
  .object({
    targetId: uuid,
    targetVersion: version,
    reason: z.string().trim().min(1).max(1600),
    source: contextSourceSchema,
  })
  .strict();
export type ContextRetirement = z.infer<typeof contextRetireSchema>;
export const contextDecisionOptionSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    label: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(1200),
    updates: z.array(contextChangeSchema).max(20),
  })
  .strict()
  .refine(
    (v) => v.updates.every((u) => !["finding", "experience"].includes(u.kind)),
    {
      message: "用户选择不能制造工具核对事实；发现记录需要实际执行证据。",
    },
  );
export type ContextDecisionOption = z.infer<typeof contextDecisionOptionSchema>;
export const contextDecisionProposalSchema = z
  .object({
    title: z.string().trim().min(1).max(1200),
    options: z.array(contextDecisionOptionSchema).min(2).max(4),
  })
  .strict()
  .refine(
    (v) => new Set(v.options.map((o) => o.id)).size === v.options.length,
    {
      message: "选项身份不能重复。",
    },
  );
export const contextProposeSchema = z
  .object({
    basisProjectRevision: revision,
    basisRunRevision: version,
    updates: z.array(contextUpdateSchema).max(40),
    retirements: z.array(contextRetireSchema).max(40).optional(),
    decision: contextDecisionProposalSchema.nullable(),
  })
  .strict()
  .refine(
    (v) =>
      v.updates.length > 0 || !!v.retirements?.length || v.decision !== null,
    {
      message: "请提供记录更新或明确的待决定问题。",
    },
  );
export type ContextProposal = z.infer<typeof contextProposeSchema>;
export const contextReadSchema = z
  .object({
    ids: z.array(uuid).max(100).nullable(),
    offset: z.number().int().nonnegative().max(1000000),
    limit: z.number().int().min(1).max(100),
    query: z.string().trim().max(2000).optional(),
    history: z.boolean().optional(),
  })
  .strict();
export type ContextReadRequest = z.infer<typeof contextReadSchema>;
export interface ContextRef {
  id: string;
  version: number;
}
export interface ProjectContextRecord {
  id: string;
  version: number;
  revision: number;
  projectId: string;
  conversationId: string | null;
  kind: z.infer<typeof kind>;
  state: "active" | "open" | "tentative" | "retired";
  scope: z.infer<typeof scope>;
  topic: string;
  body: string;
  /** Conditions and explicit versioned dependencies, not additional authority. */
  applicability?: string;
  basedOn?: ContextRef[];
  sourceHash?: string;
  evidence?: Array<ContextSource & { hash: string }>;
  /** Immutable input/item insertion boundaries; a new name cannot revive old evidence. */
  sourceBoundary?: { input: number; item: number };
  retirement?: {
    reason: string;
    cause: "user" | "evidence" | "dependency" | "consolidation";
  };
  memoryStatus?: "current" | "superseded" | "retired" | "outdated";
  source: ContextSource;
  supersedes: ContextRef | null;
  createdAt: string;
}

export function isConfirmedProjectAgreement(record: ProjectContextRecord) {
  return (
    record.kind === "decision" &&
    record.scope === "project" &&
    record.state === "active" &&
    record.source.type === "input"
  );
}

/** Use an independent citation only when it contains the same original evidence. */
export function availableContextRecord(
  record: ProjectContextRecord,
  isSourceDeleted: (runId: string) => boolean,
): ProjectContextRecord | null {
  const deleted = isSourceDeleted(record.source.runId);
  const evidence = record.evidence?.filter((e) => !isSourceDeleted(e.runId));
  if (deleted && !isConfirmedProjectAgreement(record)) {
    const alternative = evidence?.find(
      (e) =>
        e.type === record.source.type && e.quote.includes(record.source.quote),
    );
    if (!alternative) return null;
    return {
      ...record,
      source: {
        ...record.source,
        runId: alternative.runId,
        id: alternative.id,
      },
      sourceHash: alternative.hash,
      evidence,
    };
  }
  return evidence?.length !== record.evidence?.length
    ? { ...record, evidence }
    : record;
}

export interface ProjectContextDecision {
  id: string;
  projectId: string;
  conversationId: string;
  runId: string;
  messageId: string | null;
  basisProjectRevision: number;
  basisRunRevision: number;
  title: string;
  options: ContextDecisionOption[];
  status: "pending" | "deferred" | "resolved" | "stale";
  selectedOptionId: string | null;
  sourceInputId?: string;
  createdAt: string;
  updatedAt: string;
}
export interface ContextBundle {
  bundleId: string;
  projectId: string;
  conversationId: string;
  runId: string;
  revision: number;
  refs: ContextRef[];
  mode?: "full" | "delta";
  retainedRefs?: ContextRef[];
  invalidatedRefs?: ContextRef[];
  unloadedDecisionRefs?: Array<ContextRef & { topic: string }>;
  unloadedDecisionsCount?: number;
  snapshots: ProjectContextRecord[];
  state: "queued" | "delivered" | "uncertain";
  turnId: string | null;
  truncated: boolean;
  omittedCount: number;
  notice: string;
  createdAt: string;
}
export interface ProjectContextState {
  projectId: string;
  revision: number;
  records: ProjectContextRecord[];
  decisions: ProjectContextDecision[];
}
export interface PendingContextProposal {
  id: string;
  projectId: string;
  conversationId: string;
  runId: string;
  turnId: string | null;
  hash: string;
  hashes?: string[];
  proposal: ContextProposal;
  createdAt: string;
}
export interface ProjectContextView extends ProjectContextState {
  conversationId: string;
  bundles: ContextBundle[];
  changes: ProjectContextRecord[];
  memoryHistory?: ProjectContextRecord[];
  deletedSourceRunIds?: string[];
}
export interface ProjectContextRead {
  projectId: string;
  conversationId: string;
  revision: number;
  records: ProjectContextRecord[];
  count: number;
  decisions: ProjectContextDecision[];
  offset: number;
  limit: number;
  hasMore: boolean;
  history?: boolean;
  notice?: string;
}
export interface ContextApplyResult {
  applied: boolean;
  revision: number;
  records: ProjectContextRecord[];
  decision: ProjectContextDecision | null;
  discarded?: boolean;
  rejected?: string;
}
