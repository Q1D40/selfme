import type {
  RunStatus,
  UserInput,
  WorkItem,
} from "../../../packages/contracts/src/contracts.ts";
import type { AppLocale } from "../../../packages/contracts/src/language.ts";
import type { MentionRole } from "./role-mentions.tsx";
import { activityDetails } from "./conversation-activity-model.ts";
import { runningMessageLabel } from "./running-message-routing.ts";
import { excerptText } from "./message-actions.ts";

export const markStep = 10;

export type NavigationEntry = {
  input: UserInput;
  status: RunStatus;
  reply?: { text: string; expert?: MentionRole };
};

type TimelineMessage =
  | {
      kind: "user";
      navigable: boolean;
      input: UserInput;
      taskStatus: RunStatus;
    }
  | { kind: "agent"; item: WorkItem }
  | {
      kind: "expert-reply";
      owner: { id: string };
      role: MentionRole;
      text: string;
    };

export function canReceiveReply(input: UserInput) {
  return (
    input.delivery === "delivered" &&
    (!input.runningMessageState ||
      input.runningMessageState === "adjustment-delivered")
  );
}

// Index direct transcript blocks in order. Each prompt owns its own block,
// but pending prompts cannot claim later output from an ongoing run.
export function readingOwners<
  T extends { dataset: { navigationInput?: string; navigationRun?: string } },
>(blocks: Iterable<T>) {
  const byRun = new Map<string, string>();
  const owners = new Map<T, string>();
  let previous: string | undefined;
  for (const block of blocks) {
    const { navigationInput: input, navigationRun: run } = block.dataset;
    if (input && run) byRun.set(run, input);
    const id = input ?? (run ? byRun.get(run) : previous);
    if (id) owners.set(block, id);
    if (id && run) previous = id;
  }
  return owners;
}

// Follow the visible transcript, never the task summary or private tool output.
// Consecutive adjustments can share a reply. A queued task cannot claim it.
export function navigationEntries(
  timeline: readonly TimelineMessage[],
  folded: ReadonlySet<WorkItem>,
) {
  const result: NavigationEntry[] = [];
  const exchanges = new Map<string, NonNullable<NavigationEntry["reply"]>>();
  for (const entry of timeline) {
    if (entry.kind === "user") {
      if (!entry.navigable) continue;
      const { input } = entry;
      const row: NavigationEntry = { input, status: entry.taskStatus };
      result.push(row);
      if (!canReceiveReply(input)) continue;
      let exchange = exchanges.get(input.runId);
      if (!exchange || exchange.text) {
        exchange = { text: "" };
        exchanges.set(input.runId, exchange);
      }
      row.reply = exchange;
    } else if (entry.kind === "expert-reply") {
      const exchange = exchanges.get(entry.owner.id);
      if (exchange && entry.text.trim()) {
        exchange.text = entry.text;
        exchange.expert = entry.role;
      }
    } else {
      const { item } = entry;
      const exchange = exchanges.get(item.runId);
      if (
        !exchange ||
        folded.has(item) ||
        activityDetails(item).computerNote === true
      )
        continue;
      exchange.text = item.text;
      delete exchange.expert;
    }
  }
  return result;
}

export function replyExcerpt(text: string) {
  // Render a bounded text excerpt without mounting links, images or code viewers.
  const body = text
    .slice(0, 2400)
    .replace(/:codex-file-citation\{[^}]*\}?/gu, "")
    .replace(/^[ \t]*(?:\x60\x60\x60|~~~).*$/gmu, "")
    .replace(/^[ \t]*(?:#{1,6}|>|[-+*])\s+/gmu, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/(\*\*|__|~~|\x60)(.+?)\1/gu, "$2")
    .replace(/\s+/gu, " ");
  return excerptText(body, 420);
}

export function navigationStatus({ input, status }: NavigationEntry) {
  if (
    input.runningMessageState &&
    input.runningMessageState !== "adjustment-delivered"
  )
    return runningMessageLabel(
      input.runningMessageState,
      status === "paused",
      input.permissionChangedWhileQueued,
    );
  if (input.delivery === "queued") return "已排队";
  switch (status) {
    case "awaiting_input":
      return "等待你回复";
    case "paused":
      return "已暂停";
    case "pausing":
      return "正在暂停";
    case "failed":
      return "任务失败";
    case "recoverable":
      return "等待继续";
    case "ended":
      return "任务已结束";
    case "completed":
      return "已完成";
    default:
      return "正在处理…";
  }
}

export function messageTime(iso: string, locale: AppLocale, now = new Date()) {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return "";
  const time = at.toLocaleTimeString(locale, {
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  });
  if (now.toDateString() === at.toDateString()) return time;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (yesterday.toDateString() === at.toDateString())
    return (locale === "en" ? "Yesterday " : "昨天 ") + time;
  return (
    at.toLocaleDateString(locale, {
      ...(now.getFullYear() !== at.getFullYear() ? { year: "numeric" } : {}),
      month: "short",
      day: "numeric",
    }) +
    " " +
    time
  );
}

/** Scroll the rail only as far as necessary to leave neighbouring turns visible. */
export function followReading(
  index: number,
  count: number,
  capacity: number,
  top: number,
  last = index,
) {
  const max = Math.max(0, count - capacity) * markStep;
  const margin = Math.max(
    0,
    Math.min(
      12,
      Math.floor(capacity / 5),
      Math.floor((capacity - (last - index + 1)) / 2),
    ),
  );
  const before = (index - margin) * markStep;
  const after = (last + 1 + margin - capacity) * markStep;
  return Math.min(max, Math.max(0, Math.min(before, Math.max(top, after))));
}
