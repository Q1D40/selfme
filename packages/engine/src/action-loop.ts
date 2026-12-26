import { isInternalActivity } from "../../contracts/src/tool-identity.ts";
import { randomUUID } from "node:crypto";
import {
  actionProposalSchema,
  actionResultSchema,
  type ActionAssignment,
  type ActionBasis,
  type ActionDispatch,
  type ActionEvidence,
  type HarnessAction,
} from "../../contracts/src/action-loop.ts";
import type { ContextSource } from "../../contracts/src/project-context.ts";
import type { CapabilityInvocation } from "../../contracts/src/capability-runtime.ts";
import { capabilityHash } from "./capability-registry.ts";
import { Store } from "./store.ts";

const now = () => new Date().toISOString();
const active = new Set([
  "proposed",
  "accepted",
  "executing",
  "review-pending",
  "reviewing",
  "uncertain",
  "reconciling",
]);
const activityTypes = new Set([
  "commandExecution",
  "fileChange",
  "webSearch",
  "mcpToolCall",
  "dynamicToolCall",
]);
const same = (a: ActionBasis, b: ActionBasis) =>
  capabilityHash(a) === capabilityHash(b);
const canRebase = (a: HarnessAction) =>
  ["stale", "cancelled"].includes(a.status) &&
  a.dispatches.every((d) => d.status === "cancelled" && !d.turnId);

/** MCP text lives inside structured results; its JSON-escaped representation is not the visible quote. */
function evidenceTexts(item: {
  text: string;
  command: string | null;
  details: string;
}) {
  const texts = [item.text, item.command ?? "", item.details];
  try {
    const details = JSON.parse(item.details);
    if (details.type === "fileChange" && Array.isArray(details.changes)) {
      for (const change of details.changes) {
        if (typeof change?.path === "string") texts.push(change.path);
        if (typeof change?.diff === "string") texts.push(change.diff);
      }
    }
    const pending: { value: unknown; depth: number }[] = [
      { value: details.result, depth: 0 },
    ];
    for (let n = 0; pending.length && n < 10000; n++) {
      const { value, depth } = pending.pop()!;
      if (typeof value === "string") texts.push(value);
      else if (value && typeof value === "object" && depth < 12)
        for (const child of Object.values(value))
          pending.push({ value: child, depth: depth + 1 });
    }
  } catch {
    /* Legacy records may have plain-text details. */
  }
  return texts;
}

/** Prefer visible tool text. Do not send the serialized request, tool
 * arguments, hidden reasoning, or raw metadata to the model as a quote. */
export function evidenceExcerpt(item: {
  type: string;
  text: string;
  command: string | null;
  details: string;
}) {
  if (item.text.trim()) return item.text.trim();
  try {
    const record = JSON.parse(item.details);
    if (item.type === "fileChange" && Array.isArray(record.changes)) {
      for (const change of record.changes) {
        if (typeof change?.diff === "string" && change.diff.trim())
          return change.diff.trim();
        if (typeof change?.path === "string" && change.path.trim())
          return change.path.trim();
      }
    }
    if (item.type === "mcpToolCall" || item.type === "dynamicToolCall") {
      const content = record.result?.content;
      for (const field of [
        record.result,
        content,
        record.result?.file?.content,
        record.result?.text,
      ]) {
        if (typeof field === "string" && field.trim()) return field.trim();
      }
      if (Array.isArray(content))
        for (const entry of content) {
          for (const body of [entry, entry?.content]) {
            if (
              ["text", "inputText"].includes(body?.type) &&
              typeof body.text === "string" &&
              body.text.trim()
            )
              return body.text.trim();
          }
        }
    }
  } catch {
    /* No verified excerpt. */
  }
  return item.command?.trim() ?? "";
}

export function actionEvidence(
  store: Store,
  runId: string,
  source: ContextSource,
  turnId?: string,
): ActionEvidence {
  if (source.runId !== runId)
    throw Error("行动依据必须来自本次工作；先读取有关资料并保留本轮证据。");
  if (source.type === "input") {
    const input = store.input(source.id);
    if (
      turnId ||
      !input ||
      input.runId !== runId ||
      input.delivery !== "delivered" ||
      !input.text.includes(source.quote)
    )
      throw Error("用户依据尚未交付、摘录不符，或不能作为本次核对的执行证据。");
    return { source, type: "input", hash: capabilityHash(input) };
  }
  const item = store.item(runId, source.id);
  if (
    !activityTypes.has(item.type) ||
    !["completed", "failed", "interrupted", "declined"].includes(item.status) ||
    (turnId && item.turnId !== turnId) ||
    !evidenceTexts(item).some((s) => s.includes(source.quote))
  )
    throw Error(
      "需要当前工作实际完成的工具记录和准确摘录，助手陈述不能代替执行证据。",
    );
  // SelfMe's own memory/report calls cannot recursively certify themselves.
  if (item.type === "dynamicToolCall" || item.type === "mcpToolCall") {
    let native: Record<string, unknown> = {};
    try {
      native = JSON.parse(item.details);
    } catch {
      /* validated as evidence below */
    }
    if (isInternalActivity(native))
      throw Error("内核报告或方法读取不是产物检查证据。");
  }
  return {
    source,
    type: item.type,
    turnId: item.turnId,
    hash: capabilityHash({
      type: item.type,
      status: item.status,
      text: item.text,
      command: item.command,
      exitCode: item.exitCode,
      details: item.details,
    }),
  };
}

/** Durable acceptance and orchestration. Native tools still execute in their original CLI. */
export class ActionLoop {
  constructor(
    private readonly store: Store,
    private readonly basis: (runId: string) => ActionBasis,
  ) {
    // Recover records only; never dispatch work from the constructor.
    for (const row of store.db
      .prepare("SELECT data FROM harness_actions")
      .all()) {
      const action = JSON.parse(String(row.data)) as HarnessAction;
      const pending = action.dispatches.at(-1);
      if (action.status === "proposed") {
        action.status = "cancelled";
        action.reason = "原建议回合未正常交付，不自动采用。";
        this.save(action, "proposal.cancelled");
      }
      if (pending && ["dispatching", "running"].includes(pending.status)) {
        pending.status = "unknown";
        pending.completedAt = now();
        action.status = "uncertain";
        action.reason = "执行连接已中断；先核对现场，不重放原任务。";
        this.save(action, "recovery.required");
      }
    }
  }

  list(runId: string): HarnessAction[] {
    return this.store.db
      .prepare("SELECT data FROM harness_actions WHERE run_id=? ORDER BY rowid")
      .all(runId)
      .map((row) => JSON.parse(String(row.data)) as HarnessAction);
  }
  private current(runId: string) {
    return this.list(runId).find((a) => active.has(a.status));
  }
  pending(runId: string) {
    return this.current(runId);
  }
  context(runId: string, limit = 8) {
    return this.list(runId)
      .slice(-limit)
      .map((a) => ({
        actionId: a.id,
        key: a.proposal.key,
        objective: a.proposal.objective,
        status: a.status,
        reason: a.reason,
        canRebase: canRebase(a),
        dispatches: a.dispatches.map((d) => ({
          id: d.id,
          phase: d.phase,
          status: d.status,
          turnId: d.turnId,
          outcome: d.report?.outcome,
          summary: d.report?.summary,
        })),
      }));
  }
  private get(id: string): HarnessAction {
    const row = this.store.db
      .prepare("SELECT data FROM harness_actions WHERE id=?")
      .get(id);
    if (!row) throw Error("受托工作不存在。");
    return JSON.parse(String(row.data)) as HarnessAction;
  }
  private save(action: HarnessAction, event: string) {
    action.updatedAt = now();
    this.store.db
      .prepare(
        "INSERT INTO harness_actions(id,run_id,action_key,status,data) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,data=excluded.data",
      )
      .run(
        action.id,
        action.runId,
        action.proposal.key,
        action.status,
        JSON.stringify(action),
      );
    this.store.event(action.runId, "action." + event, {
      actionId: action.id,
      status: action.status,
      dispatchId: action.dispatches.at(-1)?.id,
      reason: action.reason,
    });
  }

  private source(
    runId: string,
    source: ContextSource,
    turnId?: string,
  ): ActionEvidence {
    return actionEvidence(this.store, runId, source, turnId);
  }
  private fresh(runId: string, sources: ActionEvidence[], turnId?: string) {
    try {
      return sources.every(
        (s) => this.source(runId, s.source, turnId).hash === s.hash,
      );
    } catch {
      return false;
    }
  }
  private root(runId: string, invocation: CapabilityInvocation) {
    const run = this.store.run(runId);
    if (
      invocation.actorThreadId !== run.threadId ||
      invocation.turnId !== run.turnId ||
      run.status !== "running"
    )
      throw Error(
        "只有当前受托主回合可以安排外层接续，子智能体仍通过原生协作返回结果。",
      );
    return run;
  }

  propose(runId: string, payload: unknown, invocation: CapabilityInvocation) {
    const proposal = actionProposalSchema.parse(payload),
      hash = capabilityHash(proposal);
    return this.store.transaction(() => {
      const run = this.root(runId, invocation);
      if (run.experience)
        throw Error("当前体验阶段沿用已有发现、修复和复验流程，不另起委派。");
      const previous = this.list(runId).find(
        (a) => a.proposal.key === proposal.key,
      );
      if (previous) {
        if (previous.proposalHash === hash)
          return {
            actionId: previous.id,
            status: previous.status,
            duplicate: true,
            note: "返回已有记录，不会重复安排执行。",
          };
        if (proposal.replacesActionId !== previous.id || !canRebase(previous))
          throw Error(
            "同一行动标识不能改作不同任务；仅可确认未曾发送的过期或取消建议可以明确引用 replacesActionId，按最新依据重审。",
          );
      } else if (proposal.replacesActionId) {
        throw Error("要重审的原行动与稳定标识不符。");
      }
      if (this.current(runId))
        throw Error("先完成或核对当前受托工作，再安排下一项。");
      const basis = this.basis(runId);
      if (
        proposal.basisRunRevision !== basis.runRevision ||
        proposal.basisProjectRevision !== basis.projectRevision
      )
        throw Error("行动依据已变化，请读取当前目标和项目背景后重新判断。");
      const sources = proposal.sources.map((s) => this.source(runId, s));
      if (!sources.some((s) => s.type === "input"))
        throw Error(
          "委派必须关联本轮已经交付的用户输入；资料与计划本身不产生新授权。",
        );
      const action: HarnessAction = {
        id: previous?.id ?? randomUUID(),
        runId,
        proposal,
        proposalHash: hash,
        proposalTurnId: invocation.turnId,
        invocationId: invocation.id,
        basis,
        sources,
        ...(previous
          ? {
              priorProposals: [
                ...(previous.priorProposals ?? []),
                {
                  proposal: previous.proposal,
                  proposalHash: previous.proposalHash,
                  proposalTurnId: previous.proposalTurnId,
                  invocationId: previous.invocationId,
                  basis: previous.basis,
                  sources: previous.sources,
                  dispatches: previous.dispatches,
                  invalidatedAt: previous.updatedAt,
                },
              ],
            }
          : {}),
        status: "proposed",
        dispatches: [],
        createdAt: previous?.createdAt ?? now(),
        updatedAt: now(),
      };
      this.save(action, previous ? "proposal.rebased" : "proposed");
      return {
        actionId: action.id,
        status: action.status,
        duplicate: false,
        note: "建议已记录；当前回合成功结束后，SelfMe 会复核依据与权限，再委派完整任务。不要在本回合提前执行该委派。",
      };
    });
  }

  /** Persist the dispatch identity BEFORE sending a mutating turn/start request. */
  prepare(runId: string, sessionId: string): ActionAssignment | null {
    return this.store.transaction(() => {
      const action = this.current(runId);
      if (!action || action.status === "proposed") return null;
      const latest = action.dispatches.at(-1);
      if (latest && ["dispatching", "running"].includes(latest.status))
        throw Error("上一项委派尚未取得确定结果，不能再次发送。");
      const basis = this.basis(runId);
      if (
        action.status === "accepted" &&
        (!same(action.basis, basis) || !this.fresh(runId, action.sources))
      ) {
        action.status = "stale";
        action.reason =
          "执行前目标、项目依据、能力或权限已变化；旧建议不再分派。";
        this.save(action, "stale");
        return null;
      }
      if (
        action.dispatches.filter((d) => d.phase === "reconcile").length >= 3
      ) {
        action.status = "blocked";
        action.reason = "连续现场核对仍未取得确定结果，已停止接续。";
        this.save(action, "blocked");
        return null;
      }
      const phase =
        action.status === "accepted"
          ? "execute"
          : action.status === "uncertain" || !same(action.basis, basis)
            ? "reconcile"
            : "verify";
      if (
        phase === "execute" &&
        action.dispatches.some((d) => d.phase === "execute")
      )
        throw Error("已经发送过的实施任务不能重放。");
      const run = this.store.run(runId);
      if (!run.threadId) throw Error("尚未建立可用的执行会话。");
      const dispatch: ActionDispatch = {
        id: randomUUID(),
        phase,
        basis,
        status: "dispatching",
        threadId: run.threadId,
        turnId: null,
        sessionId,
        createdAt: now(),
      };
      action.dispatches.push(dispatch);
      action.status =
        phase === "execute"
          ? "executing"
          : phase === "verify"
            ? "reviewing"
            : "reconciling";
      this.save(action, "dispatch.prepared");
      return this.assignment(action, dispatch);
    });
  }
  private assignment(
    action: HarnessAction,
    dispatch: ActionDispatch,
  ): ActionAssignment {
    return {
      actionId: action.id,
      dispatchId: dispatch.id,
      phase: dispatch.phase,
      objective: action.proposal.objective,
      task: action.proposal.task,
      verification: action.proposal.verification,
      basis: dispatch.basis,
      previousResults: action.dispatches
        .filter((d) => d.id !== dispatch.id)
        .map((d) => ({
          phase: d.phase,
          status: d.status,
          turnId: d.turnId,
          ...(d.report
            ? {
                report: {
                  outcome: d.report.outcome,
                  summary: d.report.summary,
                  evidence: d.report.evidence.map(({ runId, type, id }) => ({
                    runId,
                    type,
                    id,
                  })),
                },
              }
            : {}),
        })),
    };
  }
  ready(runId: string, dispatchId: string) {
    return this.store.transaction(() => {
      const action = this.current(runId),
        dispatch = action?.dispatches.at(-1);
      if (
        !action ||
        !dispatch ||
        dispatch.id !== dispatchId ||
        dispatch.status !== "dispatching"
      )
        return false;
      if (
        same(dispatch.basis, this.basis(runId)) &&
        (dispatch.phase !== "execute" || this.fresh(runId, action.sources))
      )
        return true;
      dispatch.status = "cancelled";
      dispatch.completedAt = now();
      action.status = dispatch.phase === "execute" ? "stale" : "uncertain";
      action.reason = "发送前依据已变化，本次分派未发送。";
      this.save(action, "dispatch.cancelled");
      return false;
    });
  }
  attach(runId: string, dispatchId: string | null, turnId: string) {
    if (!dispatchId) return;
    this.store.transaction(() => {
      const action = this.list(runId).find((a) =>
        a.dispatches.some((d) => d.id === dispatchId),
      );
      const dispatch = action?.dispatches.find((d) => d.id === dispatchId);
      if (!action || !dispatch) throw Error("委派记录已失效。");
      if (dispatch.turnId && dispatch.turnId !== turnId)
        throw Error("委派已绑定到另一执行回合。");
      if (!["dispatching", "running"].includes(dispatch.status)) return;
      dispatch.turnId = turnId;
      dispatch.status = "running";
      this.save(action, "dispatch.started");
    });
  }
  report(runId: string, payload: unknown, invocation: CapabilityInvocation) {
    const report = actionResultSchema.parse(payload);
    return this.store.transaction(() => {
      this.root(runId, invocation);
      const action = this.get(report.actionId),
        dispatch = action.dispatches.at(-1);
      if (
        action.runId !== runId ||
        !dispatch ||
        dispatch.id !== report.dispatchId ||
        dispatch.turnId !== invocation.turnId ||
        dispatch.status !== "running"
      )
        throw Error("结果不属于当前委派回合。");
      if (!same(dispatch.basis, this.basis(runId)))
        throw Error("委派期间依据已变化，旧结果需重新核对。");
      if (dispatch.report) {
        const { invocationId: _, sources: __, ...existing } = dispatch.report;
        if (capabilityHash(existing) !== capabilityHash(report))
          throw Error("同一委派结果已提交，不能覆盖原回执。");
        return { accepted: true, duplicate: true, applied: false };
      }
      const sources = report.evidence.map((s) =>
        this.source(runId, s, invocation.turnId),
      );
      if (report.outcome === "succeeded") {
        if (!sources.length)
          throw Error("成功结果需要本委派实际取得的工具证据。");
        const valid = sources.some((s) => {
          const item = this.store.item(runId, s.source.id);
          if (
            item.status !== "completed" ||
            (item.type === "commandExecution" && item.exitCode !== 0)
          )
            return false;
          if (dispatch.phase !== "execute" && item.type === "fileChange")
            return false;
          try {
            const native = JSON.parse(item.details);
            if (
              native.success === false ||
              native.isError === true ||
              native.result?.isError === true ||
              native.error
            )
              return false;
          } catch {
            return false;
          }
          return true;
        });
        if (!valid)
          throw Error("失败、尚未完成或仅文件写入的活动不能证明核对通过。");
      }
      dispatch.report = { ...report, invocationId: invocation.id, sources };
      this.save(action, "result.proposed");
      return {
        accepted: true,
        duplicate: false,
        applied: false,
        note: "结果已暂存，当前回合正常结束且依据仍有效时才采用；实施成功后仍需另一次结果核对。",
      };
    });
  }

  /** Returns the next scheduling boundary; called only after durable native completion. */
  complete(
    runId: string,
    turnId: string,
    succeeded: boolean,
  ): "next" | "wait" | null {
    return this.store.transaction(() => {
      const action = this.current(runId);
      if (!action) return null;
      if (action.status === "proposed") {
        if (action.proposalTurnId !== turnId) return null;
        if (!succeeded) action.status = "cancelled";
        else if (
          !same(action.basis, this.basis(runId)) ||
          !this.fresh(runId, action.sources)
        )
          action.status = "stale";
        else action.status = "accepted";
        this.save(action, "acceptance.checked");
        return succeeded ? "next" : null;
      }
      const dispatch = action.dispatches.at(-1);
      if (
        !dispatch ||
        dispatch.turnId !== turnId ||
        !["running", "dispatching"].includes(dispatch.status)
      )
        return null;
      const report = dispatch.report;
      dispatch.completedAt = now();
      dispatch.status = succeeded ? "completed" : "unknown";
      if (
        !succeeded ||
        !report ||
        !same(dispatch.basis, this.basis(runId)) ||
        !this.fresh(runId, report.sources, turnId)
      ) {
        action.status = "uncertain";
        action.reason =
          "缺少有效结果或执行依据已变化；只核对现场，不重放实施。";
      } else if (
        dispatch.phase === "execute" &&
        !["blocked", "unknown"].includes(report.outcome)
      ) {
        action.status = "review-pending";
        action.reason = "实施结果已接回，等待实际核对。";
      } else {
        action.status =
          report.outcome === "succeeded"
            ? "verified"
            : report.outcome === "failed"
              ? "failed"
              : "blocked";
        action.reason = report.summary;
      }
      this.save(action, "result.applied");
      if (!succeeded) return null;
      if (["review-pending", "uncertain"].includes(action.status))
        return "next";
      return action.status === "blocked" ? "wait" : null;
    });
  }
  suspend(runId: string, reason: string) {
    this.store.transaction(() => {
      const action = this.current(runId),
        dispatch = action?.dispatches.at(-1);
      if (!action) return;
      if (action.status === "proposed") {
        action.status = "cancelled";
        action.reason = reason;
        this.save(action, "proposal.cancelled");
        return;
      }
      if (!dispatch || !["dispatching", "running"].includes(dispatch.status))
        return;
      dispatch.status = "unknown";
      dispatch.completedAt = now();
      action.status = "uncertain";
      action.reason = reason;
      this.save(action, "suspended");
    });
  }
  block(runId: string, dispatchId: string, reason: string) {
    this.store.transaction(() => {
      const action = this.current(runId),
        dispatch = action?.dispatches.at(-1);
      if (!action || !dispatch || dispatch.id !== dispatchId) return;
      dispatch.status = "cancelled";
      dispatch.completedAt = now();
      action.status = "blocked";
      action.reason = reason;
      this.save(action, "blocked");
    });
  }
}
