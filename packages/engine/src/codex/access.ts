import type { RunAccess } from "../../../contracts/src/contracts.ts";

/** Fill missing defaults only; explicit user/project profiles remain owned by Codex. */
export function projectAccessDefaults(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const namedProfile = typeof config.default_permissions === "string";
  return {
    ...(!namedProfile && config.sandbox_mode == null
      ? { sandbox: "workspace-write" }
      : {}),
    ...(config.approval_policy == null ? { approvalPolicy: "on-request" } : {}),
  };
}

export function describeAccess(
  response: {
    sandbox?: { type?: string };
    approvalPolicy?: unknown;
    approvalsReviewer?: string;
  },
  source: RunAccess["source"],
): RunAccess {
  const mode = response.sandbox?.type;
  return {
    sandbox:
      mode === "workspaceWrite"
        ? "workspace-write"
        : mode === "readOnly"
          ? "read-only"
          : mode === "dangerFullAccess"
            ? "danger-full-access"
            : (mode ?? "unknown"),
    approval:
      typeof response.approvalPolicy === "string"
        ? response.approvalPolicy
        : response.approvalPolicy
          ? "granular"
          : "unknown",
    source,
    ...(response.approvalsReviewer
      ? { reviewer: response.approvalsReviewer }
      : {}),
  };
}
