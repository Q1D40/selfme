import { randomUUID } from "node:crypto";
import {
  collaborationProgress,
  agentDelegateSchema,
  agentReportSchema,
  agentMessageSchema,
  publishedExpertReply,
  type HarnessAgent,
  type AgentMessage,
  type AgentTask,
  type CollaborationView,
} from "../../contracts/src/collaboration.ts";
import type {
  ActionBasis,
  ActionEvidence,
} from "../../contracts/src/action-loop.ts";
import type { CapabilityInvocation } from "../../contracts/src/capability-runtime.ts";
import { expertsForTask } from "../../contracts/src/expert-membership.ts";
import type { Conversation, Run } from "../../contracts/src/contracts.ts";
import type { ContextSource } from "../../contracts/src/project-context.ts";
import {
  addressedExpertIds,
  conversationExpertChoices,
  conversationExpertRole,
  expertCardSummary,
  namedExperts,
  type AgentRoles,
  type MemberExpert,
  roleDisplayName,
} from "../../contracts/src/agent-roles.ts";
import {
  nativeThreadTool,
  type AgentToolId,
} from "../../contracts/src/ui-services.ts";
import { actionEvidence } from "./action-loop.ts";
import { capabilityHash } from "./capability-registry.ts";
import { Store } from "./store.ts";
import type { ExecutionCapabilities } from "./execution-capabilities.ts";
import { DelegationError } from "./delegation-error.ts";
import { memorySourcePolicy, memoryStatuses } from "./project-memory.ts";
import { referenceFields } from "./context-engineering.ts";
import { publicReplyText } from "./public-reply.ts";

// Resolve the same binding when listing available experts and dispatching them.
// A queued expert with no pins must not pick up subsequent conversation edits.
function taskExpertRole(
  roles: AgentRoles,
  preferred: AgentToolId,
  expert: MemberExpert,
  conversation: Conversation,
  root: Run,
) {
  const frozen = Object.hasOwn(root.expertTools ?? {}, expert.id);
  return conversationExpertRole(
    roles,
    preferred,
    expert,
    frozen ? root.expertTools : conversation.expertToolOverrides,
    root.executionLocale,
    frozen ? root.expertModels : conversation.expertModelOverrides,
    frozen ? root.expertTunings : conversation.expertTuningOverrides,
  );
}

const now = () => new Date().toISOString();
export const agentSettled = (a: HarnessAgent) =>
  ["completed", "failed", "blocked", "stale", "cancelled"].includes(a.status);
const same = (a: ActionBasis, b: ActionBasis) =>
  capabilityHash(a) === capabilityHash(b);

/** Durable agent identities, dependency graph, mailboxes and result acceptance.
 * Execution uses independent native sessions through Runtime, never another model API. */
export class CollaborationService {
  readonly limits: {
    concurrent: number;
    depth: number;
    tasks: number;
    turns: number;
  };
  constructor(
    private store: Store,
    private basis: (runId: string) => ActionBasis,
    limits: Partial<CollaborationService["limits"]> = {},
    private executionSupport?: (
      runId: string,
      toolId?: AgentToolId,
    ) => ExecutionCapabilities,
    private toolAvailable: (toolId: AgentToolId) => boolean = () => true,
  ) {
    this.limits = { concurrent: 4, depth: 8, tasks: 80, turns: 40, ...limits };
    if (
      Object.values(this.limits).some(
        (value) => !Number.isSafeInteger(value) || value < 1,
      )
    )
      throw Error("协作运行预算必须为正整数。");
    // Restore records only. Interrupted attempts never become queued writes.
    for (const row of store.db
      .prepare("SELECT data FROM harness_agents")
      .all()) {
      const a = JSON.parse(String(row.data)) as HarnessAgent;
      if (a.relation === "root") continue;
      if (a.status === "proposed") {
        a.status = "cancelled";
        a.reason = "委派回合未完成，未发送。";
      } else if (["running", "waiting"].includes(a.status)) {
        const attempt = a.attempts.at(-1);
        if (attempt && ["running", "dispatching"].includes(attempt.state)) {
          attempt.state = "unknown";
          attempt.completedAt = now();
        }
        a.status = "uncertain";
        a.phase = "reconcile";
        a.reason = "连接中断；接续时先核对现场，不重放写入。";
      } else if (a.status === "queued") {
        a.status = "paused";
        a.reason = "等待显式接续。";
      }
      this.save(a, "restored");
    }
    store.db
      .prepare(
        "UPDATE agent_messages SET data=json_set(data,'$.state','cancelled') WHERE json_extract(data,'$.state')='proposed'",
      )
      .run();
  }
  list(rootRunId: string): HarnessAgent[] {
    return this.store.db
      .prepare(
        "SELECT data FROM harness_agents WHERE root_run_id=? ORDER BY rowid",
      )
      .all(rootRunId)
      .map((r) => JSON.parse(String(r.data)) as HarnessAgent);
  }
  get(id: string): HarnessAgent {
    const row = this.store.db
      .prepare("SELECT data FROM harness_agents WHERE id=?")
      .get(id);
    if (!row) throw Error("协作任务不存在。");
    return JSON.parse(String(row.data)) as HarnessAgent;
  }
  forRun(runId: string): HarnessAgent | null {
    const row = this.store.db
      .prepare("SELECT data FROM harness_agents WHERE execution_run_id=?")
      .get(runId);
    return row ? (JSON.parse(String(row.data)) as HarnessAgent) : null;
  }
  rootRunId(runId: string) {
    return this.store.run(runId).agent?.rootRunId ?? runId;
  }
  private save(a: HarnessAgent, event: string) {
    a.updatedAt = now();
    a.revision++;
    this.store.db
      .prepare(
        "INSERT INTO harness_agents VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      )
      .run(a.id, a.rootRunId, a.executionRunId, a.parentId, JSON.stringify(a));
    this.store.event(a.rootRunId, "agent." + event, {
      agentId: a.id,
      status: a.status,
      reason: a.reason,
    });
  }
  root(runId: string): HarnessAgent {
    const existing = this.forRun(runId);
    if (existing) return existing;
    const run = this.store.run(runId),
      stamp = now();
    if (run.agent) throw Error("协作身份缺失，不能将受托任务改作总控。");
    const root: HarnessAgent = {
      id: randomUUID(),
      rootRunId: runId,
      executionRunId: runId,
      ...(run.role ? { role: run.role } : {}),
      parentId: null,
      key: "root",
      relation: "root",
      title: "整体工作",
      task: run.goal,
      verification: "依据用户目标汇总真实结果。",
      access: "write",
      dependsOn: [],
      basis: this.basis(runId),
      parentRevision: run.revision,
      sources: [],
      proposalTurnId: "",
      proposalHash: "",
      status: "running",
      phase: "execute",
      attempts: [],
      revision: 0,
      createdAt: stamp,
      updatedAt: stamp,
    };
    this.save(root, "created");
    return root;
  }
  private activeRun(runId: string, invocation: CapabilityInvocation) {
    const run = this.store.run(runId);
    if (
      run.status !== "running" ||
      invocation.actorThreadId !== run.threadId ||
      invocation.turnId !== run.turnId
    )
      throw Error(
        "协作操作须由当前 SelfMe 智能体的在途回合提交；原生子智能体通过自己的原生协作返回。 ",
      );
    return run;
  }
  private actor(runId: string, invocation: CapabilityInvocation) {
    this.activeRun(runId, invocation);
    return this.root(runId);
  }
  private fresh(a: HarnessAgent) {
    try {
      return a.sources.every(
        (s) =>
          actionEvidence(this.store, s.source.runId, s.source).hash === s.hash,
      );
    } catch {
      return false;
    }
  }
  private failures(runId: string) {
    const basis = capabilityHash(this.basis(runId));
    const saved = this.store.preference(
      "collaboration.proposal-failures." + runId,
    ) as { basis: string; count: number; blocked: boolean } | null;
    return saved?.basis === basis ? saved : { basis, count: 0, blocked: false };
  }
  unassignedExperts(runId: string) {
    const team = this.store.run(runId).expertTeam;
    if (!team) return [];
    const assigned = new Set(
      this.list(runId)
        .filter(
          (agent) =>
            agent.parentId &&
            !["proposed", "cancelled", "stale"].includes(agent.status),
        )
        .map((agent) => agent.role?.id),
    );
    return team.roles.filter((role) => !assigned.has(role.id));
  }
  canCompleteWithReplies(run: Run, coordinator: HarnessAgent): boolean {
    if (
      !run.expertTeam ||
      run.prompts.length ||
      run.question ||
      run.userQuestions?.some((question) => question.status === "open")
    )
      return false;
    const tasks = this.children(coordinator).filter(
      (task) =>
        task.attempts.length || !["stale", "cancelled"].includes(task.status),
    );
    const basis = this.basis(run.id);
    return (
      run.expertTeam.roles.every((role) =>
        tasks.some((task) => task.role?.id === role.id),
      ) &&
      tasks.every((task) => {
        const answer = publishedExpertReply(task);
        const attempt = task.attempts.at(-1);
        return !!(
          task.completesTurnWithReply &&
          answer &&
          attempt?.id === answer.result.attemptId &&
          same(attempt.basis, basis)
        );
      })
    );
  }
  delegationContext(runId: string, includeQueued = false) {
    const run = this.store.run(runId),
      failure = this.failures(runId),
      execution = this.executionSupport?.(runId);
    const memory = this.store.projectContext(run.projectId),
      statuses = memoryStatuses(this.store, memory);
    const roles = this.store.agentRoles();
    const root = run.agent ? this.store.run(run.agent.rootRunId) : run;
    const team = root.expertTeam;
    const conversation = this.store.conversation(run.conversationId ?? run.id);
    const roster = expertsForTask(conversation, root);
    const members = roster.expertIds;
    const catalog = conversationExpertChoices(roster, roles.experts);
    const experts = catalog.filter((expert) => members.includes(expert.id));
    const availableInputs = this.store
      .inputs(runId)
      .filter(
        (i) =>
          (i.delivery === "delivered" ||
            (includeQueued && i.delivery === "queued")) &&
          memorySourcePolicy(
            this.store,
            memory,
            { runId, type: "input", id: i.id },
            run.conversationId ?? run.id,
            statuses,
          ).use === "available",
      )
      .slice(-2);
    const latestInput = availableInputs.at(-1);
    const explicit = latestInput ? addressedExpertIds(latestInput) : [];
    const namedInInput = explicit.length
      ? catalog.filter(({ id }) => explicit.includes(id))
      : namedExperts(catalog, latestInput?.text ?? "");
    return {
      runId,
      basisRunRevision: run.revision,
      basisProjectRevision: this.basis(this.rootRunId(runId)).projectRevision,
      execution,
      ...(run.expertTeam
        ? {
            addressedExperts: run.expertTeam.roles.map((role) => ({
              id: role.id,
              name: roleDisplayName(role),
              toolId: role.toolId,
            })),
            unassignedExpertIds: this.unassignedExperts(runId).map(
              ({ id }) => id,
            ),
          }
        : {}),
      experts: experts.map((expert) => {
        const role =
          team?.roles.find((member) => member.id === expert.id) ??
          taskExpertRole(
            roles,
            this.store.preferredAgentTool(),
            expert,
            conversation,
            root,
          );
        const { id, toolId } = role;
        return {
          id,
          name: roleDisplayName(role),
          toolId,
          instructions: expertCardSummary(role).slice(0, 360),
          available: this.toolAvailable(toolId),
        };
      }),
      expertNamesInLatestInput: namedInInput
        .filter(({ id }) => members.includes(id))
        .map((role) => ({ id: role.id, name: roleDisplayName(role) })),
      unjoinedExpertNamesInLatestInput: namedInInput
        .filter(({ id }) => !members.includes(id))
        .map(({ name }) => name),
      failedAttempts: failure.count,
      attemptLimit: 3,
      canPropose:
        !run.experience &&
        !failure.blocked &&
        failure.count < 3 &&
        (!execution ||
          (execution.independentSessions &&
            execution.dynamicTools &&
            execution.interrupt)),
      availableInputs: availableInputs.map((i) => ({
        runId,
        type: "input" as const,
        id: i.id,
        quote: Array.from(i.text).slice(0, 240).join(""),
      })),
      readWith: "selfme_agents_state",
      notice:
        "开始调查或分工只需引用本轮已交付的任务输入；以上 availableInputs 可原样作为来源。额外工具证据可选，不必先调查来凑委派证据。历史来源、助手陈述不能替代本轮用户要求。结果提交仍需要本任务真实执行证据。修正错误时只改指定字段；遇到不可重试或达到上限时，保留原因，在当前会话继续可完成的工作，不换 key、换层级或提高权限绕过。",
    };
  }
  delegate(runId: string, raw: unknown, invocation: CapabilityInvocation) {
    this.activeRun(runId, invocation);
    const failures = this.failures(runId);
    const recover = (error: DelegationError) => {
      const state = this.delegationContext(runId);
      error.recovery = {
        retryable: error.retryable && state.canPropose,
        ...state,
        next:
          !error.retryable || !state.canPropose
            ? "本轮停止继续委派；读取现有协作结果，在当前会话处理可继续的部分，明确说明未启动的内容。不要提高权限或改用原生子智能体绕过同一限制。"
            : "按 error 的 taskKey / field / sourceId 修正。专家用精确 roleId，明确普通分工用 null。调查可引用 availableInputs 中真实输入。",
      };
      return error;
    };
    if (failures.blocked || failures.count >= 3)
      throw recover(
        new DelegationError(
          "retry-limit",
          "本轮委派已停止重试，现有工作和结果保留。",
          undefined,
          false,
        ),
      );
    try {
      return this.propose(runId, raw, invocation);
    } catch (error) {
      const failure =
        error instanceof DelegationError
          ? error
          : new DelegationError(
              "invalid-proposal",
              error instanceof Error
                ? error.message.slice(0, 3000)
                : "委派内容无效。",
            );
      const next = {
        ...failures,
        count: failures.count + 1,
        blocked: !failure.retryable,
      };
      this.store.putPreference(
        "collaboration.proposal-failures." + runId,
        next,
      );
      this.store.event(runId, "agent.proposal.rejected", {
        code: failure.code,
        ...failure.location,
        count: next.count,
        blocked: next.blocked,
      });
      throw recover(failure);
    }
  }
  private propose(
    runId: string,
    raw: unknown,
    invocation: CapabilityInvocation,
  ) {
    const input = agentDelegateSchema.parse(raw);
    return this.store.transaction(() => {
      const parent = this.actor(runId, invocation),
        run = this.store.run(runId);
      if (parent.completionRetry)
        throw new DelegationError(
          "invalid-proposal",
          "当前只补交已有结果，请先结束这项工作。",
          undefined,
          false,
        );
      const basis = this.basis(parent.rootRunId),
        all = this.list(parent.rootRunId);
      if (run.experience) throw Error("当前体验阶段沿用既有阶段闭环。");
      if (
        input.basisRunRevision !== run.revision ||
        input.basisProjectRevision !== basis.projectRevision
      )
        throw new DelegationError(
          "stale-basis",
          "目标或项目背景已变化，请读取当前状态后再委派。",
          { field: "basisRunRevision/basisProjectRevision" },
        );
      const execution = this.executionSupport?.(runId);
      if (
        execution &&
        (!execution.independentSessions ||
          !execution.dynamicTools ||
          !execution.interrupt)
      )
        throw new DelegationError(
          "unsupported-execution",
          "当前工具适配器尚未接通可控的独立协作会话，任务没有启动。",
          undefined,
          false,
        );
      const roles = this.store.agentRoles();
      const root = this.store.run(parent.rootRunId);
      const conversation = this.store.conversation(
        run.conversationId ?? run.id,
      );
      const roster = expertsForTask(conversation, root);
      const members = roster.expertIds;
      const experts = conversationExpertChoices(roster, roles.experts);
      const team = root.expertTeam;
      if (
        parent.relation === "root" &&
        team &&
        input.completeWithReplies === undefined &&
        input.tasks.some((task) => task.resultKind === "reply")
      )
        throw new DelegationError(
          "invalid-proposal",
          "请明确分别答复是否足以交付本轮，填入 completeWithReplies。",
          {
            field: "completeWithReplies",
          },
        );
      const completesTurnWithReply = input.completeWithReplies === true;
      if (
        completesTurnWithReply &&
        (parent.relation !== "root" ||
          !team ||
          input.tasks.some(
            (task) =>
              task.resultKind !== "reply" || task.relation !== "delegate",
          ))
      )
        throw new DelegationError(
          "invalid-proposal",
          "只有总控给点名专家安排分别回答时，才能以专家回复结束本轮。",
          {
            field: "completeWithReplies",
          },
        );
      const latestInput = this.store
        .inputs(runId)
        .findLast((source) => source.delivery === "delivered");
      const explicit = latestInput ? addressedExpertIds(latestInput) : [];
      const mentioned = explicit.length
        ? explicit.filter((id) => members.includes(id))
        : namedExperts(experts, latestInput?.text ?? "").filter(({ id }) =>
            members.includes(id),
          );
      // Some native callers put the exact role name in the title and omit the
      // structured field. Resolve only an unambiguous name in a proposed task.
      const proposals = input.tasks.map((task): AgentTask => {
        if (task.roleId === null) {
          const { roleId: _explicitGeneral, ...generalTask } = task;
          return generalTask;
        }
        if (task.roleId) return task;
        const previous = all.find(
          (agent) => agent.parentId === parent.id && agent.key === task.key,
        );
        if (previous?.role) {
          const captured = { ...task, roleId: previous.role.id };
          if (capabilityHash(captured) === previous.proposalHash)
            return captured;
        }
        const matches = namedExperts(experts, task.title, true);
        if (matches.length === 1) return { ...task, roleId: matches[0].id };
        if (
          input.tasks.length === 1 &&
          mentioned.length > 0 &&
          task.sources.some(
            (source) =>
              source.type === "input" &&
              source.runId === runId &&
              source.id === latestInput?.id,
          )
        )
          throw new DelegationError(
            "invalid-proposal",
            "当前输入提到了专家，请填写实际执行者的 roleId；明确使用普通分工时填 null。",
            { taskKey: task.key, field: "roleId", sourceId: latestInput?.id },
          );
        return task;
      });
      const keys = proposals.map((t) => t.key);
      if (new Set(keys).size !== keys.length)
        throw Error("同一批任务标识不能重复。");
      if (
        proposals.some((t) => t.relation === "handoff") &&
        (proposals.length !== 1 ||
          this.children(parent).some(
            (a) =>
              !agentSettled(a) &&
              a.proposalHash !== capabilityHash(proposals[0]),
          ))
      )
        throw Error(
          "交接须有一个明确接手者；先接回其他在途子任务再转交推进责任。",
        );
      let depth = 0,
        ancestor: HarnessAgent | undefined = parent;
      while (ancestor?.parentId) {
        depth++;
        ancestor = all.find((a) => a.id === ancestor!.parentId);
      }
      if (depth >= this.limits.depth)
        throw Error("当前委派已达到本次协作深度预算，请汇总现有工作后继续。");
      const tasks = proposals.map((t) => {
        const hash = capabilityHash(
          completesTurnWithReply ? { ...t, completesTurnWithReply } : t,
        );
        const existing = all.find(
          (a) => a.parentId === parent.id && a.key === t.key,
        );
        if (existing?.proposalHash === hash) return existing;
        const expert = t.roleId
          ? experts.find((candidate) => candidate.id === t.roleId)
          : undefined;
        if (t.roleId && !expert)
          throw new DelegationError(
            "invalid-proposal",
            "这位专家已不存在，请读取最新角色配置。",
            {
              taskKey: t.key,
              field: "roleId",
            },
          );
        if (expert && !members.includes(expert.id))
          throw new DelegationError(
            "invalid-proposal",
            "请用户先把这位专家添加到当前对话。",
            {
              taskKey: t.key,
              field: "roleId",
            },
            false,
          );
        const addressed = team?.roles.find(
          (profile) => profile.id === expert?.id,
        );
        const role =
          addressed ??
          (expert &&
            taskExpertRole(
              roles,
              this.store.preferredAgentTool(),
              expert,
              conversation,
              root,
            ));
        if (addressed && parent.relation === "root" && !t.resultKind)
          throw new DelegationError(
            "invalid-proposal",
            "请为点名专家明确交回方式。分别作答用 reply，共同讨论用 discussion，需要执行验证用 verified。",
            {
              taskKey: t.key,
              field: "resultKind",
            },
          );
        if (t.resultKind === "reply" && (!addressed || t.access !== "read"))
          throw new DelegationError(
            "invalid-proposal",
            "分别回答须指派本条消息点名的专家并使用只读权限。",
            {
              taskKey: t.key,
              field: "resultKind",
            },
          );
        if (t.resultKind === "discussion" && (!role || t.access !== "read"))
          throw new DelegationError(
            "invalid-proposal",
            "讨论须由已加入的专家以只读权限参与。",
            {
              taskKey: t.key,
              field: "resultKind",
            },
          );
        const targetExecution = role
          ? this.executionSupport?.(runId, role.toolId)
          : execution;
        if (
          targetExecution &&
          (!targetExecution.independentSessions ||
            !targetExecution.dynamicTools ||
            !targetExecution.interrupt)
        )
          throw new DelegationError(
            "unsupported-execution",
            "所选专家的工具未提供可控的独立协作会话。",
            { taskKey: t.key, field: "roleId" },
            false,
          );
        if (
          t.access === "read" &&
          targetExecution?.readOnly.mechanism === "unavailable"
        )
          throw new DelegationError(
            "unsupported-execution",
            targetExecution.readOnly.limitation ??
              "当前工具未提供可核实的独立只读执行边界，任务没有启动。",
            { taskKey: t.key, field: "access" },
            false,
          );
        if (existing && t.replacesAgentId !== existing.id)
          throw Error(
            "已有任务标识不能改作另一项任务；尚未发送的失效任务可用 replacesAgentId 明确重审。",
          );
        if (
          t.replacesAgentId &&
          (!existing ||
            !["stale", "cancelled"].includes(existing.status) ||
            existing.attempts.length ||
            this.store.runs().some((r) => r.id === existing.executionRunId))
        )
          throw Error(
            "只有能够确认尚未分派的失效或取消任务可以重审，已发送或结果未知的工作不能重放。",
          );
        if (parent.access === "read" && t.access === "write")
          throw Error("只读任务不能授予写入权限。");
        if (
          t.access === "write" &&
          (run.permissionSnapshot?.policy.readOnly ||
            run.permissionSnapshot?.policy.sandbox.type === "readOnly")
        )
          throw new DelegationError(
            "unsupported-execution",
            "当前用户权限为只读，不能分派写入任务。",
            { taskKey: t.key, field: "access" },
            false,
          );
        const repeated = all.find(
          (a) =>
            a.parentId === parent.id &&
            a.key !== t.key &&
            ["failed", "blocked", "uncertain"].includes(a.status) &&
            a.attempts.length &&
            same(a.basis, basis) &&
            a.task === t.task &&
            a.verification === t.verification &&
            a.access === t.access,
        );
        if (repeated)
          throw new DelegationError(
            "invalid-proposal",
            `相同内容的任务已有失败或未知结果，请先读取任务 ${repeated.id}，不能换 key 重发。`,
            { taskKey: t.key, field: "key" },
            false,
          );
        if (
          t.access === "write" &&
          all.some((a) => a.status === "uncertain" && a.id !== parent.id)
        )
          throw Error(
            "存在结果未知的任务，先核对现场再安排新的写入，避免重复或覆盖。",
          );
        const sources = t.sources.map((s) => {
          try {
            const memory = this.store.projectContext(run.projectId);
            if (
              memorySourcePolicy(
                this.store,
                memory,
                s,
                run.conversationId ?? run.id,
              ).use !== "available"
            )
              throw Error(
                "这段出处已被更新、停用或需要复核，不能用旧要求重新发起委派。",
              );
            return actionEvidence(this.store, runId, s);
          } catch (error) {
            throw new DelegationError(
              "invalid-source",
              error instanceof Error ? error.message : "来源无效。",
              { taskKey: t.key, field: "sources", sourceId: s.id },
            );
          }
        });
        if (!sources.some((s) => s.type === "input"))
          throw new DelegationError(
            "missing-input",
            "委派需要关联本智能体已经收到的任务或用户输入。",
            { taskKey: t.key, field: "sources" },
          );
        const stamp = now();
        return {
          ...t,
          ...(completesTurnWithReply
            ? { completesTurnWithReply: true as const }
            : {}),
          ...(role ? { role } : {}),
          id: existing?.id ?? randomUUID(),
          rootRunId: parent.rootRunId,
          parentId: parent.id,
          executionRunId: existing?.executionRunId ?? randomUUID(),
          basis,
          ...(existing
            ? {
                previousProposals: [
                  ...(existing.previousProposals ?? []),
                  {
                    proposalHash: existing.proposalHash,
                    proposalTurnId: existing.proposalTurnId,
                    task: existing.task,
                    title: existing.title,
                    ...(existing.role ? { role: existing.role } : {}),
                    verification: existing.verification,
                    basis: existing.basis,
                    sources: existing.sources,
                    parentRevision: existing.parentRevision,
                    access: existing.access,
                    dependsOn: existing.dependsOn,
                    at: existing.updatedAt,
                  },
                ],
              }
            : {}),
          parentRevision: run.revision,
          sources,
          proposalTurnId: invocation.turnId,
          proposalHash: hash,
          status: "proposed",
          phase: "execute",
          attempts: [],
          revision: 0,
          createdAt: stamp,
          updatedAt: stamp,
        } satisfies HarnessAgent;
      });
      if (
        all.filter((a) => a.relation !== "root").length +
          tasks.filter((a) => !all.some((b) => a.id === b.id)).length >
        this.limits.tasks
      )
        throw Error("本次协作任务预算已用完，请先汇总已有结果。");
      const siblings = [
        ...all.filter((a) => a.parentId === parent.id),
        ...tasks,
      ];
      for (const a of tasks) {
        a.dependsOn = proposals
          .find((t) => t.key === a.key)!
          .dependsOn.map((k) => {
            const target = siblings.find((s) => s.key === k);
            if (!target || target.id === a.id)
              throw Error("依赖任务不存在或指向自身。");
            return target.id;
          });
      }
      const graph = new Map([...all, ...tasks].map((a) => [a.id, a.dependsOn]));
      const visited = new Set<string>();
      const visit = (id: string, path = new Set<string>()) => {
        if (path.has(id)) throw Error("任务依赖不能形成循环。");
        if (visited.has(id)) return;
        for (const dep of graph.get(id) ?? [])
          visit(dep, new Set([...path, id]));
        visited.add(id);
      };
      tasks.forEach((a) => visit(a.id));
      for (const a of tasks)
        if (
          !all.some((b) => b.id === a.id && b.proposalHash === a.proposalHash)
        )
          this.save(a, "proposed");
      return {
        tasks: tasks.map((a) => ({
          agentId: a.id,
          key: a.key,
          role: a.role && roleDisplayName(a.role),
          status: a.status,
        })),
        applied: false,
        note: "任务已暂存，当前回合成功结束后复核并安排；本回合不要提前实施这些任务。",
      };
    });
  }
  messages(rootRunId: string): AgentMessage[] {
    return this.store.db
      .prepare(
        "SELECT data FROM agent_messages WHERE root_run_id=? ORDER BY rowid",
      )
      .all(rootRunId)
      .map((r) => JSON.parse(String(r.data)) as AgentMessage);
  }
  private saveMessage(m: AgentMessage) {
    this.store.db
      .prepare(
        "INSERT INTO agent_messages VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      )
      .run(m.id, m.rootRunId, JSON.stringify(m));
    this.store.event(m.rootRunId, "agent.message." + m.state, {
      id: m.id,
      from: m.from,
      to: m.to,
    });
  }
  message(runId: string, raw: unknown, invocation: CapabilityInvocation) {
    const input = agentMessageSchema.parse(raw),
      from = this.actor(runId, invocation);
    const publicUpdate =
      input.publicUpdate && publicReplyText(input.publicUpdate).trim();
    if (input.publicUpdate && !publicUpdate)
      throw Error("公开进展需要可阅读的内容。");
    const existing = this.messages(from.rootRunId).find(
      (m) => m.from === from.id && m.key === input.key,
    );
    if (existing) {
      if (
        existing.text !== input.text ||
        existing.to !== input.to ||
        existing.kind !== input.kind ||
        existing.publicUpdate !== publicUpdate
      )
        throw Error("消息标识已用于其他内容。");
      return existing;
    }
    const to = this.get(input.to);
    if (
      publicUpdate &&
      (!from.parentId ||
        !from.role ||
        to.relation !== "root" ||
        !["finding", "feedback"].includes(input.kind))
    )
      throw Error("只有专家向总控报告关键发现或分歧时，才能提供公开进展。");
    if (
      input.kind === "instruction" &&
      to.parentId !== from.id &&
      from.relation !== "root"
    )
      throw Error("只有责任上级可以调整受托指令，平级协作请发送发现或反馈。");
    if (this.messages(from.rootRunId).length >= 1200)
      throw Error("本次协作消息预算已用完，请汇总已有内容。");
    if (to.rootRunId !== from.rootRunId || agentSettled(to))
      throw Error("接收任务已结束或不属于本次协作。");
    const m: AgentMessage = {
      ...input,
      ...(publicUpdate ? { publicUpdate } : {}),
      id: randomUUID(),
      rootRunId: from.rootRunId,
      from: from.id,
      basisRevision: this.store.run(from.rootRunId).revision,
      state: "proposed",
      proposalTurnId: invocation.turnId,
      createdAt: now(),
    };
    this.saveMessage(m);
    return m;
  }
  userMessage(rootRunId: string, id: string, text: string, targetId?: string) {
    const all = this.list(rootRunId);
    for (const a of all.filter(
      (a) =>
        !agentSettled(a) &&
        a.relation !== "root" &&
        (!targetId || a.id === targetId),
    )) {
      const m: AgentMessage = {
        id: `${id}:${a.id}`,
        key: id,
        rootRunId,
        from: "user",
        to: a.id,
        kind: "instruction",
        text,
        basisRevision: this.store.run(rootRunId).revision,
        state: "queued",
        createdAt: now(),
      };
      if (!this.messages(rootRunId).some((old) => old.id === m.id))
        this.saveMessage(m);
      // New instructions invalidate unsent proposals, but never erase in-flight outcomes.
      if (a.status === "proposed") {
        a.status = "cancelled";
        a.reason = "委派尚未发送，用户要求已更新。";
        this.save(a, "invalidated");
      }
    }
  }
  deliver(runId: string, turnId: string, ids: string[] = []) {
    const a = this.forRun(runId);
    if (!a) return;
    for (const m of this.messages(a.rootRunId).filter(
      (m) => m.to === a.id && m.state === "queued" && ids.includes(m.id),
    )) {
      m.state = "delivered";
      m.deliveredTurnId = turnId;
      this.saveMessage(m);
    }
  }
  acknowledge(runId: string, ids: string[], invocation: CapabilityInvocation) {
    const a = this.actor(runId, invocation);
    this.store.transaction(() => {
      for (const id of ids) {
        const m = this.messages(a.rootRunId).find(
          (m) => m.id === id && m.to === a.id,
        );
        if (!m || !["delivered", "acknowledged"].includes(m.state))
          throw Error("只能确认本任务已经收到的消息。");
        m.state = "acknowledged";
        this.saveMessage(m);
      }
    });
    return { acknowledged: ids, note: "确认已读；不表示相关修改已经完成。" };
  }
  children(a: HarnessAgent) {
    return this.list(a.rootRunId).filter((b) => b.parentId === a.id);
  }
  waiting(runId: string) {
    const a = this.forRun(runId);
    return !!a && this.children(a).some((b) => !agentSettled(b));
  }
  hasWork(rootRunId: string) {
    return this.list(rootRunId).some(
      (a) => a.relation !== "root" && !agentSettled(a),
    );
  }
  commit(runId: string, turnId: string, success: boolean) {
    const actor = this.forRun(runId);
    if (!actor) return false;
    return this.store.transaction(() => {
      let needsReview = false;
      const basis = this.basis(actor.rootRunId);
      for (const child of this.children(actor).filter(
        (a) => a.status === "proposed" && a.proposalTurnId === turnId,
      )) {
        child.status = !success
          ? "cancelled"
          : same(child.basis, basis) &&
              child.parentRevision === this.store.run(runId).revision &&
              this.fresh(child)
            ? "queued"
            : "stale";
        if (child.status === "stale") {
          child.reason = "目标、上下文、能力或权限已变化，旧委派未发送。";
          needsReview = true;
        }
        this.save(child, "accepted");
      }
      const messages = this.messages(actor.rootRunId);
      const attempt = actor.attempts.at(-1);
      for (const m of messages.filter(
        (m) =>
          m.from === actor.id &&
          m.state === "proposed" &&
          m.proposalTurnId === turnId,
      )) {
        m.state =
          success &&
          !agentSettled(this.get(m.to)) &&
          m.basisRevision === this.store.run(actor.rootRunId).revision
            ? "queued"
            : "cancelled";
        if (
          m.state === "queued" &&
          m.publicUpdate &&
          attempt?.turnId === turnId &&
          same(attempt.basis, basis) &&
          !messages.some(
            (old) =>
              old.publicAt &&
              old.from === m.from &&
              old.basisRevision === m.basisRevision &&
              old.publicUpdate === m.publicUpdate,
          )
        )
          m.publicAt = now();
        this.saveMessage(m);
      }
      return needsReview;
    });
  }
  ready(rootRunId: string): HarnessAgent[] {
    const all = this.list(rootRunId),
      root = this.store.run(rootRunId);
    if (!["starting", "running"].includes(root.status)) return [];
    const running = all.filter(
      (a) => a.relation !== "root" && a.status === "running",
    ).length;
    const result: HarnessAgent[] = [];
    for (const a of all.filter(
      (a) => a.status === "queued" && a.relation !== "root",
    )) {
      const deps = a.dependsOn.map((id) => this.get(id));
      if (deps.some((d) => agentSettled(d) && d.status !== "completed")) {
        a.status = "blocked";
        a.reason = "前置任务未完成，未开始后续操作。";
        this.save(a, "dependency.blocked");
        continue;
      }
      if (deps.some((d) => d.status !== "completed")) continue;
      if (!same(a.basis, this.basis(rootRunId)) && !a.attempts.length) {
        a.status = "stale";
        a.reason = "发送前依据已变化，等待重新判断。";
        this.save(a, "stale");
        continue;
      }
      if (running + result.length < this.limits.concurrent) result.push(a);
    }
    return result;
  }
  createRun(a: HarnessAgent): Run {
    const parent = this.store.run(this.get(a.parentId!).executionRunId),
      root = this.store.run(a.rootRunId),
      parentTool =
        parent.toolId ??
        parent.configuration?.tool ??
        nativeThreadTool(parent.threadId),
      toolId = a.role?.toolId ?? parentTool,
      stamp = now();
    // A named expert resolves its own model, even on the same CLI. Only
    // unnamed subtasks inherit settings, never the parent's model receipt.
    const inherited =
      !a.role && toolId === parentTool
        ? structuredClone(parent.configuration)
        : undefined;
    if (inherited) delete inherited.reportedModel;
    const run: Run = {
      executionLocale: root.executionLocale,
      id: a.executionRunId,
      agent: { id: a.id, rootRunId: a.rootRunId, access: a.access },
      projectId: root.projectId,
      conversationId: root.conversationId,
      cwd: root.cwd,
      executionEpoch: root.executionEpoch,
      toolId,
      ...(a.role ? { role: a.role } : {}),
      configuration: inherited,
      permissionSnapshot: structuredClone(
        parent.permissionSnapshot ?? root.permissionSnapshot,
      ),
      goal: a.task,
      revision: 1,
      status: "starting",
      threadId: null,
      turnId: null,
      summary: "",
      error: null,
      continuationCount: 0,
      emptyContinuations: 0,
      question: null,
      prompts: [],
      handoff: null,
      createdAt: stamp,
      updatedAt: stamp,
    };
    this.store.putRun(run);
    this.store.putInput({
      id: randomUUID(),
      runId: run.id,
      text: a.task,
      kind: "goal",
      revision: 1,
      delivery: "queued",
      createdAt: stamp,
    });
    a.status = "running";
    this.save(a, "dispatched");
    return run;
  }
  start(runId: string) {
    const a = this.forRun(runId);
    if (!a || a.relation === "root") return null;
    const root = this.store.run(a.rootRunId),
      run = this.store.run(runId);
    if (!["running", "starting"].includes(root.status) || a.status === "paused")
      throw Error("整体工作已暂停，不能继续分派。");
    if (
      a.attempts.filter((t) => t.phase === "reconcile").length >= 3 ||
      a.attempts.length >= this.limits.turns
    ) {
      a.status = "blocked";
      a.reason = "本任务已达到接续预算，保留现场等待判断。";
      this.save(a, "budget.exhausted");
      throw Error(a.reason);
    }
    const latest = a.attempts.at(-1);
    if (latest && ["running", "dispatching"].includes(latest.state))
      throw Error("已有在途任务，不能重复发送。");
    const attempt = {
      id: randomUUID(),
      phase: a.phase,
      basis: this.basis(a.rootRunId),
      revision: run.revision,
      state: "dispatching" as const,
      threadId: run.threadId,
      turnId: null,
      startedAt: now(),
    };
    a.attempts.push(attempt);
    a.status = "running";
    this.save(a, "attempt.prepared");
    return attempt;
  }
  readyToSend(runId: string) {
    const a = this.forRun(runId),
      t = a?.attempts.at(-1);
    if (!a || !t || t.state !== "dispatching" || a.status !== "running")
      return false;
    if (
      same(t.basis, this.basis(a.rootRunId)) &&
      t.revision === this.store.run(runId).revision &&
      a.status === "running"
    )
      return true;
    t.state = "cancelled";
    t.completedAt = now();
    a.status = a.attempts.some((attempt) => !!attempt.turnId)
      ? "uncertain"
      : "stale";
    if (a.status === "uncertain") a.phase = "reconcile";
    a.reason = "发送前依据已变化，本次执行没有发送。";
    this.save(a, "dispatch.cancelled");
    return false;
  }
  attach(runId: string, turnId: string, messageIds: string[] = []) {
    const a = this.forRun(runId);
    if (!a) return;
    const t = a.attempts.at(-1);
    if (
      a.relation !== "root" &&
      t &&
      ["dispatching", "running"].includes(t.state)
    ) {
      if (t.turnId && t.turnId !== turnId) throw Error("协作执行回合不符。");
      t.turnId = turnId;
      t.threadId = this.store.run(runId).threadId;
      t.state = "running";
      this.save(a, "attempt.started");
    }
    this.deliver(runId, turnId, messageIds);
  }
  private resultEvidence(
    a: HarnessAgent,
    source: ContextSource,
    turnId: string,
  ) {
    const retry =
      a.completionRetry &&
      source.runId === a.executionRunId &&
      this.store.item(source.runId, source.id).turnId === a.completionRetry &&
      a.attempts.some(
        (attempt) =>
          attempt.turnId === a.completionRetry &&
          attempt.state === "completed" &&
          attempt.revision === this.store.run(a.executionRunId).revision &&
          same(attempt.basis, this.basis(a.rootRunId)),
      );
    return actionEvidence(
      this.store,
      a.executionRunId,
      source,
      retry ? a.completionRetry : turnId,
    );
  }
  report(runId: string, raw: unknown, invocation: CapabilityInvocation) {
    const proposed = agentReportSchema.parse(raw),
      report = {
        ...proposed,
        evidence: proposed.evidence.filter((source) => source.type === "item"),
      },
      a = this.actor(runId, invocation),
      t = a.attempts.at(-1);
    if (
      a.id !== report.agentId ||
      !t ||
      t.id !== report.attemptId ||
      t.turnId !== invocation.turnId ||
      t.state !== "running"
    )
      throw Error("结果不属于当前智能体和执行尝试。");
    if (this.waiting(runId))
      throw Error("仍有受托工作未接回，请先等结果或明确结束子任务。");
    if (t.report) {
      const { sources: _, invocationId: __, ...old } = t.report;
      if (capabilityHash(old) !== capabilityHash(report))
        throw Error("已提交的结果不能覆盖。");
      return { accepted: true, duplicate: true, applied: false };
    }
    let sources: ActionEvidence[];
    try {
      sources = report.evidence.map((source) =>
        this.resultEvidence(a, source, invocation.turnId),
      );
      if (
        report.outcome === "succeeded" &&
        a.resultKind !== "reply" &&
        a.resultKind !== "discussion" &&
        !sources.some(({ source }) => {
          const item = this.store.item(runId, source.id);
          if (
            item.status !== "completed" ||
            (item.type === "commandExecution" && item.exitCode !== 0) ||
            (a.phase === "reconcile" && item.type === "fileChange")
          )
            return false;
          try {
            const native = JSON.parse(item.details);
            return !(
              native.success === false ||
              native.isError === true ||
              native.error ||
              native.result?.isError === true
            );
          } catch {
            return false;
          }
        })
      )
        throw Error(
          "请提供已完成的工具记录作为检查证据。用户输入和回复正文只用于说明任务和结果。",
        );
    } catch (error) {
      if (a.access === "read" && !t.resultRejected) {
        t.resultRejected = true;
        this.save(a, "result.rejected");
      }
      throw error;
    }
    t.report = { ...report, sources, invocationId: invocation.id };
    this.save(a, "result.received");
    return {
      accepted: true,
      applied: false,
      ...(proposed.evidence.length > report.evidence.length
        ? {
            ignoredInputReferences:
              proposed.evidence.length - report.evidence.length,
          }
        : {}),
      note: "暂存结果；成功结束回合且依据仍有效后接回。",
    };
  }
  finish(
    runId: string,
    turnId: string,
    success: boolean,
  ): "wait" | "continue" | "done" | "question" | null {
    const a = this.forRun(runId);
    if (!a || a.relation === "root") return null;
    const t = a.attempts.at(-1);
    if (!t || t.turnId !== turnId) return null;
    t.state = success ? "completed" : "unknown";
    t.completedAt = now();
    const run = this.store.run(runId);
    if (success && run.handoff?.action === "ask_user" && run.handoff.question) {
      a.status = "awaiting_input";
      this.save(a, "question");
      return "question";
    }
    if (success && this.waiting(runId)) {
      a.status = "waiting";
      this.save(a, "waiting");
      return "wait";
    }
    if (
      success &&
      !t.report &&
      !t.resultRejected &&
      !a.completionRetry &&
      run.handoff?.action === "continue" &&
      t.revision === run.revision
    ) {
      this.save(a, "continuing");
      return "continue";
    }
    const current =
      success &&
      same(t.basis, this.basis(a.rootRunId)) &&
      t.revision === run.revision;
    const textResult =
      a.resultKind === "reply" || a.resultKind === "discussion";
    if (
      current &&
      textResult &&
      (!t.report || t.report.outcome === "succeeded")
    ) {
      const reply = this.store.finalReply(runId, turnId);
      if (reply.text.trim()) {
        a.result = {
          agentId: a.id,
          attemptId: t.id,
          outcome: "succeeded",
          summary: reply.text.trim().slice(0, 6000),
          evidence: [],
        };
        a.replyItemId = reply.itemId;
        delete a.completionRetry;
        delete a.reason;
        a.status = "completed";
        this.save(
          a,
          a.resultKind === "reply" ? "reply.accepted" : "discussion.accepted",
        );
        return "done";
      }
    }
    const valid =
      current &&
      t.report &&
      !(textResult && t.report.outcome === "succeeded") &&
      t.report.sources.every((s) => {
        try {
          return this.resultEvidence(a, s.source, turnId).hash === s.hash;
        } catch {
          return false;
        }
      });
    const needsResult = !valid || t.report?.outcome === "unknown";
    if (
      current &&
      needsResult &&
      a.access === "read" &&
      (t.resultRejected || a.completionRetry || textResult)
    ) {
      if (a.completionRetry) {
        const draft = this.store.finalReply(runId, a.completionRetry);
        a.status = "blocked";
        a.reason = "补交结果未通过核对，保留已有内容并交回总控。";
        a.result = {
          agentId: a.id,
          attemptId: t.id,
          outcome: "blocked",
          summary: draft.text.trim().slice(0, 6000) || a.reason,
          evidence: [],
        };
        a.replyItemId = draft.itemId;
        delete a.completionRetry;
        this.save(a, "result.repair.blocked");
        return "done";
      }
      a.completionRetry = turnId;
      a.phase = "reconcile";
      a.status = "uncertain";
      a.reason = "正在补交已有结果。";
      this.save(a, "result.repair.required");
      return "continue";
    }
    if (needsResult) {
      a.status = "uncertain";
      a.phase = "reconcile";
      a.reason = "结果缺失、连接中断或依据有变化；先只读核对现场。";
      this.save(a, "reconciliation.required");
      return success ? "continue" : "done";
    }
    const {
      sources: _sources,
      invocationId: _invocation,
      ...acceptedReport
    } = t.report!;
    a.result = acceptedReport;
    delete a.completionRetry;
    a.status =
      a.result.outcome === "succeeded"
        ? "completed"
        : a.result.outcome === "failed"
          ? "failed"
          : "blocked";
    a.reason = a.result.summary;
    this.save(a, "result.accepted");
    return "done";
  }
  setStatus(id: string, status: HarnessAgent["status"], reason?: string) {
    const a = this.get(id);
    a.status = status;
    if (reason) a.reason = reason;
    this.save(a, "status");
  }
  resolveHandoff(runId: string) {
    const parent = this.forRun(runId);
    if (!parent || parent.relation === "root" || parent.status !== "waiting")
      return false;
    const children = this.children(parent),
      successor = children.findLast((a) => a.relation === "handoff");
    if (!successor || children.some((a) => !agentSettled(a))) return false;
    // The successor's accepted receipt retains its actual author and native evidence.
    parent.result = successor.result
      ? {
          ...successor.result,
          agentId: parent.id,
          attemptId: parent.attempts.at(-1)?.id ?? successor.result.attemptId,
          summary: `由「${successor.title}」接续：${successor.result.summary}`,
        }
      : undefined;
    parent.status =
      successor.status === "completed"
        ? "completed"
        : successor.status === "failed"
          ? "failed"
          : "blocked";
    parent.reason = parent.result?.summary ?? successor.reason;
    this.save(parent, "handoff.accepted");
    return true;
  }
  interrupted(runId: string, reason: string) {
    const a = this.forRun(runId);
    if (!a || a.relation === "root" || agentSettled(a)) return;
    const t = a.attempts.at(-1);
    if (t && ["running", "dispatching"].includes(t.state)) {
      t.state = "unknown";
      t.completedAt = now();
    }
    a.status = "uncertain";
    a.phase = "reconcile";
    a.reason = reason;
    this.save(a, "interrupted");
  }
  suspend(rootRunId: string, agentId?: string) {
    const all = this.list(rootRunId),
      selected = new Set(agentId ? [agentId] : all.map((a) => a.id));
    for (const a of all)
      if (a.parentId && selected.has(a.parentId)) selected.add(a.id);
    for (const a of all.filter((a) => selected.has(a.id) && !agentSettled(a))) {
      const t = a.attempts.at(-1);
      if (t && ["running", "dispatching"].includes(t.state)) {
        t.state = "unknown";
        t.completedAt = now();
        a.phase = "reconcile";
      }
      a.status = "paused";
      a.reason = "已暂停；已有改动保留，接续先核对在途结果。";
      this.save(a, "paused");
    }
    return all
      .filter(
        (a) => selected.has(a.id) && a.relation !== "root" && !agentSettled(a),
      )
      .map((a) => a.executionRunId);
  }
  end(rootRunId: string) {
    for (const agent of this.list(rootRunId).filter(
      (value) => !agentSettled(value),
    )) {
      const attempt = agent.attempts.at(-1);
      if (attempt && ["running", "dispatching"].includes(attempt.state)) {
        attempt.state = "unknown";
        attempt.completedAt = now();
      }
      agent.status = "cancelled";
      agent.reason = "整体任务已结束。";
      this.save(agent, "ended");
    }
    for (const message of this.messages(rootRunId).filter(
      (value) => value.state === "proposed" || value.state === "queued",
    )) {
      message.state = "cancelled";
      this.saveMessage(message);
    }
  }
  resume(rootRunId: string, agentId?: string) {
    const all = this.list(rootRunId),
      selected = new Set(agentId ? [agentId] : all.map((a) => a.id));
    for (const a of all)
      if (a.parentId && selected.has(a.parentId)) selected.add(a.id);
    for (const a of all.filter(
      (a) => selected.has(a.id) && ["paused", "uncertain"].includes(a.status),
    )) {
      a.status = a.attempts.length ? "running" : "queued";
      if (a.attempts.some((t) => t.state === "unknown")) a.phase = "reconcile";
      this.save(a, "resumed");
    }
  }
  view(runId: string): CollaborationView | undefined {
    const all = this.list(runId);
    const root = all.find((a) => a.relation === "root");
    if (!root || all.length < 2) return;
    const owner = this.store.run(runId);
    const view: CollaborationView = {
      rootAgentId: root.id,
      agents: all,
      messages: this.messages(runId),
      paused: ["paused", "pausing", "recoverable"].includes(owner.status),
    };
    view.progress = collaborationProgress(view, this.store.runs(), owner);
    return view;
  }
  private authorizedSourceInput(
    runId: string,
    inputId: string,
    input = this.store.input(inputId),
  ) {
    if (
      !input ||
      input.runId !== runId ||
      (!input.references?.length && !input.sampleMaterials?.length)
    )
      return;
    const owner = this.store.run(runId);
    if (
      memorySourcePolicy(
        this.store,
        this.store.projectContext(owner.projectId),
        { type: "input", runId, id: inputId },
        owner.conversationId ?? owner.id,
      ).use !== "available"
    )
      return;
    return input;
  }

  private inputReferences(
    runId: string,
    inputId: string,
    input = this.store.input(inputId),
  ) {
    return this.authorizedSourceInput(runId, inputId, input)?.references;
  }

  messageReferences(message: AgentMessage) {
    if (message.from !== "user") return;
    const input = this.store.input(message.key);
    if (!input?.references?.length) return;
    const ownerId =
      input.runId === message.rootRunId
        ? message.rootRunId
        : this.get(message.to).executionRunId;
    return this.inputReferences(ownerId, message.key, input);
  }

  context(runId: string, includeRoleInstructions = true) {
    const a = this.forRun(runId);
    if (!a) return null;
    const all = this.list(a.rootRunId);
    const mailbox = this.messages(a.rootRunId).filter(
      (m) => m.to === a.id && m.state !== "cancelled" && m.state !== "proposed",
    );
    let resultBudget = 18000;
    const resultFor = (b: HarnessAgent) => {
      if (!b.result || resultBudget < 1600) return null;
      if (
        a.relation !== "root" &&
        b.parentId !== a.id &&
        !a.dependsOn.includes(b.id)
      )
        return null;
      const summary = b.result.summary.slice(0, 1600);
      resultBudget -= summary.length;
      return {
        outcome: b.result.outcome,
        summary,
        truncated: summary.length < b.result.summary.length,
        evidence: b.result.evidence
          .slice(0, 4)
          .map((e) => ({ ...e, quote: e.quote.slice(0, 400) })),
      };
    };
    return {
      agentId: a.id,
      rootRunId: a.rootRunId,
      parentAgentId: a.parentId,
      // A turn has the full instructions in execution.role. Standalone state
      // requests still expose the acting expert's captured instructions.
      role: a.role && {
        id: a.role.id,
        name: roleDisplayName(a.role),
        toolId: a.role.toolId,
        ...(includeRoleInstructions
          ? { instructions: a.role.instructions }
          : {}),
      },
      task: a.task,
      verification: a.verification,
      resultKind: a.resultKind,
      completionRetry: a.completionRetry
        ? { sourceTurnId: a.completionRetry }
        : undefined,
      access: a.access,
      phase: a.phase,
      attemptId: a.attempts.at(-1)?.id ?? null,
      basis: this.basis(a.rootRunId),
      tasks: all.map((b) => ({
        id: b.id,
        key: b.key,
        parentId: b.parentId,
        title: b.title,
        role: b.role && {
          name: roleDisplayName(b.role),
          toolId: b.role.toolId,
        },
        status: b.status,
        dependsOn: b.dependsOn,
        reason: b.reason?.slice(0, 800),
        result: resultFor(b),
      })),
      mailbox: mailbox.slice(-12).map((m) => ({
        ...m,
        text: m.text.slice(0, 1600),
        ...referenceFields(this.messageReferences(m)),
        truncated: m.text.length > 1600,
      })),
      olderMessages: Math.max(0, mailbox.length - 12),
      communications:
        a.relation === "root"
          ? this.messages(a.rootRunId)
              .filter((m) => !["proposed", "cancelled"].includes(m.state))
              .slice(-16)
              .map((m) => ({
                ...m,
                text: m.text.slice(0, 1200),
                truncated: m.text.length > 1200,
              }))
          : undefined,
      dependencyResults: a.dependsOn
        .map((id) => this.get(id))
        .map((b) => ({ agentId: b.id, title: b.title, result: resultFor(b) })),
      originalSources: a.sources.map(({ source }) => {
        const input =
          source.type === "input"
            ? this.authorizedSourceInput(source.runId, source.id)
            : undefined;
        return {
          ...source,
          quote: source.quote.slice(0, 1200),
          ...referenceFields(input?.references),
          ...(input?.sampleMaterials?.length
            ? { sampleMaterials: input.sampleMaterials }
            : {}),
        };
      }),
      handoffFrom:
        a.relation === "handoff" && a.parentId
          ? (() => {
              const previous = this.get(a.parentId!);
              return {
                agentId: previous.id,
                task: previous.task,
                verification: previous.verification,
                reason: previous.reason,
              };
            })()
          : null,
      userInstructions: this.messages(a.rootRunId)
        .filter((m) => m.from === "user" && m.state !== "cancelled")
        .slice(-12)
        .map((m) => ({
          ...m,
          text: m.text.slice(0, 1200),
          truncated: m.text.length > 1200,
        })),
      limits: this.limits,
    };
  }
  state(
    runId: string,
    query: { agentId?: string; messageId?: string; beforeMessageId?: string },
    invocation: CapabilityInvocation,
  ) {
    const actor = this.actor(runId, invocation);
    if (query.messageId) {
      const m = this.messages(actor.rootRunId).find(
        (m) =>
          m.id === query.messageId &&
          m.to === actor.id &&
          !["cancelled", "proposed"].includes(m.state),
      );
      if (!m) throw Error("消息不属于当前智能体的收件箱。");
      this.deliver(runId, invocation.turnId, [m.id]);
      return {
        message: this.messages(actor.rootRunId).find(
          (current) => current.id === m.id,
        )!,
      };
    }
    if (query.agentId) {
      const a = this.get(query.agentId);
      if (a.rootRunId !== actor.rootRunId) throw Error("任务不属于当前协作。");
      return {
        agent: {
          id: a.id,
          parentId: a.parentId,
          title: a.title,
          role: a.role && {
            name: roleDisplayName(a.role),
            toolId: a.role.toolId,
          },
          task: a.task,
          access: a.access,
          verification: a.verification,
          status: a.status,
          reason: a.reason,
          dependsOn: a.dependsOn,
          result: a.result
            ? {
                ...a.result,
                evidence: a.result.evidence.map((e) => ({
                  ...e,
                  quote: e.quote.slice(0, 1200),
                })),
              }
            : null,
          attempts: a.attempts.map((t) => ({
            id: t.id,
            phase: t.phase,
            state: t.state,
            turnId: t.turnId,
            summary: t.report?.summary,
          })),
        },
      };
    }
    const mailbox = this.messages(actor.rootRunId).filter(
      (m) => m.to === actor.id && !["cancelled", "proposed"].includes(m.state),
    );
    const end = query.beforeMessageId
      ? mailbox.findIndex((m) => m.id === query.beforeMessageId)
      : mailbox.length;
    if (end < 0) throw Error("消息分页位置不存在。");
    const page = mailbox.slice(Math.max(0, end - 10), end);
    this.deliver(
      runId,
      invocation.turnId,
      page.map((m) => m.id),
    );
    return {
      ...this.context(runId),
      delegation: this.delegationContext(runId),
      mailbox: this.messages(actor.rootRunId).filter((m) =>
        page.some((p) => p.id === m.id),
      ),
      hasEarlierMessages: end > 10,
    };
  }
}
