import type { WorkItem } from "../../../packages/contracts/src/contracts.ts";
import {
  activityObject,
  activityToolSource,
  activityToolOutput,
} from "./activity-native-source.ts";

const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";
function raw(item: WorkItem) {
  try {
    return activityObject(JSON.parse(item.details));
  } catch {
    return {};
  }
}
const time = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
export function isNativeCollaboration(item: WorkItem): boolean {
  if (["subAgentActivity", "collabAgentToolCall"].includes(item.type))
    return true;
  if (!["mcpToolCall", "dynamicToolCall"].includes(item.type)) return false;
  const data = raw(item),
    { name, native, kind } = activityToolSource(data);
  return (
    ["Agent", "Task"].includes(name) &&
    ((item.type === "dynamicToolCall" && !text(data.namespace)) ||
      kind === "agent" ||
      (!!text(native.toolCallId) &&
        [
          "Qwen Code",
          "Kimi Code",
          "Antigravity CLI",
          "Grok Build",
          "MiniMax Code",
        ].includes(text(data.server))))
  );
}
export interface NativeTask {
  key: string;
  identity: string;
  label: string;
  prompt: string;
  result: string;
  status: string;
  durationMs: number | null;
  events: WorkItem[];
  startedAtMs: number | null;
  completedAtMs: number | null;
}
export interface NativeCollaborationView {
  tasks: NativeTask[];
  coordination: WorkItem[];
}

/** Native receipts describe their own lifecycles. An acknowledged start/wait is not task completion. */
export function nativeCollaboration(
  items: readonly WorkItem[],
  ownerStatus?: string,
): NativeCollaborationView {
  // Streamed updates replace the same receipt; distinct receipts retain their source IDs.
  const receipts = [
    ...new Map(
      items.map((item) => [
        JSON.stringify([item.runId, item.turnId, item.id]),
        item,
      ]),
    ).values(),
  ];
  const aliases = new Map<string, string>();
  for (const item of receipts) {
    const { native } = activityToolSource(raw(item));
    if (text(native.task_id) && text(native.tool_use_id))
      aliases.set(
        JSON.stringify([item.runId, item.turnId, native.task_id]),
        "call:" + text(native.tool_use_id),
      );
  }
  const tasks = new Map<string, NativeTask>(),
    coordination: WorkItem[] = [];
  const get = (item: WorkItem, identity: string) => {
    const key = JSON.stringify([item.runId, item.turnId, identity]);
    if (!tasks.has(key))
      tasks.set(key, {
        key,
        identity,
        label: "",
        prompt: "",
        result: "",
        status: "unknown",
        durationMs: null,
        events: [],
        startedAtMs: null,
        completedAtMs: null,
      });
    return tasks.get(key)!;
  };
  for (const item of receipts) {
    const data = raw(item),
      source = activityToolSource(data);
    if (item.type === "subAgentActivity") {
      const identity =
        text(data.agentThreadId) ||
        text(data.agentId) ||
        text(data.nativeSessionId);
      if (!identity) {
        coordination.push(item);
        continue;
      }
      const task = get(item, identity);
      task.events.push(item);
      task.label ||=
        text(data.title) ||
        text(data.taskTitle) ||
        text(data.agentPath).split("/").filter(Boolean).at(-1) ||
        "";
      task.prompt ||= text(data.prompt) || text(data.task);
      const kind =
        text(data.kind) ||
        (data.source === "dsh.sdk"
          ? item.status === "inProgress"
            ? "started"
            : item.status
          : "");
      if (kind === "started") {
        const at = time(data.startedAtMs);
        if (
          at !== null &&
          task.completedAtMs !== null &&
          at > task.completedAtMs
        ) {
          task.startedAtMs = at;
          task.completedAtMs = null;
          task.durationMs = null;
          task.result = "";
          task.status = "inProgress";
        } else task.startedAtMs ??= at;
        if (task.status === "unknown") task.status = "inProgress";
      } else if (
        ["completed", "failed", "interrupted", "cancelled"].includes(kind)
      ) {
        const at = time(data.completedAtMs) ?? time(data.startedAtMs);
        if (at !== null && task.startedAtMs !== null && at < task.startedAtMs)
          continue;
        task.status = kind === "completed" && data.error ? "failed" : kind;
        task.completedAtMs = at;
        task.result =
          item.text ||
          text(data.message) ||
          text(data.result) ||
          text(activityObject(data.error).message) ||
          text(data.error);
      }
    } else if (item.type === "collabAgentToolCall") {
      const receivers = Array.isArray(data.receiverThreadIds)
        ? data.receiverThreadIds.filter(
            (id): id is string => typeof id === "string" && !!id,
          )
        : [];
      const states = activityObject(data.agentsStates);
      const operation = text(data.tool);
      if (
        ["spawnAgent", "spawn_agent", "spawn"].includes(operation) &&
        receivers.length === 1
      ) {
        const task = get(item, receivers[0]);
        task.events.push(item);
        task.label ||= text(data.title) || text(data.agentName);
        task.prompt ||= text(data.prompt);
        task.startedAtMs ??= time(data.startedAtMs);
        if (task.status === "unknown")
          task.status = item.status === "failed" ? "failed" : "inProgress";
      } else coordination.push(item);
      // No identities in a wait receipt means no task can be safely inferred from it.
      for (const [identity, value] of Object.entries(states)) {
        if (!receivers.includes(identity)) continue;
        const state = activityObject(value),
          status = text(state.status);
        const task = tasks.get(
          JSON.stringify([item.runId, item.turnId, identity]),
        );
        if (
          !task ||
          ![
            "completed",
            "failed",
            "interrupted",
            "cancelled",
            "running",
            "inProgress",
          ].includes(status)
        )
          continue;
        task.status = status === "running" ? "inProgress" : status;
        task.result = text(state.message) || task.result;
        if (status !== "running" && status !== "inProgress")
          task.completedAtMs = time(data.completedAtMs);
      }
    } else if (isNativeCollaboration(item)) {
      const native = source.native;
      const identity =
        text(native.agentThreadId) ||
        text(data.agentThreadId) ||
        (text(native.tool_use_id)
          ? "call:" + text(native.tool_use_id)
          : text(native.task_id)
            ? aliases.get(
                JSON.stringify([item.runId, item.turnId, native.task_id]),
              ) || "task:" + text(native.task_id)
            : "call:" + item.id);
      const task = get(item, identity);
      task.events.push(item);
      task.label ||=
        text(source.args.description) ||
        text(source.args.title) ||
        text(native.description) ||
        text(native.title);
      if (["Agent", "Task"].includes(task.label)) task.label = "";
      task.prompt ||= text(source.args.prompt);
      if (task.status === "unknown" || item.status !== "inProgress")
        task.status = item.status;
      task.result =
        item.text ||
        activityToolOutput(data) ||
        (item.status === "completed" ? text(native.summary) : "") ||
        task.result;
      task.startedAtMs ??= time(data.startedAtMs);
      task.completedAtMs ??= time(data.completedAtMs);
      const measured = time(data.durationMs);
      if (measured && measured > 0) task.durationMs = measured;
    } else coordination.push(item);
  }
  for (const task of tasks.values()) {
    if (
      ["unknown", "inProgress"].includes(task.status) &&
      [
        "completed",
        "ended",
        "failed",
        "paused",
        "recoverable",
        "pausing",
      ].includes(ownerStatus ?? "")
    )
      task.status = "unconfirmed";
    if (
      task.startedAtMs !== null &&
      task.completedAtMs !== null &&
      task.completedAtMs > task.startedAtMs
    )
      task.durationMs = task.completedAtMs - task.startedAtMs;
    task.label ||= "";
  }
  return { tasks: [...tasks.values()], coordination };
}
