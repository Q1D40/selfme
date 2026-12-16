export type ApprovalKind =
  "once" | "session" | "persistent" | "decline" | "cancel";
interface ApprovalDisplay {
  kind: ApprovalKind;
  label: string;
  detail: string;
  rule?: unknown;
  nativeOptionId?: string;
  nativeLabel?: string;
  scopeText?: string;
}
type Value = Record<string, unknown>;
const object = (v: unknown): Value =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Value) : {};
const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Presentation only. Native ids, decisions and matching rules remain owned by the CLI. */
export function approvalPresentation(
  choice: ApprovalDisplay,
  source = "",
  call: Value = {},
): ApprovalDisplay {
  const provider = /minimax/i.test(source)
    ? "minimax"
    : /grok/i.test(source)
      ? "grok"
      : /qwen/i.test(source)
        ? "qwen"
        : /kimi/i.test(source)
          ? "kimi"
          : /antigravity/i.test(source)
            ? "antigravity"
            : "";
  if (!provider) return choice;
  if (
    provider === "minimax" &&
    (choice.nativeOptionId || text(object(choice.rule).optionId)) ===
      "allow-always"
  )
    return {
      ...choice,
      kind: "persistent",
      label: "以后允许",
      detail:
        "由 MiniMax Code 保存本次原生许可，之后按其匹配规则放行；当前接口未提供具体匹配范围。",
      nativeLabel: choice.nativeLabel || choice.label,
      scopeText: "MiniMax Code 原生许可规则 · 具体匹配范围未提供",
    };
  if (provider === "kimi") {
    const id = choice.nativeOptionId || text(object(choice.rule).optionId);
    if (id.startsWith("plan_")) {
      const known: Record<string, string> = {
        plan_approve: "按计划继续",
        plan_revise: "调整计划",
        plan_reject_and_exit: "放弃此计划",
      };
      return {
        ...choice,
        nativeOptionId: id,
        nativeLabel: choice.nativeLabel || choice.label,
        label: known[id] || choice.label,
        detail:
          id === "plan_approve"
            ? "批准当前计划，后续操作继续沿用当前原生权限。"
            : id === "plan_revise"
              ? "保留计划并继续调整。"
              : id === "plan_reject_and_exit"
                ? "拒绝当前计划并退出规划状态。"
                : choice.detail === choice.label
                  ? ""
                  : choice.detail,
      };
    }
    if (["approve_always", "approve_for_session"].includes(id))
      return {
        ...choice,
        kind: "session",
        label: "本会话",
        detail:
          "在当前原生会话中沿用本次许可，由 Kimi 的原生规则确定适用范围。",
        nativeOptionId: id,
        nativeLabel:
          choice.nativeLabel || text(object(choice.rule).scope) || choice.label,
        scopeText: "当前原生会话 · 本次许可的原生匹配范围",
      };
  }
  if (
    provider === "qwen" &&
    ["default", "acceptEdits", "yolo", "plan"].includes(
      choice.nativeOptionId || text(object(choice.rule).optionId),
    )
  ) {
    const id = choice.nativeOptionId || text(object(choice.rule).optionId);
    const display: Record<
      string,
      { label: string; detail: string; kind: ApprovalKind }
    > = {
      default: {
        label: "按计划继续",
        detail: "批准当前计划，后续操作仍按需审批。",
        kind: "once",
      },
      acceptEdits: {
        label: "继续并接受编辑",
        detail: "批准当前计划，并将此原生会话切换为接受编辑模式。",
        kind: "session",
      },
      yolo: {
        label: "继续并完全访问",
        detail: "批准当前计划，并将此原生会话切换为完全访问模式。",
        kind: "session",
      },
      plan: {
        label: "继续规划",
        detail: "保留计划，暂不开始实施。",
        kind: "decline",
      },
    };
    return {
      ...choice,
      ...display[id],
      nativeOptionId: id,
      nativeLabel: choice.nativeLabel || choice.label,
      scopeText:
        id === "acceptEdits"
          ? "本会话：接受编辑"
          : id === "yolo"
            ? "本会话：完全访问"
            : "",
    };
  }
  const rule = object(choice.rule);
  const id = choice.nativeOptionId || text(rule.optionId);
  if (id === "approved" || id === "cancelled") return choice;
  const original = choice.nativeLabel || text(rule.scope) || choice.label;
  const kind =
    (provider === "grok" && id === "allow-edits-session") ||
    (provider === "qwen" && id === "proceed_always")
      ? "session"
      : choice.kind;
  // Already normalized records keep their exact scope even when rendered without the original tool call.
  if (choice.nativeLabel !== undefined && choice.scopeText !== undefined)
    return { ...choice, kind };
  const base = { ...choice, kind, nativeOptionId: id, nativeLabel: original };
  if (kind === "once")
    return {
      ...base,
      label: "仅本次",
      detail: "仅允许当前这一次操作。",
      scopeText: "",
    };
  if (kind === "decline" || kind === "cancel")
    return {
      ...base,
      label: kind === "cancel" ? "取消请求" : "不允许",
      detail: "拒绝当前请求。",
      scopeText: "",
    };

  const meta = object(call._meta),
    input = object(call.rawInput);
  const mcp = object(object(meta["gemini-cli"]).mcp);
  const nativeMeta = object(call._selfmePermissionMeta);
  const optionMeta = object(call._selfmeOptionMeta);
  const quoted =
    original.match(/["“]([^"”]+)["”]/)?.[1] ||
    original.match(/`([^`]+)`/)?.[1] ||
    "";
  const intent = original.replace(/["“][^"”]*["”]/g, '""');
  const tail = original.replace(
    /^(?:yes,\s*)?(?:always allow|allow always)\s*:?\s*/i,
    "",
  );
  let type:
    "command" | "tool" | "server" | "file" | "domain" | "edits" | "native" =
    "native";
  let target = "";
  if (provider === "qwen" && id === "proceed_always_and_save" && quoted) {
    // Qwen supplies the exact remembered rule's display target; never derive a prefix from the full shell command.
    type =
      call.kind === "execute"
        ? "command"
        : call.kind === "fetch"
          ? "domain"
          : "tool";
    target = quoted;
  } else if (id === "allow-edits-session") type = "edits";
  else if (id === "allow-always-command") {
    type = "command";
    target =
      text(optionMeta.prompt_prefix) &&
      original.startsWith(text(optionMeta.prompt_prefix))
        ? original.slice(text(optionMeta.prompt_prefix).length).trim()
        : tail !== original
          ? tail
          : "";
    if (!target && Array.isArray(nativeMeta.highlighted_words))
      target = nativeMeta.highlighted_words
        .filter((v) => typeof v === "string")
        .join(" ");
  } else if (id === "allow-always-mcp") {
    type = "tool";
    target = text(optionMeta.tool_name) || text(input.tool_name);
  } else if (id === "allow-always-domain") {
    type = "domain";
    target =
      original.match(/always allow\s+(.+?)\s+for this project/i)?.[1] || "";
  } else if (id === "proceed_always_tool") {
    type = "tool";
    target = quoted || text(mcp.tool_name);
  } else if (
    id === "proceed_always_server" ||
    /\bserver\b|此服务|该服务/i.test(intent)
  ) {
    type = "server";
    target = quoted || text(mcp.server_name);
  } else if (/\btool\b|此工具|该工具/i.test(intent)) {
    type = "tool";
    target = quoted || text(mcp.tool_name) || text(input.tool_name);
  } else if (/\bfile\b|此文件|该文件/i.test(intent)) {
    type = "file";
    const location = Array.isArray(call.locations)
      ? object(call.locations[0])
      : {};
    target = text(location.path) || text(input.file_path) || text(input.path);
  } else if (
    /\bcommand\b|命令/i.test(intent) &&
    !/bash commands/i.test(original)
  ) {
    type = "command";
    // Antigravity grants its declared command range; the currently executed shell text is not necessarily that range.
  } else if (id === "always-allow" || /bash commands/i.test(original)) {
    type = "tool";
    target = /bash commands/i.test(original)
      ? "Bash"
      : text(input.variant) || text(call.name);
  }

  const names = {
    command: "这类命令",
    tool: "此工具",
    server: "此服务的全部工具",
    file: "此文件",
    domain: "此域名",
    edits: "文件修改",
    native: "原生许可范围",
  };
  const noun = names[type];
  const scopeNames = {
    command: "命令规则",
    tool: "工具",
    server: "服务的全部工具",
    file: "文件",
    domain: "域名",
    edits: "文件修改",
    native: "原生范围",
  };
  const scopeText = target
    ? `${scopeNames[type]}：${target}`
    : type === "native"
      ? `原生范围：${original}`
      : `${scopeNames[type]}：原生请求未提供具体范围`;
  const label =
    kind === "session"
      ? type === "native"
        ? "本会话"
        : `本会话允许${noun}`
      : type === "command"
        ? "记住此命令规则"
        : type === "native"
          ? "以后允许"
          : `以后允许${noun}`;
  const description =
    kind === "session"
      ? type === "edits"
        ? "允许当前原生会话中的后续文件修改，关闭会话后不保留此许可。"
        : "在当前原生会话中沿用本次请求的许可范围。"
      : provider === "grok"
        ? "在当前项目中记住下列许可范围，跨会话保留。"
        : "保存下列许可范围，在后续原生会话中继续使用。";
  const detail =
    kind === "session" && target ? `${description}\n${scopeText}` : description;
  return { ...base, label, detail, scopeText };
}
