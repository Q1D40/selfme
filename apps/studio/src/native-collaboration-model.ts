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
  path: string;
  followUps: { id: string; prompt: string }[];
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
  waits: number;
  sends: number;
}

// A later start can arrive before the previous attempt's end, or after its
// own end. Keep the newest start in either case, without reopening a newer end.
function observeStart(task: NativeTask, at: number | null) {
  if (at !== null && (task.startedAtMs === null || at > task.startedAtMs)) {
    task.startedAtMs = at;
    if (task.completedAtMs !== null && at > task.completedAtMs) {
      task.completedAtMs = null;
      task.durationMs = null;
      task.result = "";
      task.status = "inProgress";
    }
  }
  if (task.status === "unknown") task.status = "inProgress";
}

const terminal = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "canceled",
  "paused",
]);

// Updates to one item share an anchor. Resolve these before indexing tasks
// so a delayed progress frame cannot discard the only terminal receipt.
function supersedes(previous: WorkItem, next: WorkItem) {
  const before = raw(previous),
    after = raw(next);
  const last = time(before.completedAtMs) ?? time(before.startedAtMs);
  const start = time(after.startedAtMs);
  const at = time(after.completedAtMs) ?? start;
  if (last !== null && at !== null && at < last) return false;
  if (
    terminal.has(previous.status) &&
    (next.status === "inProgress" || after.kind === "started") &&
    before.kind !== "started"
  )
    return last !== null && start !== null && start > last;
  return true;
}

function observeStatus(
  task: NativeTask,
  status: string,
  at: number | null,
  result: string,
  duration: number | null = null,
) {
  if (status === "running") status = "inProgress";
  if (!terminal.has(status) && status !== "inProgress") return;
  if (at !== null && task.startedAtMs !== null && at < task.startedAtMs) return;
  // A progress snapshot alone cannot restart a finished task. Apply this
  // check to the body and timing too, so they always describe the same state.
  if (terminal.has(task.status) && status === "inProgress") return;
  if (task.completedAtMs !== null && (at === null || at < task.completedAtMs))
    return;
  const same = task.status === status && task.completedAtMs === at;
  task.status = status;
  task.result = result || (same ? task.result : "");
  task.completedAtMs = status === "inProgress" ? null : at;
  task.durationMs = duration || (same ? task.durationMs : null);
}

/** Native receipts describe their own lifecycles. An acknowledged start/wait is not task completion. */
export function nativeCollaboration(
  items: readonly WorkItem[],
  ownerStatus?: string,
): NativeCollaborationView {
  // Streamed updates replace the same receipt; distinct receipts retain their source IDs.
  const byReceipt = new Map<string, WorkItem>();
  for (const item of items) {
    const key = JSON.stringify([item.runId, item.turnId, item.id]);
    const previous = byReceipt.get(key);
    if (!previous || supersedes(previous, item)) byReceipt.set(key, item);
  }
  const receipts = [...byReceipt.values()];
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
  const snapshots: {
    key: string;
    status: string;
    at: number | null;
    result: string;
  }[] = [];
  const taskKey = (item: WorkItem, identity: string) =>
    JSON.stringify([item.runId, item.turnId, identity]);
  const get = (item: WorkItem, identity: string) => {
    const key = taskKey(item, identity);
    if (!tasks.has(key))
      tasks.set(key, {
        key,
        identity,
        label: "",
        path: "",
        followUps: [],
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
      task.path ||= text(data.agentPath);
      task.label ||=
        text(data.title) ||
        text(data.taskTitle) ||
        task.path.split("/").filter(Boolean).at(-1) ||
        "";
      task.prompt ||= text(data.prompt) || text(data.task);
      const kind =
        text(data.kind) ||
        (data.source === "dsh.sdk"
          ? item.status === "inProgress"
            ? "started"
            : item.status
          : "");
      if (kind === "started") observeStart(task, time(data.startedAtMs));
      else if (terminal.has(kind)) {
        observeStatus(
          task,
          kind === "completed" && data.error ? "failed" : kind,
          time(data.completedAtMs) ?? time(data.startedAtMs),
          item.text ||
            text(data.message) ||
            text(data.result) ||
            text(activityObject(data.error).message) ||
            text(data.error),
        );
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
        task.path ||= text(data.agentPath);
        task.label ||= text(data.title) || text(data.agentName);
        task.prompt ||= text(data.prompt);
        observeStart(task, time(data.startedAtMs));
        if (item.status === "failed")
          observeStatus(task, "failed", time(data.completedAtMs), item.text);
      } else coordination.push(item);
      // No identities in a wait receipt means no task can be safely inferred from it.
      for (const [identity, value] of Object.entries(states)) {
        if (!receivers.includes(identity)) continue;
        const state = activityObject(value);
        snapshots.push({
          key: taskKey(item, identity),
          status: text(state.status),
          at: time(state.completedAtMs) ?? time(data.completedAtMs),
          result: text(state.message),
        });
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
      observeStart(task, time(data.startedAtMs));
      observeStatus(
        task,
        item.status,
        time(data.completedAtMs),
        item.text ||
          activityToolOutput(data) ||
          (item.status === "completed" ? text(native.summary) : ""),
        time(data.durationMs),
      );
    } else coordination.push(item);
  }
  // A wait can arrive before the child is known. Only use explicitly
  // addressed states, and never invent a child from a coordination call.
  snapshots.sort((a, b) => (a.at ?? -1) - (b.at ?? -1));
  for (const { key, status, at, result } of snapshots) {
    const task = tasks.get(key);
    if (!task) continue;
    // Confirming an existing end is not another end. The wait itself may
    // finish much later and may have no copy of the child's output.
    if (task.status === status && task.completedAtMs !== null) {
      if (at !== null && at >= task.completedAtMs) task.result ||= result;
      continue;
    }
    observeStatus(task, status, at, result);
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
  // Supplement delivery is independent of child completion.
  let waits = 0,
    sends = 0;
  for (const item of coordination) {
    if (item.type !== "collabAgentToolCall" || item.status !== "completed")
      continue;
    const data = raw(item);
    if (data.error) continue;
    if (data.tool === "wait") waits++;
    if (data.tool !== "sendInput" && data.tool !== "send_input") continue;
    sends++;
    const prompt = text(data.prompt);
    if (!prompt || !Array.isArray(data.receiverThreadIds)) continue;
    for (const id of new Set(data.receiverThreadIds)) {
      if (typeof id !== "string" || !id) continue;
      tasks.get(taskKey(item, id))?.followUps.push({ id: item.id, prompt });
    }
  }
  return { tasks: [...tasks.values()], coordination, waits, sends };
}
