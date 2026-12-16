import { randomUUID } from "node:crypto";
import { cp, lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  backupDatabase,
  backupMembers,
  backupUIFile,
} from "../../../packages/engine/src/backup-archive.ts";

const members = [
  ...backupMembers,
  ...["-wal", "-shm", "-journal"].map((suffix) => backupDatabase + suffix),
] as const;
const scope = z.array(z.enum(members));
const directorySchema = z
  .object({ id: z.uuid(), path: z.string(), projects: z.array(z.string()) })
  .strict();
const pointSchema = z
  .object({
    id: z.uuid(),
    at: z.iso.datetime(),
    directories: z.array(directorySchema),
  })
  .strict();
const pendingSchema = z
  .object({ id: z.uuid(), names: scope, existed: scope })
  .strict();
const stateSchema = z
  .object({
    point: pointSchema.optional(),
    pending: pendingSchema.optional(),
    restoredAt: z.iso.datetime().optional(),
    directories: z.array(directorySchema).default([]),
  })
  .strict();
type RecoveryState = z.output<typeof stateSchema>;
type Plan = z.infer<typeof pendingSchema>;

async function present(file: string) {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function syncDirectory(directory: string) {
  if (process.platform === "win32") return;
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function saveBackupJSON(file: string, data: unknown) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(data) + "\n", "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
    await syncDirectory(path.dirname(file));
  } finally {
    await rm(temporary, { force: true });
  }
}

/** All moves stay inside this local data volume. The journal is saved before the first move. */
export class BackupRecovery {
  readonly root: string;
  private readonly stateFile: string;

  constructor(private readonly dataDirectory: string) {
    this.root = path.join(dataDirectory, "backup-recovery");
    this.stateFile = path.join(this.root, "state.json");
  }

  async state(): Promise<RecoveryState> {
    try {
      return stateSchema.parse(
        JSON.parse(await readFile(this.stateFile, "utf8")),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { directories: [] };
      throw new Error("恢复记录无法读取，当前数据尚未变更。", { cause: error });
    }
  }

  async recoverInterrupted() {
    const current = await this.state();
    if (current.pending) await this.rollback(current, current.pending);
  }

  async recoverySource() {
    const { point } = await this.state();
    if (!point) throw new Error("当前没有可以恢复的本地数据。");
    return { point, directory: path.join(this.root, point.id, "before") };
  }

  private async rollback(current: RecoveryState, plan: Plan) {
    const workspace = path.join(this.root, plan.id);
    for (const name of [...plan.names].reverse()) {
      const prior = path.join(workspace, "before", name);
      const active = path.join(this.dataDirectory, name);
      if (await present(prior)) {
        if (await present(active))
          await rm(active, { recursive: true, force: true });
        await rename(prior, active);
      } else if (!plan.existed.includes(name) && (await present(active))) {
        await rm(active, { recursive: true, force: true });
      }
    }
    await syncDirectory(this.dataDirectory);
    const { pending: _pending, ...rest } = current;
    await saveBackupJSON(this.stateFile, rest);
    await rm(workspace, { recursive: true, force: true }).catch(() => {});
  }

  async begin(source: string, options: { relink?: boolean } = {}) {
    const original = await this.state();
    if (original.pending) throw new Error("请重新打开应用以完成上一次恢复。");
    const id = randomUUID();
    const workspace = path.join(this.root, id);
    const prior = path.join(workspace, "before");
    const names = options.relink
      ? members.filter(
          (name) => name === backupUIFile || name.startsWith(backupDatabase),
        )
      : [...members];
    await mkdir(prior, { recursive: true, mode: 0o700 });
    try {
      const existed = [];
      for (const name of names)
        if (await present(path.join(this.dataDirectory, name)))
          existed.push(name);
      const plan: Plan = { id, names, existed };
      const current = { ...original, pending: plan };
      await saveBackupJSON(this.stateFile, current);
      try {
        for (const name of names) {
          const target = path.join(this.dataDirectory, name);
          const staged = path.join(source, name);
          if (existed.includes(name))
            await rename(target, path.join(prior, name));
          if (await present(staged)) await rename(staged, target);
        }
        await syncDirectory(prior);
        await syncDirectory(this.dataDirectory);
      } catch (error) {
        await this.rollback(current, plan);
        throw new Error("恢复中断，原有数据已恢复。", { cause: error });
      }
      return {
        rollback: () => this.rollback(current, plan),
        commit: async (directories: RecoveryState["directories"]) => {
          const at = new Date().toISOString();
          const next = options.relink
            ? { ...original, directories }
            : {
                restoredAt: at,
                directories,
                point: { id, at, directories: original.directories },
              };
          await saveBackupJSON(this.stateFile, next);
          if (options.relink)
            await rm(workspace, { recursive: true, force: true }).catch(
              () => {},
            );
          else if (original.point)
            await rm(path.join(this.root, original.point.id), {
              recursive: true,
              force: true,
            }).catch(() => {});
        },
      };
    } catch (error) {
      if (!(await this.state()).pending)
        await rm(workspace, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  async stageRecoveryPoint(destination: string) {
    const { point, directory } = await this.recoverySource();
    for (const name of members) {
      const source = path.join(directory, name);
      if (await present(source))
        await cp(source, path.join(destination, name), {
          recursive: true,
          errorOnExist: true,
          force: false,
          verbatimSymlinks: true,
        });
    }
    return point;
  }
}
