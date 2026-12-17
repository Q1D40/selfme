import type {
  CommandResult,
  ConversationPermissionView,
  DesktopAPI,
  PermissionMode,
  PermissionOption,
  Reply,
} from "../../../packages/contracts/src/contracts.ts";
import type { AgentToolId } from "../../../packages/contracts/src/ui-services.ts";

export type PermissionScope = {
  conversationId?: string;
  projectId?: string;
  /** In a draft, SelfMe's chosen CLI supplies its native limits. */
  toolId?: AgentToolId;
  targetToolId?: AgentToolId;
};
export type PermissionResult = CommandResult & {
  permissions: ConversationPermissionView;
};

/** A successful transport may still contain a rejected native permission change. */
export class PermissionSelectionError extends Error {
  constructor(readonly result: PermissionResult) {
    super(result.permissions.error);
    this.name = "PermissionSelectionError";
  }
}

export function permissionNeedsConfirmation(
  view: ConversationPermissionView,
  option: PermissionOption,
): boolean {
  return (
    option.requiresConfirmation &&
    option.id !== (view.pendingSelection ?? view.selection)
  );
}

function selectionResult(value: PermissionResult): PermissionResult {
  if (value.permissions.error.trim()) throw new PermissionSelectionError(value);
  return value;
}

function result(
  reply: Reply<CommandResult>,
  scope: PermissionScope,
): PermissionResult {
  if (!reply.ok) throw new Error(reply.error);
  const permissions = reply.value.permissions;
  if (!permissions) throw new Error("未能取得当前权限，请重试。");
  if (
    (scope.toolId && permissions.toolId !== scope.toolId) ||
    permissions.conversationId !== (scope.conversationId ?? null)
  )
    throw new Error("对话已变化，请重新读取当前权限。");
  return { ...reply.value, permissions };
}

/** Validate a hidden draft without making a conversation or writing CLI configuration. */
export async function readPermissions(
  send: DesktopAPI["send"],
  scope: PermissionScope,
  options: {
    isCurrent: () => boolean;
    draftMode?: PermissionMode;
    draftConfirmed?: boolean;
    onBase?: (view: ConversationPermissionView) => void;
  },
): Promise<PermissionResult | null> {
  let reply = await send({ type: "permissions.read", ...scope });
  if (!options.isCurrent()) return null;
  let value = result(reply, scope);
  options.onBase?.(value.permissions);
  if (
    !scope.conversationId &&
    options.draftMode &&
    options.draftMode !== "inherited"
  ) {
    const option = value.permissions.options.find(
      (item) => item.id === options.draftMode,
    );
    // A rejected full-access choice must never be restored from an older CLI.
    // Keep restrictive modes intact on transient probe failures.
    if (
      options.draftMode === "full-access" &&
      option &&
      !option.available &&
      value.permissions.options.some(
        (item) =>
          item.available && ["on-request", "auto-review"].includes(item.id),
      )
    )
      return value;
    reply = await send({
      type: "permissions.select",
      ...scope,
      mode: options.draftMode,
      confirmed: options.draftConfirmed === true,
      commandId: crypto.randomUUID(),
    });
    if (!options.isCurrent()) return null;
    value = selectionResult(result(reply, scope));
  }
  return value;
}

/** The returned native view, not the requested mode, becomes the displayed state. */
export async function selectPermissions(
  send: DesktopAPI["send"],
  scope: PermissionScope,
  mode: PermissionMode,
  confirmed: boolean,
  expectedEpoch: number,
  isCurrent: () => boolean,
  expectedChoice?: PermissionMode,
): Promise<PermissionResult | null> {
  if (!isCurrent()) return null;
  const reply = await send({
    type: "permissions.select",
    ...scope,
    mode,
    confirmed,
    expectedEpoch,
    ...(scope.conversationId && expectedChoice ? { expectedChoice } : {}),
    commandId: crypto.randomUUID(),
  });
  return isCurrent() ? selectionResult(result(reply, scope)) : null;
}
