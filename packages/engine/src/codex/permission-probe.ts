import type {
  NativePermissionPolicy,
  PermissionMode,
} from "../../../contracts/src/contracts.ts";
import type { AgentClient } from "../agent-client.ts";
import {
  nativePermissionPolicy,
  permissionCandidate,
  verifyPermission,
} from "./permissions.ts";

function oldRequirementsMethod(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /method not found|unknown (?:method|request)|unsupported method|unrecognized method/i.test(
      message,
    ) || /unknown variant ['`"]?configRequirements\/read/i.test(message)
  );
}

/** Validate metadata in an owned ephemeral thread; never starts a model turn. */
export async function probePermission(
  client: Pick<AgentClient, "request">,
  scope: { cwd: string; roots: string[] },
  mode: PermissionMode = "inherited",
  threadOptions: Record<string, unknown> = {},
): Promise<{ policy: NativePermissionPolicy; requirements: unknown }> {
  const configuration = await client.request<{
    config: Record<string, unknown>;
  }>("config/read", { includeLayers: false, cwd: scope.cwd });
  let requirements: unknown = null;
  try {
    requirements = (
      await client.request<{ requirements: unknown }>(
        "configRequirements/read",
        {},
      )
    ).requirements;
  } catch (error) {
    // Only an absent method may fall back. Authentication/transport/timeout
    // failures must not be mistaken for an unrestricted organization policy.
    if (!oldRequirementsMethod(error)) throw error;
  }
  const config = configuration.config;
  const nativeRoots =
    mode === "inherited" &&
    config.sandbox_workspace_write &&
    typeof config.sandbox_workspace_write === "object"
      ? (config.sandbox_workspace_write as { writable_roots?: unknown })
          .writable_roots
      : [];
  const roots = [
    ...new Set([
      ...(Array.isArray(nativeRoots)
        ? nativeRoots.filter((root): root is string => typeof root === "string")
        : []),
      ...scope.roots,
    ]),
  ];
  const candidate = permissionCandidate(mode, config);
  const record = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const candidateConfig = {
    ...record(candidate.config),
    ...(mode === "inherited" && typeof config.default_permissions === "string"
      ? {}
      : { "sandbox_workspace_write.writable_roots": roots }),
    ...record(threadOptions.config),
  };
  let threadId: string | null = null;
  try {
    const response = await client.request<
      Record<string, unknown> & { thread: { id: string } }
    >("thread/start", {
      cwd: scope.cwd,
      ...candidate,
      ...threadOptions,
      ...(Object.keys(candidateConfig).length
        ? { config: candidateConfig }
        : {}),
      ephemeral: true,
    });
    threadId = response.thread?.id ?? null;
    if (!threadId) throw new Error("Codex 未返回权限预检线程。");
    const policy = nativePermissionPolicy(response);
    verifyPermission(mode, policy);
    return { policy, requirements };
  } finally {
    // Never archive, unsubscribe or alter a user's native conversation.
    if (threadId) await client.request("thread/unsubscribe", { threadId });
  }
}

/** Read a saved thread without overriding its policy or unloading the user's thread. */
export async function readSavedThreadPermission(
  client: Pick<AgentClient, "request">,
  threadId: string,
  cwd: string,
): Promise<NativePermissionPolicy> {
  const response = await client.request("thread/resume", {
    threadId,
    cwd,
    excludeTurns: true,
  });
  return nativePermissionPolicy(response);
}
