import { agentToolName } from "../../contracts/src/ui-services.ts";
import path from "node:path";
import type {
  Run,
  RunActivity,
  WorkItem,
} from "../../contracts/src/contracts.ts";

export const compact = (value: unknown, length = 160): string =>
  typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, length)
    : "";
export function itemDetails(item?: WorkItem): Record<string, unknown> {
  try {
    return item ? (JSON.parse(item.details) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
export function toolLabel(server: unknown): string {
  if (server === "cua_repl" || server === "browser") return "电脑与浏览器操作";
  return "外部工具";
}
export function commandLabel(command: unknown, actions?: unknown): string {
  if (Array.isArray(actions) && actions.length === 1) {
    const action = actions[0] as Record<string, unknown>;
    if (action.type === "read")
      return `读取 ${compact(action.name || action.path, 100)}`;
    if (action.type === "listFiles") return "查看项目文件";
    if (action.type === "search")
      return `搜索 ${compact(action.query, 100) || "项目内容"}`;
  }
  const raw = compact(command, 240);
  const known = raw.match(
    /\b(?:npm|pnpm|yarn|bun|node|python3?|cargo|go|git|uv|pip3?)\s+(?:run\s+)?[\w:.-]+/,
  );
  return known ? `运行 ${known[0]}` : "执行命令";
}
export function activityFor(
  run: Run,
  item: WorkItem | undefined,
  lastEventAt: string,
  retrying = false,
): RunActivity {
  const base = { since: item?.createdAt ?? run.updatedAt, lastEventAt };
  if (run.waitingForRunId)
    return {
      ...base,
      label: "等待项目中的另一段工作结束",
      detail: "轮到这段对话后会自动继续。",
    };
  if (run.status === "starting")
    return { ...base, label: "正在接入项目与本机工具", detail: null };
  if (run.status === "pausing")
    return {
      ...base,
      label: "正在等待 CLI 确认暂停",
      detail: "已发出中断请求，正在收尾。",
    };
  const blockingPrompt = run.prompts.find(
    (prompt) => prompt.blocking !== false,
  );
  if (blockingPrompt)
    return {
      ...base,
      label:
        blockingPrompt.kind === "input" ? "等待你的回答" : "等待你处理工具请求",
      detail: blockingPrompt.summary ?? blockingPrompt.title,
    };
  if (run.question)
    return { ...base, label: "需要你选择推进方向", detail: null };
  if (run.status !== "running")
    return {
      ...base,
      label:
        run.status === "ended"
          ? "任务已结束"
          : run.status === "completed"
            ? "本轮工作已结束"
            : "工作已停下",
      detail: null,
    };
  if (retrying) return { ...base, label: "请求未成功，正在重试", detail: null };
  const details = itemDetails(item);
  if (
    details.source === "selfme.browser" &&
    (details.arguments as Record<string, unknown> | undefined)?.operation ===
      "hover"
  )
    return { ...base, label: "正在悬停", detail: null };
  if (item?.type === "commandExecution")
    return {
      ...base,
      label: commandLabel(item.command, details.commandActions),
      detail: item.cwd ? path.basename(item.cwd) : null,
    };
  if (item?.type === "fileChange")
    return { ...base, label: "正在修改项目文件", detail: null };
  if (item?.type === "mcpToolCall") {
    const args = details.arguments as Record<string, unknown> | null;
    return {
      ...base,
      ...(details.server === "cua_repl" || details.server === "computer_use"
        ? { nativeComputer: true }
        : {}),
      label: compact(args?.title) || "正在使用外部工具",
      detail: toolLabel(details.server),
    };
  }
  if (item?.type === "reasoning")
    return {
      ...base,
      label: `${agentToolName(run.toolId ?? run.configuration?.tool)} 正在分析与组织下一步`,
      detail: null,
    };
  if (item?.type === "agentMessage")
    return { ...base, label: "正在整理进展与结果", detail: null };
  if (item?.type === "dynamicToolCall")
    return { ...base, label: "正在衔接项目状态与成果", detail: null };
  return {
    ...base,
    label: `${agentToolName(run.toolId ?? run.configuration?.tool)} 正在处理`,
    detail: null,
  };
}
