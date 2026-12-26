import { ASSISTANT_ROLE_ID } from "../../../packages/contracts/src/agent-roles.ts";
import { activityFileIndex } from "./conversation-activity-model.ts";
import type { useT } from "./localization.tsx";
import type {
  HarnessAgent,
  RunView,
} from "../../../packages/contracts/src/contracts.ts";
import type { AgentMessage } from "../../../packages/contracts/src/collaboration.ts";

export const settled = (a: HarnessAgent) =>
  ["completed", "failed", "blocked", "stale", "cancelled"].includes(a.status);

export function taskOutcome(task: HarnessAgent) {
  const w = task.workspace;
  if (w?.status === "conflict") return "conflict";
  if (w?.status === "rolledBack") return "rolledBack";
  if (w?.status === "recoveryRequired") return "recoveryRequired";
  if (w?.status === "applying") return "applying";
  if (w?.status === "merged" && task.status !== "completed")
    return "checkMerge";
  if (task.status !== "completed") return task.status;
  if (task.result?.outcome && task.result.outcome !== "succeeded")
    return "uncertain";
  if (task.result && task.result.agentId !== task.id) return "handedOff";
  if (task.resultKind === "discussion") return "opinion";
  if (task.resultKind === "reply") return "reply";
  if (w?.status === "merged")
    return w.changed?.length === 0 ? "unchanged" : "merged";
  if (task.outputFiles?.length) return "uncertain";
  const report = task.result;
  const own = report?.assessments?.filter((a) => a.agentId === task.id);
  const verified =
    report &&
    own?.length &&
    own.every(
      (a) =>
        a.verdict === "met" &&
        a.evidenceIds.length &&
        a.evidenceIds.every((id) =>
          report.evidence.some(
            (e) =>
              e.runId === task.executionRunId &&
              e.type === "item" &&
              e.id === id,
          ),
        ),
    );
  return verified && task.access === "read" ? "verified" : "completed";
}

export const needsReview = (a: HarnessAgent) =>
  [
    "conflict",
    "recoveryRequired",
    "checkMerge",
    "rolledBack",
    "failed",
    "blocked",
    "stale",
    "uncertain",
    "cancelled",
  ].includes(taskOutcome(a));

// A published progress update remains inspectable even when its recipient
// finished without another turn. Publication never counts as delivery.
export function publishedOnly(m: AgentMessage) {
  return (
    !!m.publicAt &&
    !!m.publicUpdate &&
    (m.state === "queued" || m.state === "cancelled")
  );
}
export function visibleMessages(messages: readonly AgentMessage[]) {
  return messages.filter(
    (m) =>
      m.from !== "user" &&
      (m.state === "delivered" ||
        m.state === "acknowledged" ||
        m.state === "recorded" ||
        publishedOnly(m)),
  );
}

// A response concerns one specific message or excerpt. A later decision on
// something else cannot resolve this point, nor can reading it.
export function openQuestions(messages: readonly AgentMessage[]) {
  const decisions = new Map<string, AgentMessage>();
  for (const m of messages) {
    const r = m.responseTo;
    if (!r || publishedOnly(m)) continue;
    const key = JSON.stringify([
      m.from,
      r.agentId,
      r.messageId,
      r.quote.trim(),
      m.basisRevision,
    ]);
    if (r.decision === "unresolved") decisions.set(key, m);
    else decisions.delete(key);
  }
  return [...decisions.values()];
}

// Receipt order is chronological. A late assignment belongs below its owner,
// even if unrelated siblings were already running when it was created.
function taskTree(agents: readonly HarnessAgent[], rootId: string) {
  const children = new Map<string, HarnessAgent[]>();
  for (const task of agents) {
    if (!task.parentId) continue;
    const group = children.get(task.parentId) ?? [];
    group.push(task);
    children.set(task.parentId, group);
  }
  const ordered: HarnessAgent[] = [];
  const depth = new Map<string, number>();
  const visit = (task: HarnessAgent, level: number) => {
    if (depth.has(task.id)) return;
    depth.set(task.id, level);
    ordered.push(task);
    for (const child of children.get(task.id) ?? []) visit(child, level + 1);
  };
  for (const task of children.get(rootId) ?? []) visit(task, 0);
  // An incomplete history must still show the available rows.
  for (const task of agents) visit(task, 0);
  return { tasks: ordered, depth };
}

export function collaborationOverview(
  view: NonNullable<RunView["collaboration"]>,
  team?: RunView["expertTeam"],
) {
  const { tasks, depth } = taskTree(
    view.agents.filter((a) => a.relation !== "root"),
    view.rootAgentId,
  );
  const active = tasks.filter((a) => !settled(a));
  const jobs = tasks.filter((t) => depth.get(t.id) === 0);
  const experts = new Set(
    tasks.flatMap((a) =>
      a.role &&
      (a.attempts.some((t) => !!t.turnId) || a.result?.agentId === a.id)
        ? [a.role.id]
        : [],
    ),
  );
  const root = view.agents.find((t) => t.id === view.rootAgentId);
  if (root?.role) experts.add(root.role.id);
  experts.delete(ASSISTANT_ROLE_ID);
  const absent =
    team?.roles.filter(
      (role) => !view.agents.some((t) => t.role?.id === role.id),
    ) ?? [];
  const messages = visibleMessages(view.messages);
  const disputes = openQuestions(messages);
  const issues = jobs.filter(needsReview);
  const done = jobs.filter((t) => t.status === "completed" && !needsReview(t));
  return {
    tasks,
    depth,
    active,
    jobs,
    experts,
    absent,
    messages,
    disputes,
    issues,
    done,
    nestedIssues: tasks.filter((t) => !jobs.includes(t) && needsReview(t)),
  };
}

export function taskExchange(
  taskId: string,
  messages: readonly AgentMessage[],
) {
  return messages.filter(
    (m) =>
      m.from === taskId ||
      (!publishedOnly(m) &&
        (m.to === taskId || m.responseTo?.agentId === taskId)),
  );
}

// Use the same normalized change records as the conversation. Multiple files
// may point to the same operation. Do not guess based on the file's basename.
export function proposedChanges(task: HarnessAgent, run?: RunView) {
  const changes = new Map<string, RunView["items"][number]>();
  if (
    !run ||
    task.workspace?.status !== "conflict" ||
    !task.outputFiles?.length
  )
    return changes;
  const normalize = (path: string) =>
    path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "");
  const base = normalize(task.workspace.directory) + "/working/";
  const targets = new Map(task.outputFiles.map((f) => [normalize(f), f]));
  for (const { file, item } of activityFileIndex(run.items)) {
    let path = normalize(file.path);
    if (path.startsWith(base)) path = path.slice(base.length);
    const match = targets.get(path);
    if (match) changes.set(match, item);
  }
  return changes;
}
type Translate = ReturnType<typeof useT>;
export type Overview = ReturnType<typeof collaborationOverview>;

const labels: Record<ReturnType<typeof taskOutcome>, string> = {
  proposed: "准备安排",
  queued: "等待安排",
  running: "进行中",
  waiting: "等待协作结果",
  awaiting_input: "等待回答",
  paused: "已暂停",
  uncertain: "待核对现场",
  completed: "已完成",
  failed: "未完成",
  blocked: "暂时受阻",
  stale: "依据已更新",
  cancelled: "未执行",
  checkMerge: "已合入，待核对",
  conflict: "未合入",
  rolledBack: "已回滚",
  recoveryRequired: "待恢复",
  applying: "正在合入",
  handedOff: "已交接",
  merged: "已合入",
  unchanged: "无改动",
  opinion: "已给出意见",
  reply: "已答复",
  verified: "已核验",
};
export function outcomeLabel(task: HarnessAgent, tr: Translate) {
  if (task.status === "cancelled" && task.attempts.length) return tr("已取消");
  return tr(labels[taskOutcome(task)]);
}

function pendingLabel(issues: HarnessAgent[], tr: Translate) {
  const n = issues.length;
  const state = taskOutcome(issues[0]);
  if (issues.every((t) => taskOutcome(t) === state)) {
    switch (state) {
      case "conflict":
        return tr("{0} 项未合入", n);
      case "cancelled":
        if (issues.every((t) => !t.attempts.length))
          return tr("{0} 项未执行", n);
        if (issues.every((t) => t.attempts.length))
          return tr("{0} 项已取消", n);
        break;
      case "rolledBack":
        return tr("{0} 项已回滚", n);
      case "checkMerge":
      case "recoveryRequired":
      case "uncertain":
      case "stale":
        return n === 1 ? tr("1 项待核对") : tr("{0} 项待核对", n);
      case "blocked":
        return tr("{0} 项受阻", n);
    }
  }
  return tr("{0} 项未完成", n);
}

export function collaborationLabel(
  overview: Overview,
  progress: {
    paused: boolean;
    approvalCount: number;
    needsUser: boolean;
    completing?: boolean;
    running: number;
  },
  tr: Translate,
) {
  const { paused, approvalCount, needsUser, completing, running } = progress;
  const { jobs, issues, active, done, nestedIssues, absent, disputes } =
    overview;
  if (paused)
    return jobs.length === 1
      ? tr("协作已暂停 · 1 项工作")
      : tr("协作已暂停 · {0} 项工作", jobs.length);
  if (approvalCount)
    return running
      ? tr("{0} 项待你确认 · 另有 {1} 项工作进行中", approvalCount, running)
      : tr("{0} 项待你确认", approvalCount);
  if (needsUser) return tr("协作进展 · 等待你的处理");
  if (completing) return tr("正在补交协作结果");
  if (running) {
    const working =
      running === 1 ? tr("1 项工作进行中") : tr("{0} 项工作进行中", running);
    return issues.length || nestedIssues.length
      ? working + " · " + tr("有待核对的结果")
      : working;
  }
  if (active.some((a) => a.status === "uncertain")) return tr("等待核对结果");
  if (active.length)
    return active.every((a) => a.status === "paused")
      ? tr("协作已暂停")
      : tr("协作进展 · {0} 项工作", jobs.length);

  const parts: string[] = [];
  const count = done.length;
  if (count) {
    if (issues.length) parts.push(tr("{0} 项已完成", count));
    else if (done.every((a) => taskOutcome(a) === "reply"))
      parts.push(
        count === 1 ? tr("已收到 1 份答复") : tr("已收到 {0} 份答复", count),
      );
    else if (done.every((a) => taskOutcome(a) === "opinion"))
      parts.push(
        count === 1 ? tr("已收到 1 份意见") : tr("已收到 {0} 份意见", count),
      );
    else
      parts.push(
        count === 1 ? tr("1 项工作已完成") : tr("{0} 项工作已完成", count),
      );
  }
  if (issues.length) parts.push(pendingLabel(issues, tr));
  else if (nestedIssues.length) parts.push(tr("子任务未全部完成"));
  if (absent.length) parts.push(tr("有专家未参与"));
  if (disputes.length) parts.push(tr("仍有分歧"));
  return parts.join(" · ") || tr("专家协作");
}
