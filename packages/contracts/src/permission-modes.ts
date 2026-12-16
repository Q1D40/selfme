import type {
  Conversation,
  ConversationApprovalPolicy,
  ConversationPermissionView,
  PermissionMode,
  PermissionOption,
} from "./contracts.ts";
import { agentToolName, type AgentToolId } from "./ui-services.ts";

export const PERMISSION_MODES = [
  "inherited",
  "on-request",
  "auto-edit",
  "plan",
  "auto-review",
  "full-access",
] as const;

export const nativePermissionChoices = {
  "auto-edit": {
    modes: ["accept-edits", "acceptEdits", "auto_edit"],
    view: {
      id: "auto-edit",
      label: "自动编辑",
      description:
        "文件编辑按工具的原生规则自动批准，其他操作仍按原生规则处理。",
      icon: "edit",
      readOnly: false,
    },
  },
  plan: {
    modes: ["plan"],
    view: {
      id: "plan",
      label: "计划模式 · 只读",
      description: "先读取、分析和制定计划。实施前可以切换权限。",
      icon: "eye",
      readOnly: true,
    },
  },
} as const;

export function additionalNativePermissionMode(
  selection: unknown,
  available: readonly string[],
): string | undefined {
  const choice = Object.values(nativePermissionChoices).find(
    ({ view }) => view.id === selection,
  );
  if (!choice) return undefined;
  const mode = available.find((value) =>
    choice.modes.some((id) => id === value),
  );
  if (!mode) throw new Error("当前工具未提供此权限模式。");
  return mode;
}

export function legacyConversationPermissionMode(
  mode: PermissionMode,
): PermissionMode {
  if (mode === "inherited" || mode === "plan" || mode === "on-request")
    return mode;
  return PERMISSION_MODES.includes(mode) ? "on-request" : "plan";
}

/** A queued message may automatically start under its original choice or a known narrower one. */
export function queuedPermissionNeedsConfirmation(
  queued: PermissionMode,
  current: PermissionMode,
): boolean {
  if (current === queued || current === "plan" || queued === "full-access")
    return false;
  return !(
    current === "on-request" &&
    (queued === "auto-edit" || queued === "auto-review")
  );
}

/** An older native-session grant must never become an implicit grant to every participant. */
export function conversationApprovalPolicy(
  conversation: Conversation,
): ConversationApprovalPolicy {
  const epoch = conversation.executionEpoch ?? 0;
  const shared = conversation.approvalPolicy;
  if (shared?.executionEpoch === epoch) {
    if (
      PERMISSION_MODES.includes(shared.selection) &&
      (shared.pending === null || PERMISSION_MODES.includes(shared.pending))
    )
      return shared;
    return { executionEpoch: epoch, selection: "plan", pending: null };
  }
  const old = conversation.permissions;
  const selected = old?.executionEpoch === epoch && old.schema === 1;
  return {
    executionEpoch: epoch,
    selection: selected
      ? old.effective?.readOnly || old.effective?.sandbox?.type === "readOnly"
        ? "plan"
        : legacyConversationPermissionMode(old.selection)
      : "inherited",
    pending:
      selected && old.pending
        ? legacyConversationPermissionMode(old.pending)
        : null,
  };
}

const conversationOptions = [
  [
    "inherited",
    "沿用本机配置",
    "每位成员使用自己所选 CLI 的本机权限。",
    "settings",
  ],
  [
    "on-request",
    "按需审批",
    "操作需要许可时，由发起操作的成员向你确认。",
    "lock",
  ],
  ["plan", "仅查看", "所有成员仅可读取、分析和制定计划。", "eye"],
  [
    "auto-edit",
    "自动编辑",
    "允许成员使用工具的自动编辑模式，其他操作遵循该工具的审批规则。",
    "edit",
  ],
  [
    "auto-review",
    "自动审核",
    "使用工具支持的自动审核规则处理许可请求。",
    "sparkles",
  ],
  [
    "full-access",
    "完全访问",
    "允许所有成员申请完全访问，仍遵守各工具的组织限制。",
    "alert-circle",
  ],
] as const;

export function sharedConversationPermissionView({
  conversationId = null,
  executionEpoch = 0,
  toolId = "codex",
  selection = "inherited",
  pending = null,
  editable = true,
  error = "",
  nativeOptions,
}: {
  conversationId?: string | null;
  executionEpoch?: number;
  toolId?: AgentToolId;
  selection?: PermissionMode;
  pending?: PermissionMode | null;
  editable?: boolean;
  error?: string;
  nativeOptions?: readonly PermissionOption[];
} = {}): ConversationPermissionView {
  const options = conversationOptions.map(([id, label, description, icon]) => {
    const native = nativeOptions?.find((option) => option.id === id);
    const available = editable && (!nativeOptions || !!native?.available);
    return {
      id,
      label,
      description,
      icon,
      available,
      readOnly: id === "plan",
      requiresConfirmation: id === "full-access",
      reason: available
        ? ""
        : !editable
          ? "对话或所属项目已归档。"
          : native?.reason || "当前工具未提供此权限模式。",
    };
  });
  return {
    conversationId,
    executionEpoch,
    toolId,
    toolName: agentToolName(toolId),
    selection,
    pendingSelection: pending,
    inherited: selection === "inherited",
    pendingInherited: pending === "inherited",
    supported: true,
    editable,
    error,
    options,
    active: options.find((option) => option.id === selection)!,
    pending: options.find((option) => option.id === pending) ?? null,
  };
}
