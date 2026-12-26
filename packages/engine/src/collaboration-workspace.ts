import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HarnessAgent } from "../../contracts/src/collaboration.ts";
import type {
  NativePermissionPolicy,
  Run,
} from "../../contracts/src/contracts.ts";
import type { Store } from "./store.ts";
import { phasePermission } from "./codex/permissions.ts";
import {
  prepareWorkspaceCopy,
  verifyWorkspaceCopy,
  workspaceContains,
  workspacePathKey,
  type WorkspaceCopy,
} from "./workspace-copy.ts";
import {
  mergeWorkspace,
  workspaceOutputsMatch,
  recoverWorkspaceMerge,
  type WorkspaceMergeResult,
} from "./workspace-merge.ts";

type Receipt = NonNullable<HarnessAgent["workspace"]>;
export type WorkspaceCheck = {
  turnId: string;
  hashes?: Receipt["hashes"];
  reason?: string;
};

function identity(root: string) {
  const dir = lstatSync(root, { bigint: true });
  if (!dir.isDirectory() || realpathSync.native(root) !== root)
    throw Error("原项目目录已经变化。");
  return [dir.dev, dir.ino, dir.birthtimeNs].join(":");
}

export function separateOutputs(a: string[], b: string[]) {
  return a.every((x) =>
    b.every((y) => {
      const left = x.split("/"),
        right = y.split("/");
      for (let i = 0; i < Math.min(left.length, right.length); i++) {
        if (workspacePathKey(left[i]) !== workspacePathKey(right[i]))
          return true;
        if (left[i] !== right[i]) return false;
      }
      return false;
    }),
  );
}

// Only native workspace-bounded writers may overlap. CLI-managed external
// modes still receive their own directory, with ordinary project serialization.
function bounded(run: Run) {
  const policy = run.permissionSnapshot?.policy;
  return (
    !!policy &&
    !policy.readOnly &&
    !policy.activePermissionProfile &&
    (policy.sandbox.type === "workspaceWrite" ||
      (!policy.toolId && policy.sandbox.type === "dangerFullAccess"))
  );
}
export function independentWriters(
  a: Run,
  b: Run,
  left: HarnessAgent,
  right: HarnessAgent,
) {
  return !!(
    left.outputFiles &&
    right.outputFiles &&
    left.rootRunId === right.rootRunId &&
    left.parentId === right.parentId &&
    left.phase === "execute" &&
    right.phase === "execute" &&
    a.projectId === b.projectId &&
    a.toolId === b.toolId &&
    bounded(a) &&
    bounded(b) &&
    separateOutputs(left.outputFiles, right.outputFiles)
  );
}

export function workspacePermission(
  policy: NativePermissionPolicy,
  cwd: string,
) {
  if (
    policy.activePermissionProfile ||
    policy.readOnly ||
    policy.sandbox.type === "readOnly"
  )
    throw Error("无法确认独立工作区的写入范围，任务未开始。");
  const confined = phasePermission(policy, "repair", [cwd], cwd);
  if (confined.sandbox.type === "workspaceWrite") {
    confined.sandbox.writableRoots = [cwd];
    // Native-mode adapters do not accept the app-server tmpdir flags.
    if (!policy.toolId) {
      confined.sandbox.excludeTmpdirEnvVar = true;
      confined.sandbox.excludeSlashTmp = true;
    }
  } else if (!policy.toolId || confined.sandbox.type !== "externalSandbox")
    throw Error("执行工具无法使用独立工作区。");
  return confined;
}

export function deliveryView(task: HarnessAgent) {
  const w = task.workspace;
  if (!task.outputFiles) return {};
  return {
    outputFiles: task.outputFiles,
    delivery: w && {
      status: w.status,
      changed: w.changed,
      omitted: w.omitted,
      ...(task.status === "blocked" || task.status === "failed"
        ? {
            candidateDirectory: path.join(w.directory, "working"),
            reason: w.reason,
          }
        : {}),
    },
  };
}

export class CollaborationWorkspaces {
  private memoryRoot?: Promise<string>;
  // Only a live, host-prepared copy can derive the scope of its original.
  // A persisted path or a directory that merely looks like a copy grants nothing.
  private readonly active = new Map<string, Receipt>();
  approvedOrigin(cwd: string) {
    const w = this.active.get(cwd);
    if (!w) return undefined;
    try {
      if (
        identity(cwd) === w.workingIdentity &&
        identity(w.directory) === w.directoryIdentity &&
        identity(w.root) === w.rootIdentity
      )
        return w.root;
    } catch {
      /* Disappeared or replaced. */
    }
    return undefined;
  }
  includes(cwd: string, file: string) {
    if (!this.approvedOrigin(cwd)) return false;
    const relative = path.relative(cwd, path.resolve(cwd, file));
    if (
      relative === ".." ||
      relative.startsWith(".." + path.sep) ||
      path.isAbsolute(relative)
    )
      return false;
    let target = cwd;
    for (const part of relative.split(path.sep)) {
      target = path.join(target, part);
      try {
        const info = lstatSync(target, { throwIfNoEntry: false });
        if (!info) break;
        if (
          info.isSymbolicLink() ||
          (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))
        )
          return false;
      } catch {
        return false;
      }
    }
    return true;
  }
  release(workspace: Receipt) {
    this.active.delete(path.join(workspace.directory, "working"));
  }
  constructor(private store: Store) {}
  private get parent() {
    return (
      this.store.dataDirectory &&
      path.join(this.store.dataDirectory, "collaboration-workspaces")
    );
  }
  private original(a: HarnessAgent) {
    const root = this.store.run(a.rootRunId),
      project = this.store.project(root.projectId);
    const cwd = root.cwd ?? project.path;
    if (!(project.directories ?? [project.path]).includes(cwd))
      throw Error("原工作目录已不属于当前项目。");
    return cwd;
  }
  previousOutputCurrent(a: HarnessAgent) {
    if (!a.outputFiles) return true;
    const w = a.workspace;
    try {
      return !!(
        w?.status === "merged" &&
        w.hashes &&
        w.root === this.original(a) &&
        identity(w.root) === w.rootIdentity &&
        workspaceOutputsMatch(w.root, w.hashes)
      );
    } catch {
      return false;
    }
  }
  private copy(a: HarnessAgent): WorkspaceCopy {
    const w = a.workspace!;
    if (
      !a.outputFiles ||
      !w ||
      w.root !== this.original(a) ||
      identity(w.root) !== w.rootIdentity ||
      !/^[a-f0-9-]{36}$/.test(path.basename(w.directory)) ||
      (this.parent &&
        path.dirname(w.directory) !== realpathSync.native(this.parent)) ||
      identity(w.directory) !== w.directoryIdentity
    )
      throw Error("独立工作区或原项目已经变化，未继续写入。");
    const working = path.join(w.directory, "working");
    if (
      identity(working) !== w.workingIdentity ||
      realpathSync.native(path.join(w.directory, "base")) !==
        path.join(w.directory, "base")
    )
      throw Error("独立工作区的位置已改变。");
    return {
      directory: w.directory,
      working,
      base: path.join(w.directory, "base"),
      outputFiles: a.outputFiles,
      fingerprint: w.fingerprint,
      omitted: w.omitted,
    };
  }
  async prepare(a: HarnessAgent, team: HarnessAgent[]) {
    if (a.workspace) {
      if (a.workspace.status !== "working")
        throw Error("已有交付记录，不能重放写入。");
      const working = this.copy(a).working;
      this.active.set(working, a.workspace);
      return { workspace: a.workspace, working };
    }
    if (a.attempts.length || !a.outputFiles)
      throw Error("原独立工作区不可用，不能重放写入。");
    const root = this.original(a),
      rootIdentity = identity(root);
    const storage =
      this.parent ??
      (await (this.memoryRoot ??= mkdtemp(
        path.join(tmpdir(), "selfme-workspaces-"),
      )));
    const parent = await realpath(path.dirname(storage));
    if (workspaceContains(root, path.join(parent, path.basename(storage))))
      throw Error("独立工作区不能位于原项目内。");
    await mkdir(storage, { recursive: true, mode: 0o700 });
    if (!lstatSync(storage).isDirectory()) throw Error("工作区存储位置无效。");
    const copy = await prepareWorkspaceCopy(
      root,
      path.join(await realpath(storage), randomUUID()),
      a.outputFiles,
    );
    const workspace: Receipt = {
      root,
      rootIdentity,
      workingIdentity: identity(copy.working),
      directoryIdentity: identity(copy.directory),
      directory: copy.directory,
      omitted: copy.omitted,
      fingerprint: copy.fingerprint,
      status: "working",
      priorDeliveries: team
        .filter((t) => t.workspace?.status === "merged")
        .map((t) => t.id),
    };
    this.active.set(copy.working, workspace);
    return { workspace, working: copy.working };
  }
  async verify(
    a: HarnessAgent,
    turnId: string,
    team: () => HarnessAgent[],
  ): Promise<WorkspaceCheck> {
    try {
      const copy = this.copy(a),
        w = a.workspace!;
      const concurrent = () =>
        team().filter(
          (t) =>
            t.workspace?.status === "merged" &&
            t.parentId === a.parentId &&
            !w.priorDeliveries.includes(t.id),
        );
      // A sibling can finish while the async inventory is crossing directories.
      // Repeat only for new committed receipts, never for arbitrary drift.
      for (;;) {
        const prior = concurrent();
        const concurrentOutputs = Object.fromEntries(
          prior.flatMap((t) =>
            (t.workspace?.changed ?? []).map((file) => [
              file,
              t.workspace!.hashes![file].after,
            ]),
          ),
        );
        try {
          const hashes = await verifyWorkspaceCopy(copy, {
            project: w.root,
            concurrentOutputs,
          });
          if (concurrent().length === prior.length) return { turnId, hashes };
        } catch (e) {
          if (concurrent().length === prior.length) throw e;
        }
      }
    } catch (e) {
      return {
        turnId,
        reason: e instanceof Error ? e.message : "独立工作区核对失败。",
      };
    }
  }
  apply(a: HarnessAgent, recover = false): WorkspaceMergeResult {
    try {
      const copy = this.copy(a),
        w = a.workspace!;
      if (w.status !== "applying" || !w.hashes)
        throw Error("缺少交付核对记录。");
      const options = {
        root: w.root,
        working: copy.working,
        base: copy.base,
        files: copy.outputFiles,
        hashes: w.hashes,
        journal: path.join(copy.directory, "merge.json"),
      };
      return (
        (recover
          ? recoverWorkspaceMerge(options)
          : mergeWorkspace(options)) ?? {
          status: "conflict",
          files: [],
          reason: "工作中断，未开始合入。",
        }
      );
    } catch (e) {
      return {
        status: "recoveryRequired",
        files: [],
        reason: e instanceof Error ? e.message : "合入过程需要核对。",
      };
    }
  }
  // Never recursively delete a path taken verbatim from an imported receipt.
  async cleanup(a: HarnessAgent) {
    const w = a.workspace;
    if (w?.status === "merged") await this.discard(w);
  }
  async discard(w: Receipt) {
    this.release(w);
    try {
      const parent = this.parent ?? (await this.memoryRoot);
      if (
        !parent ||
        !lstatSync(parent).isDirectory() ||
        path.dirname(w.directory) !== (await realpath(parent)) ||
        !/^[a-f0-9-]{36}$/.test(path.basename(w.directory)) ||
        identity(w.directory) !== w.directoryIdentity
      )
        return;
      await rm(w.directory, { recursive: true, force: true });
    } catch {
      /* A locked copy can be retried at next start. */
    }
  }
}
