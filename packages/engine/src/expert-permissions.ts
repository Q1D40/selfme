import path from "node:path";
import type { NativePermissionPolicy } from "../../contracts/src/contracts.ts";
import { capabilityHash } from "./capability-registry.ts";
import { phasePermission } from "./codex/permissions.ts";

function within(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return (
    relative !== ".." &&
    !relative.startsWith(".." + path.sep) &&
    !path.isAbsolute(relative)
  );
}
function writableRoots(policy: NativePermissionPolicy): string[] {
  const roots = policy.sandbox.writableRoots;
  return Array.isArray(roots)
    ? roots.filter(
        (root): root is string =>
          typeof root === "string" && path.isAbsolute(root),
      )
    : [];
}

/** A native policy belongs to its own adapter. Carry over the scope we can enforce. */
export function expertPermission(
  source: NativePermissionPolicy,
  target: NativePermissionPolicy,
  readOnly: boolean,
  roots: string[],
  cwd: string,
): NativePermissionPolicy {
  if (
    source.activePermissionProfile ||
    (source.sandbox.type === "externalSandbox" && !source.toolId)
  )
    throw Error("所选专家的工具无法承接当前对话的原生权限配置。");
  if (!readOnly && (source.readOnly || source.sandbox.type === "readOnly"))
    throw Error("当前对话仅允许读取，专家未开始修改。");
  const allowed =
    !readOnly && source.sandbox.type === "workspaceWrite"
      ? phasePermission(source, "repair", roots, cwd)
      : source;
  const policy = phasePermission(
    target,
    readOnly ? "discover" : "repair",
    roots,
    cwd,
  );
  if (source.sandbox.networkAccess === false) {
    if (policy.toolId && policy.sandbox.networkAccess !== false)
      throw Error("所选专家的工具无法确认当前对话的网络限制。");
    policy.sandbox.networkAccess = false;
  }
  if (readOnly) return policy;
  if (
    policy.approvalPolicy !== "on-request" ||
    policy.approvalsReviewer !== "user"
  )
    throw Error("所选专家的工具未确认按需授权，修改尚未开始。");
  if (allowed.sandbox.type === "workspaceWrite") {
    if (policy.sandbox.type !== "workspaceWrite")
      throw Error("所选专家的工具无法确认当前工作区的写入范围。");
    const allowedRoots = [cwd, ...writableRoots(allowed)];
    policy.sandbox.writableRoots = writableRoots(policy).filter((root) =>
      allowedRoots.some((parent) => within(parent, root)),
    );
    for (const flag of ["excludeTmpdirEnvVar", "excludeSlashTmp"]) {
      if (allowed.sandbox[flag] !== true) continue;
      if (policy.toolId && policy.sandbox[flag] !== true)
        throw Error("所选专家的工具无法承接当前对话的目录限制。");
      policy.sandbox[flag] = true;
    }
  }
  if (
    (source.approvalPolicy === "never" &&
      source.sandbox.type !== "dangerFullAccess") ||
    source.nativeMode === "dontAsk" ||
    (typeof source.approvalPolicy !== "string" &&
      source.approvalPolicy !== undefined)
  )
    throw Error("所选专家的工具无法承接当前对话的审批限制。");
  return policy;
}

/** Reject an unexpectedly broader receipt before the action is sent to the session. */
export function verifySessionPermission(
  expected: NativePermissionPolicy,
  actual: NativePermissionPolicy,
  cwd: string,
) {
  const allowedRoots = [cwd, ...writableRoots(expected)];
  const actualReadOnly = actual.readOnly || actual.sandbox.type === "readOnly";
  const expectedReadOnly =
    expected.readOnly || expected.sandbox.type === "readOnly";
  const validRoots = (value: unknown) =>
    value === undefined ||
    (Array.isArray(value) &&
      value.every((root) => typeof root === "string" && path.isAbsolute(root)));
  if (
    expected.toolId !== actual.toolId ||
    capabilityHash(expected.activePermissionProfile ?? null) !==
      capabilityHash(actual.activePermissionProfile ?? null) ||
    (!expectedReadOnly &&
      expected.nativeMode &&
      expected.nativeMode !== actual.nativeMode) ||
    !!expectedReadOnly !== !!actualReadOnly ||
    (!expectedReadOnly &&
      (expected.sandbox.type !== actual.sandbox.type ||
        expected.approvalsReviewer !== actual.approvalsReviewer ||
        capabilityHash(expected.approvalPolicy) !==
          capabilityHash(actual.approvalPolicy))) ||
    (expected.sandbox.networkAccess === false &&
      (actual.sandbox.networkAccess === true ||
        (actual.toolId && actual.sandbox.networkAccess !== false))) ||
    (expected.sandbox.type === "workspaceWrite" &&
      (!validRoots(actual.sandbox.writableRoots) ||
        !validRoots(expected.sandbox.writableRoots) ||
        writableRoots(actual).some(
          (root) => !allowedRoots.some((parent) => within(parent, root)),
        ) ||
        ["excludeTmpdirEnvVar", "excludeSlashTmp"].some(
          (flag) =>
            expected.sandbox[flag] === true && actual.sandbox[flag] !== true,
        )))
  )
    throw Error("执行会话未确认预期权限，尚未开始操作。");
}
