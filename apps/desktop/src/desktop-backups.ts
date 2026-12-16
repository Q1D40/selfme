import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import path from "node:path";
import { dialog, type BrowserWindow } from "electron";
import {
  backupExtension,
  type BackupCommand,
  type BackupDirectory,
  type BackupPreview,
  type BackupUIState,
} from "../../../packages/contracts/src/data-backup.ts";
import {
  backupCommandSchema,
  backupUIStateSchema,
} from "../../../packages/contracts/src/data-backup-schema.ts";
import {
  backupDatabase,
  backupUIFile,
  backupTrees,
  extractBackupArchive,
  writeBackupArchive,
  type BackupHeader,
} from "../../../packages/engine/src/backup-archive.ts";
import {
  adaptBackupDatabase,
  adaptBackupUI,
  existingBackupDirectory,
  inspectBackupData,
  keepLocalToolInstallations,
  localBackupPlatform,
  ownedBackupPaths,
  readPortableBackupUI,
  snapshotBackupDatabase,
  stagePortableBackup,
  validateBackupDatabase,
} from "../../../packages/engine/src/backup-data.ts";
import { BackupRecovery, saveBackupJSON } from "./backup-recovery.ts";

type BackupHost = {
  window: BrowserWindow;
  text(source: string): string;
  snapshot<T>(operation: () => Promise<T>): Promise<T>;
  replace<T>(
    operation: (
      restart: () => Promise<void>,
      close: () => Promise<void>,
    ) => Promise<T>,
  ): Promise<T>;
};
type StagedBackup = {
  directory: string;
  header: BackupHeader;
  preview: BackupPreview;
};
const databaseFile = (root: string) => path.join(root, backupDatabase);
const resolveDirectory = (entry: BackupDirectory) =>
  existingBackupDirectory(entry.replacement ?? entry.path, !!entry.replacement);

export const initializeBackupRecovery = async (dataDirectory: string) => {
  const recovery = new BackupRecovery(dataDirectory);
  await recovery.recoverInterrupted();
  const children = await readdir(recovery.root).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  await Promise.all(
    children
      .filter((name) =>
        /^(?:inspect|export|undo|relink)-[A-Za-z0-9]{6}$/.test(name),
      )
      .map((name) =>
        rm(path.join(recovery.root, name), { recursive: true, force: true }),
      ),
  );
  return recovery;
};

export class DesktopBackups {
  private staged?: StagedBackup;
  private busy = false;
  private get filters() {
    return [
      { name: this.host.text("SelfMe 备份"), extensions: [backupExtension] },
    ];
  }

  constructor(
    private readonly dataDirectory: string,
    private readonly recovery: BackupRecovery,
    private readonly host: BackupHost,
  ) {}

  private async scratch(kind: string) {
    await mkdir(this.recovery.root, { recursive: true, mode: 0o700 });
    return mkdtemp(path.join(this.recovery.root, kind + "-"));
  }

  private async discardReview() {
    const staged = this.staged;
    this.staged = undefined;
    if (staged)
      await rm(staged.directory, { recursive: true, force: true }).catch(
        () => {},
      );
  }

  private review(id: string) {
    if (this.staged?.preview.id !== id) throw new Error("请重新选择备份文件。");
    return this.staged;
  }

  private async readState() {
    const state = await this.recovery.state();
    return {
      restoredAt: state.restoredAt,
      recoveryPoint: state.point?.at,
      directories: state.directories,
    };
  }

  private async restoredUI() {
    try {
      const payload = JSON.parse(
        await readFile(path.join(this.dataDirectory, backupUIFile), "utf8"),
      );
      if (typeof payload.revision !== "string") return null;
      return {
        revision: payload.revision,
        data: backupUIStateSchema.parse(payload.data),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error("无法读取恢复后的草稿和外观设置。", { cause: error });
    }
  }

  async command(value: unknown) {
    try {
      const command = backupCommandSchema.parse(value);
      if (command.type === "read")
        return { ok: true as const, value: await this.readState() };
      if (command.type === "ui")
        return { ok: true as const, value: await this.restoredUI() };
      if (this.busy) throw new Error("正在处理备份，请稍候。");
      this.busy = true;
      try {
        return { ok: true as const, value: await this.action(command) };
      } finally {
        this.busy = false;
      }
    } catch (error) {
      return {
        ok: false as const,
        error:
          (error as NodeJS.ErrnoException).code === "ENOSPC"
            ? "磁盘空间不足，无法完成备份操作。"
            : error instanceof Error
              ? error.message
              : String(error),
      };
    }
  }

  private async action(
    command: Exclude<BackupCommand, { type: "read" | "ui" }>,
  ) {
    switch (command.type) {
      case "export":
        return this.export(command.ui);
      case "inspect":
        return this.inspect();
      case "cancel":
        if (this.staged?.preview.id === command.id) await this.discardReview();
        return null;
      case "locate": {
        const { preview } = this.review(command.id);
        const entry = preview.directories.find(
          (item) => item.id === command.directoryId,
        );
        if (!entry) throw new Error("该目录记录已变化，请重新检查备份。");
        const selected = await this.chooseDirectory();
        if (!selected) return null;
        entry.replacement = selected;
        return preview;
      }
      case "restore":
        return this.restore(this.review(command.id), command.ui);
      case "undo":
        return this.undo(command.ui);
      case "relink":
        return this.relink(command.directoryId, command.ui);
    }
  }

  private async chooseDirectory() {
    const selected = await dialog.showOpenDialog(this.host.window, {
      title: this.host.text("定位原目录"),
      properties: ["openDirectory"],
    });
    if (selected.canceled || !selected.filePaths[0]) return;
    const directory = await existingBackupDirectory(
      selected.filePaths[0],
      true,
    );
    if (!directory) throw new Error("所选目录不可用，请重新选择。");
    return directory;
  }

  private async export(ui: BackupUIState) {
    const output = await dialog.showSaveDialog(this.host.window, {
      title: this.host.text("导出备份"),
      filters: this.filters,
      defaultPath: `SelfMe-${new Date().toISOString().slice(0, 10)}.${backupExtension}`,
    });
    if (output.canceled || !output.filePath) return null;
    const outputDirectory = await realpath(path.dirname(output.filePath));
    const relative = path.relative(
      await realpath(this.dataDirectory),
      outputDirectory,
    );
    if (
      !path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(".." + path.sep)
    )
      throw new Error("请选择 SelfMe 数据目录之外的位置保存备份。");
    const stage = await this.scratch("export");
    try {
      const header = await this.host.snapshot(() =>
        stagePortableBackup(this.dataDirectory, stage, ui),
      );
      await writeBackupArchive(
        stage,
        path.join(outputDirectory, path.basename(output.filePath)),
        header,
      );
      return { name: path.basename(output.filePath) };
    } finally {
      await rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async inspect() {
    const selected = await dialog.showOpenDialog(this.host.window, {
      title: this.host.text("从备份恢复"),
      filters: this.filters,
      properties: ["openFile"],
    });
    if (selected.canceled || !selected.filePaths[0]) return null;
    await this.discardReview();
    const directory = await this.scratch("inspect");
    try {
      const header = await extractBackupArchive(
        selected.filePaths[0],
        directory,
      );
      validateBackupDatabase(databaseFile(directory));
      await readPortableBackupUI(directory);
      const summary = inspectBackupData(
        databaseFile(directory),
        header,
        this.dataDirectory,
      );
      const current = inspectBackupData(
        databaseFile(this.dataDirectory),
        {
          sourceRoots: [this.dataDirectory],
          sourcePlatform: localBackupPlatform(),
        },
        this.dataDirectory,
      );
      const locations = await Promise.all(
        summary.directories.map(async (entry) =>
          (await resolveDirectory(entry)) ? null : entry,
        ),
      );
      const preview: BackupPreview = {
        id: randomUUID(),
        name: path.basename(selected.filePaths[0]),
        createdAt: header.createdAt,
        projects: summary.projects,
        conversations: summary.conversations,
        files: header.entries.filter(
          (entry) =>
            entry.kind === "file" &&
            backupTrees.some((tree) => entry.name.startsWith(tree + "/")),
        ).length,
        localDirectories: summary.directories.length,
        skippedLinks: header.skippedLinks,
        replacesData:
          current.projects > 0 || current.conversations > 0 || current.hasWork,
        directories: locations.filter((entry) => entry !== null),
      };
      this.staged = { directory, header, preview };
      return preview;
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  private async loadStage(
    directory: string,
    ui: BackupUIState,
    currentUI: BackupUIState,
  ) {
    await saveBackupJSON(path.join(this.dataDirectory, backupUIFile), {
      revision: randomUUID(),
      data: currentUI,
    });
    await saveBackupJSON(path.join(directory, backupUIFile), {
      revision: randomUUID(),
      data: ui,
    });
  }

  private async replace(
    directory: string,
    affected: BackupDirectory[],
    restart: () => Promise<void>,
    close: () => Promise<void>,
    relink = false,
  ) {
    const move = await this.recovery.begin(directory, { relink });
    try {
      await restart();
      await move.commit(affected);
    } catch (error) {
      await close();
      await move.rollback();
      throw new Error("恢复中断，原有数据已恢复。", { cause: error });
    }
  }

  private async restore(staged: StagedBackup, currentUI: BackupUIState) {
    const { directory, header, preview } = staged;
    await this.host.replace(async (restart, close) => {
      try {
        const owned = ownedBackupPaths(
          header.sourceRoots,
          header.sourcePlatform,
          this.dataDirectory,
        );
        const external = [];
        const affected = [];
        for (const entry of preview.directories) {
          const available = await resolveDirectory(entry);
          if (entry.replacement && !available)
            throw new Error("有重新定位的目录已不可用，请重新选择。");
          if (available && entry.replacement)
            external.push({ from: entry.path, to: available });
          if (!available)
            affected.push({
              id: entry.id,
              path: entry.path,
              projects: entry.projects,
            });
        }
        const paths = [...owned, ...external];
        const restoredUI = adaptBackupUI(
          await readPortableBackupUI(directory),
          header.sourcePlatform,
          paths,
          true,
        );
        adaptBackupDatabase(
          databaseFile(directory),
          header.sourcePlatform,
          paths,
          owned,
          true,
        );
        keepLocalToolInstallations(
          databaseFile(this.dataDirectory),
          databaseFile(directory),
        );
        await this.loadStage(directory, restoredUI, currentUI);
        await this.replace(directory, affected, restart, close);
      } finally {
        await this.discardReview();
      }
    });
    return null;
  }

  private async undo(currentUI: BackupUIState) {
    const directory = await this.scratch("undo");
    try {
      const point = await this.recovery.stageRecoveryPoint(directory);
      const restored = await readPortableBackupUI(directory);
      await this.host.replace(async (restart, close) => {
        await this.loadStage(directory, restored, currentUI);
        await this.replace(directory, point.directories, restart, close);
      });
      return null;
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async relink(id: string, currentUI: BackupUIState) {
    const { directories } = await this.recovery.state();
    const entry = directories.find((item) => item.id === id);
    if (!entry) throw new Error("该目录记录已变化，请重新查看。");
    const selected = await this.chooseDirectory();
    if (!selected) return null;
    const directory = await this.scratch("relink");
    try {
      await this.host.replace(async (restart, close) => {
        await snapshotBackupDatabase(
          this.dataDirectory,
          databaseFile(directory),
        );
        const sourcePlatform = /^(?:[a-z]:[\\/]|\\\\)/i.test(entry.path)
          ? "win32"
          : "darwin";
        const replacement = [{ from: entry.path, to: selected }];
        adaptBackupDatabase(
          databaseFile(directory),
          sourcePlatform,
          replacement,
          [],
          false,
        );
        const relocated = adaptBackupUI(
          currentUI,
          sourcePlatform,
          replacement,
          false,
        );
        await this.loadStage(directory, relocated, currentUI);
        await this.replace(
          directory,
          directories.filter((item) => item.id !== id),
          restart,
          close,
          true,
        );
      });
      return null;
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }
}
