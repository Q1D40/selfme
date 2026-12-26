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
    check: z
      .object({
        command: z.string().trim().min(1).max(4000),
        outputIncludes: z.string().trim().min(1).max(2000).optional(),
      })
      .strict()
      .optional()
      .describe(
        "仅在已知准确的原生命令和检查要求时提供。核对该命令的成功记录和可选的输出原文，SelfMe 不代为执行。其他情况使用 verification。",
      ),
    access: z.enum(["read", "write"]),
    outputFiles: z
      .array(z.string().min(1).max(500))
      .min(1)
      .max(64)
      .optional()
      .describe(
        "独立文件交付时声明全部输出的相对路径，使用 / 分隔。只允许新增或修改这些文件。依赖同一文件的工作请用 dependsOn 排序。",
      ),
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
    assessments: z
      .array(
        z
          .object({
            agentId: z.string().uuid(),
            verdict: z.enum(["met", "unmet", "unknown"]),
            evidenceIds: z.array(z.string().min(1).max(500)).max(20),
            finding: z.string().trim().min(1).max(1200),
            limitations: z.string().trim().min(1).max(800),
          })
          .strict(),
      )
      .max(80)
      .optional()
      .describe(
        "执行任务报告成功时，对 collaboration.criteria 的每个 agentId 逐项填写。evidenceIds 引用 evidence 中支持结论的工具记录 id，finding 简述观察到的结果，limitations 说明反例或适用范围。无法核实时不要报成功。",
      ),
    evidence: z
      .array(contextSourceSchema)
      .max(20)
      .describe(
        "引用已完成的实际工具记录。用户输入只说明目标，不能作为执行证据。",
      ),
  })
  .strict();
export type AgentReport = z.infer<typeof agentReportSchema>;
export const agentStateSchema = z
  .object({
    agentId: z.string().uuid().optional(),
    messageId: z.string().min(1).max(300).optional(),
    beforeMessageId: z.string().min(1).max(300).optional(),
    beforeResponseId: z.string().uuid().optional(),
    section: z.enum(["result", "source", "evidence"]).optional(),
    index: z.number().int().nonnegative().optional(),
    offset: z.number().int().nonnegative().optional(),
  })
  .strict()
  .refine(
    (query) =>
      [query.agentId, query.messageId, query.beforeMessageId].filter(Boolean)
        .length <= 1 &&
      (!query.beforeResponseId || !!query.messageId) &&
      (!query.section || !!query.agentId) &&
      (query.offset === undefined || !!query.section) &&
      (query.section === "source" || query.section === "evidence"
        ? query.index !== undefined
        : query.index === undefined),
    "请选择一项查询。读取原文须指定 agentId 与 section，材料和证据另填 index。向前翻阅回应须同时填 messageId 和 beforeResponseId。",
  );
export type AgentStateQuery = z.infer<typeof agentStateSchema>;
export const agentMessageSchema = z
  .object({
    key,
    to: z.string().uuid(),
    kind: z.enum(["finding", "question", "instruction", "feedback"]),
    text: z.string().trim().min(1).max(6000),
    responseTo: z
      .object({
        agentId: z.string().uuid(),
        messageId: z.string().uuid().optional(),
        quote: z.string().trim().min(1).max(600),
        decision: z.enum(["changed", "maintained", "unresolved"]),
        adoption: z
          .enum(["adopted", "declined", "deferred"])
          .optional()
          .describe(
            "仅本人对直接收到的 messageId 所引意见明确作出取舍时填写。采纳、拒绝、暂缓都须在 text 写明理由，不代表已经实施。",
          ),
      })
      .strict()
      .optional()
      .describe(
        "回应具体意见时填写。agentId 是原作者任务 ID。引用消息须填 messageId，quote 摘录该消息原文；引用已完成的结果则摘录结果原文。decision 说明判断变化，text 写明理由。",
      ),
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
  /** Local preparation only. Removed durably before requesting a native turn. */
  prepared?: true;
  /** Input revisions of intermediate owners. The root is already in basis. */
  ancestorRevisions?: Record<string, number>;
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
  check?: AgentTask["check"];
  access: "read" | "write";
  resultKind?: AgentTask["resultKind"];
  outputFiles?: string[];
  /** Private execution receipt. Never include the base or journal in a model frame. */
  workspace?: {
    root: string;
    rootIdentity: string;
    directoryIdentity: string;
    workingIdentity: string;
    directory: string;
    fingerprint: string;
    omitted: number;
    priorDeliveries: string[];
    hashes?: Record<string, { before: string | null; after: string }>;
    status:
      | "working"
      | "applying"
      | "merged"
      | "conflict"
      | "rolledBack"
      | "recoveryRequired";
    changed?: string[];
    reason?: string;
  };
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
      | "check"
      | "resultKind"
      | "outputFiles"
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
  replyHash?: string;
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
  sourceRunId?: string;
  /** A closed task did not receive this message. The coordinator is the actual addressee. */
  intendedRecipientId?: string;
  responseTo?: z.infer<typeof agentMessageSchema>["responseTo"];
  kind: "finding" | "question" | "instruction" | "feedback";
  text: string;
  publicUpdate?: string;
  publicAt?: string;
  basisRevision: number;
  /** A recorded coordinator reply is retained for audit after the author left. */
  state:
    | "proposed"
    | "queued"
    | "delivered"
    | "acknowledged"
    | "recorded"
    | "cancelled";
  proposalTurnId?: string;
  deliveredTurnId?: string;
  acknowledgedTurnId?: string;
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
