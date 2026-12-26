import { randomUUID } from "node:crypto";
import {
  formatAppText,
  translateAppText,
} from "../../contracts/src/localization.ts";
import {
  collaborationProgress,
  agentDelegateSchema,
  agentReportSchema,
  agentMessageSchema,
  publishedExpertReply,
  type HarnessAgent,
  type AgentAttempt,
  type AgentStateQuery,
  type AgentMessage,
  type AgentReport,
  type AgentTask,
  type CollaborationView,
} from "../../contracts/src/collaboration.ts";
import type {
  ActionBasis,
  ActionEvidence,
} from "../../contracts/src/action-loop.ts";
import type { CapabilityInvocation } from "../../contracts/src/capability-runtime.ts";
import { expertsForTask } from "../../contracts/src/expert-membership.ts";
import type {
  Conversation,
  Run,
  WorkItem,
} from "../../contracts/src/contracts.ts";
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
import { actionEvidence, evidenceExcerpt } from "./action-loop.ts";
import { capabilityHash } from "./capability-registry.ts";
import { Store } from "./store.ts";
import type { ExecutionCapabilities } from "./execution-capabilities.ts";
import { assertOutputFiles } from "./workspace-copy.ts";
import {
  CollaborationWorkspaces,
  deliveryView,
  separateOutputs,
  type WorkspaceCheck,
} from "./collaboration-workspace.ts";
import { DelegationError } from "./delegation-error.ts";
import { memorySourcePolicy, memoryStatuses } from "./project-memory.ts";
import { referenceFields } from "./context-engineering.ts";
import {
  messageStart,
  originalPage,
  ownsAssignment,
  prefix,
  readsResult,
  resultIndex,
} from "./collaboration-context.ts";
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
const textDelivery = (task: Pick<AgentTask, "resultKind">) =>
  task.resultKind === "reply" || task.resultKind === "discussion";

function matchesCommand(item: WorkItem, expected: string) {
  const actions = JSON.parse(item.details).commandActions;
  if (Array.isArray(actions) && actions.length > 1) return false;
  if (item.command === expected) return true;
  // A native shell receipt can wrap the command in a quoted -c argument.
  // Require the only recorded action AND the entire argument to agree. A
  // pipeline or conditional can exit successfully even when one action fails.
  const argument = item.command?.match(
    /^(?:[\w./-]*\/)?(?:sh|bash|dash|zsh|ksh) -l?c (.+)$/s,
  )?.[1];
  if (!argument) return false;
  if (
    !Array.isArray(actions) ||
    actions.length !== 1 ||
    actions[0]?.command !== expected
  )
    return false;
  if (/^[\w./-]+$/.test(argument)) return argument === expected;
  // The native renderer can concatenate adjacent quoted spans. Accept only
  // literal spans, without evaluating expansions, operators or extra words.
  const spans = argument.match(/'[^']*'|"(?:[^"$`\\]|\\["$`\\])*"/g);
  return (
    spans?.join("") === argument &&
    spans
      .map((span) =>
        span[0] === "'"
          ? span.slice(1, -1)
          : span.slice(1, -1).replace(/\\(["$`\\])/g, "$1"),
      )
      .join("") === expected
  );
}

function stopAttempt(a: HarnessAgent) {
  const t = a.attempts.at(-1);
  if (!t || !["running", "dispatching"].includes(t.state)) return;
  // Only a locally prepared attempt is known not to have reached the CLI.
  // A missing native turn id alone does not prove that, including old records.
  if (t.prepared && t.state === "dispatching" && !t.turnId) {
    a.attempts.pop();
    return;
  }
  t.state = "unknown";
  t.completedAt = now();
  a.phase = "reconcile";
}

/** Durable agent identities, dependency graph, mailboxes and result acceptance.
 * Execution uses independent native sessions through Runtime, never another model API. */
export class CollaborationService {
  readonly workspaces: CollaborationWorkspaces;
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
    this.workspaces = new CollaborationWorkspaces(store);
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
      if (a.workspace?.status === "applying") {
        const receipt = this.workspaces.apply(a, true);
        a.workspace.status = receipt.status;
        a.workspace.changed = receipt.files;
        a.workspace.reason = receipt.reason;
        // The crash may have happened between disk commit and durable acceptance.
        // Never dispatch or claim success until the coordinator has reviewed it.
        a.status = "blocked";
        a.reason =
          receipt.status === "merged"
            ? "文件已合入，交付确认中断，请核对现有成果，勿重复执行。"
            : "合入中断，请核对原件和副本。";
        this.save(a, "workspace.recovered");
        continue;
      }
      if (a.workspace?.status === "merged" && a.status === "completed")
        void this.workspaces.cleanup(a);
      // Older versions collapsed staged proposals and committed queue entries
      // into the same paused state. Only the latest proposal's acceptance counts.
      const uncommitted =
        a.status === "paused" &&
        !a.attempts.length &&
        store.db
          .prepare(
            "SELECT json_extract(data,'$.status') AS status FROM events WHERE run_id=? AND kind IN ('agent.proposed','agent.accepted') AND json_extract(data,'$.agentId')=? ORDER BY sequence DESC LIMIT 1",
          )
          .get(a.rootRunId, a.id)?.status !== "queued";
      if (a.status === "proposed" || uncommitted) {
        a.status = "cancelled";
        a.reason = "委派回合未完成，未发送。";
      } else if (["running", "waiting", "queued"].includes(a.status)) {
        stopAttempt(a);
        if (a.attempts.at(-1)?.state === "unknown") {
          a.status = "uncertain";
          a.phase = "reconcile";
          a.reason = "连接中断；接续时先核对现场，不重放写入。";
        } else {
          a.status = "paused";
          a.reason = "等待显式接续。";
        }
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
    // A peer can finish between the sender's commit and a successful steer.
    // Preserve the feedback for the coordinator without reopening the peer.
    const reassigned =
      a.status === "proposed" &&
      a.previousProposals?.length &&
      a.previousProposals.at(-1)?.role?.id !== a.role?.id;
    if (a.workspace && agentSettled(a)) this.workspaces.release(a.workspace);
    if (a.parentId && (agentSettled(a) || reassigned)) {
      for (const m of this.messages(a.rootRunId)) {
        if (m.to !== a.id || m.state !== "queued") continue;
        if (this.routeLateFeedback(m)) this.saveMessage(m);
        else if (reassigned) {
          // A replacement can reuse the task ID without inheriting private mail.
          m.state = "cancelled";
          this.saveMessage(m);
        }
      }
    }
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
  // The memory verdict is scoped to one synchronous read, never to a later turn.
  private snapshot?: {
    rootRunId: string;
    basis: ActionBasis;
    memory: ReturnType<Store["projectContext"]>;
    statuses: ReturnType<typeof memoryStatuses>;
  };
  private withSnapshot<T>(rootRunId: string, read: () => T) {
    const previous = this.snapshot;
    if (previous?.rootRunId === rootRunId) return read();
    const memory = this.store.projectContext(
      this.store.run(rootRunId).projectId,
    );
    this.snapshot = {
      rootRunId,
      memory,
      statuses: memoryStatuses(this.store, memory),
      basis: this.basis(rootRunId),
    };
    try {
      return read();
    } finally {
      this.snapshot = previous;
    }
  }
  private sourceAvailable(
    source: Pick<ContextSource, "runId" | "type" | "id"> & { quote?: string },
  ) {
    const run = this.store.findRun(source.runId);
    if (!run || (source.type === "input" && this.directedInput(run, source.id)))
      return false;
    return this.memoryAvailable(run, source);
  }
  private memoryAvailable(
    run: Run,
    source: Pick<ContextSource, "runId" | "type" | "id"> & { quote?: string },
  ) {
    const snapshot =
      this.snapshot?.memory.projectId === run.projectId
        ? this.snapshot
        : undefined;
    return (
      memorySourcePolicy(
        this.store,
        snapshot?.memory ?? this.store.projectContext(run.projectId),
        source,
        run.conversationId ?? run.id,
        snapshot?.statuses,
      ).use === "available"
    );
  }
  private sourceCurrent(s: ActionEvidence) {
    try {
      return (
        this.sourceAvailable(s.source) &&
        actionEvidence(this.store, s.source.runId, s.source).hash === s.hash
      );
    } catch {
      return false;
    }
  }
  private fresh(a: HarnessAgent) {
    if (a.relation === "root") {
      const goal = this.store
        .inputs(a.rootRunId)
        .find((input) => input.kind === "goal");
      return (
        !goal ||
        this.sourceAvailable({ runId: a.rootRunId, id: goal.id, type: "input" })
      );
    }
    return a.sources.every((s) => this.sourceCurrent(s));
  }
  // Active workers also receive their directed notes as local inputs. Keep
  // those inputs out of the source picker for subsequent delegations.
  private directedInput(run: Run, inputId: string) {
    return (
      !!run.agent &&
      (this.store.input(inputId)?.kind === "answer" ||
        !!this.store.db
          .prepare("SELECT 1 FROM agent_messages WHERE id=? AND root_run_id=?")
          .get(`${inputId}:${run.agent.id}`, run.agent.rootRunId))
    );
  }
  private failures(runId: string) {
    const basis = capabilityHash(this.basis(runId));
    const saved = this.store.preference(
      "collaboration.proposal-failures." + runId,
    ) as { basis: string; count: number; blocked: boolean } | null;
    return saved?.basis === basis ? saved : { basis, count: 0, blocked: false };
  }
  /** Assignment is not evidence of participation. Track actual turns of the
   * requested member on their chosen tool, even when a task was handed off. */
  private addressedParticipation(run: Run) {
    if (!run.expertTeam) return [];
    const agents = this.list(run.id);
    return run.expertTeam.roles.map((role) => {
      const tasks = agents.filter(
        (agent) =>
          agent.parentId &&
          agent.role?.id === role.id &&
          agent.role.toolId === role.toolId &&
          !["proposed", "cancelled", "stale"].includes(agent.status),
      );
      const participation = !tasks.length
        ? "unassigned"
        : tasks.some((task) => !agentSettled(task))
          ? "pending"
          : tasks.every(
                (task) =>
                  task.status === "completed" &&
                  task.result?.agentId === task.id &&
                  this.validDelivery(task),
              )
            ? "completed"
            : tasks.some((task) =>
                  task.attempts.some((attempt) => attempt.turnId),
                )
              ? "incomplete"
              : "not-started";
      return { role, participation };
    });
  }

  unassignedExperts(runId: string) {
    return this.addressedParticipation(this.store.run(runId))
      .filter(({ participation }) => participation === "unassigned")
      .map(({ role }) => role);
  }
  canCompleteWithReplies(run: Run, coordinator: HarnessAgent): boolean {
    if (
      !run.expertTeam ||
      this.store.inputs(run.id).some((input) => input.delivery === "queued") ||
      this.store
        .pendingRunningMessages(run.id)
        .some(
          (message) =>
            message.state === "adjustment-waiting" ||
            message.state === "adjustment-sending",
        ) ||
      run.prompts.length ||
      run.question ||
      run.userQuestions?.some((question) => question.status === "open")
    )
      return false;
    const tasks = this.children(coordinator).filter(
      (task) =>
        task.attempts.length || !["stale", "cancelled"].includes(task.status),
    );
    return (
      run.expertTeam.roles.every((role) =>
        tasks.some(
          (task) =>
            task.role?.id === role.id && task.role.toolId === role.toolId,
        ),
      ) &&
      tasks.every((task) => {
        const answer = publishedExpertReply(task);
        return !!(
          task.completesTurnWithReply &&
          answer?.result.agentId === task.id &&
          this.validDelivery(task)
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
            (includeQueued &&
              i.delivery === "queued" &&
              (!i.runningMessageState ||
                i.runningMessageState === "adjustment-waiting"))) &&
          !this.directedInput(run, i.id) &&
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
    const recipients = this.addressedParticipation(run);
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
            ...(run.expertTeam.retried &&
            recipients.some(
              ({ participation }) => participation === "unassigned",
            )
              ? {
                  nextAction:
                    "结束前请用 selfme_agents_delegate 邀请 unassignedExpertIds 中尚未参与的专家，保留其 roleId 和工具。未能参与时说明原因，不要代答。",
                }
              : {}),
            addressedExperts: recipients.map(({ role, participation }) => ({
              id: role.id,
              name: roleDisplayName(role),
              toolId: role.toolId,
              participation,
            })),
            unassignedExpertIds: recipients
              .filter(({ participation }) => participation === "unassigned")
              .map(({ role }) => role.id),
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
        !this.forRun(runId)?.outputFiles &&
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
      if (parent.outputFiles)
        throw new DelegationError(
          "invalid-proposal",
          "独立工作区只交付指定文件，不能继续委派。",
          undefined,
          false,
        );
      if (parent.completionRetry)
        throw new DelegationError(
          "invalid-proposal",
          "当前只补交已有结果，请先结束这项工作。",
          undefined,
          false,
        );
      const basis = this.basis(parent.rootRunId),
        all = this.list(parent.rootRunId);
      const issuing = parent.attempts.at(-1);
      if (run.experience) throw Error("当前体验阶段沿用既有阶段闭环。");
      if (
        input.basisRunRevision !== run.revision ||
        input.basisProjectRevision !== basis.projectRevision ||
        (parent.relation !== "root" &&
          (!issuing ||
            issuing.turnId !== invocation.turnId ||
            issuing.state !== "running" ||
            !this.attemptCurrent(parent, issuing, basis)))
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
          (input.tasks.length === 1 || explicit.length > 0) &&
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
            "请为本批每项点名工作填写 addressedExperts 中的 roleId 和所需 resultKind。仅辅助分工可显式填 roleId=null，不能代替受邀专家的答复。",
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
        if (t.outputFiles) {
          try {
            if (
              t.access !== "write" ||
              textDelivery(t) ||
              t.relation === "handoff"
            )
              throw Error("仅独立写入任务可以声明成果文件。");
            assertOutputFiles(t.outputFiles);
          } catch (error) {
            throw new DelegationError(
              "invalid-proposal",
              error instanceof Error ? error.message : "请检查预期成果文件。",
              { taskKey: t.key, field: "outputFiles" },
            );
          }
        }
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
        if (
          t.relation === "handoff" &&
          parent.relation !== "root" &&
          (textDelivery(t) || !this.transferable(parent))
        )
          throw new DelegationError(
            "invalid-proposal",
            "交接须保留原任务的执行验收要求。点名或需要本人回答的专家可委派辅助工作，须自行交回结果。",
            { taskKey: t.key, field: "relation" },
          );
        if (t.check && textDelivery(t))
          throw new DelegationError(
            "invalid-proposal",
            "带有执行检查的任务须按 verified 验收。",
            { taskKey: t.key, field: "resultKind" },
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
        if (
          (parent.access === "read" || issuing?.phase === "reconcile") &&
          t.access === "write"
        )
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
            if (s.type === "input" && this.directedInput(run, s.id))
              throw Error(
                "定向补充只交给本任务。请使用原任务输入作为分工来源。",
              );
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
                    check: existing.check,
                    resultKind: existing.resultKind,
                    outputFiles: existing.outputFiles,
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
      const depends = (
        from: string,
        to: string,
        seen = new Set<string>(),
      ): boolean => {
        if (seen.has(from)) return false;
        seen.add(from);
        return (
          graph.get(from)?.some((id) => id === to || depends(id, to, seen)) ??
          false
        );
      };
      for (const a of tasks) {
        if (!a.outputFiles) continue;
        for (const b of new Map(
          [...siblings].map((item) => [item.id, item]),
        ).values()) {
          if (
            !b.outputFiles ||
            a.id === b.id ||
            agentSettled(b) ||
            separateOutputs(a.outputFiles, b.outputFiles) ||
            depends(a.id, b.id) ||
            depends(b.id, a.id)
          )
            continue;
          throw new DelegationError(
            "invalid-proposal",
            "任务 " +
              b.key +
              " 也要修改相同或重叠的文件，请合成一项或用 dependsOn 排序。",
            { taskKey: a.key, field: "outputFiles" },
          );
        }
      }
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
      ...(m.intendedRecipientId
        ? { intendedRecipientId: m.intendedRecipientId }
        : {}),
    });
  }
  private routeLateFeedback(m: AgentMessage) {
    if (m.kind !== "feedback" || m.from === "user") return false;
    const root = this.forRun(m.rootRunId);
    if (!root || root.id === m.to || agentSettled(root)) return false;
    if (root.id === m.from) {
      // Retain the coordinator's decision without sending it back to itself
      // or reopening the original author. Proposals still require commit.
      if (!m.responseTo?.messageId || m.responseTo.agentId !== m.to)
        return false;
      if (m.state === "queued") m.state = "recorded";
      return true;
    }
    m.intendedRecipientId = m.to;
    m.to = root.id;
    return true;
  }
  private validateResponse(
    from: HarnessAgent,
    to: HarnessAgent,
    response: NonNullable<AgentMessage["responseTo"]>,
    messages: AgentMessage[],
  ) {
    const author = this.get(response.agentId);
    if (
      author.rootRunId !== from.rootRunId ||
      author.id === from.id ||
      (author.role && author.role.id === from.role?.id)
    )
      throw Error("回应须指向当前协作中另一位成员的具体任务。");
    if (to.id !== author.id && (to.parentId || !from.parentId))
      throw Error("回应只能发给原作者或总控。");
    let original: string | undefined;
    if (response.messageId) {
      const message = messages.find((m) => m.id === response.messageId);
      if (
        message &&
        this.messageAvailable(message) &&
        message.from === author.id &&
        (message.state === "delivered" || message.state === "acknowledged") &&
        message.basisRevision === this.store.run(from.rootRunId).revision &&
        (message.to === from.id ||
          // A point relayed in an assignment is not a decision by the recipient.
          (!response.adoption &&
            message.to === from.parentId &&
            from.task.includes(response.quote)))
      )
        original = message.text;
    } else if (
      !response.adoption &&
      from.parentId &&
      author.parentId &&
      (readsResult(from, author) || from.task.includes(response.quote)) &&
      author.result?.agentId === author.id &&
      this.validDelivery(author)
    )
      original = this.resultText(author);
    if (!original?.includes(response.quote))
      throw Error(
        "请引用当前版本中已收到的消息或已完成的意见原文。采纳决定须引用本人直接收到的消息。",
      );
  }
  message(runId: string, raw: unknown, invocation: CapabilityInvocation) {
    const input = agentMessageSchema.parse(raw),
      from = this.actor(runId, invocation);
    const publicUpdate =
      input.publicUpdate && publicReplyText(input.publicUpdate).trim();
    if (input.publicUpdate && !publicUpdate)
      throw Error("公开进展需要可阅读的内容。");
    const messages = this.messages(from.rootRunId);
    const existing = messages.find(
      (m) => m.from === from.id && m.key === input.key,
    );
    if (existing) {
      if (
        existing.text !== input.text ||
        (existing.intendedRecipientId ?? existing.to) !== input.to ||
        existing.kind !== input.kind ||
        JSON.stringify(existing.responseTo) !==
          JSON.stringify(input.responseTo) ||
        existing.publicUpdate !== publicUpdate
      )
        throw Error("消息标识已用于其他内容。");
      return existing;
    }
    const to = this.get(input.to);
    if (input.responseTo) {
      if (input.kind !== "feedback")
        throw Error("请用 feedback 回应其他成员的意见。");
      this.validateResponse(from, to, input.responseTo, messages);
    }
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
    if (messages.length >= 1200)
      throw Error("本次协作消息预算已用完，请汇总已有内容。");
    if (to.rootRunId !== from.rootRunId)
      throw Error("接收任务不属于本次协作。");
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
    if (agentSettled(to) && !this.routeLateFeedback(m))
      throw Error("接收任务已结束。");
    this.saveMessage(m);
    return m;
  }
  userMessage(rootRunId: string, id: string, text: string, targetId?: string) {
    const all = this.list(rootRunId);
    const sourceRunId = this.store.input(id)?.runId;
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
        sourceRunId,
        to: a.id,
        kind: "instruction",
        text,
        basisRevision: this.store.run(rootRunId).revision,
        state: "queued",
        createdAt: now(),
      };
      if (!this.messages(rootRunId).some((old) => old.id === m.id))
        this.saveMessage(m);
      // A directed note belongs to this proposal. Only a change to the
      // overall request invalidates all proposals based on the old version.
      if (!targetId && a.status === "proposed") {
        a.status = "cancelled";
        a.reason = "委派尚未发送，用户要求已更新。";
        this.save(a, "invalidated");
      }
    }
  }
  private recordDelivery(m: AgentMessage, turnId: string) {
    this.store.transaction(() => {
      m.state = "delivered";
      m.deliveredTurnId = turnId;
      this.saveMessage(m);
      if (m.from !== "user") return;
      const input = this.store.input(m.key);
      if (
        input?.delivery === "queued" &&
        input.runId !== m.rootRunId &&
        input.runId === this.get(m.to).executionRunId &&
        input.text === m.text
      ) {
        this.store.putInput({ ...input, delivery: "delivered" });
      }
    });
  }
  deliver(runId: string, turnId: string, ids: string[] = []) {
    const a = this.forRun(runId);
    if (!a) return;
    for (const m of this.messages(a.rootRunId).filter(
      (m) =>
        m.to === a.id &&
        m.state === "queued" &&
        ids.includes(m.id) &&
        this.messageAvailable(m),
    ))
      this.recordDelivery(m, turnId);
  }
  acknowledge(runId: string, ids: string[], invocation: CapabilityInvocation) {
    const a = this.actor(runId, invocation);
    this.store.transaction(() => {
      const messages = this.messages(a.rootRunId);
      for (const id of ids) {
        const m = messages.find((m) => m.id === id && m.to === a.id);
        if (
          !m ||
          !this.messageAvailable(m) ||
          !["delivered", "acknowledged"].includes(m.state)
        )
          throw Error("只能确认本任务已经收到的消息。");
        if (m.state === "acknowledged") continue;
        m.state = "acknowledged";
        m.acknowledgedTurnId = invocation.turnId;
        this.saveMessage(m);
      }
    });
    return {
      acknowledged: ids,
      note: "已读回执仅表示确认阅读，回应、采纳及实施各需依据。",
    };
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
          : this.assignmentCurrent(child, basis)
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
          m.basisRevision === this.store.run(actor.rootRunId).revision
            ? "queued"
            : "cancelled";
        if (
          m.state === "queued" &&
          agentSettled(this.get(m.to)) &&
          !this.routeLateFeedback(m)
        )
          m.state = "cancelled";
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
  // A directed correction advances the owner's input revision without changing
  // the root or exposing that input to descendants. A new read-only check gets
  // its own snapshot, so it can settle work begun before the correction.
  private ancestorRevisions(a: HarnessAgent, original = false) {
    const revisions: Record<string, number> = {};
    while (a.parentId) {
      const parent = this.get(a.parentId);
      if (parent.relation === "root") break;
      revisions[parent.executionRunId] = original
        ? a.parentRevision
        : this.store.run(parent.executionRunId).revision;
      a = parent;
    }
    return revisions;
  }
  private attemptCurrent(
    a: HarnessAgent,
    attempt: AgentAttempt,
    basis = this.basis(a.rootRunId),
  ) {
    const ancestors =
      attempt.ancestorRevisions ?? this.ancestorRevisions(a, true);
    return (
      same(attempt.basis, basis) &&
      attempt.revision === this.store.run(a.executionRunId).revision &&
      Object.entries(ancestors).every(
        ([id, revision]) => this.store.findRun(id)?.revision === revision,
      )
    );
  }
  assignmentCurrent(a: HarnessAgent, basis = this.basis(a.rootRunId)) {
    if (!a.parentId || !same(a.basis, basis) || !this.fresh(a)) return false;
    const parent = this.get(a.parentId);
    if (a.parentRevision !== this.store.run(parent.executionRunId).revision)
      return false;
    if (parent.relation === "root") return true;
    const issuing = parent.attempts.findLast(
      (t) => t.turnId === a.proposalTurnId,
    );
    return (
      !!issuing &&
      ["running", "completed"].includes(issuing.state) &&
      (a.access === "read" || issuing.phase !== "reconcile") &&
      this.attemptCurrent(parent, issuing, basis)
    );
  }
  ready(rootRunId: string): HarnessAgent[] {
    const all = this.list(rootRunId),
      root = this.store.run(rootRunId);
    if (!["starting", "running"].includes(root.status)) return [];
    // A pause request does not release the slot. The native turn must stop.
    const running = all.filter(
      (a) =>
        a.relation !== "root" &&
        (a.status === "running" ||
          (a.status === "paused" &&
            this.store.findRun(a.executionRunId)?.status === "pausing")),
    ).length;
    const result: HarnessAgent[] = [];
    for (const a of all.filter(
      (a) => a.status === "queued" && a.relation !== "root",
    )) {
      if (!a.attempts.length) {
        const deps = a.dependsOn.map((id) => this.get(id));
        if (deps.some((d) => agentSettled(d) && !this.validDelivery(d))) {
          a.status = "blocked";
          a.reason = "前置任务未通过验收，未开始后续操作。";
          this.save(a, "dependency.blocked");
          continue;
        }
        if (deps.some((d) => d.status !== "completed")) continue;
      }
      if (!this.assignmentCurrent(a)) {
        if (!a.attempts.length) {
          a.status = "stale";
          a.reason = "发送前依据已变化，等待重新判断。";
          this.save(a, "stale");
          continue;
        }
        if (a.phase !== "reconcile") {
          a.phase = "reconcile";
          this.save(a, "reconciliation.required");
        }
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
  async prepareWorkspace(run: Run) {
    const a = this.get(run.agent!.id);
    const { workspace, working } = await this.workspaces.prepare(
      a,
      this.list(a.rootRunId),
    );
    try {
      // Copying is asynchronous. Keep any messages or revisions received meanwhile.
      this.store.transaction(() => {
        const latest = this.get(a.id);
        if (
          latest.proposalHash !== a.proposalHash ||
          (latest.workspace &&
            latest.workspace.directory !== workspace.directory)
        )
          throw Error("协作目标已经变化，未启动独立工作区。");
        if (!latest.workspace) {
          latest.workspace = workspace;
          this.save(latest, "workspace.prepared");
        }
        const child = this.store.run(run.id);
        child.cwd = working;
        this.store.putRun(child);
      });
    } catch (error) {
      if (
        !a.workspace &&
        this.forRun(run.id)?.workspace?.directory !== workspace.directory
      )
        await this.workspaces.discard(workspace);
      throw error;
    }
    return this.store.run(run.id);
  }
  start(runId: string) {
    const a = this.forRun(runId);
    if (!a || a.relation === "root") return null;
    const root = this.store.run(a.rootRunId),
      run = this.store.run(runId);
    if (
      !["running", "starting"].includes(root.status) ||
      a.status !== "running"
    )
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
      ancestorRevisions: this.ancestorRevisions(a),
      revision: run.revision,
      state: "dispatching" as const,
      prepared: true as const,
      threadId: run.threadId,
      turnId: null,
      startedAt: now(),
    };
    a.attempts.push(attempt);
    a.status = "running";
    this.save(a, "attempt.prepared");
    return attempt;
  }
  // A sibling can replace an upstream file while a worker is still deriving
  // its output. Check the same input versions at dispatch and at publication.
  private dependenciesCurrent(a: HarnessAgent) {
    return a.dependsOn.every((id) => {
      const upstream = this.get(id);
      return (
        this.validDelivery(upstream) &&
        this.workspaces.previousOutputCurrent(upstream)
      );
    });
  }
  readyToSend(runId: string) {
    const a = this.forRun(runId),
      t = a?.attempts.at(-1);
    if (
      !a ||
      !t?.prepared ||
      t.state !== "dispatching" ||
      a.status !== "running"
    )
      return false;
    delete t.prepared;
    if (
      this.attemptCurrent(a, t) &&
      (t.phase === "reconcile" ||
        (this.assignmentCurrent(a) && this.dependenciesCurrent(a)))
    ) {
      this.save(a, "attempt.dispatching");
      return true;
    }
    t.state = "cancelled";
    t.completedAt = now();
    a.status = a.attempts.some(
      (attempt) => !!attempt.turnId || attempt.state === "unknown",
    )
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
      delete t.prepared;
      t.turnId = turnId;
      t.threadId = this.store.run(runId).threadId;
      t.state = "running";
      this.save(a, "attempt.started");
    }
    this.deliver(runId, turnId, messageIds);
  }
  private transferable(a: HarnessAgent) {
    return (
      !textDelivery(a) &&
      !this.store
        .run(a.rootRunId)
        .expertTeam?.roles.some((role) => role.id === a.role?.id)
    );
  }
  // Handoffs add requirements. An ordinary subtask starts its own contract.
  private deliveryChain(agent: HarnessAgent) {
    const chain = [agent];
    while (agent.relation === "handoff" && agent.parentId) {
      agent = this.get(agent.parentId);
      if (agent.relation === "root") break;
      chain.unshift(agent);
    }
    return chain;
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
          this.attemptCurrent(a, attempt),
      );
    return actionEvidence(
      this.store,
      a.executionRunId,
      source,
      retry ? a.completionRetry : turnId,
    );
  }
  // Some adapters show the tool output without a host item ID. Only the
  // executing worker can list receipts, from its own current, eligible turn.
  private reportRecords(actor: HarnessAgent, turnId?: string) {
    if (!actor.parentId || textDelivery(actor)) return undefined;
    const runId = actor.executionRunId;
    const t = actor.attempts.at(-1);
    if (
      turnId
        ? t?.turnId !== turnId || t.state !== "running"
        : !actor.completionRetry
    )
      return undefined;
    return this.store
      .items(runId)
      .filter(
        (item) =>
          item.turnId === turnId || item.turnId === actor.completionRetry,
      )
      .filter((item) => this.successfulRecord(actor, item))
      .slice(-24)
      .flatMap((item) => {
        const quote = prefix(evidenceExcerpt(item), 240);
        if (!quote || item.id.length > 500) return [];
        const source = { runId, type: "item" as const, id: item.id, quote };
        try {
          const receipt = this.resultEvidence(actor, source, turnId ?? "");
          return [{ source, type: receipt.type, exitCode: item.exitCode }];
        } catch {
          return [];
        }
      })
      .slice(-10);
  }
  private successfulRecord(a: HarnessAgent, item: WorkItem) {
    if (
      item.status !== "completed" ||
      (item.type === "commandExecution" && item.exitCode !== 0) ||
      (a.phase === "reconcile" &&
        item.type === "fileChange" &&
        item.turnId === a.attempts.at(-1)?.turnId)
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
  }
  private checkAssessments(a: HarnessAgent, report: AgentReport) {
    if (textDelivery(a) || report.outcome !== "succeeded") return;
    const records = new Map(
      report.evidence
        .map((source) => this.store.item(a.executionRunId, source.id))
        .filter((item) => this.successfulRecord(a, item))
        .map((item) => [item.id, item]),
    );
    if (!records.size)
      throw Error(
        "请提供已完成的工具记录作为检查证据。用户输入和回复正文只用于说明任务和结果。",
      );
    const criteria = this.deliveryChain(a);
    if (report.assessments?.length !== criteria.length)
      throw Error(
        "请逐项核对 collaboration.criteria 的验收要求并填写 assessments。工具成功本身不能证明结论。",
      );
    for (const { id, check } of criteria) {
      const assessment = report.assessments.find(
        (entry) => entry.agentId === id,
      );
      if (
        assessment?.verdict !== "met" ||
        !assessment.evidenceIds.length ||
        !assessment.evidenceIds.every((itemId) => records.has(itemId))
      )
        throw Error(
          `验收要求 ${id} 未确认或缺少对应的成功记录。证据不足时请如实报告受阻或未知。`,
        );
      if (
        check &&
        !assessment.evidenceIds.some((itemId) => {
          const item = records.get(itemId)!;
          return (
            item.type === "commandExecution" &&
            matchesCommand(item, check.command) &&
            (!check.outputIncludes || item.text.includes(check.outputIncludes))
          );
        })
      )
        throw Error(`验收要求 ${id} 的命令或输出与实际执行记录不符。`);
    }
  }
  private validReport(a: HarnessAgent, attempt: AgentAttempt) {
    const report = attempt.report;
    if (
      !report ||
      report.agentId !== a.id ||
      report.attemptId !== attempt.id ||
      report.sources.length !== report.evidence.length
    )
      return false;
    try {
      this.checkAssessments(a, report);
      // A repaired result may reference the prior turn explicitly authorized
      // in resultEvidence. Keep that recorded turn even after clearing the retry.
      return report.sources.every(
        (s, index) =>
          s.turnId &&
          this.sourceAvailable(report.evidence[index]) &&
          actionEvidence(
            this.store,
            a.executionRunId,
            report.evidence[index],
            s.turnId,
          ).hash === s.hash,
      );
    } catch {
      return false;
    }
  }
  report(runId: string, raw: unknown, invocation: CapabilityInvocation) {
    const run = this.activeRun(runId, invocation),
      locale = run.executionLocale ?? "zh-CN",
      tr = (source: string) => translateAppText(source, locale),
      a = this.forRun(runId),
      t = a?.attempts.at(-1);
    if (
      !a?.parentId ||
      run.agent?.id !== a.id ||
      !t ||
      t.turnId !== invocation.turnId ||
      t.state !== "running" ||
      !raw ||
      typeof raw !== "object" ||
      !("agentId" in raw && raw.agentId === a.id) ||
      !("attemptId" in raw && raw.attemptId === t.id)
    )
      throw Error(
        tr(
          "结果不属于当前智能体和执行尝试。请核对 collaboration.agentId 和 collaboration.attemptId。",
        ),
      );
    if (this.waiting(runId))
      throw Error("仍有受托工作未接回，请先等结果或明确结束子任务。");
    const rejected = (reason: string) => {
      if ((a.access === "read" || a.outputFiles) && !t.resultRejected) {
        t.resultRejected = true;
        this.save(a, "result.rejected");
      }
      // Never echo rejected inputs or supply a receipt on the caller's behalf.
      // Only the scoped state read can return eligible records.
      const guidance = textDelivery(a)
        ? tr("答复或讨论可填写 evidence=[]。请直接交回本人的答复，勿重复执行。")
        : formatAppText(
            "调用 selfme_agents_state({})，把 availableEvidence 中支持结论的 source 原样放入 evidence。成功时 assessments 必须恰好 {0} 项，每个 collaboration.criteria 的 agentId 一项。仅填 agentId、verdict（met / unmet / unknown）、evidenceIds（source.id 数组）、finding 和 limitations（均为非空文本）。证据不足报 blocked 或 unknown。只修正报告，勿重复执行。",
            [this.deliveryChain(a).length],
            locale,
          );
      return Error(reason + " " + guidance);
    };
    const parsed = agentReportSchema.safeParse(raw);
    if (!parsed.success) {
      if (t.report) throw Error("已提交的结果不能覆盖。");
      // Strict schema paths contain declared keys and indices. Zod messages
      // and unrecognized keys can contain arbitrary submitted data.
      const fields = parsed.error.issues
        .slice(0, 4)
        .map(
          ({ path }) =>
            path.reduce<string>(
              (field, key) =>
                typeof key === "number"
                  ? `${field}[${key}]`
                  : field
                    ? `${field}.${String(key)}`
                    : String(key),
              "",
            ) || "selfme_agent_result",
        );
      const message = formatAppText(
        "请修正 selfme_agent_result 的字段 {0}，仅使用声明的字段。",
        [fields.join(", ")],
        locale,
      );
      throw rejected(
        [
          message,
          ...(fields.includes("outcome")
            ? [tr("outcome 只能填 succeeded、failed、blocked 或 unknown。")]
            : []),
          ...(fields.includes("summary")
            ? [tr("summary 需为 1 至 6000 个字符的文字。")]
            : []),
        ].join(" "),
      );
    }
    const proposed = parsed.data,
      report = {
        ...proposed,
        evidence: proposed.evidence.filter((source) => source.type === "item"),
      };
    if (t.report) {
      const { sources: _, invocationId: __, ...old } = t.report;
      if (capabilityHash(old) !== capabilityHash(report))
        throw Error("已提交的结果不能覆盖。");
      return { accepted: true, duplicate: true, applied: false };
    }
    const sources = report.evidence.map((source) => {
      try {
        return this.resultEvidence(a, source, invocation.turnId);
      } catch {
        throw rejected(
          formatAppText(
            "evidence[{0}] 需要本任务实际完成的工具记录和准确摘录。",
            [proposed.evidence.indexOf(source)],
            locale,
          ),
        );
      }
    });
    try {
      this.checkAssessments(a, report);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      throw rejected(tr(error.message));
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
    check?: WorkspaceCheck,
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
    const current = success && this.attemptCurrent(a, t);
    const textResult = textDelivery(a);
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
          summary: prefix(reply.text.trim(), 6000),
          evidence: [],
        };
        a.replyItemId = reply.itemId;
        a.replyHash = capabilityHash(reply.text.trim());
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
      this.validReport(a, t);
    const needsResult = !valid || t.report?.outcome === "unknown";
    if (
      current &&
      needsResult &&
      (a.access === "read" ||
        (a.outputFiles && (!t.report || a.completionRetry))) &&
      (t.resultRejected || a.completionRetry || textResult || !!a.outputFiles)
    ) {
      if (a.completionRetry) {
        if (a.outputFiles) {
          a.status = "blocked";
          a.reason = "缺少有效的核对记录，副本已保留，原项目未改动。";
          delete a.completionRetry;
          this.save(a, "result.repair.blocked");
          return "done";
        }
        const draft = this.store.finalReply(runId, a.completionRetry);
        a.status = "blocked";
        a.reason = "补交结果未通过核对，保留已有内容并交回总控。";
        a.result = {
          agentId: a.id,
          attemptId: t.id,
          outcome: "blocked",
          summary: prefix(draft.text.trim(), 6000) || a.reason,
          evidence: [],
        };
        a.replyItemId = draft.itemId;
        a.replyHash = capabilityHash(draft.text.trim());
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
    if (a.outputFiles && acceptedReport.outcome === "succeeded") {
      const w = a.workspace;
      const root = this.store.run(a.rootRunId);
      const ready =
        w?.status === "working" &&
        check?.turnId === turnId &&
        check.hashes &&
        ["running", "starting"].includes(root.status) &&
        a.status === "running" &&
        this.assignmentCurrent(a) &&
        this.dependenciesCurrent(a);
      if (!ready || !w) {
        a.status = "blocked";
        a.reason = check?.reason
          ? "文件核对未通过，原件未改动，已保留工作副本。"
          : "交付依据或文件核对记录已变化，未合入原项目。";
        if (w?.status === "working") {
          w.status = "conflict";
          w.reason = check?.reason ?? a.reason;
        }
        this.save(a, "workspace.blocked");
        return "done";
      }
      w.hashes = check.hashes;
      w.status = "applying";
      this.save(a, "workspace.applying");
      const receipt = this.workspaces.apply(a);
      w.status = receipt.status;
      w.changed = receipt.files;
      w.reason = receipt.reason;
      if (w.status !== "merged") {
        a.status = "blocked";
        a.reason =
          w.status === "rolledBack"
            ? "合入未完成，已回滚本次改动并保留工作副本。"
            : w.status === "conflict"
              ? "合入时发现冲突，已保留原件和工作副本。"
              : "有文件未能安全恢复，已保留工作副本和恢复记录，请先核对。";
        this.save(a, "workspace." + w.status);
        return "done";
      }
    }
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
    if (a.workspace?.status === "merged") void this.workspaces.cleanup(a);
    return "done";
  }
  setStatus(id: string, status: HarnessAgent["status"], reason?: string) {
    const a = this.get(id);
    a.status = status;
    if (reason) a.reason = reason;
    this.save(a, "status");
  }
  // Recheck the actual receipt before handing it back or starting a dependent
  // task. Historical completion alone is insufficient after a revision or restart.
  validDelivery(a: HarnessAgent) {
    if (a.status !== "completed" || a.result?.outcome !== "succeeded")
      return false;
    const author = this.get(a.result.agentId);
    const attempt = author.attempts.at(-1);
    if (
      author.status !== "completed" ||
      (author.outputFiles && author.workspace?.status !== "merged") ||
      author.rootRunId !== a.rootRunId ||
      author.result?.attemptId !== a.result.attemptId ||
      attempt?.id !== a.result.attemptId
    )
      return false;
    const chain = this.deliveryChain(author);
    const basis =
      this.snapshot?.rootRunId === a.rootRunId
        ? this.snapshot.basis
        : this.basis(a.rootRunId);
    if (!chain.some((owner) => owner.id === a.id)) return false;
    for (const [index, owner] of chain.entries()) {
      const latest = owner.attempts.at(-1);
      const successor = chain[index + 1];
      if (
        latest?.state !== "completed" ||
        !this.attemptCurrent(owner, latest, basis) ||
        !this.fresh(owner) ||
        (successor &&
          (!this.transferable(owner) ||
            successor.proposalTurnId !== latest.turnId))
      )
        return false;
    }
    if (textDelivery(author)) {
      if (chain.length !== 1 || !attempt.turnId) return false;
      const reply = this.store.finalReply(
        author.executionRunId,
        attempt.turnId,
      );
      const text = reply.text.trim();
      return (
        (!author.replyItemId ||
          (reply.itemId === author.replyItemId &&
            this.sourceAvailable({
              runId: author.executionRunId,
              type: "item",
              id: author.replyItemId,
            }))) &&
        (author.replyHash ? prefix(text, 6000) : text.slice(0, 6000)) ===
          a.result.summary &&
        (!author.replyHash || capabilityHash(text) === author.replyHash)
      );
    }
    return (
      attempt.report?.outcome === "succeeded" &&
      this.validReport(author, attempt)
    );
  }
  resolveHandoff(runId: string) {
    const parent = this.forRun(runId);
    if (!parent || parent.relation === "root" || parent.status !== "waiting")
      return false;
    const children = this.children(parent),
      successor = children.findLast((a) => a.relation === "handoff");
    if (!successor || children.some((a) => !agentSettled(a))) return false;
    if (successor.status === "completed" && !this.validDelivery(successor)) {
      parent.status = "blocked";
      parent.reason = "交接结果未通过原任务的验收核对，保留接手者的记录。";
      this.save(parent, "handoff.blocked");
      return true;
    }
    parent.result = successor.result;
    parent.status =
      successor.status === "completed"
        ? "completed"
        : successor.status === "failed"
          ? "failed"
          : "blocked";
    parent.reason = parent.result
      ? `由「${successor.title}」接续：${parent.result.summary}`
      : successor.reason;
    this.save(parent, "handoff.accepted");
    return true;
  }
  interrupted(runId: string, reason: string) {
    const a = this.forRun(runId);
    if (!a || a.relation === "root" || agentSettled(a)) return;
    stopAttempt(a);
    a.status = a.attempts.at(-1)?.state === "unknown" ? "uncertain" : "paused";
    if (a.status === "uncertain") a.phase = "reconcile";
    a.reason = reason;
    this.save(a, "interrupted");
  }
  suspend(rootRunId: string, agentId?: string) {
    const all = this.list(rootRunId),
      selected = new Set(agentId ? [agentId] : all.map((a) => a.id));
    for (const a of all)
      if (a.parentId && selected.has(a.parentId)) selected.add(a.id);
    for (const a of all.filter((a) => selected.has(a.id) && !agentSettled(a))) {
      if (a.status === "proposed") {
        a.status = "cancelled";
        a.reason = "委派回合未完成，未发送。";
        this.save(a, "cancelled");
        continue;
      }
      stopAttempt(a);
      if (a.status !== "uncertain") {
        a.status = "paused";
        a.reason = "已有改动保留，接续先核对在途结果。";
        this.save(a, "paused");
      }
    }
    for (const m of this.messages(rootRunId))
      if (
        m.state === "proposed" &&
        (selected.has(m.from) ||
          (selected.has(m.to) && agentSettled(this.get(m.to))))
      ) {
        m.state = "cancelled";
        this.saveMessage(m);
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
      stopAttempt(agent);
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
  resume(
    rootRunId: string,
    agentId?: string,
    eligible: (agent: HarnessAgent) => boolean = () => true,
  ) {
    const all = this.list(rootRunId),
      selected = new Set(agentId ? [agentId] : all.map((a) => a.id));
    for (const a of all)
      if (a.parentId && selected.has(a.parentId)) selected.add(a.id);
    const resumed = all.filter(
      (a) =>
        selected.has(a.id) &&
        ["paused", "uncertain"].includes(a.status) &&
        eligible(a),
    );
    for (const a of resumed) {
      // Resuming grants eligibility, never a slot. Keep parents parked until
      // their children are settled and preserve unanswered user choices.
      const run = this.store.findRun(a.executionRunId);
      const latest = a.attempts.at(-1);
      const waiting = all.some(
        (child) =>
          child.parentId === a.id &&
          (!agentSettled(child) ||
            (child.relation === "handoff" &&
              latest?.state === "completed" &&
              child.proposalTurnId === latest.turnId)),
      );
      a.status =
        run?.status === "awaiting_input" && run.question
          ? "awaiting_input"
          : waiting
            ? "waiting"
            : a.relation === "root"
              ? "running"
              : "queued";
      if (a.attempts.some((t) => t.state === "unknown")) a.phase = "reconcile";
      delete a.reason;
      this.save(a, "resumed");
    }
    return resumed;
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

  messageAvailable(message: AgentMessage) {
    if (message.state === "cancelled" || message.state === "proposed")
      return false;
    if (message.from !== "user") return true;
    const input = this.store.input(message.key);
    // Notes to a worker that has not started yet have no separate input record.
    if (!input)
      return (
        !message.sourceRunId &&
        !this.store.isRunSourceDeleted(message.rootRunId)
      );
    if (
      (message.sourceRunId && input.runId !== message.sourceRunId) ||
      input.text !== message.text ||
      (input.runId !== message.rootRunId &&
        input.runId !== this.get(message.to).executionRunId) ||
      (input.runningMessageState &&
        input.runningMessageState !== "adjustment-delivered")
    )
      return false;
    const run = this.store.findRun(input.runId);
    return (
      !!run &&
      this.memoryAvailable(run, {
        runId: input.runId,
        type: "input",
        id: input.id,
      })
    );
  }
  private resultText(task: HarnessAgent) {
    if (!task.result) return "";
    const turn = task.attempts.at(-1)?.turnId;
    // Pre-hash records attest only to the stored summary.
    return textDelivery(task) &&
      task.replyHash &&
      turn &&
      task.result.outcome === "succeeded"
      ? this.store.finalReply(task.executionRunId, turn).text.trim()
      : task.result.summary;
  }
  private currentResult(task: HarnessAgent) {
    if (!task.result) return false;
    if (task.result.outcome === "succeeded") return this.validDelivery(task);
    const attempt = task.attempts.at(-1);
    if (task.replyItemId) {
      if (
        !this.sourceAvailable({
          runId: task.executionRunId,
          type: "item",
          id: task.replyItemId,
        })
      )
        return false;
      try {
        const item = this.store.item(task.executionRunId, task.replyItemId);
        const reply = this.store.finalReply(task.executionRunId, item.turnId);
        if (
          reply.itemId !== task.replyItemId ||
          (task.replyHash
            ? capabilityHash(reply.text.trim()) !== task.replyHash
            : reply.text.trim().slice(0, 6000) !== task.result.summary)
        )
          return false;
      } catch {
        return false;
      }
    }
    // A current failure is still useful to the coordinator, but cannot unlock a dependency.
    return (
      (task.status === "failed" || task.status === "blocked") &&
      attempt?.id === task.result.attemptId &&
      this.attemptCurrent(task, attempt) &&
      this.fresh(task) &&
      (!attempt.report || this.validReport(task, attempt))
    );
  }
  publicSources(runId: string, sourceRunId: string): ContextSource[] {
    const actor = this.forRun(runId);
    if (!actor) return [];
    const assigned = actor.sources
      .filter((s) => s.source.runId === sourceRunId && this.sourceCurrent(s))
      .map((s) => s.source);
    const evidence = this.list(actor.rootRunId).flatMap((task) =>
      readsResult(actor, task) &&
      task.result?.evidence.some((e) => e.runId === sourceRunId) &&
      this.currentResult(task)
        ? task.result.evidence.filter((e) => e.runId === sourceRunId)
        : [],
    );
    return [...assigned, ...evidence];
  }

  messageReferences(message: AgentMessage) {
    if (message.from !== "user" || !this.messageAvailable(message)) return;
    const input = this.store.input(message.key);
    if (!input?.references?.length) return;
    const ownerId =
      input.runId === message.rootRunId
        ? message.rootRunId
        : this.get(message.to).executionRunId;
    return this.inputReferences(ownerId, message.key, input);
  }

  context(
    runId: string,
    includeRoleInstructions = true,
    mode: "launch" | "inspect" = "launch",
  ) {
    const a = this.forRun(runId);
    return a
      ? this.withSnapshot(a.rootRunId, () =>
          this.frame(a, includeRoleInstructions, mode),
        )
      : null;
  }
  private frame(
    a: HarnessAgent,
    includeRoleInstructions: boolean,
    mode: "launch" | "inspect",
  ) {
    const all = this.list(a.rootRunId);
    const messages = this.messages(a.rootRunId).filter(
      (m) =>
        (m.to === a.id || (!a.parentId && m.from !== "user")) &&
        this.messageAvailable(m),
    );
    // A passive project-state read cannot acknowledge or reveal queued mail.
    const pending =
      mode === "inspect"
        ? messages.filter((m) => m.to === a.id && m.state === "queued")
        : [];
    const mailbox = messages.filter(
      (m) =>
        m.to === a.id &&
        m.state !== "recorded" &&
        (mode === "launch" || m.state !== "queued"),
    );
    const first = messageStart(mailbox, mailbox.length, 40);
    const included = mailbox.slice(first);
    const communications = a.parentId
      ? undefined
      : messages.filter(
          (m) =>
            m.from !== "user" &&
            !(mode === "inspect" && m.to === a.id && m.state === "queued"),
        );
    const results = resultIndex(
      a,
      all,
      (task) => this.currentResult(task),
      (task) => this.resultText(task),
    );
    const assignmentAvailable = this.fresh(a);
    const older = mailbox.slice(0, first).filter((m) => m.state === "queued");
    const inFrame = new Set(included.map((m) => m.id));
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
      task: assignmentAvailable ? a.task : "",
      verification: assignmentAvailable ? a.verification : "",
      resultKind: a.resultKind,
      ...deliveryView(a),
      criteria:
        a.relation !== "root" && !textDelivery(a)
          ? this.deliveryChain(a)
              .filter((t) => this.fresh(t))
              .map(({ id, task, verification, check }) => ({
                agentId: id,
                task,
                verification,
                check,
              }))
          : undefined,
      completionRetry: a.completionRetry
        ? {
            sourceTurnId: a.completionRetry,
            availableEvidence: this.reportRecords(a),
          }
        : undefined,
      access: a.access,
      phase: a.phase,
      attemptId: a.attempts.at(-1)?.id ?? null,
      basis: this.snapshot!.basis,
      tasks: all.map((b) => ({
        id: b.id,
        key: b.key,
        parentId: b.parentId,
        title: b.title,
        resultKind: b.resultKind,
        ...(ownsAssignment(a, b) && this.fresh(b) ? deliveryView(b) : {}),
        role: b.role && {
          id: b.role.id,
          name: roleDisplayName(b.role),
          toolId: b.role.toolId,
        },
        status: b.status,
        dependsOn: b.dependsOn,
        reason:
          b.reason && !b.result && ownsAssignment(a, b) && this.fresh(b)
            ? b.reason?.slice(0, 400)
            : undefined,
        ...results.entry(b),
      })),
      mailbox: included.map((m) => ({
        ...m,
        ...referenceFields(this.messageReferences(m)),
        truncated: false,
      })),
      olderMessages: first,
      olderUndelivered: older.length,
      // Point to pending instructions without turning a partial view into delivery.
      ...(pending.length
        ? { pendingMessages: pending.length, readWith: "selfme_agents_state" }
        : {}),
      pendingInstructions: [...older, ...pending]
        .filter((m) => m.kind === "instruction")
        .slice(-12)
        .map((m) => ({
          messageId: m.id,
          from: m.from,
          basisRevision: m.basisRevision,
          length: m.text.length,
        })),
      communications: communications?.slice(-16).map((m) => ({
        ...m,
        ...(inFrame.has(m.id)
          ? { text: undefined, inMailbox: true }
          : { text: prefix(m.text, 600), truncated: m.text.length > 600 }),
      })),
      earlierReviewPoints: communications
        ?.slice(0, -16)
        .filter(
          (m) =>
            m.responseTo?.decision === "unresolved" ||
            m.responseTo?.adoption === "deferred",
        )
        .slice(-12)
        .map((m) => ({
          messageId: m.id,
          from: m.from,
          to: m.to,
          basisRevision: m.basisRevision,
        })),
      olderFeedback: communications
        ?.slice(0, -16)
        .filter((m) => m.kind === "feedback").length,
      dependencyResults: results.dependencyResults,
      originalSources: a.sources.flatMap((s, index) => {
        if (!this.sourceCurrent(s)) return [];
        const { source } = s;
        const input =
          source.type === "input"
            ? this.authorizedSourceInput(source.runId, source.id)
            : undefined;
        return {
          ...source,
          index,
          quote: prefix(source.quote, 1200),
          truncated: source.quote.length > 1200,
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
              if (!this.fresh(previous)) return null;
              return {
                agentId: previous.id,
                task: previous.task,
                verification: previous.verification,
                reason: previous.reason,
              };
            })()
          : null,
      userInstructions: included
        .filter((m) => m.from === "user")
        .slice(-12)
        .map((m) => ({
          id: m.id,
          basisRevision: m.basisRevision,
          text: prefix(m.text, 160),
          truncated: m.text.length > 160,
        })),
      limits: this.limits,
    };
  }
  // Derive decisions from committed replies. A quoted point can have several
  // decisions over time, and a new assignment cannot speak for its recipient.
  private responsePage(
    message: AgentMessage,
    messages: AgentMessage[],
    beforeResponseId?: string,
  ) {
    const responses = messages.flatMap((reply) => {
      const link = reply.responseTo;
      if (
        (message.state !== "delivered" && message.state !== "acknowledged") ||
        reply.kind !== "feedback" ||
        reply.from !== message.to ||
        link?.messageId !== message.id ||
        link.agentId !== message.from ||
        !message.text.includes(link.quote) ||
        reply.basisRevision !== message.basisRevision ||
        !reply.proposalTurnId ||
        !this.messageAvailable(reply)
      )
        return [];
      // The reply body is read separately under its own access rules.
      return [
        {
          messageId: reply.id,
          agentId: reply.from,
          turnId: reply.proposalTurnId,
          recipientId: reply.to,
          ...(reply.intendedRecipientId
            ? { intendedRecipientId: reply.intendedRecipientId }
            : {}),
          state: reply.state,
          quote: link.quote,
          decision: link.decision,
          ...(link.adoption ? { adoption: link.adoption } : {}),
        },
      ];
    });
    const end = beforeResponseId
      ? responses.findIndex((reply) => reply.messageId === beforeResponseId)
      : responses.length;
    if (end < 0) throw Error("该消息的回应分页位置不存在。");
    const first = Math.max(0, end - 10);
    return {
      responded: responses.length > 0,
      responses: responses.slice(first, end),
      olderResponses: first,
    };
  }
  state(
    runId: string,
    query: AgentStateQuery,
    invocation: CapabilityInvocation,
  ) {
    const actor = this.actor(runId, invocation);
    if (query.messageId) {
      const messages = this.messages(actor.rootRunId);
      const m = messages.find((m) => m.id === query.messageId);
      if (!m || !this.messageAvailable(m))
        throw Error("消息不属于当前智能体的收件箱。");
      const recipient = m.to === actor.id && m.state !== "recorded";
      const coordinator =
        !actor.parentId && m.from !== "user" && m.kind === "feedback";
      if (!recipient && m.from !== actor.id && !coordinator)
        throw Error("消息不属于当前智能体的收件箱。");
      const page = this.responsePage(m, messages, query.beforeResponseId);
      // Sender and coordinator lookups never deliver a message to someone else.
      if (recipient && m.state === "queued")
        this.recordDelivery(m, invocation.turnId);
      return {
        message: m,
        receipt: {
          current: m.basisRevision === this.store.run(m.rootRunId).revision,
          recipientId: m.to,
          ...(m.intendedRecipientId
            ? { intendedRecipientId: m.intendedRecipientId }
            : {}),
          state: m.state,
          deliveredTurnId: m.deliveredTurnId,
          acknowledgedTurnId: m.acknowledgedTurnId,
          ...page,
        },
      };
    }
    if (query.agentId) {
      const a = this.get(query.agentId);
      if (!readsResult(actor, a))
        throw Error("这项任务的原文不在当前分工范围内。");
      const owner = ownsAssignment(actor, a) && this.fresh(a);
      const current = this.currentResult(a);
      const report = current ? a.result : undefined;
      if (query.section) {
        const index = query.index ?? -1;
        const source =
          query.section === "source" &&
          actor.id === a.id &&
          a.sources[index] &&
          this.sourceCurrent(a.sources[index])
            ? a.sources[index].source
            : query.section === "evidence"
              ? report?.evidence[index]
              : undefined;
        const text =
          query.section === "result" && report
            ? this.resultText(a)
            : source?.quote;
        if (!text) throw Error("此处原文不可用，请检查分工、版本和材料序号。");
        return {
          original: {
            agentId: a.id,
            section: query.section,
            index: query.index,
            ...(source
              ? { runId: source.runId, type: source.type, id: source.id }
              : {}),
            ...originalPage(text, query.offset),
          },
        };
      }
      return {
        agent: {
          id: a.id,
          parentId: a.parentId,
          title: a.title,
          role: a.role && {
            id: a.role.id,
            name: roleDisplayName(a.role),
            toolId: a.role.toolId,
          },
          ...(owner
            ? {
                task: a.task,
                verification: a.verification,
                check: a.check,
                access: a.access,
                reason: !a.result ? a.reason : undefined,
              }
            : {}),
          ...(owner ? deliveryView(a) : {}),
          ...(actor.id === a.id
            ? {
                availableEvidence: this.reportRecords(actor, invocation.turnId),
              }
            : {}),
          resultKind: a.resultKind,
          status: a.status,
          dependsOn: a.dependsOn,
          ...(actor.id === a.id
            ? {
                sources: a.sources.flatMap((s, index) =>
                  this.sourceCurrent(s)
                    ? [
                        {
                          ...s.source,
                          index,
                          quote: prefix(s.source.quote, 400),
                          truncated: s.source.quote.length > 400,
                        },
                      ]
                    : [],
                ),
              }
            : {}),
          feedback:
            actor.parentId && actor.id !== a.id
              ? undefined
              : this.messages(actor.rootRunId)
                  .filter(
                    (m) =>
                      m.from === a.id &&
                      m.kind === "feedback" &&
                      this.messageAvailable(m),
                  )
                  .map(({ id, to, state, intendedRecipientId }) => ({
                    messageId: id,
                    to,
                    state,
                    intendedRecipientId,
                  })),
          resultState: a.result ? (current ? "current" : "stale") : undefined,
          result: report
            ? {
                ...report,
                ...(a.replyHash && textDelivery(a)
                  ? {
                      truncated:
                        this.resultText(a).length > report.summary.length,
                    }
                  : {}),
                evidence: report.evidence.map((e, index) => ({
                  ...e,
                  index,
                  quote: prefix(e.quote, 600),
                  truncated: e.quote.length > 600,
                })),
              }
            : null,
          attempts: owner
            ? a.attempts.map(({ id, phase, state, turnId }) => ({
                id,
                phase,
                state,
                turnId,
              }))
            : undefined,
        },
      };
    }
    const mailbox = this.messages(actor.rootRunId).filter(
      (m) =>
        m.to === actor.id && m.state !== "recorded" && this.messageAvailable(m),
    );
    const end = query.beforeMessageId
      ? mailbox.findIndex((m) => m.id === query.beforeMessageId)
      : mailbox.length;
    if (end < 0) throw Error("消息分页位置不存在。");
    const start = messageStart(mailbox, end, 10);
    const page = mailbox.slice(start, end);
    this.deliver(
      runId,
      invocation.turnId,
      page.map((m) => m.id),
    );
    return {
      ...(query.beforeMessageId
        ? {}
        : {
            ...this.context(runId, true, "inspect"),
            availableEvidence: this.reportRecords(actor, invocation.turnId),
            delegation: this.delegationContext(runId),
          }),
      mailbox: this.messages(actor.rootRunId).filter((m) =>
        page.some((p) => p.id === m.id),
      ),
      hasEarlierMessages: start > 0,
    };
  }
}
