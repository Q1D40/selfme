import type {
  Conversation,
  ConversationPermissionState,
  ConversationPermissionView,
  NativePermissionPolicy,
  PermissionMode,
  PermissionModeView,
  PermissionOption,
} from "../../../contracts/src/contracts.ts";
import { projectAccessDefaults } from "./access.ts";
import path from "node:path";
import { agentToolName } from "../../../contracts/src/ui-services.ts";
import {
  nativePermissionChoices,
  PERMISSION_MODES,
} from "../../../contracts/src/permission-modes.ts";

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export const permissionModes = PERMISSION_MODES;
const descriptions: Record<
  Exclude<PermissionMode, "inherited">,
  PermissionModeView
> = {
  "on-request": {
    id: "on-request",
    label: "按需审批",
    description: "允许项目内操作，越过权限边界时询问。",
    icon: "lock",
    readOnly: false,
  },
  "auto-edit": nativePermissionChoices["auto-edit"].view,
  plan: nativePermissionChoices.plan.view,
  "auto-review": {
    id: "auto-review",
    label: "自动审核",
    description: "由自动审核处理符合条件的许可请求，保留沙箱限制。",
    icon: "sparkles",
    readOnly: false,
  },
  "full-access": {
    id: "full-access",
    label: "完全访问",
    description: "访问本机文件与网络，取消沙箱限制及常规操作审批。",
    icon: "alert-circle",
    readOnly: false,
  },
};
export function nativePermissionPolicy(raw: unknown): NativePermissionPolicy {
  if (!object(raw)) throw new Error("Codex 未返回有效权限。");
  const sandbox = raw.sandboxPolicy ?? raw.sandbox;
  if (
    !object(sandbox) ||
    ![
      "workspaceWrite",
      "readOnly",
      "dangerFullAccess",
      "externalSandbox",
    ].includes(String(sandbox.type))
  )
    throw new Error("Codex 未返回可识别的权限边界。");
  if (!(typeof raw.approvalPolicy === "string" || object(raw.approvalPolicy)))
    throw new Error("Codex 未返回有效审批策略。");
  const profile = raw.activePermissionProfile;
  return {
    ...(raw.toolId === "claude" ||
    raw.toolId === "antigravity" ||
    raw.toolId === "grok" ||
    raw.toolId === "qwen" ||
    raw.toolId === "kimi" ||
    raw.toolId === "minimax" ||
    raw.toolId === "dsh"
      ? {
          toolId: raw.toolId,
          nativeMode: String(raw.nativeMode ?? "default"),
          readOnly: raw.readOnly === true,
        }
      : {}),
    sandbox: structuredClone(sandbox),
    approvalPolicy: structuredClone(raw.approvalPolicy),
    approvalsReviewer:
      typeof raw.approvalsReviewer === "string"
        ? raw.approvalsReviewer
        : "user",
    ...(object(profile) && typeof profile.id === "string"
      ? {
          activePermissionProfile: {
            id: profile.id,
            ...(typeof profile.extends === "string" || profile.extends === null
              ? { extends: profile.extends }
              : {}),
          },
        }
      : {}),
  };
}
export function describePermission(
  policy: NativePermissionPolicy,
): PermissionModeView {
  const additional = Object.values(nativePermissionChoices).find(({ modes }) =>
    modes.some((id) => id === policy.nativeMode),
  );
  if (additional)
    return {
      ...additional.view,
      readOnly: additional.view.readOnly || policy.readOnly === true,
    };
  if (policy.toolId === "dsh")
    return {
      id: policy.readOnly
        ? "inherited"
        : policy.nativeMode === "auto"
          ? "auto-review"
          : policy.sandbox.type === "dangerFullAccess"
            ? "full-access"
            : policy.sandbox.type === "workspaceWrite" &&
                policy.approvalPolicy === "on-request"
              ? "on-request"
              : "inherited",
      label: policy.readOnly
        ? "只读"
        : policy.nativeMode === "auto"
          ? "自动审核"
          : policy.sandbox.type === "dangerFullAccess"
            ? "完全访问"
            : policy.sandbox.type === "workspaceWrite" &&
                policy.approvalPolicy === "on-request"
              ? "按需审批"
              : "本机权限",
      description: "沿用 DeepSeek Harness 的原生权限规则，不修改本机设置。",
      icon:
        policy.sandbox.type === "dangerFullAccess" ? "alert-circle" : "lock",
      readOnly: policy.readOnly === true,
    };
  if (["qwen", "kimi", "minimax"].includes(policy.toolId || ""))
    return {
      id: ["yolo", "bypassPermissions"].includes(policy.nativeMode || "")
        ? "full-access"
        : policy.nativeMode === "auto"
          ? "auto-review"
          : policy.nativeMode === "default"
            ? "on-request"
            : "inherited",
      label:
        policy.readOnly || policy.nativeMode === "plan"
          ? "计划模式 · 只读"
          : ["yolo", "bypassPermissions"].includes(policy.nativeMode || "")
            ? "完全访问"
            : policy.nativeMode === "auto"
              ? "自动审核"
              : policy.nativeMode === "acceptEdits"
                ? "接受编辑"
                : policy.nativeMode === "dontAsk"
                  ? "拒绝权限询问"
                  : "按需审批",
      description: `沿用 ${agentToolName(policy.toolId)} 的原生权限规则，不修改本机设置。`,
      icon: ["yolo", "bypassPermissions"].includes(policy.nativeMode || "")
        ? "alert-circle"
        : "lock",
      readOnly: policy.readOnly === true,
    };
  if (policy.toolId === "antigravity" || policy.toolId === "grok")
    return {
      id:
        policy.nativeMode === "yolo"
          ? "full-access"
          : policy.nativeMode === "auto"
            ? "auto-review"
            : policy.nativeMode === "default"
              ? "on-request"
              : "inherited",
      label:
        policy.readOnly || policy.nativeMode === "plan"
          ? "计划模式 · 只读"
          : policy.nativeMode === "yolo"
            ? "完全访问"
            : policy.nativeMode === "auto"
              ? "自动审核"
              : ["auto_edit", "accept-edits"].includes(policy.nativeMode ?? "")
                ? "自动编辑"
                : "按需审批",
      description: `沿用 ${agentToolName(policy.toolId)} 的原生权限规则，不修改本机设置。`,
      icon: policy.nativeMode === "yolo" ? "alert-circle" : "lock",
      readOnly: policy.readOnly === true || policy.nativeMode === "plan",
    };
  if (policy.toolId === "claude")
    return {
      id:
        policy.nativeMode === "bypassPermissions"
          ? "full-access"
          : policy.nativeMode === "auto"
            ? "auto-review"
            : policy.nativeMode === "default"
              ? "on-request"
              : "inherited",
      label: policy.readOnly
        ? "只读检查"
        : policy.nativeMode === "bypassPermissions"
          ? "完全访问"
          : policy.nativeMode === "auto"
            ? "自动模式"
            : policy.nativeMode === "acceptEdits"
              ? "接受编辑"
              : policy.nativeMode === "plan"
                ? "计划模式"
                : policy.nativeMode === "dontAsk"
                  ? "拒绝权限询问"
                  : "按需审批",
      description: "沿用 Claude Code 原生权限规则，不修改本机设置。",
      icon: "lock",
      readOnly: policy.readOnly === true || policy.nativeMode === "plan",
    };
  const type = policy.sandbox.type;
  if (
    !policy.activePermissionProfile &&
    type === "workspaceWrite" &&
    policy.approvalPolicy === "on-request" &&
    ["user", "auto_review"].includes(policy.approvalsReviewer)
  )
    return {
      ...descriptions[
        policy.approvalsReviewer === "auto_review"
          ? "auto-review"
          : "on-request"
      ],
    };
  if (
    !policy.activePermissionProfile &&
    type === "dangerFullAccess" &&
    policy.approvalPolicy === "never"
  )
    return { ...descriptions["full-access"] };
  return {
    id: "custom",
    label: type === "readOnly" ? "自定义 · 只读" : "自定义权限",
    description:
      type === "readOnly"
        ? "沿用本机自定义权限，当前仅进行读取与分析。"
        : "沿用本机配置的权限边界与审批规则。",
    icon: type === "readOnly" ? "eye" : "settings",
    readOnly: type === "readOnly",
  };
}
export function permissionState(
  conversation: Conversation,
): ConversationPermissionState | null {
  const value = conversation.permissions;
  if (
    !value ||
    value.schema !== 1 ||
    value.executionEpoch !== (conversation.executionEpoch ?? 0) ||
    !permissionModes.includes(value.selection) ||
    (value.pending !== null && !permissionModes.includes(value.pending))
  )
    return null;
  try {
    return {
      ...value,
      effective: nativePermissionPolicy({
        ...value.effective,
        sandbox: value.effective.sandbox,
      }),
    };
  } catch {
    return null;
  }
}
export function permissionCandidate(
  mode: PermissionMode,
  config: Record<string, unknown>,
): Record<string, unknown> {
  if (mode === "inherited") return projectAccessDefaults(config);
  if (mode === "plan")
    return {
      sandbox: "read-only",
      approvalPolicy: "never",
      approvalsReviewer: "user",
    };
  if (mode === "auto-edit") throw new Error("当前工具未提供此权限模式。");
  return {
    sandbox: mode === "full-access" ? "danger-full-access" : "workspace-write",
    approvalPolicy: mode === "full-access" ? "never" : "on-request",
    approvalsReviewer: mode === "auto-review" ? "auto_review" : "user",
  };
}
export function verifyPermission(
  mode: PermissionMode,
  policy: NativePermissionPolicy,
): void {
  if (mode === "inherited") return;
  const verified =
    mode === "plan"
      ? policy.readOnly === true || policy.sandbox.type === "readOnly"
      : describePermission(policy).id === mode;
  // A requested reviewer must never double as a full-access confirmation.
  if (
    !verified ||
    (mode === "auto-review" && policy.sandbox.type === "dangerFullAccess") ||
    (mode === "on-request" &&
      (policy.approvalPolicy !== "on-request" ||
        policy.approvalsReviewer !== "user" ||
        policy.sandbox.type === "dangerFullAccess"))
  )
    throw new Error("本机权限策略没有接受所选模式，原权限保持不变。");
}
function values(requirements: unknown, key: string): string[] | null {
  if (!object(requirements) || !Array.isArray(requirements[key])) return null;
  return requirements[key].filter((v) => typeof v === "string");
}
export function permissionOptions(
  requirements: unknown,
  native: NativePermissionPolicy,
  editable = true,
): PermissionOption[] {
  const allowedApproval = values(requirements, "allowedApprovalPolicies"),
    allowedReviewer = values(requirements, "allowedApprovalsReviewers"),
    allowedSandbox = values(requirements, "allowedSandboxModes"),
    allowedProfiles =
      object(requirements) && object(requirements.allowedPermissionProfiles)
        ? requirements.allowedPermissionProfiles
        : null;
  const nativeModes = values(requirements, "allowedNativeModes");
  const hasNativeAuto =
    ["qwen", "kimi", "minimax", "antigravity", "dsh"].includes(
      native.toolId ?? "",
    ) && nativeModes?.includes("auto");
  const options: PermissionOption[] = (
    ["on-request", "auto-review", "full-access"] as const
  ).map((id) => {
    let reason = !editable ? "对话或所属项目已归档。" : "";
    const approval = id === "full-access" ? "never" : "on-request",
      reviewer = id === "auto-review" ? "auto_review" : "user",
      sandbox = id === "full-access" ? "danger-full-access" : "workspace-write";
    if (
      !reason &&
      (allowedProfiles ||
        (allowedApproval && !allowedApproval.includes(approval)) ||
        (allowedReviewer && !allowedReviewer.includes(reviewer)) ||
        (allowedSandbox && !allowedSandbox.includes(sandbox)))
    )
      reason = "当前组织策略不允许使用此模式。";
    if (!reason && id === "auto-review" && !hasNativeAuto)
      reason = "未能确认当前工具的自动审核能力。";
    return {
      ...descriptions[id],
      available: !reason,
      reason,
      requiresConfirmation: id === "full-access",
    };
  });
  for (const { modes, view } of Object.values(
    nativePermissionChoices,
  ).reverse()) {
    if (!nativeModes?.some((mode) => modes.some((id) => id === mode))) continue;
    options.splice(1, 0, {
      ...view,
      available: editable,
      reason: editable ? "" : "对话或所属项目已归档。",
      requiresConfirmation: false,
    });
  }
  options.push({
    id: "inherited",
    label: "使用本机配置",
    description:
      "当前为" + describePermission(native).label + "，不修改本机工具设置。",
    icon: "settings",
    readOnly: native.sandbox.type === "readOnly",
    available: editable,
    reason: editable ? "" : "对话或所属项目已归档。",
    requiresConfirmation: false,
  });
  return options;
}
export function permissionView(
  conversation: Conversation | null,
  native: NativePermissionPolicy,
  requirements: unknown,
  editable = true,
): ConversationPermissionView {
  const state = conversation && permissionState(conversation),
    selection = state?.selection ?? "inherited",
    effective = state?.effective ?? native,
    pendingSelection = state?.pending ?? null;
  const nativeModes = values(requirements, "allowedNativeModes");
  return {
    conversationId: conversation?.id ?? null,
    executionEpoch: conversation?.executionEpoch ?? 0,
    toolId: native.toolId ?? "codex",
    toolName: agentToolName(native.toolId),
    active: describePermission(effective),
    pending: pendingSelection
      ? pendingSelection === "inherited"
        ? describePermission(native)
        : { ...descriptions[pendingSelection] }
      : null,
    selection,
    pendingSelection,
    inherited: selection === "inherited",
    pendingInherited: pendingSelection === "inherited",
    options: permissionOptions(requirements, native, editable).map((option) =>
      native.toolId === "dsh"
        ? (() => {
            const mode =
              option.id === "on-request"
                ? "workspace-write"
                : option.id === "full-access"
                  ? "danger-full-access"
                  : option.id === "auto-review"
                    ? "auto"
                    : null;
            const declared =
              !mode ||
              values(requirements, "allowedNativeModes")?.includes(mode);
            return {
              ...option,
              ...(mode
                ? {
                    available: option.available && !!declared,
                    reason:
                      option.reason ||
                      (declared
                        ? ""
                        : "当前 DeepSeek Harness 未声明此权限预设。"),
                    description: `使用 DeepSeek Harness 的 ${mode} 权限预设。`,
                  }
                : {}),
            };
          })()
        : native.toolId === "claude"
          ? {
              ...option,
              ...(option.id === "on-request"
                ? {
                    description:
                      "按 Claude Code 原生规则处理，需要许可时询问。",
                  }
                : {}),
              ...(option.id === "auto-review"
                ? {
                    label: "自动模式",
                    reason: "尚未核实本机自动模式的账号资格。",
                    available: false,
                  }
                : {}),
              ...(option.id === "full-access"
                ? {
                    description:
                      "使用 Claude Code 的 bypassPermissions，仍保留原生拒绝规则与组织限制。",
                  }
                : {}),
            }
          : native.toolId === "qwen" ||
              native.toolId === "kimi" ||
              native.toolId === "minimax" ||
              native.toolId === "antigravity"
            ? {
                ...option,
                ...(option.available &&
                ((option.id === "full-access" &&
                  !nativeModes?.includes(
                    native.toolId === "minimax" ? "bypassPermissions" : "yolo",
                  )) ||
                  (option.id === "on-request" &&
                    nativeModes &&
                    !nativeModes.includes("default")))
                  ? {
                      available: false,
                      reason:
                        native.toolId === "antigravity" &&
                        option.id === "full-access"
                          ? "当前 Antigravity CLI 未提供完全访问模式。"
                          : "当前工具未提供此权限模式。",
                    }
                  : {}),
                description:
                  option.id === "auto-review"
                    ? `使用 ${agentToolName(native.toolId)} 的 auto 模式，由原生规则自动审核。`
                    : option.id === "full-access"
                      ? `使用 ${agentToolName(native.toolId)} 的 ${native.toolId === "minimax" ? "bypassPermissions" : "yolo"} 模式，仍遵守原生组织策略与运行限制。`
                      : option.id === "on-request"
                        ? `使用 ${agentToolName(native.toolId)} 的 default 模式，由原生规则请求许可。`
                        : option.description,
              }
            : native.toolId === "grok"
              ? {
                  ...option,
                  ...(option.id === "auto-review"
                    ? {
                        available: false,
                        reason: `${agentToolName(native.toolId)} 未提供可核实的同等自动审核模式。`,
                      }
                    : {}),
                  ...(option.id === "on-request"
                    ? {
                        description: `使用 ${agentToolName(native.toolId)} 的 default 模式，由原生规则请求许可。`,
                      }
                    : {}),
                  ...(option.id === "full-access"
                    ? {
                        description: `使用 ${agentToolName(native.toolId)} 的 yolo 模式，仍遵守原生组织策略与运行限制。`,
                      }
                    : {}),
                }
              : option,
    ),
    supported: true,
    editable,
    error: state?.error ?? "",
  };
}
export function permissionTurnParameters(
  policy: NativePermissionPolicy,
): Record<string, unknown> {
  if (
    policy.toolId === "claude" ||
    policy.toolId === "antigravity" ||
    policy.toolId === "grok" ||
    policy.toolId === "qwen" ||
    policy.toolId === "kimi" ||
    policy.toolId === "minimax" ||
    policy.toolId === "dsh"
  )
    return {
      nativePermissionMode: policy.nativeMode,
      readOnly: policy.readOnly === true,
    };
  return {
    approvalPolicy: policy.approvalPolicy,
    approvalsReviewer: policy.approvalsReviewer,
    ...(policy.activePermissionProfile
      ? { permissions: policy.activePermissionProfile.id }
      : { sandboxPolicy: structuredClone(policy.sandbox) }),
  };
}
export function permissionThreadParameters(
  policy: NativePermissionPolicy,
): Record<string, unknown> {
  if (
    policy.toolId === "claude" ||
    policy.toolId === "antigravity" ||
    policy.toolId === "grok" ||
    policy.toolId === "qwen" ||
    policy.toolId === "kimi" ||
    policy.toolId === "minimax" ||
    policy.toolId === "dsh"
  )
    return {
      nativePermissionMode: policy.nativeMode,
      readOnly: policy.readOnly === true,
    };
  const type = policy.sandbox.type;
  if (type === "externalSandbox" && !policy.activePermissionProfile)
    throw new Error(
      "当前外部沙箱配置不能由本机窗口重新创建，请使用原接入环境。",
    );
  return {
    approvalPolicy: policy.approvalPolicy,
    approvalsReviewer: policy.approvalsReviewer,
    ...(policy.activePermissionProfile
      ? { permissions: policy.activePermissionProfile.id }
      : {
          sandbox:
            type === "readOnly"
              ? "read-only"
              : type === "dangerFullAccess"
                ? "danger-full-access"
                : "workspace-write",
          config: {
            ...(type === "workspaceWrite"
              ? {
                  "sandbox_workspace_write.network_access":
                    policy.sandbox.networkAccess === true,
                  "sandbox_workspace_write.writable_roots":
                    policy.sandbox.writableRoots ?? [],
                  "sandbox_workspace_write.exclude_tmpdir_env_var":
                    policy.sandbox.excludeTmpdirEnvVar === true,
                  "sandbox_workspace_write.exclude_slash_tmp":
                    policy.sandbox.excludeSlashTmp === true,
                }
              : {}),
          },
        }),
  };
}
export function phasePermission(
  policy: NativePermissionPolicy,
  phase: "discover" | "repair" | "verify",
  roots: string[] = [],
  cwd = roots[0],
): NativePermissionPolicy {
  if (policy.toolId === "dsh") {
    if (phase === "repair" && policy.readOnly)
      throw new Error("当前 DeepSeek Harness 权限不能进入修复阶段。");
    return phase === "repair"
      ? structuredClone(policy)
      : {
          ...structuredClone(policy),
          readOnly: true,
          nativeMode: "read-only",
          sandbox: { type: "readOnly" },
        };
  }
  if (policy.toolId === "qwen") {
    if (phase === "repair" && policy.readOnly)
      throw new Error("当前 Qwen Code 权限不能进入修复阶段。");
    return phase === "repair"
      ? structuredClone(policy)
      : {
          ...structuredClone(policy),
          readOnly: true,
          nativeMode: "default",
        };
  }
  if (
    policy.toolId === "antigravity" ||
    policy.toolId === "grok" ||
    policy.toolId === "kimi" ||
    policy.toolId === "minimax"
  ) {
    if (phase === "repair" && (policy.readOnly || policy.nativeMode === "plan"))
      throw new Error(
        `当前 ${agentToolName(policy.toolId)} 权限不能进入修复阶段。`,
      );
    return {
      ...structuredClone(policy),
      readOnly: phase !== "repair",
      ...(phase !== "repair" ? { nativeMode: "plan" } : {}),
    };
  }
  if (policy.toolId === "claude") {
    if (
      phase === "repair" &&
      (policy.readOnly || ["plan", "dontAsk"].includes(policy.nativeMode ?? ""))
    )
      throw new Error("当前 Claude Code 权限不能进入修复阶段。");
    return { ...structuredClone(policy), readOnly: phase !== "repair" };
  }
  if (policy.activePermissionProfile)
    throw new Error(
      "当前命名权限配置尚不能安全与体验阶段合并，请调整对话权限后再体验。",
    );
  const known =
    policy.sandbox.type === "workspaceWrite"
      ? [
          "type",
          "networkAccess",
          "writableRoots",
          "excludeTmpdirEnvVar",
          "excludeSlashTmp",
        ]
      : policy.sandbox.type === "readOnly"
        ? ["type", "networkAccess"]
        : ["type"];
  if (Object.keys(policy.sandbox).some((key) => !known.includes(key)))
    throw new Error("当前自定义沙箱包含无法安全合并的限制，请先调整对话权限。");
  if (phase === "repair") {
    if (policy.sandbox.type === "readOnly")
      throw new Error("当前对话权限仅支持查看与分析，不能进入修复阶段。");
    if (policy.sandbox.type === "workspaceWrite") {
      const permitted = [
        cwd,
        ...(Array.isArray(policy.sandbox.writableRoots)
          ? policy.sandbox.writableRoots
          : []),
      ].filter(
        (value): value is string =>
          typeof value === "string" && path.isAbsolute(value),
      );
      const within = (parent: string, child: string) => {
        const relative = path.relative(parent, child);
        return (
          !relative ||
          (!relative.startsWith(".." + path.sep) &&
            relative !== ".." &&
            !path.isAbsolute(relative))
        );
      };
      const intersection = [
        ...new Set(
          roots.flatMap((root) =>
            permitted.flatMap((allowed) =>
              within(allowed, root)
                ? [root]
                : within(root, allowed)
                  ? [allowed]
                  : [],
            ),
          ),
        ),
      ];
      if (!intersection.length)
        throw new Error("当前权限没有允许本次项目的写入范围，不能开始修复。");
      return {
        ...structuredClone(policy),
        sandbox: {
          ...structuredClone(policy.sandbox),
          writableRoots: intersection,
        },
      };
    }
    if (policy.sandbox.type !== "dangerFullAccess")
      throw new Error("当前沙箱不能安全承载修复阶段。");
    return {
      ...structuredClone(policy),
      sandbox: {
        type: "workspaceWrite",
        writableRoots: roots,
        networkAccess: true,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      },
    };
  }
  const networkAccess =
    policy.sandbox.type === "dangerFullAccess" ||
    policy.sandbox.networkAccess === true;
  const original =
    object(policy.approvalPolicy) && object(policy.approvalPolicy.granular)
      ? policy.approvalPolicy.granular
      : {};
  return {
    ...structuredClone(policy),
    sandbox: { type: "readOnly", networkAccess },
    approvalPolicy:
      policy.approvalPolicy === "never"
        ? "never"
        : {
            granular: {
              sandbox_approval: false,
              request_permissions: false,
              rules: false,
              mcp_elicitations: original.mcp_elicitations !== false,
              skill_approval: original.skill_approval !== false,
            },
          },
  };
}
