import { createHash, randomUUID } from "node:crypto";
import {
  availableContextRecord,
  contextProposeSchema,
  contextReadSchema,
  type ContextApplyResult,
  type ContextBundle,
  type ContextChange,
  type ContextReadRequest,
  type ContextRef,
  type ContextRetirement,
  type ContextSource,
  type ContextUpdate,
  type PendingContextProposal,
  type ProjectContextDecision,
  type ProjectContextRead,
  type ProjectContextRecord,
  type ProjectContextState,
  type ProjectContextView,
} from "../../contracts/src/project-context.ts";
import type { Run, RunView } from "../../contracts/src/contracts.ts";
import { Store } from "./store.ts";
import { contextTerms, contextRelevance } from "./context-engineering.ts";
import {
  latestMemories,
  dreamSource,
  memoryBoundary,
  memoryEvidenceTypes as evidenceTypes,
  memorySource,
  memorySourcePolicy,
  memoryStatuses,
  memoryText,
  readableMemoryHistory,
} from "./project-memory.ts";

const now = () => new Date().toISOString();
const clone = <T>(value: T): T => structuredClone(value);
const key = (value: { id: string; version: number }) =>
  `${value.id}@${value.version}`;
const emptyResult = (revision: number): ContextApplyResult => ({
  applied: false,
  revision,
  records: [],
  decision: null,
});

/** Scope/version checks are deterministic. Exact quotes establish provenance, not semantic truth or authorization. */
export class ProjectContextService {
  constructor(private readonly store: Store) {}

  private run(runId: string): Run & { conversationId: string } {
    const run = this.store.run(runId),
      conversationId = run.conversationId || run.id,
      conversation = this.store.conversation(conversationId);
    if (conversation.deletedAt) throw Error("来源对话已删除。");
    if (
      (conversation.scopeId ?? conversation.projectId) !== run.projectId ||
      (conversation.executionEpoch ?? 0) !== (run.executionEpoch ?? 0)
    )
      throw new Error("对话与工作的项目归属不一致。");
    return { ...run, conversationId };
  }

  private current(
    state: ProjectContextState,
    conversationId: string,
    isSourceDeleted = (runId: string) => this.store.isRunSourceDeleted(runId),
    statuses = memoryStatuses(this.store, state, isSourceDeleted),
  ): ProjectContextRecord[] {
    return latestMemories(state)
      .filter(
        (record) =>
          statuses.get(record.id) === "current" &&
          (record.scope === "project" ||
            record.conversationId === conversationId),
      )
      .map((record) => availableContextRecord(record, isSourceDeleted)!);
  }

  private decisions(
    state: ProjectContextState,
    conversationId: string,
  ): ProjectContextDecision[] {
    return state.decisions
      .filter((decision) => decision.conversationId === conversationId)
      .map((decision) => {
        const origin = this.store.run(decision.runId);
        return ["pending", "deferred"].includes(decision.status) &&
          (decision.basisProjectRevision !== state.revision ||
            decision.basisRunRevision !== origin.revision)
          ? { ...decision, status: "stale" as const }
          : decision;
      });
  }

  private history(
    state: ProjectContextState,
    conversationId: string,
    statuses: ReturnType<typeof memoryStatuses>,
    allVersions: boolean,
  ) {
    const latest = new Map(latestMemories(state).map((r) => [r.id, r]));
    const rows = allVersions ? state.records : [...latest.values()];
    return rows.flatMap((r) => {
      if (r.scope !== "project" && r.conversationId !== conversationId)
        return [];
      const memoryStatus =
        r.version === latest.get(r.id)?.version
          ? statuses.get(r.id)!
          : ("superseded" as const);
      if (
        memoryStatus !== "current" &&
        !readableMemoryHistory(this.store, state, r)
      )
        return [];
      return [{ ...r, memoryStatus }];
    });
  }

  read(
    runId: string,
    request: ContextReadRequest = { ids: null, offset: 0, limit: 40 },
  ): ProjectContextRead {
    const parsed = contextReadSchema.parse(request),
      run = this.run(runId),
      state = this.store.projectContext(run.projectId);
    const statuses = memoryStatuses(this.store, state);
    let records = parsed.history
      ? this.history(state, run.conversationId, statuses, true).reverse()
      : this.current(state, run.conversationId, undefined, statuses);
    if (parsed.query) {
      const terms = contextTerms(parsed.query);
      const relevance = new Map(
        records.map((r) => [
          r.id,
          contextRelevance(r.topic + " " + r.body, terms),
        ]),
      );
      records = records.sort(
        (a, b) =>
          relevance.get(b.id)! - relevance.get(a.id)! ||
          b.revision - a.revision,
      );
    }
    if (parsed.ids) {
      if (parsed.ids.some((id) => !records.some((record) => record.id === id)))
        throw new Error("请求的记录不存在或不适用于当前对话。");
      records = records.filter((record) => parsed.ids!.includes(record.id));
    }
    return {
      projectId: run.projectId,
      conversationId: run.conversationId,
      revision: state.revision,
      records: clone(
        records.slice(parsed.offset, parsed.offset + parsed.limit),
      ),
      count: records.length,
      decisions: clone(this.decisions(state, run.conversationId)),
      offset: parsed.offset,
      limit: parsed.limit,
      hasMore: parsed.offset + parsed.limit < records.length,
      history: !!parsed.history,
      notice: parsed.history
        ? "历史包含被取代、停用与待复核的版本，不代表当前仍生效。停用不是删除原始历史。"
        : "经验保留适用条件，使用前核对当前情况；需要查找旧版本或停止原因时使用 history=true。",
    };
  }

  private validateChange(
    state: ProjectContextState,
    run: { projectId: string; conversationId: string },
    change: ContextChange,
  ): void {
    if (change.targetId === null) return;
    const target = state.records
      .filter((record) => record.id === change.targetId)
      .at(-1);
    if (
      !target ||
      target.projectId !== run.projectId ||
      target.version !== change.targetVersion
    )
      throw new Error("记录版本已变化，请取回最新记录再提出更新。");
    if (
      target.scope !== change.scope ||
      (target.scope === "conversation" &&
        target.conversationId !== run.conversationId)
    )
      throw new Error("不能把其他对话的局部记录或不同作用域的记录直接改写。");
    if (target.version >= Number.MAX_SAFE_INTEGER)
      throw new Error("记录版本已达到安全上限。");
    if (target.kind === "decision" && change.kind !== "decision")
      throw new Error(
        "已确认决定不能改成其他记录类型；改变做法须更新决定，停止使用须明确停用。",
      );
  }

  private validateSource(run: Run, update: ContextUpdate): void {
    const source = update.source;
    if (source.runId !== run.id)
      throw new Error("来源必须属于当前项目的这段工作。");
    if (update.kind === "decision" && source.type !== "input")
      throw new Error(
        "项目决定必须引用用户原始输入，不能引用模型或工具输出冒充确认。",
      );
    if (update.kind === "finding" && source.type !== "item")
      throw new Error("发现记录必须引用实际工具执行证据。");
    if (source.type === "input") {
      const input = this.store.input(source.id);
      if (
        !input ||
        input.runId !== run.id ||
        input.delivery !== "delivered" ||
        !["goal", "supplement", "answer"].includes(input.kind) ||
        !Number.isSafeInteger(input.revision) ||
        input.revision < 1 ||
        input.revision > run.revision ||
        !input.text.includes(source.quote)
      )
        throw new Error("来源输入不存在、尚未交付，或摘录与原文不符。");
    } else {
      const item = this.store.item(run.id, source.id);
      if (
        !["completed", "failed", "declined", "interrupted"].includes(
          item.status,
        )
      )
        throw new Error("来源执行项仍在进行，不能作为已取得的依据。");
      if (update.kind === "finding" && !evidenceTypes.has(item.type))
        throw new Error("助手陈述或推理不是工具核对证据。");
      if (update.kind === "experience" && !evidenceTypes.has(item.type))
        throw new Error("经验需要实际活动或用户反馈，不能引用助手陈述自证。");
      if (
        ![item.text, item.command || "", item.details].some((part) =>
          part.includes(source.quote),
        )
      )
        throw new Error("来源摘录与实际执行记录不符。");
    }
    if (!memorySource(this.store, source)?.text.includes(source.quote))
      throw new Error(
        "协作意见、引用材料和内部维护工具不能作为用户确认或实际执行证据。",
      );
  }

  private validateUpdate(
    state: ProjectContextState,
    run: Run & { conversationId: string },
    update: ContextUpdate,
  ): void {
    this.validateChange(state, run, update);
    this.validateSource(run, update);
    if (update.kind === "experience" && !update.applicability?.trim())
      throw new Error("经验必须说明适用条件，单次结果不能泛化成永久规则。");
    const current = this.current(state, run.conversationId);
    for (const ref of update.basedOn ?? []) {
      const parent = current.find(
        (r) => r.id === ref.id && r.version === ref.version,
      );
      if (
        !parent ||
        parent.id === update.targetId ||
        (update.scope === "project" && parent.scope !== "project")
      )
        throw new Error(
          "记忆依赖已失效、循环或超出作用范围，请重新读取当前依据。",
        );
      if (update.kind === "decision" && parent.kind !== "decision")
        throw new Error("已确认决定不能以推测或工具发现作为确认依据。");
      if (
        (update.kind === "experience" || update.kind === "finding") &&
        parent.state !== "active"
      )
        throw new Error("未经确认的建议或问题不能作为发现或经验的前提。");
    }
    const source = memorySource(this.store, update.source)!;
    const policy = memorySourcePolicy(
      this.store,
      state,
      update.source,
      run.conversationId,
    );
    if (policy.use === "historical-only")
      throw new Error(
        "旧出处关联的记忆已更新或停用，不能从原历史重新创建；请取得新的用户要求或实际证据。",
      );
    const latest = latestMemories(state).filter(
      (r) =>
        r.scope === update.scope &&
        (r.scope === "project" || r.conversationId === run.conversationId),
    );
    for (const r of latest) {
      const sameTopic =
        r.kind === update.kind &&
        memoryText(r.topic) === memoryText(update.topic) &&
        memoryText(r.applicability ?? "") ===
          memoryText(update.applicability ?? "");
      if (
        r.id !== update.targetId &&
        sameTopic &&
        (memoryText(r.body) !== memoryText(update.body) ||
          r.state === "retired")
      )
        throw new Error(
          "同一主题已有记录，请使用其 targetId 与 targetVersion 更新，避免产生并列旧约定。",
        );
      if (
        ((r.id === update.targetId && r.state === "retired") ||
          (r.state === "retired" &&
            memoryText(r.body) === memoryText(update.body))) &&
        source.sequence <=
          (r.sourceBoundary?.[update.source.type] ?? Number.MAX_SAFE_INTEGER)
      )
        throw new Error(
          "停用记录只能依据停用后取得的新要求或新证据重新核对，不能复用旧来源。",
        );
    }
  }

  private validateRetirement(
    state: ProjectContextState,
    run: Run & { conversationId: string },
    retirement: ContextRetirement,
  ): ProjectContextRecord {
    const target = latestMemories(state).find(
      (r) => r.id === retirement.targetId,
    );
    if (
      !target ||
      target.version !== retirement.targetVersion ||
      target.state === "retired"
    )
      throw new Error("待停用的记录已变化，请读取最新记录。");
    const update: ContextUpdate = {
      targetId: target.id,
      targetVersion: target.version,
      kind: target.kind,
      scope: target.scope,
      topic: target.topic,
      body: target.body,
      source: retirement.source,
    };
    this.validateChange(state, run, update);
    this.validateSource(run, {
      ...update,
      kind:
        target.kind === "decision"
          ? "decision"
          : retirement.source.type === "item"
            ? "finding"
            : "proposal",
    });
    if (
      target.sourceBoundary &&
      memorySource(this.store, retirement.source)!.sequence <=
        target.sourceBoundary[retirement.source.type]
    )
      throw new Error("停止使用需要记录建立后取得的新要求或新证据。");
    return target;
  }

  propose(
    runId: string,
    payload: unknown,
    turnId?: string,
  ): {
    id: string;
    accepted: boolean;
    duplicate: boolean;
    applied: boolean;
    updateCount: number;
    decisionPending: boolean;
  } {
    const proposal = contextProposeSchema.parse(payload);
    return this.store.transaction(() => {
      const run = this.run(runId),
        nativeTurnId = turnId || run.turnId,
        hash = createHash("sha256")
          .update(JSON.stringify({ proposal, turnId: nativeTurnId }))
          .digest("hex"),
        existing = this.store.contextProposal(runId, hash);
      if (run.agent)
        throw new Error("受托工作只能向上级交回结果，不能直接修改项目记忆。");
      if (!["running", "starting"].includes(run.status))
        throw new Error("当前工作没有正在接收提案的执行回合。");
      const accepted = (
        value: PendingContextProposal,
        duplicate: boolean,
        applied = false,
      ) => ({
        id: value.id,
        accepted: true,
        duplicate,
        applied,
        updateCount:
          value.proposal.updates.length +
          (value.proposal.retirements?.length ?? 0),
        decisionPending: value.proposal.decision !== null,
      });
      if (existing?.status === "applied")
        return accepted(existing.proposal, true, true);
      const state = this.store.projectContext(run.projectId);
      if (proposal.basisProjectRevision !== state.revision)
        throw new Error(
          `项目记录已更新，当前项目 revision=${state.revision}。请重新读取。`,
        );
      if (proposal.basisRunRevision !== run.revision)
        throw new Error("当前工作已有新输入，请按最新输入重新判断。");
      if (existing?.status === "pending")
        return accepted(existing.proposal, true);
      if (existing?.status === "discarded")
        throw new Error(
          "这份旧提案已失效，请读取当前状态后在新的执行回合重新提出。",
        );
      const previous = this.store.pendingContext(runId),
        merge =
          previous &&
          previous.turnId === nativeTurnId &&
          previous.proposal.basisProjectRevision ===
            proposal.basisProjectRevision &&
          previous.proposal.basisRunRevision === proposal.basisRunRevision;
      const combined = clone(merge ? previous.proposal : proposal);
      if (merge) {
        for (const update of proposal.updates) {
          const same = combined.updates.find((value) =>
            update.targetId !== null
              ? value.targetId === update.targetId
              : JSON.stringify(value) === JSON.stringify(update),
          );
          if (same) {
            if (JSON.stringify(same) !== JSON.stringify(update))
              throw new Error(
                "同一执行回合对同一记录给出了不同更新，请先明确取舍；原提案仍保留。",
              );
          } else combined.updates.push(update);
        }
        for (const retirement of proposal.retirements ?? []) {
          combined.retirements ??= [];
          const same = combined.retirements.find(
            (r) => r.targetId === retirement.targetId,
          );
          if (same && JSON.stringify(same) !== JSON.stringify(retirement))
            throw new Error(
              "同一回合对同一记忆提出不同停止原因，请核对后重试。",
            );
          if (!same) combined.retirements.push(retirement);
        }
        if (proposal.decision) {
          if (
            combined.decision &&
            JSON.stringify(combined.decision) !==
              JSON.stringify(proposal.decision)
          )
            throw new Error(
              "同一执行回合提出了不同待决定问题，原问题仍保留，请先处理或明确重新规划。",
            );
          combined.decision = proposal.decision;
        }
        contextProposeSchema.parse(combined);
      }
      const targets = new Set<string>();
      const newTopics = new Map<string, string>();
      for (const update of combined.updates) {
        this.validateUpdate(state, run, update);
        if (!update.targetId) {
          const topic = JSON.stringify([
            update.scope,
            update.kind,
            memoryText(update.topic),
            memoryText(update.applicability ?? ""),
          ]);
          const body = memoryText(update.body);
          if (newTopics.has(topic) && newTopics.get(topic) !== body)
            throw new Error(
              "同一提案对同一主题给出了不同记忆，请明确适用条件或取舍。",
            );
          newTopics.set(topic, body);
        }
        if (update.targetId && targets.has(update.targetId))
          throw new Error("一次提案不能重复更新同一记录。");
        if (update.targetId) targets.add(update.targetId);
      }
      for (const retirement of combined.retirements ?? []) {
        this.validateRetirement(state, run, retirement);
        if (targets.has(retirement.targetId))
          throw new Error("同一提案不能同时更新和停用同一记录。");
        targets.add(retirement.targetId);
      }
      for (const option of combined.decision?.options || []) {
        const optionTargets = new Set<string>();
        for (const update of option.updates) {
          this.validateChange(state, run, update);
          if (
            update.targetId &&
            (targets.has(update.targetId) || optionTargets.has(update.targetId))
          )
            throw new Error("立即更新与待选择更新不能重复改写同一记录。");
          if (update.targetId) optionTargets.add(update.targetId);
        }
      }
      if (merge) {
        const pending = {
          ...previous,
          proposal: combined,
          hashes: [...new Set([...(previous.hashes || [previous.hash]), hash])],
        };
        this.store.updateContextProposal(pending);
        this.store.event(runId, "context.proposal.extended", {
          proposalId: pending.id,
          updateCount: combined.updates.length,
        });
        return accepted(pending, false);
      }
      this.store.discardPendingContext(runId);
      const pending: PendingContextProposal = {
        id: randomUUID(),
        runId,
        projectId: run.projectId,
        conversationId: run.conversationId,
        turnId: nativeTurnId,
        hash,
        hashes: [hash],
        proposal: combined,
        createdAt: now(),
      };
      this.store.putContextProposal(pending);
      this.store.event(runId, "context.proposed", {
        proposalId: pending.id,
        projectId: run.projectId,
        basisProjectRevision: state.revision,
      });
      return accepted(pending, false);
    });
  }

  private makeRecords(
    state: ProjectContextState,
    run: { projectId: string; conversationId: string },
    updates: ContextUpdate[],
    retirements: ContextRetirement[] = [],
    maintenance = false,
  ): ProjectContextRecord[] {
    const records: ProjectContextRecord[] = [];
    for (const update of updates) {
      this.validateChange(state, run, update);
      const current = this.current(state, run.conversationId);
      const same = current.find(
        (record) =>
          (update.targetId === null || record.id === update.targetId) &&
          record.kind === update.kind &&
          record.scope === update.scope &&
          record.topic === update.topic &&
          record.body === update.body &&
          (record.applicability ?? "") === (update.applicability ?? "") &&
          JSON.stringify(record.basedOn ?? []) ===
            JSON.stringify(update.basedOn ?? []),
      );
      if (same) continue;
      if (state.revision >= Number.MAX_SAFE_INTEGER)
        throw new Error("项目记录修订已达到安全上限。");
      const previous = update.targetId
        ? state.records.filter((record) => record.id === update.targetId).at(-1)
        : undefined;
      const record: ProjectContextRecord = {
        id: previous?.id || randomUUID(),
        version: previous ? previous.version + 1 : 1,
        revision: state.revision + 1,
        projectId: run.projectId,
        conversationId:
          update.scope === "conversation" ? run.conversationId : null,
        kind: update.kind,
        state:
          update.kind === "question"
            ? "open"
            : update.kind === "proposal"
              ? "tentative"
              : "active",
        scope: update.scope,
        topic: update.topic,
        body: update.body,
        applicability: update.applicability ?? "",
        basedOn: clone(update.basedOn ?? []),
        source: clone(update.source),
        sourceHash: memorySource(this.store, update.source)?.hash,
        sourceBoundary: memoryBoundary(this.store),
        supersedes: previous
          ? { id: previous.id, version: previous.version }
          : null,
        createdAt: now(),
      };
      state.records.push(record);
      records.push(record);
    }
    const retire = (
      previous: ProjectContextRecord,
      source: ContextSource,
      reason: string,
      cause: "user" | "evidence" | "dependency" | "consolidation",
    ) => {
      if (
        previous.version >= Number.MAX_SAFE_INTEGER ||
        state.revision >= Number.MAX_SAFE_INTEGER
      )
        throw new Error("记忆版本已达到安全上限。");
      const record: ProjectContextRecord = {
        ...previous,
        version: previous.version + 1,
        revision: state.revision + 1,
        state: "retired",
        source: clone(source),
        sourceHash: memorySource(this.store, source)?.hash,
        sourceBoundary: memoryBoundary(this.store),
        retirement: { reason, cause },
        supersedes: { id: previous.id, version: previous.version },
        createdAt: now(),
      };
      state.records.push(record);
      records.push(record);
    };
    for (const stopped of retirements) {
      const previous = latestMemories(state).find(
        (r) => r.id === stopped.targetId,
      )!;
      retire(
        previous,
        stopped.source,
        stopped.reason,
        maintenance
          ? "consolidation"
          : stopped.source.type === "input"
            ? "user"
            : "evidence",
      );
    }
    // A dependent lesson is not silently retargeted to the new version of its premise.
    const statuses = memoryStatuses(this.store, state);
    for (const r of latestMemories(state))
      if (statuses.get(r.id) === "outdated") {
        const parent = (r.basedOn ?? [])
          .map((ref) => latestMemories(state).find((p) => p.id === ref.id))
          .find(
            (p) =>
              p &&
              (p.state === "retired" ||
                !(r.basedOn ?? []).some(
                  (ref) => ref.id === p.id && ref.version === p.version,
                )),
          );
        retire(
          r,
          parent?.source ?? r.source,
          "依据已变化，重新核对后才能继续使用。",
          "dependency",
        );
      }
    if (records.length) state.revision++;
    return records;
  }

  /** Internal background writer: no fabricated user Run, no new decision or permission authority. */
  applyMaintenance(
    projectId: string,
    expectedRevision: number,
    actorId: string,
    updates: Array<
      ContextUpdate & { evidence: Array<ContextSource & { hash: string }> }
    >,
    retirements: ContextRetirement[],
  ): ProjectContextRecord[] {
    return this.store.transaction(() => {
      const state = this.store.projectContext(projectId),
        owner = { projectId, conversationId: actorId };
      if (state.revision !== expectedRevision)
        throw Error("项目记忆已变化，这次候选需要重新整理。");
      const statuses = memoryStatuses(this.store, state),
        current = this.current(state, actorId, undefined, statuses),
        affected = new Set<string>();
      const topics = new Set<string>(),
        changing = new Set(
          [
            ...updates.map((u) => u.targetId),
            ...retirements.map((r) => r.targetId),
          ].filter((id): id is string => !!id),
        );
      const checkSource = (source: ContextSource) => {
        const actual = dreamSource(this.store, state, source, statuses);
        if (!actual?.complete || !actual.text.includes(source.quote))
          throw Error("整理出处已经变化或超出范围。");
        return actual;
      };
      for (const update of updates) {
        const topic = JSON.stringify([
          memoryText(update.topic),
          memoryText(update.applicability ?? ""),
        ]);
        if (
          topics.has(topic) ||
          update.basedOn?.some((ref) => changing.has(ref.id))
        )
          throw Error("同批记忆的主题或前提发生冲突。");
        topics.add(topic);
        if (
          update.kind !== "experience" ||
          update.scope !== "project" ||
          !update.applicability?.trim()
        )
          throw Error("后台只能保存有适用条件的项目经验。");
        if (
          latestMemories(state).some(
            (r) =>
              r.scope === "project" &&
              r.state === "retired" &&
              r.retirement?.cause === "user" &&
              (memoryText(r.topic) === memoryText(update.topic) ||
                memoryText(r.body) === memoryText(update.body)),
          )
        )
          throw Error("用户明确遗忘的内容不能由后台恢复。");
        this.validateChange(state, owner, update);
        if (update.targetId) {
          const target = latestMemories(state).find(
            (r) => r.id === update.targetId,
          )!;
          if (target.kind !== "experience" || affected.has(target.id))
            throw Error("经验更新目标不适用或重复。");
          affected.add(target.id);
          if (
            target.state === "retired" &&
            checkSource(update.source).sequence <=
              (target.sourceBoundary?.[update.source.type] ??
                Number.MAX_SAFE_INTEGER)
          )
            throw Error("旧经验不能用停用前的材料重新启用。");
        }
        for (const ref of update.basedOn ?? [])
          if (
            !current.some(
              (r) =>
                r.id === ref.id &&
                r.version === ref.version &&
                r.state === "active",
            ) ||
            ref.id === update.targetId
          )
            throw Error("经验前提已经变化。");
        checkSource(update.source);
        if (
          !update.evidence.length ||
          !update.evidence.some(
            (e) =>
              e.type === "item" &&
              evidenceTypes.has(this.store.item(e.runId, e.id).type),
          )
        )
          throw Error("自动经验需要实际活动证据。");
        for (const e of update.evidence)
          if (checkSource(e).hash !== e.hash)
            throw Error("经验的支持证据已更正。");
        const sameTopic = current.find(
          (r) =>
            r.kind === "experience" &&
            r.topic === update.topic &&
            (r.applicability ?? "") === update.applicability,
        );
        if (
          sameTopic &&
          sameTopic.id !== update.targetId &&
          sameTopic.body !== update.body
        )
          throw Error("已有同主题经验，请更新对应版本。");
      }
      for (const retirement of retirements) {
        const target = current.find(
          (r) =>
            r.id === retirement.targetId &&
            r.version === retirement.targetVersion,
        );
        if (
          !target ||
          target.scope !== "project" ||
          target.kind === "decision" ||
          affected.has(target.id)
        )
          throw Error("后台不能撤销用户决定或重复改写记忆。");
        checkSource(retirement.source);
        affected.add(target.id);
      }
      const records = this.makeRecords(
        state,
        owner,
        updates,
        retirements,
        true,
      );
      for (const r of records) {
        const update = updates.find(
          (u) =>
            u.targetId === r.id ||
            (!u.targetId && u.topic === r.topic && u.body === r.body),
        );
        if (update && r.state !== "retired")
          r.evidence = clone(update.evidence);
      }
      this.store.putProjectContext(state);
      this.store.event(null, "memory.dream.applied", {
        actorId,
        projectId,
        revision: state.revision,
        refs: records.map(({ id, version }) => ({ id, version })),
      });
      return clone(records);
    });
  }

  applyPending(runId: string, expectedRunRevision: number): ContextApplyResult {
    return this.store.transaction(() => {
      const pending = this.store.pendingContext(runId),
        run = this.run(runId),
        state = this.store.projectContext(run.projectId);
      if (!pending) return emptyResult(state.revision);
      if (
        run.agent ||
        pending.conversationId !== run.conversationId ||
        pending.projectId !== run.projectId ||
        expectedRunRevision !== run.revision ||
        pending.proposal.basisRunRevision !== run.revision ||
        ["paused", "pausing", "failed", "recoverable"].includes(run.status)
      ) {
        this.store.finishContextProposal(pending.id, "discarded");
        this.store.event(runId, "context.discarded", {
          proposalId: pending.id,
          reason: "run-changed",
        });
        return { ...emptyResult(state.revision), discarded: true };
      }
      if (pending.proposal.basisProjectRevision !== state.revision) {
        this.store.finishContextProposal(pending.id, "discarded");
        this.store.event(runId, "context.discarded", {
          proposalId: pending.id,
          reason: "project-changed",
        });
        return {
          ...emptyResult(state.revision),
          discarded: true,
          rejected: `项目记录已更新，当前项目 revision=${state.revision}，旧提案未应用。`,
        };
      }
      try {
        for (const update of pending.proposal.updates) {
          this.validateUpdate(state, run, update);
        }
        for (const retirement of pending.proposal.retirements ?? [])
          this.validateRetirement(state, run, retirement);
      } catch (error) {
        this.store.finishContextProposal(pending.id, "discarded");
        return {
          ...emptyResult(state.revision),
          discarded: true,
          rejected: error instanceof Error ? error.message : "提案依据已变化。",
        };
      }
      const records = this.makeRecords(
        state,
        run,
        pending.proposal.updates,
        pending.proposal.retirements,
      );
      let decision: ProjectContextDecision | null = null;
      if (pending.proposal.decision) {
        decision = {
          id: randomUUID(),
          projectId: run.projectId,
          conversationId: run.conversationId,
          runId,
          messageId: pending.turnId
            ? this.store
                .items(runId, true)
                .filter(
                  (item) =>
                    item.turnId === pending.turnId &&
                    item.type === "agentMessage" &&
                    item.status === "completed",
                )
                .at(-1)?.id || null
            : null,
          basisProjectRevision: state.revision,
          basisRunRevision: run.revision,
          title: pending.proposal.decision.title,
          options: clone(pending.proposal.decision.options),
          status: "pending",
          selectedOptionId: null,
          createdAt: now(),
          updatedAt: now(),
        };
        state.decisions.push(decision);
      }
      this.store.putProjectContext(state);
      const result: ContextApplyResult = {
        applied: true,
        revision: state.revision,
        records,
        decision,
      };
      this.store.finishContextProposal(pending.id, "applied", result);
      this.store.event(runId, "context.applied", {
        proposalId: pending.id,
        revision: state.revision,
        refs: records.map(({ id, version }) => ({ id, version })),
        decisionId: decision?.id || null,
      });
      return clone(result);
    });
  }

  discardPending(runId: string): void {
    this.store.transaction(() => {
      const pending = this.store.pendingContext(runId);
      if (!pending) return;
      this.store.discardPendingContext(runId);
      this.store.event(runId, "context.discarded", {
        proposalId: pending.id,
        reason: "turn-not-completed",
      });
    });
  }

  bundle(
    runId: string,
    budget: {
      maxRecords?: number;
      maxCharacters?: number;
      query?: string;
      knownRefs?: ContextRef[];
      previousRefs?: ContextRef[];
      allowDecisionReferences?: boolean;
    } = {},
  ): ContextBundle {
    return this.store.transaction(() => {
      const run = this.run(runId),
        state = this.store.projectContext(run.projectId),
        limit = budget.maxRecords ?? 60,
        characters = budget.maxCharacters ?? 24000;
      if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        !Number.isSafeInteger(characters) ||
        characters < 1
      )
        throw new Error("上下文预算无效。");
      const priority = (record: ProjectContextRecord) =>
        record.kind === "decision" && record.state === "active"
          ? 0
          : record.kind === "question"
            ? 1
            : record.kind === "finding"
              ? 2
              : 3;
      const terms = contextTerms(budget.query ?? "");
      const current = this.current(state, run.conversationId);
      const relevance = new Map(
        current.map((r) => [
          r.id,
          contextRelevance(r.topic + " " + r.body, terms),
        ]),
      );
      const known = new Set((budget.knownRefs ?? []).map(key));
      const retained = current
        .filter((record) => known.has(key(record)))
        .map(({ id, version }) => ({ id, version }));
      const currentKeys = new Set(current.map(key));
      const invalidated = (
        budget.previousRefs ??
        budget.knownRefs ??
        []
      ).filter((ref) => !currentKeys.has(key(ref)));
      const records = current
          .filter((record) => !known.has(key(record)))
          .sort(
            (a, b) =>
              (priority(a) === 0 ? 0 : 1) - (priority(b) === 0 ? 0 : 1) ||
              relevance.get(b.id)! - relevance.get(a.id)! ||
              priority(a) - priority(b) ||
              b.revision - a.revision ||
              a.id.localeCompare(b.id),
          ),
        selected: ProjectContextRecord[] = [],
        unloaded: ProjectContextRecord[] = [];
      let size = 2;
      for (const record of records) {
        const cost = JSON.stringify(record).length + 1;
        if (selected.length < limit && size + cost <= characters) {
          selected.push(record);
          size += cost;
        } else if (priority(record) === 0) {
          if (budget.allowDecisionReferences) unloaded.push(record);
          else
            throw new Error(
              "有效项目决定超出上下文预算，不能静默省略；请缩小工作范围或调整预算。",
            );
        }
      }
      const omittedCount = records.length - selected.length;
      const bundle: ContextBundle = {
        bundleId: randomUUID(),
        projectId: run.projectId,
        conversationId: run.conversationId,
        runId,
        revision: state.revision,
        refs: selected.map(({ id, version }) => ({ id, version })),
        mode: retained.length ? "delta" : "full",
        retainedRefs: retained,
        invalidatedRefs: invalidated,
        unloadedDecisionRefs: unloaded
          .slice(0, 40)
          .map(({ id, version, topic }) => ({
            id,
            version,
            topic: topic.slice(0, 120),
          })),
        unloadedDecisionsCount: unloaded.length,
        snapshots: clone(selected),
        state: "queued",
        turnId: null,
        truncated: omittedCount > 0,
        omittedCount,
        notice: omittedCount
          ? `还有 ${omittedCount} 条适用记录未放入本次上下文${unloaded.length ? `，其中 ${unloaded.length} 条是有效决定，执行前须取回有关原文` : ""}；可使用项目上下文读取工具分页取回，未读取的内容不代表已交付。`
          : "",
        createdAt: now(),
      };
      this.store.putContextBundle(bundle);
      this.store.event(runId, "context.queued", {
        bundleId: bundle.bundleId,
        revision: bundle.revision,
        refs: bundle.refs,
        omittedCount,
      });
      return clone(bundle);
    });
  }

  deliver(bundleId: string, turnId: string): ContextBundle {
    if (!turnId.trim()) throw new Error("缺少实际执行回合标识。");
    return this.store.transaction(() => {
      const bundle = this.store.contextBundle(bundleId);
      this.run(bundle.runId);
      if (bundle.state === "delivered") {
        if (bundle.turnId !== turnId)
          throw new Error("同一交付记录不能改指另一个执行回合。");
        return bundle;
      }
      bundle.state = "delivered";
      bundle.turnId = turnId;
      this.store.putContextBundle(bundle);
      this.store.event(bundle.runId, "context.delivered", {
        bundleId,
        turnId,
        revision: bundle.revision,
      });
      return bundle;
    });
  }

  uncertain(bundleId: string): void {
    this.store.transaction(() => {
      const bundle = this.store.contextBundle(bundleId);
      if (bundle.state !== "queued") return;
      bundle.state = "uncertain";
      this.store.putContextBundle(bundle);
      this.store.event(bundle.runId, "context.uncertain", { bundleId });
    });
  }

  resolve(
    runId: string,
    decisionId: string,
    expectedRevision: number,
    optionId: string,
    sourceInputId: string,
  ): ContextApplyResult {
    return this.store.transaction(() => {
      const run = this.run(runId),
        state = this.store.projectContext(run.projectId),
        decision = state.decisions.find((value) => value.id === decisionId);
      if (
        !decision ||
        decision.runId !== run.id ||
        decision.conversationId !== run.conversationId
      )
        throw new Error("这项选择不属于当前对话的工作。");
      if (decision.status === "resolved") {
        if (decision.selectedOptionId !== optionId)
          throw new Error("这项选择已处理，不能用另一选项覆盖历史。");
        return { ...emptyResult(state.revision), decision };
      }
      if (
        !["pending", "deferred"].includes(decision.status) ||
        expectedRevision !== decision.basisProjectRevision ||
        state.revision !== expectedRevision ||
        decision.basisRunRevision !== run.revision
      )
        throw new Error(
          "这项选择的项目版本或输入已变化，请按当前依据重新判断。",
        );
      if (["running", "starting", "pausing"].includes(run.status) && run.turnId)
        throw new Error("当前执行回合仍在进行，请等待或先停止后再选择。");
      const option = decision.options.find((value) => value.id === optionId);
      if (!option) throw new Error("这个选项不存在。");
      if (this.store.input(sourceInputId))
        throw new Error("选择输入标识已经使用。");
      for (const update of option.updates)
        this.validateChange(state, run, update);
      if (run.revision >= Number.MAX_SAFE_INTEGER)
        throw new Error("工作修订已达到安全上限。");
      const text = `对项目选择“${decision.title}”明确采用“${option.label}”（${option.id}）：${option.description}`;
      const source: ContextSource = {
        runId,
        type: "input",
        id: sourceInputId,
        quote: text,
      };
      this.store.putInput({
        id: sourceInputId,
        runId,
        text,
        kind: "answer",
        revision: run.revision + 1,
        delivery: "queued",
        createdAt: now(),
      });
      // The explicit click is already durable user confirmation even while its native delivery is queued.
      decision.status = "resolved";
      decision.selectedOptionId = optionId;
      decision.sourceInputId = sourceInputId;
      decision.updatedAt = now();
      const records = this.makeRecords(
        state,
        run,
        option.updates.map((update) => ({ ...update, source })),
      );
      run.revision++;
      run.handoff = null;
      run.updatedAt = now();
      this.store.putRun(run);
      this.store.putProjectContext(state);
      this.store.discardPendingContext(runId);
      this.store.event(runId, "context.resolved", {
        decisionId,
        optionId,
        inputId: sourceInputId,
        revision: state.revision,
      });
      return {
        applied: true,
        revision: state.revision,
        records: clone(records),
        decision: clone(decision),
      };
    });
  }

  defer(
    runId: string,
    decisionId: string,
    expectedRevision: number,
  ): ProjectContextDecision {
    return this.store.transaction(() => {
      const run = this.run(runId),
        state = this.store.projectContext(run.projectId),
        decision = state.decisions.find((value) => value.id === decisionId);
      if (
        !decision ||
        decision.runId !== runId ||
        decision.conversationId !== run.conversationId ||
        !["pending", "deferred"].includes(decision.status) ||
        decision.basisProjectRevision !== expectedRevision ||
        state.revision !== expectedRevision ||
        decision.basisRunRevision !== run.revision
      )
        throw new Error("这项选择已变化，请查看当前依据。");
      if (decision.status === "deferred") return decision;
      decision.status = "deferred";
      decision.updatedAt = now();
      this.store.putProjectContext(state);
      this.store.event(runId, "context.deferred", {
        decisionId,
        revision: state.revision,
      });
      return clone(decision);
    });
  }

  views(
    executionRuns: readonly (Run &
      Partial<Pick<RunView, "inputs">>)[] = this.store.runs(),
  ): ProjectContextView[] {
    const conversations = this.store.conversations();
    const deletedConversations = new Set(
      conversations.filter((c) => c.deletedAt).map((c) => c.id),
    );
    const runs = new Map(executionRuns.map((run) => [run.id, run]));
    const sourceConversation = (runId: string) =>
      runs.get(runId)?.conversationId ?? runId;
    const isSourceDeleted = (runId: string) =>
      deletedConversations.has(sourceConversation(runId));
    return conversations
      .filter((conversation) => !conversation.deletedAt)
      .map((conversation) => {
        const state = this.store.projectContext(
            conversation.scopeId ?? conversation.projectId!,
          ),
          bundles = this.store.contextBundles(conversation.id),
          statuses = memoryStatuses(this.store, state, isSourceDeleted),
          records = this.current(
            state,
            conversation.id,
            isSourceDeleted,
            statuses,
          );
        const history = this.history(state, conversation.id, statuses, false);
        const delivered = bundles.findLast(
          (bundle) =>
            bundle.state === "delivered" &&
            bundle.projectId === state.projectId &&
            (runs.get(bundle.runId)?.executionEpoch ?? 0) ===
              (conversation.executionEpoch ?? 0),
        );
        const changes: ProjectContextRecord[] = [];
        if (delivered && history.length) {
          const known = new Map(
            [...(delivered.retainedRefs ?? []), ...delivered.refs].map(
              (ref) => [ref.id, ref.version],
            ),
          );
          const task = runs.get(delivered.runId);
          const recent = (
            task?.inputs ?? this.store.inputs(delivered.runId)
          ).at(-1);
          const query = [task?.goal, recent?.text].filter(Boolean).join(" ");
          const terms = contextTerms(query);
          const normalized = memoryText(query);
          for (const record of history) {
            const version = known.get(record.id);
            if (version === record.version) {
              if (record.memoryStatus === "outdated") changes.push(record);
              continue;
            }
            if (sourceConversation(record.source.runId) === conversation.id)
              continue;
            const topic = memoryText(record.topic);
            if (
              version !== undefined ||
              (record.revision > delivered.revision &&
                record.memoryStatus === "current" &&
                ((topic.length >= 2 && normalized.includes(topic)) ||
                  contextRelevance(record.topic + " " + record.body, terms) >=
                    2))
            )
              changes.push(record);
          }
        }
        const deletedSourceRunIds = [
          ...new Set(
            [...history, ...bundles.flatMap((b) => b.snapshots)]
              .map((r) => r.source.runId)
              .filter(isSourceDeleted),
          ),
        ];
        return {
          projectId: state.projectId,
          conversationId: conversation.id,
          revision: state.revision,
          records: clone(records),
          decisions: clone(this.decisions(state, conversation.id)),
          bundles: clone(bundles),
          changes: clone(changes),
          memoryHistory: clone(history),
          ...(deletedSourceRunIds.length ? { deletedSourceRunIds } : {}),
        };
      });
  }
}
