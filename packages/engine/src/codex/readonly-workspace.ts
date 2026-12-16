import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { NativePermissionPolicy } from "../../../contracts/src/contracts.ts";

export interface ReadonlyWorkspace {
  root: string;
  profile: string;
  config: Record<string, unknown>;
  instructions: string;
}
const within = (parent: string, child: string) => {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(".." + path.sep) &&
      !path.isAbsolute(relative))
  );
};

/** Project files stay read-only. Test data/caches may use one owned temporary
 * directory only if the user's original policy already permits that location.
 * Profiles exist in a thread's config overrides, never in the user's config. */
export class ReadonlyWorkspaces {
  private spaces = new Map<string, ReadonlyWorkspace>();

  async prepare(
    key: string,
    policy: NativePermissionPolicy,
    roots: string[],
  ): Promise<ReadonlyWorkspace | null> {
    if (
      policy.activePermissionProfile ||
      !["workspaceWrite", "dangerFullAccess"].includes(
        String(policy.sandbox.type),
      )
    )
      return null;
    if (
      policy.sandbox.type === "workspaceWrite" &&
      policy.sandbox.excludeTmpdirEnvVar === true
    )
      return null;
    const cacheKey = JSON.stringify([key, policy, roots]);
    const prior = this.spaces.get(cacheKey);
    if (prior) return prior;
    const root = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-check-")),
    );
    if (roots.some((projectRoot) => within(projectRoot, root))) {
      await rm(root, { recursive: true, force: true });
      return null;
    }
    const profile =
      "selfme-check-" +
      path.basename(root).slice("selfme-check-".length).toLowerCase();
    const env = {
      TMPDIR: root,
      TMP: root,
      TEMP: root,
      PYTHONDONTWRITEBYTECODE: "1",
      npm_config_cache: path.join(root, "npm-cache"),
      XDG_CACHE_HOME: path.join(root, "cache"),
    };
    const space: ReadonlyWorkspace = {
      root,
      profile,
      config: {
        default_permissions: profile,
        permissions: {
          [profile]: {
            extends: ":read-only",
            filesystem: { ":root": "read", [root]: "write" },
            network: {
              enabled:
                policy.sandbox.type === "dangerFullAccess" ||
                policy.sandbox.networkAccess === true,
            },
          },
        },
        ...Object.fromEntries(
          Object.entries(env).map(([name, value]) => [
            "shell_environment_policy.set." + name,
            value,
          ]),
        ),
      },
      instructions: `\n本阶段的项目文件只读。测试资料、临时脚本与工具缓存仅可写入SelfMe本回合的隔离目录 ${root}；TMPDIR/TMP/TEMP已指向那里，Python不生成源码旁的缓存。需要临时数据库、测试浏览器状态或测试输出时使用该目录，不修改项目或正式资料来通过验收，不放宽权限。项目工作目录保持原位置，测试可照常读取原文件。\n`,
    };
    this.spaces.set(cacheKey, space);
    return space;
  }

  verify(
    space: ReadonlyWorkspace,
    response: {
      activePermissionProfile?: { id: string } | null;
      sandbox?: Record<string, unknown>;
    },
  ): void {
    const sandbox = response.sandbox;
    const allowed = sandbox?.writableRoots;
    const profiles = space.config.permissions as Record<
      string,
      { network: { enabled: boolean } }
    >;
    if (
      response.activePermissionProfile?.id !== space.profile ||
      sandbox?.type !== "workspaceWrite" ||
      sandbox.excludeTmpdirEnvVar !== true ||
      sandbox.excludeSlashTmp !== true ||
      (sandbox.networkAccess === true &&
        !profiles[space.profile].network.enabled) ||
      !Array.isArray(allowed) ||
      allowed.length !== 1 ||
      allowed[0] !== space.root
    )
      throw new Error(
        "未能确认项目只读与隔离测试目录的权限边界，尚未开始检查。",
      );
  }

  async close(): Promise<void> {
    const roots = [...this.spaces.values()].map((s) => s.root);
    this.spaces.clear();
    await Promise.all(
      roots.map((root) => rm(root, { recursive: true, force: true })),
    );
  }
}
