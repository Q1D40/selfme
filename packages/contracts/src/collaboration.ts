import { z } from "zod";
import { contextSourceSchema } from "./project-context.ts";
import type { ActionBasis, ActionEvidence } from "./action-loop.ts";
import type { Run } from "./contracts.ts";
import { agentRoleIdSchema, type AgentRoleExecution } from "./agent-roles.ts";

const key = z.string().trim().min(1).max(120);
export const agentTaskSchema = z
  .object({
    key,
    replacesAgentId: z.string().uuid().optional(),
    roleId: agentRoleIdSchema
      .nullable()
      .optional()
      .describe(
        "已配置专家的精确 ID。用户指定专家时填写；明确采用普通分工时填 null。",
      ),
    title: z.string().trim().min(1).max(160),
    task: z.string().trim().min(1).max(12000),
    verification: z.string().trim().min(1).max(6000),
    access: z.enum(["read", "write"]),
    resultKind: z
      .enum(["reply", "discussion", "verified"])
      .optional()
      .describe(
        "总控委派用户点名的专家时必填。reply 是分别公开回答，discussion 是只读讨论后由总控综合，verified 是须交回可验证记录的调查、实施或核对。",
      ),
    relation: z.enum(["delegate", "peer", "handoff"]).default("delegate"),
    dependsOn: z.array(key).max(24).default([]),
    sources: z.array(contextSourceSchema).min(1).max(12),
  })
  .strict();
export const agentDelegateSchema = z
  .object({
    basisRunRevision: z.number().int().positive(),
    basisProjectRevision: z.number().int().nonnegative(),
    completeWithReplies: z
      .boolean()
      .optional()
      .describe(
        "总控安排分别答复时必填。各位专家署名回答已经完整满足请求时填 true，用户还需要你比较、总结或处理其他工作时填 false。",
      ),
    tasks: z.array(agentTaskSchema).min(1).max(8),
  })
  .strict();
export type AgentTask = z.infer<typeof agentTaskSchema>;
export const agentReportSchema = z
  .object({
    agentId: z.string().uuid(),
    attemptId: z.string().uuid(),
    outcome: z.enum(["succeeded", "failed", "blocked", "unknown"]),
    summary: z.string().trim().min(1).max(6000),
    evidence: z
      .array(contextSourceSchema)
      .max(20)
      .describe(
        "引用已完成的实际工具记录。用户输入只说明目标，不能作为执行证据。",
      ),
  })
  .strict();
export type AgentReport = z.infer<typeof agentReportSchema>;
export const agentMessageSchema = z
  .object({
    key,
    to: z.string().uuid(),
    kind: z.enum(["finding", "question", "instruction", "feedback"]),
    text: z.string().trim().min(1).max(6000),
    publicUpdate: z
      .string()
      .trim()
      .min(1)
      .max(600)
      .optional()
      .describe(
        "专家向总控汇报会改变方向的发现或会影响结果的分歧时，可提供一两句面向用户的更新，说明具体影响。原始通信保留在过程里。",
      ),
  })
  .strict();
export type HarnessAgentStatus =
  | "proposed"
  | "queued"
  | "running"
  | "waiting"
  | "awaiting_input"
  | "paused"
  | "uncertain"
  | "completed"
  | "failed"
  | "blocked"
  | "stale"
  | "cancelled";
export interface AgentAttempt {
  id: string;
  phase: "execute" | "reconcile";
  basis: ActionBasis;
  revision: number;
  state: "dispatching" | "running" | "completed" | "unknown" | "cancelled";
  threadId: string | null;
  turnId: string | null;
  startedAt: string;
  completedAt?: string;
  resultRejected?: true;
  report?: AgentReport & { sources: ActionEvidence[]; invocationId: string };
}
/** SelfMe identity and task state; a native CLI thread is only an execution resource. */
export interface HarnessAgent {
  id: string;
  rootRunId: string;
  parentId: string | null;
  executionRunId: string;
  role?: AgentRoleExecution;
  key: string;
  title: string;
  task: string;
  verification: string;
  access: "read" | "write";
  resultKind?: AgentTask["resultKind"];
  completesTurnWithReply?: true;
  relation: "root" | "delegate" | "peer" | "handoff";
  dependsOn: string[];
  basis: ActionBasis;
  parentRevision: number;
  sources: ActionEvidence[];
  proposalTurnId: string;
  proposalHash: string;
  previousProposals?: Array<
    Pick<
      HarnessAgent,
      | "proposalHash"
      | "proposalTurnId"
      | "task"
      | "title"
      | "role"
      | "verification"
      | "basis"
      | "sources"
      | "parentRevision"
      | "access"
      | "dependsOn"
    > & { at: string }
  >;
  status: HarnessAgentStatus;
  phase: "execute" | "reconcile";
  attempts: AgentAttempt[];
  result?: AgentReport;
  replyItemId?: string;
  completionRetry?: string;
  reason?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
export interface AgentMessage {
  id: string;
  rootRunId: string;
  key: string;
  from: string;
  to: string;
  kind: "finding" | "question" | "instruction" | "feedback";
  text: string;
  publicUpdate?: string;
  publicAt?: string;
  basisRevision: number;
  state: "proposed" | "queued" | "delivered" | "acknowledged" | "cancelled";
  proposalTurnId?: string;
  deliveredTurnId?: string;
  createdAt: string;
}
export interface CollaborationView {
  rootAgentId: string;
  agents: HarnessAgent[];
  messages: AgentMessage[];
  paused: boolean;
  progress?: {
    state: "working" | "input" | "paused" | "waiting" | "completed";
    working: number;
    completing?: true;
  };
}

/** Stable anchor for a published expert message, even without a reply item. */
export const expertUpdateAnchor = (messageId: string) =>
  "expert-update:" + messageId;
export function expertUpdateMessageId(anchor: string) {
  const prefix = expertUpdateAnchor("");
  return anchor.startsWith(prefix) ? anchor.slice(prefix.length) : undefined;
}

export function publishedExpertReply(task: HarnessAgent) {
  if (
    task.resultKind === "reply" &&
    task.status === "completed" &&
    task.role &&
    task.result?.outcome === "succeeded"
  )
    return { role: task.role, result: task.result };
}

/** One public work state across task details, sidebar and composer. */
export function collaborationProgress(
  view: CollaborationView,
  runs: readonly Run[],
  owner: Run,
) {
  const tasks = view.agents.filter((a) => a.relation !== "root");
  const owned = runs.filter((r) =>
    tasks.some((a) => a.executionRunId === r.id),
  );
  const working = tasks.filter((a) => {
    const run = owned.find((r) => r.id === a.executionRunId);
    return (
      a.status === "running" &&
      !!run &&
      ["starting", "running"].includes(run.status) &&
      !run.waitingForRunId &&
      !run.question &&
      !run.prompts.some((p) => p.blocking !== false)
    );
  });
  const needsInput = [owner, ...owned].some(
    (r) => !!r.question || r.prompts.some((p) => p.blocking !== false),
  );
  const coordinatorWorking =
    view.agents.find((a) => a.id === view.rootAgentId)?.status === "running" &&
    ["starting", "running"].includes(owner.status) &&
    !owner.waitingForRunId &&
    !owner.question &&
    !owner.prompts.some((p) => p.blocking !== false);
  const state: NonNullable<CollaborationView["progress"]>["state"] = view.paused
    ? "paused"
    : working.length || coordinatorWorking
      ? "working"
      : needsInput
        ? "input"
        : tasks.some((a) => a.status === "paused")
          ? "paused"
          : ["starting", "running"].includes(owner.status)
            ? "waiting"
            : "completed";
  return {
    state,
    working: working.length,
    ...(state === "working" &&
    working.length &&
    working.every((task) => task.completionRetry)
      ? { completing: true as const }
      : {}),
  };
}
export function collaborationProgressLabel(
  progress: NonNullable<CollaborationView["progress"]>,
) {
  return progress.state === "working"
    ? progress.completing
      ? "正在补交协作结果"
      : progress.working
        ? "正在推进协作任务"
        : "正在整理协作结果"
    : progress.state === "input"
      ? "等待你处理协作请求"
      : progress.state === "paused"
        ? "协作工作已暂停"
        : progress.state === "waiting"
          ? "等待协作任务接续"
          : "本轮协作已结束";
}
export const collaborationCommandSchemas = [
  z
    .object({
      type: z.literal("agent.message"),
      runId: z.string().uuid(),
      agentId: z.string().uuid(),
      text: z.string().trim().min(1).max(12000),
      commandId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal("agent.pause"),
      runId: z.string().uuid(),
      agentId: z.string().uuid(),
      commandId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal("agent.resume"),
      runId: z.string().uuid(),
      agentId: z.string().uuid(),
      commandId: z.string().uuid(),
    })
    .strict(),
] as const;
