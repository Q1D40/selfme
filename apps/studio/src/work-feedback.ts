import type {
  Run,
  RunStatus,
  RunView,
  WorkItem,
} from "../../../packages/contracts/src/contracts.ts";
import { isVisibleAction, type ActivityGroup } from "./activity-bindings.ts";
import { activityAction } from "./conversation-activity-model.ts";
import {
  isNativeCollaboration,
  nativeCollaboration,
} from "./native-collaboration-model.ts";

type WorkStatus = Pick<Run, "status" | "turnId" | "experience">;

/** An old native turn cannot keep animating when the same work continues. */
export function activityTurnStatus(
  owner: WorkStatus | undefined,
  turnId: string,
): RunStatus | undefined {
  if (
    owner?.status === "awaiting_input" &&
    owner.experience?.status === "review"
  )
    return "completed";
  return owner?.turnId && owner.turnId !== turnId ? "completed" : owner?.status;
}

const QUIET_PROGRESS_MS = 90_000;

function waitingForInput(run: RunView) {
  return (
    run.waitingForRunId ||
    run.question ||
    run.pausedForScreenLock ||
    run.prompts.some((prompt) => prompt.blocking !== false) ||
    run.userQuestions?.some((q) => q.status === "open" && q.mode === "blocking")
  );
}

/** A presentation deadline only. No timeout, retry or change to the running task. */
export function quietProgressDeadline(
  owner: RunView,
  agents: readonly RunView[] = [],
): number | null {
  if (!["starting", "running"].includes(owner.status) || waitingForInput(owner))
    return null;
  let last = Date.parse(owner.activity.lastEventAt);
  if (!Number.isFinite(last)) return null;
  for (const child of agents) {
    if (child.agent?.rootRunId !== owner.id) continue;
    if (
      child.status === "awaiting_input" ||
      (["starting", "running"].includes(child.status) && waitingForInput(child))
    )
      return null;
    const activity = Date.parse(child.activity.lastEventAt);
    if (Number.isFinite(activity)) last = Math.max(last, activity);
  }
  return last + (owner.activity.nativeComputer ? 15_000 : QUIET_PROGRESS_MS);
}

/** Report known work state without exposing or inventing private reasoning. */
export function workFeedback(
  owner:
    | (Pick<
        Run,
        "id" | "status" | "turnId" | "prompts" | "question" | "waitingForRunId"
      > & { activity?: Pick<RunView["activity"], "label"> })
    | undefined,
  items: readonly WorkItem[],
  enabled: boolean,
  groups: readonly ActivityGroup[] = [],
): { messageId: string | null; groupId?: string; label: string } | null {
  if (
    !owner ||
    !enabled ||
    !["starting", "running"].includes(owner.status) ||
    owner.waitingForRunId ||
    owner.question ||
    owner.prompts.some((prompt) => prompt.blocking !== false)
  )
    return null;
  const turnItems =
    owner.status === "running" && owner.turnId
      ? items.filter(
          (item) => item.runId === owner.id && item.turnId === owner.turnId,
        )
      : [];
  const native = turnItems.filter(isNativeCollaboration);
  if (
    nativeCollaboration(native, owner.status).tasks.some(
      (task) => task.status === "inProgress",
    )
  )
    return null;
  if (
    turnItems.some(
      (item) =>
        isVisibleAction(item) &&
        activityAction(item, owner.status).status === "inProgress",
    )
  )
    return null;
  const messageId =
    turnItems.findLast(
      (item) => item.type === "agentMessage" && item.text.trim(),
    )?.id ?? null;
  const group =
    !messageId && turnItems.length
      ? groups.findLast(
          (group) =>
            group.runId === owner.id &&
            group.turnId === owner.turnId &&
            !group.messageId,
        )
      : undefined;
  return {
    messageId,
    ...(group && { groupId: group.id }),
    label:
      owner.status === "starting"
        ? "正在接入本机工具"
        : owner.activity?.label === "请求未成功，正在重试"
          ? owner.activity.label
          : "正在继续工作",
  };
}
