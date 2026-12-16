import type {
  RunView,
  WorkItem,
  ExperienceEvidence,
} from "../../../packages/contracts/src/contracts.ts";
import type { ExperienceBinding } from "./experience-bindings.ts";
import {
  activityAction,
  activityDetails,
  activityDuration,
} from "./conversation-activity-model.ts";

export interface ExperienceProgressRow {
  id: string;
  label: string;
  detail: string;
  status:
    | "running"
    | "completed"
    | "passed"
    | "failed"
    | "unavailable"
    | "paused"
    | "unknown";
  statusLabel: string;
  at: string;
  evidence: readonly ExperienceEvidence[];
}

function commandBody(value: string): string {
  const body = value
    .trim()
    .replace(/^\/(?:usr\/)?bin\/(?:zsh|bash|sh)\s+-(?:lc|c)\s+/, "");
  return (body.startsWith("'") && body.endsWith("'")) ||
    (body.startsWith('"') && body.endsWith('"'))
    ? body.slice(1, -1)
    : body;
}

/** Known executable verbs describe the actual operation, never the contents of
 * an embedded script or a claim that a functional check has passed. */
function commandPurpose(
  item: WorkItem,
  fallback: string,
  tr: (source: string) => string,
): string {
  const command = commandBody(item.command ?? "");
  if (
    /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?=\s|$)/.test(command) ||
    /^(?:\S*\/)?node\s+--test(?=\s|$)/.test(command)
  )
    return tr("运行项目测试");
  if (/^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?check(?=\s|$)/.test(command))
    return tr("运行项目检查");
  const browser = command.match(
    /^(?:(?:\S*\/)?node\s+)?\S*playwright(?:-cli)?(?:\.js)?\s+((?:(?:--?[\w-]+(?:=[^\s]+)?)\s+)*)(open|goto|snapshot|screenshot|run-code|eval|click|fill|list|close)(?=\s|$)/,
  );
  if (browser) {
    if (browser[1].includes("--help")) return tr("读取浏览器工具用法");
    return (
      {
        open: tr("打开检查页面"),
        goto: tr("打开检查页面"),
        snapshot: tr("读取页面结构"),
        screenshot: tr("记录页面截图"),
        "run-code": tr("检查网页交互"),
        eval: tr("读取页面状态"),
        click: tr("操作网页控件"),
        fill: tr("填写页面表单"),
        list: tr("查看浏览器会话"),
        close: tr("关闭检查页面"),
      } as Record<string, string>
    )[browser[2]];
  }
  return fallback;
}

const nonActions = new Set([
  "userMessage",
  "agentMessage",
  "reasoning",
  "plan",
]);

/** Derived entirely from observed items in this run and native turn. Model
 * plans, user messages, reasoning and SelfMe's bookkeeping are not operations. */
export function experienceProgressRows(
  binding: ExperienceBinding,
  owner: Pick<RunView, "id" | "status">,
  items: readonly WorkItem[],
  tr: (source: string) => string = (source) => source,
): ExperienceProgressRow[] {
  const { state } = binding;
  const live =
    binding.current &&
    state.status === "running" &&
    ["starting", "running", "pausing"].includes(owner.status);
  const checks =
    binding.current && state.status === "running"
      ? state.checks.filter(
          (check) =>
            !!state.turnId &&
            (check.status === "unavailable" ||
              check.evidence.some(
                (e) => e.runId === owner.id && e.turnId === state.turnId,
              )),
        )
      : state.checks;
  const checkRows = (): ExperienceProgressRow[] =>
    checks.map((check) => ({
      id: `check:${check.id}`,
      label: check.label,
      detail: check.detail,
      status: check.status,
      statusLabel:
        check.status === "passed"
          ? tr("已通过")
          : check.status === "failed"
            ? state.phase === "verify"
              ? tr("复验未通过")
              : tr("发现问题")
            : tr("未验证"),
      at: "",
      evidence: check.evidence,
    }));
  if (
    (!["running", "paused"].includes(state.status) && checks.length > 0) ||
    !state.turnId
  )
    return checkRows();
  const cutoff =
    !binding.current && "at" in state ? Date.parse(state.at) : Infinity;
  const rows: ExperienceProgressRow[] = items
    .filter(
      (item) =>
        item.runId === owner.id &&
        item.turnId === state.turnId &&
        !nonActions.has(item.type) &&
        Date.parse(item.createdAt) <= cutoff &&
        !(
          item.type === "dynamicToolCall" &&
          String(activityDetails(item).tool ?? "").startsWith("selfme_")
        ),
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((item) => {
      const action = activityAction(
          item,
          live ? owner.status : state.status,
          tr,
        ),
        raw = activityDetails(item);
      const endedAfterCheckpoint =
        !binding.current &&
        typeof raw.completedAtMs === "number" &&
        raw.completedAtMs > cutoff;
      let status: ExperienceProgressRow["status"] = endedAfterCheckpoint
        ? state.status === "paused"
          ? "paused"
          : "unknown"
        : action.status === "completed"
          ? "completed"
          : action.status === "failed"
            ? "failed"
            : action.status === "inProgress" && live
              ? "running"
              : state.status === "paused" &&
                  [
                    "inProgress",
                    "unconfirmed",
                    "interrupted",
                    "cancelled",
                    "canceled",
                  ].includes(action.status)
                ? "paused"
                : "unknown";
      const stamp =
        !endedAfterCheckpoint && typeof raw.completedAtMs === "number"
          ? raw.completedAtMs
          : typeof raw.startedAtMs === "number"
            ? raw.startedAtMs
            : Date.parse(item.createdAt);
      const detail =
        status === "running" || endedAfterCheckpoint
          ? ""
          : action.progress.length
            ? tr("已收到 {0} 条检查记录").replace(
                "{0}",
                String(action.progress.length),
              )
            : activityDuration(action.durationMs, tr);
      return {
        id: item.id,
        label:
          item.type === "commandExecution" && action.kind === "command"
            ? commandPurpose(item, action.label, tr)
            : action.label,
        detail,
        status,
        statusLabel:
          status === "completed"
            ? action.kind === "record"
              ? tr("已记录")
              : tr("已执行")
            : status === "running"
              ? tr("进行中")
              : status === "failed"
                ? tr("操作失败")
                : status === "paused"
                  ? tr("已暂停")
                  : owner.status === "awaiting_input"
                    ? tr("等待处理")
                    : tr("状态待确认"),
        at: Number.isFinite(new Date(stamp).getTime())
          ? new Date(stamp).toISOString()
          : item.createdAt,
        evidence: [],
      };
    });
  return rows.length ? rows : checkRows();
}
