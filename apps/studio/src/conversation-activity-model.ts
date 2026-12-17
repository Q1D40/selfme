import type {
  PreviewService,
  WorkItem,
} from "../../../packages/contracts/src/contracts.ts";
import { CREATION_TOOL_NAME } from "../../../packages/contracts/src/creation-drafts.ts";
import type { DesignIconName } from "./DesignIcon.tsx";
import {
  activityToolSource,
  activityToolOutput,
  codeModeReceipt,
  isMiniMaxTaskOutput,
  activityToolValue,
  readableToolSummary,
} from "./activity-native-source.ts";

export interface ActivityFile {
  path: string;
  diff?: string;
  added?: number;
  removed?: number;
  operation?: "create" | "update" | "delete" | "rename";
  content?: string;
  hasDiff?: boolean;
}

export interface ActivityProgress {
  label: string;
  status: "inProgress" | "completed" | "failed";
  evidence: string;
}

export type ActivityService =
  | PreviewService
  | {
      id: string;
      title: string;
      url: string;
      state: "starting" | "running" | "stopped" | "failed";
      managed?: false;
      owner?: string;
    };

export interface ActivityAction {
  item: WorkItem;
  kind:
    | "read"
    | "search"
    | "command"
    | "fileChange"
    | "subtask"
    | "tool"
    | "service"
    | "record";
  label: string;
  icon: DesignIconName;
  status: string;
  statusLabel: string;
  durationMs: number | null;
  browserDisplay?: "background" | "window" | "historical-existing";
  functionSource?: boolean;
  path: string;
  cwd: string;
  command: string;
  output: string;
  error?: string;
  files: ActivityFile[];
  observationLabel?: string;
  progress: ActivityProgress[];
  service?: ActivityService;
  raw: unknown;
}

export const activityText = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

export function delegatedReplyItems(
  items: readonly WorkItem[],
  replyItemId?: string,
  completedTurnId?: string,
  sourceItemId?: string,
): WorkItem[] {
  const messages = items.filter(
    (item) => item.type === "agentMessage" && item.text.trim(),
  );
  const finalId =
    replyItemId ??
    messages.findLast(
      (item) => item.turnId === completedTurnId && item.status === "completed",
    )?.id;
  return messages.filter(
    (item) => item.id === finalId || item.id === sourceItemId,
  );
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function activityDetails(item: WorkItem): Record<string, unknown> {
  try {
    return object(JSON.parse(item.details));
  } catch {
    return {};
  }
}

function entries(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is Record<string, unknown> =>
          entry !== null && typeof entry === "object" && !Array.isArray(entry),
      )
    : [];
}

function readableSummary(raw: Record<string, unknown>): string {
  const payload = object(raw.payload);
  return activityText(raw.summary) || activityText(payload.summary);
}

function duration(raw: Record<string, unknown>): number | null {
  if (
    typeof raw.startedAtMs === "number" &&
    Number.isFinite(raw.startedAtMs) &&
    typeof raw.completedAtMs === "number" &&
    Number.isFinite(raw.completedAtMs) &&
    raw.completedAtMs >= raw.startedAtMs
  )
    return raw.completedAtMs - raw.startedAtMs;
  const direct = raw.durationMs;
  if (typeof direct === "number" && Number.isFinite(direct) && direct >= 0)
    return direct;
  return null;
}

export function activityDuration(
  value: number | null,
  tr: (source: string) => string = (source) => source,
): string {
  if (value === null || !Number.isFinite(value) || value < 0) return "";
  if (value < 1000) return Math.round(value) + tr(" 毫秒");
  if (value < 60000) return Math.round(value / 100) / 10 + tr(" 秒");
  const seconds = Math.round((value % 60000) / 1000);
  return (
    Math.floor(Math.round(value / 1000) / 60) +
    tr(" 分") +
    (seconds === 60 ? "" : seconds ? " " + seconds + tr(" 秒") : "")
  );
}

function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    inProgress: "进行中",
    completed: "已完成",
    failed: "失败",
    paused: "已暂停",
    interrupted: "已中断",
    declined: "未获允许",
    cancelled: "已取消",
    canceled: "已取消",
  };
  return Object.hasOwn(labels, status) ? labels[status] : "";
}

function diffCounts(diff: string): Pick<ActivityFile, "added" | "removed"> {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !/^\+\+\+(?:\s|$)/.test(line)) added++;
    if (line.startsWith("-") && !/^---(?:\s|$)/.test(line)) removed++;
  }
  return { added, removed };
}

function filesFrom(
  raw: Record<string, unknown>,
  nativeBody = false,
): ActivityFile[] {
  return entries(raw.changes).flatMap((change) => {
    const path = activityText(change.path);
    if (!path) return [];
    const diff = typeof change.diff === "string" ? change.diff : undefined;
    const hasDiff =
      diff !== undefined && /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(diff);
    const sourceKind =
      typeof change.kind === "string"
        ? change.kind
        : activityText(object(change.kind).type) ||
          activityText(change.operation);
    const operations: Record<string, ActivityFile["operation"]> = {
      add: "create",
      create: "create",
      update: "update",
      delete: "delete",
      rename: "rename",
      move: "rename",
    };
    const operation = Object.hasOwn(operations, sourceKind)
      ? operations[sourceKind]
      : undefined;
    const content =
      operation !== "create"
        ? undefined
        : typeof change.content === "string"
          ? change.content
          : diff !== undefined
            ? hasDiff
              ? createdFileContent(diff)
              : nativeBody
                ? diff
                : undefined
            : undefined;
    return [
      {
        path,
        ...(diff !== undefined ? { diff } : {}),
        hasDiff,
        ...(content !== undefined
          ? {
              added: content
                ? content.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n")
                    .length
                : 0,
              removed: 0,
            }
          : hasDiff
            ? diffCounts(diff!)
            : {}),
        ...(operation ? { operation } : {}),
        ...(content !== undefined ? { content } : {}),
      },
    ];
  });
}

/** Last recorded change per path; never substitute an older body after a later update. */
export function activityFileIndex(
  items: readonly WorkItem[],
): { file: ActivityFile; item: WorkItem }[] {
  const latest = new Map<string, { file: ActivityFile; item: WorkItem }>();
  for (const item of items) {
    if (item.status !== "completed") continue;
    const action = activityAction(item);
    if (action.kind !== "fileChange") continue;
    for (const file of action.files) latest.set(file.path, { file, item });
  }
  return [...latest.values()];
}

const projectTools = new Set([
  "selfme_context_read",
  "selfme_context_source",
  "selfme_context_propose",
  "selfme_context_history",
  "selfme_context_checkpoint",
  "selfme_project_state",
  "selfme_handoff",
  "selfme_action_propose",
  "selfme_action_result",
  "selfme_present",
  "selfme_experience_state",
  "selfme_experience_report",
  "selfme_outline_check_state",
  "selfme_outline_check_report",
]);
const projectToolLabels: Record<string, string> = {
  selfme_context_read: "读取项目背景",
  selfme_context_source: "读取项目依据",
  selfme_context_propose: "提交项目变化",
  selfme_context_history: "读取对话历史",
  selfme_context_checkpoint: "提交接续摘要",
  selfme_project_state: "读取项目状态",
  selfme_handoff: "记录工作交接",
  selfme_action_propose: "安排后续工作",
  selfme_action_result: "核对工作结果",
  selfme_present: "保留本轮交付记录",
  selfme_experience_state: "读取体验记录",
  selfme_experience_report: "提交体验报告",
  selfme_outline_check_state: "读取功能核对记录",
  selfme_outline_check_report: "提交功能核对记录",
};
export function isProjectRecord(action: ActivityAction): boolean {
  const raw = object(action.raw),
    result = object(raw.result);
  const source = activityToolSource(raw);
  return (
    ((action.item.type === "dynamicToolCall" && !activityText(raw.namespace)) ||
      (action.item.type === "mcpToolCall" && source.managedServer)) &&
    action.status === "completed" &&
    projectTools.has(source.name) &&
    raw.success !== false &&
    !raw.error &&
    raw.isError !== true &&
    result.isError !== true &&
    result.ok !== false
  );
}

/** A historical full file can only be reconstructed from a complete add hunk. */
function createdFileContent(diff: string): string | undefined {
  const lines = diff.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) =>
    /^@@ -0,0 \+1(?:,\d+)? @@/.test(line),
  );
  if (start < 0) return undefined;
  const header = lines[start].match(/^@@ -0,0 \+1(?:,(\d+))? @@/)!;
  const expected = header[1] === undefined ? 1 : Number(header[1]);
  const content: string[] = [];
  let noNewline = false;
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index];
    if (line === "\\ No newline at end of file") {
      noNewline = true;
      continue;
    }
    if (index === lines.length - 1 && line === "") continue;
    if (!line.startsWith("+")) return undefined;
    content.push(line.slice(1));
  }
  return content.length === expected
    ? content.join("\n") + (noNewline || !expected ? "" : "\n")
    : undefined;
}

function progressFrom(
  raw: Record<string, unknown>,
  output: string,
): ActivityProgress[] {
  const explicit = entries(raw.events).flatMap((entry): ActivityProgress[] => {
    const label = activityText(entry.label),
      evidence = activityText(entry.evidence);
    if (
      !label ||
      !evidence ||
      !["inProgress", "completed", "failed"].includes(String(entry.status))
    )
      return [];
    return [
      { label, evidence, status: entry.status as ActivityProgress["status"] },
    ];
  });
  if (explicit.length) return explicit;
  // These are observed TAP result lines, never script source or a planned step.
  return output
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .split("\n")
    .flatMap((line): ActivityProgress[] => {
      const match = line.match(/^(not )?ok \d+(?: -)? (.+)$/);
      if (!match || /\s#\s*(?:SKIP|TODO)\b/i.test(match[2])) return [];
      return [
        {
          label: match[2].trim(),
          status: match[1] ? "failed" : "completed",
          evidence: line,
        },
      ];
    })
    .slice(-100);
}

function serviceFrom(
  raw: Record<string, unknown>,
): ActivityService | undefined {
  const value = object(raw.service);
  if (
    !["starting", "running", "stopped", "failed"].includes(
      String(value.state),
    ) ||
    !activityText(value.id) ||
    !activityText(value.url)
  )
    return undefined;
  return {
    id: activityText(value.id),
    title: activityText(value.title) || "本地预览",
    url: activityText(value.url),
    state: value.state as ActivityService["state"],
    managed: false,
    ...(activityText(value.owner) ? { owner: activityText(value.owner) } : {}),
  };
}

export function isLongActivityCommand(command: string): boolean {
  return command.length > 150 || command.split("\n").length > 2;
}

export function isStructuredActivityOutput(output: string): boolean {
  if (!/^[\s]*[\[{]/.test(output)) return false;
  try {
    const value: unknown = JSON.parse(output);
    return value !== null && typeof value === "object";
  } catch {
    return false;
  }
}

/** Normalize recorded evidence only; missing fields never imply completion. */
function hoverTime(
  value: unknown,
  tr: (source: string) => string,
  active: boolean,
) {
  const hover = object(value);
  if (active && hover.recovering === true) return " · " + tr("正在恢复悬停");
  if (Number.isInteger(hover.durationMs) && Number.isInteger(hover.elapsedMs)) {
    const clock = (ms: unknown) => {
      const seconds = Math.floor(Number(ms) / 1000);
      return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    };
    if (hover.completed === true) return ` · ${clock(hover.durationMs)}`;
    if (
      !active &&
      Number.isInteger(hover.longestMs) &&
      Number(hover.longestMs) > Number(hover.elapsedMs)
    )
      return ` · ${tr("最长连续")} ${clock(hover.longestMs)} / ${clock(hover.durationMs)}`;
    return ` · ${active && Number(hover.restarts) > 0 ? tr("重新计时") + " " : ""}${clock(hover.elapsedMs)} / ${clock(hover.durationMs)}`;
  }
  return "";
}

export function activityAction(
  item: WorkItem,
  ownerStatus?: string,
  tr: (source: string) => string = (source) => source,
): ActivityAction {
  const raw = activityDetails(item);
  const payload = object(raw.payload);
  const source = activityToolSource(raw);
  const args = source.args;
  const timing =
    item.status === "inProgress" && (!ownerStatus || ownerStatus === "running");
  let kind: ActivityAction["kind"] = "record";
  let icon: DesignIconName = "list";
  let label = readableSummary(raw) || tr("执行记录");
  let path = "";
  let command = "";
  let cwd = "";
  let files: ActivityFile[] = [];
  let output = item.text;
  let browserDisplay: ActivityAction["browserDisplay"];
  let functionSource = false;
  const service = serviceFrom(raw);
  const observed = [
    "selfme.fileObservation",
    "selfme.kimiFileObservation",
    "selfme.minimaxFileObservation",
    "selfme.dsh.fileComparison",
  ].includes(activityText(raw.source));
  if (item.type === "commandExecution") {
    kind = "command";
    icon = "terminal";
    label = readableSummary(raw) || tr("运行命令");
    command = item.command ?? activityText(raw.command);
    cwd = item.cwd ?? activityText(raw.cwd);
    const actions = entries(raw.commandActions);
    if (actions.length === 1) {
      const action = actions[0];
      if (action.type === "read") {
        kind = "read";
        icon = "eye";
        path = activityText(action.path);
        label =
          readableSummary(raw) ||
          tr("读取 ") + (activityText(action.name) || path || tr("文件"));
      } else if (action.type === "search") {
        kind = "search";
        icon = "search";
        path = activityText(action.path);
        label =
          readableSummary(raw) ||
          tr("搜索 ") + (activityText(action.query) || tr("项目内容"));
      } else if (action.type === "listFiles") {
        kind = "read";
        icon = "eye";
        path = activityText(action.path);
        label = readableSummary(raw) || tr("查看项目文件");
      }
    } else if (actions.length > 1) {
      const known = actions.filter((action) =>
        ["read", "search", "listFiles"].includes(String(action.type)),
      );
      if (known.length === actions.length) {
        const hasSearch = known.some((action) => action.type === "search");
        const hasRead = known.some((action) => action.type === "read");
        kind = hasSearch ? "search" : "read";
        icon = hasSearch ? "search" : "eye";
        label =
          readableSummary(raw) ||
          (hasSearch && hasRead
            ? tr("读取与搜索项目内容")
            : hasSearch
              ? tr("搜索项目内容")
              : tr("查看项目文件"));
      }
    }
    if (raw.fileChangeEvidence === "observed" && entries(raw.changes).length) {
      files = filesFrom(raw);
      if (files.length) {
        kind = "fileChange";
        icon = "file";
        label = readableSummary(raw) || tr("更新项目文件");
      }
    }
  } else if (item.type === "fileChange") {
    kind = "fileChange";
    icon = "file";
    files = filesFrom(raw, true);
    const summary = readableSummary(raw);
    label =
      summary && !["edit", "write"].includes(summary.toLowerCase())
        ? summary
        : tr(
            files.length > 0 &&
              files.every((file) => file.operation === "create")
              ? "新增文件"
              : "修改文件",
          );
  } else if (item.type === "mcpToolCall" || item.type === "dynamicToolCall") {
    kind = "tool";
    icon = "wrench";
    label =
      readableToolSummary(raw) ||
      activityText(args.title) ||
      (projectTools.has(source.name)
        ? tr(projectToolLabels[source.name])
        : tr("调用工具"));
    output ||= activityToolOutput(raw);
    if (isMiniMaxTaskOutput(raw)) {
      icon = "list";
      label = tr("读取后台任务结果");
    }
    const receipt =
      item.type === "mcpToolCall" &&
      item.status === "completed" &&
      raw.success !== false
        ? codeModeReceipt(raw)
        : undefined;
    if (receipt) {
      command = receipt.commands.join("\n");
      output = receipt.output ?? output;
      if (receipt.calls === 1) {
        kind = "command";
        icon = "terminal";
        label = tr("运行命令");
      } else {
        label = tr("执行多项操作");
      }
    }
    const dshTool = raw.source === "dsh.sdk";
    if (dshTool && source.name === "job_list") label = tr("查看后台任务");
    if (dshTool && source.name === "job_output") label = tr("读取后台任务结果");
    if (
      ["Read", "read_file", "read_text_file"].includes(source.name) ||
      (dshTool && source.name === "read")
    ) {
      path =
        activityText(args.file_path) ||
        activityText(args.path) ||
        activityText(args.filePath);
      kind = "read";
      icon = "eye";
      label = tr("读取 ") + (path.split(/[\\/]/).at(-1) || tr("文件"));
    } else if (["Grep", "Glob"].includes(source.name)) {
      kind = "search";
      icon = "search";
      path = activityText(args.path);
      label = tr(source.name === "Glob" ? "查找文件" : "搜索项目内容");
    } else if (["WebFetch", "web_fetch"].includes(source.name)) {
      kind = "read";
      icon = "globe";
      label = tr("读取网页");
      path = activityText(args.url);
    } else if (source.name === "WebSearch") {
      kind = "search";
      icon = "search";
      label = tr("搜索网页");
    }
    const managed =
      (item.type === "dynamicToolCall" && !activityText(raw.namespace)) ||
      source.managedServer;
    const managedLabels: Record<string, string> = {
      selfme_project_state: "查看项目状态",
      selfme_agents_delegate: "安排协作任务",
      selfme_agents_state: "查看协作进展",
      selfme_agent_message: "补充协作任务",
      selfme_agent_ack: "接收任务补充",
      selfme_agent_result: "提交协作结果",
      selfme_capabilities: "查找可用能力",
      selfme_capability_read: "读取能力说明",
      selfme_github: "读取 GitHub 资料",
      selfme_tencent_docs: "使用腾讯文档",
      selfme_context_history: "查看项目历史",
      selfme_context_read: "读取项目背景",
      selfme_context_source: "核对背景来源",
      selfme_outline_state: "查看功能大纲",
      selfme_outline_source: "核对功能来源",
      selfme_experience_state: "查看体验进展",
      selfme_dream_read: "读取记忆整理资料",
    };
    if (managed && Object.hasOwn(managedLabels, source.name))
      label = tr(managedLabels[source.name]);
    if (managed && source.name === CREATION_TOOL_NAME) {
      const labels: Record<string, string> = {
        format: "查看草稿格式",
        list: "查看对话草稿",
        read: "读取草稿",
        file: "读取草稿文件",
        stage: "准备草稿",
      };
      const action = activityText(args.action);
      label = tr(Object.hasOwn(labels, action) ? labels[action] : "处理草稿");
      if (action === "file") {
        path = activityText(args.path);
        icon = "eye";
      }
    }
    if (managed && source.name === "selfme_release_analysis") {
      const labels: Record<string, string> = {
        inspect: "检查发布原件",
        functions: "查找函数",
        strings: "查找程序文字",
        references: "查找引用位置",
        decompile: "反编译函数",
      };
      const value = activityToolValue(raw);
      label = tr(
        raw.setup === "rea"
          ? "正在安装 REA"
          : raw.setup === "engine"
            ? "正在安装反编译引擎"
            : (labels[activityText(args.action)] ?? "检查发布原件"),
      );
      if (raw.setup && typeof raw.progress === "number")
        label += " · " + raw.progress + "%";
      if (!raw.setup && args.select) label += " · " + activityText(args.select);
      icon = args.action === "decompile" ? "terminal" : "search";
      path = activityText(value.artifact) || activityText(args.artifact);
      functionSource =
        value.operation === "procedure_pseudo_code" && !!value.excerpt;
      output = activityText(value.error) || activityText(value.excerpt);
      if (functionSource)
        output =
          [activityText(value.provider), activityText(value.procedure)]
            .filter(Boolean)
            .join(" · ") +
          "\n\n" +
          output;
      if (value.report) files = [{ path: activityText(value.report) }];
    }
    if (managed && source.name === "selfme_computer") {
      icon = "ai-pointer";
      const operations: Record<string, string> = {
        find: "查找应用",
        startApplication: "打开应用",
        applicationStatus: "查看应用运行状态",
        stopApplication: "退出应用",
        open: "选择目标窗口",
        observe: "查看目标窗口",
        handoff: "交给你操作窗口",
        closeWindow: "关闭目标窗口",
        close: "结束电脑操作",
        repeat: "连续点击窗口控件",
        click: "点击窗口控件",
        move: "移动操作指针",
        hover: "持续悬停",
        drag: "拖动窗口控件",
        scroll: "滚动窗口",
        type: "输入文字",
        key: "操作键盘",
      };
      const operation = activityText(args.kind) || activityText(args.operation);
      label = tr(operations[operation] || "电脑操作");
      const value = activityToolValue(raw);
      if (operation === "startApplication" && value.disposition === "reused")
        label = tr("复用已运行的应用");
      else if (operation === "startApplication" && value.running === false)
        label = tr("已请求打开应用");
      else if (operation === "stopApplication" && value.stopped === false)
        label = tr(value.requested ? "已请求退出应用" : "应用仍在运行");
      if (operation === "open" && value.windowTool === "selfme_browser")
        label = tr("已选择独立窗口");
      if (operation === "hover") label += hoverTime(value.hover, tr, timing);
      const repeat = object(value.repeat);
      if (Number.isInteger(repeat.count) && Number.isInteger(repeat.completed))
        label += ` · ${repeat.completed}/${repeat.count}`;
    }
    if (managed && source.name === "selfme_web") {
      const searching = args.operation === "search";
      kind = searching ? "search" : "read";
      label = tr(searching ? "搜索网页" : "读取网页");
      icon = searching ? "search" : "globe";
      const value = activityToolValue(raw);
      path = activityText(searching ? args.query : (value.url ?? args.url));
      output = activityText(value.snapshot) || output;
      if (
        value.sourceKind === "search-results" &&
        Array.isArray(value.outboundLinks)
      )
        output =
          value.outboundLinks
            .map((link: unknown) => activityText(object(link).title))
            .filter(Boolean)
            .join("\n") || tr("未找到相关来源。");
      if (value.sourceKind === "unavailable")
        output = tr(
          value.status === "restricted"
            ? "此网页限制访问。"
            : "未能读取网页正文。",
        );
    }
    if (managed && source.name === "selfme_browser") {
      icon = "globe";
      const labels: Record<string, string> = {
        status: "查看浏览器状态",
        pages: "查看任务页面",
        search: "搜索公开资料",
        open: "打开页面",
        open_external: "在浏览器中打开页面",
        handoff: "交给你操作页面",
        resume: "继续操作页面",
        navigate: "前往页面",
        dialog: "处理页面提示",
        read: "读取页面",
        click: "点击页面控件",
        hover: "悬停页面控件",
        move: "移动页面鼠标",
        drag: "拖动页面控件",
        wait: "等待页面",
        fill: "填写页面内容",
        select: "选择页面选项",
        press: "操作页面键盘",
        scroll: "滚动页面",
        back: "返回上一页",
        forward: "前往下一页",
        reload: "刷新页面",
        screenshot: "截取页面",
        console: "查看页面日志",
        network: "检查页面请求",
        close: "关闭任务页面",
      };
      label = tr(labels[activityText(args.operation)] || "操作浏览器");
      const value = activityToolValue(raw);
      if (args.operation === "hover" && args.durationMs)
        label = tr("持续悬停") + hoverTime(value.hover, tr, timing);
      const repeated = object(args.repeat),
        progress = object(value.repeat);
      if (Number.isInteger(repeated.count) && Number(repeated.count) > 1)
        label += ` · ${Number.isInteger(progress.completed) ? progress.completed : 0}/${repeated.count}`;
      const display = value.display;
      if (display === "background" || display === "window")
        browserDisplay = display;
      // Read-only compatibility for old execution records; it never enables an old route.
      else if (value.environment === "isolated") browserDisplay = "background";
      else if (value.environment === "existing")
        browserDisplay = "historical-existing";
      if (typeof value.url === "string") path = value.url;
      if (typeof value.snapshot === "string") output = value.snapshot;
      else if (value.error)
        output =
          activityText(object(value.error).message) ||
          activityText(value.message);
    }
    if (managed && source.name === "selfme_present") {
      label = readableToolSummary(raw) || tr("保留本轮交付记录");
      output =
        item.status === "failed" || raw.success === false
          ? activityText(object(raw.error).message) ||
            activityText(raw.error) ||
            tr("交付入口未能保留。")
          : item.status === "completed"
            ? tr("交付入口已保留。")
            : "";
    }
  } else if (
    item.type === "collabAgentToolCall" ||
    item.type === "subAgentActivity"
  ) {
    kind = "subtask";
    icon = "branch";
    label =
      item.type === "collabAgentToolCall" && raw.tool === "wait"
        ? tr("等待原生协作结果")
        : readableSummary(raw) || tr("原生协作活动");
  } else if (item.type === "webSearch") {
    kind = "search";
    icon = "search";
    label = readableSummary(raw) || tr("搜索网页");
  } else if (item.type === "imageView") {
    kind = "read";
    icon = "eye";
    label = readableSummary(raw) || tr("查看图片");
    path = activityText(raw.path);
  } else if (item.type === "plan") {
    label = readableSummary(raw) || tr("更新计划");
  } else if (item.type === "contextCompaction") {
    if (raw.source === "selfme.checkpoint" && item.status === "completed") {
      icon = "book";
      label = tr(raw.kind === "extractive" ? "保留接续摘录" : "保存接续摘要");
    } else {
      icon = "history";
      label = tr(
        item.status === "inProgress" && ownerStatus === "running"
          ? "正在整理上下文"
          : "整理上下文",
      );
    }
  }
  if (!output) {
    const result = raw.result ?? payload.result;
    if (typeof result === "string") output = result;
  }
  let status =
    item.exitCode != null && item.exitCode !== 0 ? "failed" : item.status;
  if (kind === "tool" && raw.success === false && status !== "interrupted")
    status = "failed";
  if (service) {
    kind = "service";
    icon = "globe";
    label = readableSummary(raw) || tr("启动本地预览");
    if (service.state === "failed") status = "failed";
    else if (service.state !== "starting" && status === "inProgress")
      status = "completed";
  }
  const serviceLabel =
    service && service.state !== "starting"
      ? (
          {
            running: tr("服务运行中"),
            stopped: tr("已停止"),
            failed: tr("服务不可用"),
          } as const
        )[service.state]
      : "";
  const awaitingConfirmation =
    status === "inProgress" &&
    ["completed", "ended", "failed", "paused", "recoverable"].includes(
      ownerStatus ?? "",
    );
  if (awaitingConfirmation) status = "unconfirmed";
  const toolFailure =
    status === "failed" &&
    ["mcpToolCall", "dynamicToolCall"].includes(item.type);
  const toolResult = toolFailure ? activityToolValue(raw) : {};
  const failure = toolFailure ? (raw.error ?? toolResult.error) : undefined;
  const error =
    [object(failure).message, failure, toolResult.message].find(
      (candidate): candidate is string =>
        typeof candidate === "string" && !!candidate.trim(),
    ) ?? (toolFailure && !isStructuredActivityOutput(output) ? output : "");
  return {
    item,
    kind,
    label,
    icon,
    status,
    ...(kind === "fileChange" &&
      observed && {
        observationLabel: tr(
          object(raw.observation).partial === true
            ? "来自文件对照 · 仅覆盖部分文件"
            : "来自文件对照",
        ),
      }),
    statusLabel:
      awaitingConfirmation ||
      (item.type === "contextCompaction" && status === "unknown")
        ? tr("状态待确认")
        : serviceLabel || tr(statusLabel(status)),
    durationMs: item.type === "subAgentActivity" ? null : duration(raw),
    ...(browserDisplay ? { browserDisplay } : {}),
    ...(functionSource && { functionSource }),
    path,
    cwd,
    command,
    output,
    ...(error ? { error } : {}),
    files,
    progress: item.type === "commandExecution" ? progressFrom(raw, output) : [],
    ...(service ? { service } : {}),
    raw: item.details ? (Object.keys(raw).length ? raw : item.details) : null,
  };
}

export function activityCountLabel(
  count: number,
  tr: (source: string) => string,
): string {
  return count === 1 ? tr("1 项操作") : count + tr(" 项操作");
}

export function activityGroupLabel(
  actions: ActivityAction[],
  status?: string,
  awaitingApproval = false,
  tr: (source: string) => string = (source) => source,
): string {
  const current = actions.find((action) => action.status === "inProgress");
  if (status === "running" && current) return current.label;
  if (status === "paused")
    return tr("已暂停 · ") + activityCountLabel(actions.length, tr);
  if (status === "awaiting" || status === "awaiting_input")
    return (
      (awaitingApproval ? tr("等待操作许可 · ") : tr("等待回答 · ")) +
      activityCountLabel(actions.length, tr)
    );
  if (status === "failed")
    return (
      tr("执行遇到问题 · ") +
      (actions.length === 1 ? tr("1 项记录") : actions.length + tr(" 项记录"))
    );
  return tr("查看 ") + activityCountLabel(actions.length, tr);
}

export function activityRawText(value: unknown): string {
  try {
    const result =
      typeof value === "string" ? value : JSON.stringify(value, null, 2);
    return typeof result === "string"
      ? result.slice(0, 20000) + (result.length > 20000 ? "\n…" : "")
      : "";
  } catch {
    return "原始数据无法以文本显示。";
  }
}

export type QuestionView = {
  id: string;
  title: string;
  options: readonly {
    label: string;
    description?: string;
    recommended?: boolean;
  }[];
  mode: "async" | "blocking";
  status: "open" | "sent" | "cancelled";
  answer?: {
    text: string;
    inputId?: string;
    delivery?: "queued" | "delivered";
  };
};

/** Host browser receipts provide the actual lifecycle even when a CLI wraps calls in a script. */
export function distinctBrowserActivities(
  items: readonly WorkItem[],
): readonly WorkItem[] {
  const host = new Set(
    items
      .filter((item) =>
        ["selfme.browser", "selfme.web"].includes(
          activityText(activityDetails(item).source),
        ),
      )
      .map((item) => activityText(activityDetails(item).receiptId))
      .filter(Boolean),
  );
  if (!host.size) return items;
  const nativeIds = new Set(
    items
      .filter((item) =>
        ["selfme.browser", "selfme.web"].includes(
          activityText(activityDetails(item).source),
        ),
      )
      .map((item) => activityText(activityDetails(item).nativeItemId))
      .filter(Boolean),
  );
  return items.filter((item) => {
    const raw = activityDetails(item);
    if (
      ["selfme.browser", "selfme.web"].includes(activityText(raw.source)) ||
      !["selfme_browser", "selfme_web"].includes(activityToolSource(raw).name)
    )
      return true;
    return (
      !nativeIds.has(item.id) &&
      !host.has(activityText(activityToolValue(raw).receiptId))
    );
  });
}
