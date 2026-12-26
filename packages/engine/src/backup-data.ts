import { randomUUID } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  BackupDirectory,
  BackupUIState,
} from "../../contracts/src/data-backup.ts";
import { backupUIStateSchema } from "../../contracts/src/data-backup-schema.ts";
import type {
  Conversation,
  Project,
  Run,
} from "../../contracts/src/contracts.ts";
import type { CapabilityState } from "../../contracts/src/capabilities.ts";
import { AGENT_TOOL_IDS } from "../../contracts/src/ui-services.ts";
import {
  backupDatabase,
  backupPreferences,
  backupTrees,
  backupUIFile,
  type BackupHeader,
} from "./backup-archive.ts";
import { Store } from "./store.ts";

export type BackupPlatform = BackupHeader["sourcePlatform"];
export type DirectoryReplacement = { from: string; to: string };

const jsonColumns: Record<string, string[]> = {
  projects: ["data"],
  conversations: ["data"],
  runs: ["data"],
  inputs: ["data"],
  pending_running_messages: ["data"],
  items: ["details"],
  events: ["data"],
  project_contexts: ["data"],
  project_outlines: ["data"],
  context_proposals: ["data", "result"],
  context_bundles: ["data"],
  preferences: ["data"],
  capability_definitions: ["data"],
  capability_sessions: ["data"],
  capability_bindings: ["data"],
  capability_invocations: ["data"],
  capability_assemblies: ["data"],
  harness_actions: ["data"],
  harness_agents: ["data"],
  agent_messages: ["data"],
  workbench_assignments: ["data"],
  creation_drafts: ["summary", "data"],
  workbench_evaluations: ["data"],
  discussion_exchanges: ["data"],
  discussion_notes: ["outcome"],
};
const pathFields = new Set([
  "path",
  "paths",
  "cwd",
  "root",
  "roots",
  "directory",
  "directories",
  "workspace",
  "workspaceRoot",
  "attachments",
  "file",
  "files",
  "filePath",
  "basePath",
  "absolutePath",
  "localPath",
  "sourcePath",
  "fromFile",
  "target",
  "targets",
  "location",
  "source",
  "destination",
  "previousPath",
  "oldPath",
  "newPath",
  "folder",
  "folders",
  "scope",
  "scopeRoots",
  "changedPaths",
  "observedFiles",
  "resources",
  "href",
  "url",
]);
const toolSettingsKeys = new Set([
  "tool-settings.v1",
  ...AGENT_TOOL_IDS.map((id) => "tool-settings.v1." + id),
]);
const unsupportedDatabase = "这份备份的数据格式与当前版本不兼容。";
const invalidDatabase = "备份中的本地记录未通过完整性检查。";

function nativePaths(platform: BackupPlatform) {
  return platform === "win32" ? path.win32 : path.posix;
}

function relativeInside(value: string, root: string, platform: BackupPlatform) {
  const paths = nativePaths(platform);
  if (!paths.isAbsolute(value) || !paths.isAbsolute(root)) return;
  const relative = paths.relative(root, value);
  if (
    paths.isAbsolute(relative) ||
    relative === ".." ||
    relative.startsWith(".." + paths.sep)
  )
    return;
  return relative ? relative.split(paths.sep) : [];
}

export function localBackupPlatform(): BackupPlatform {
  return process.platform === "win32"
    ? "win32"
    : process.platform === "darwin"
      ? "darwin"
      : "linux";
}

export function ownedBackupPaths(
  sourceRoots: string[],
  sourcePlatform: BackupPlatform,
  destination: string,
) {
  const native = nativePaths(sourcePlatform);
  return sourceRoots.flatMap((root) =>
    backupTrees.map((member) => ({
      from: native.join(root, member),
      to: path.join(destination, member),
    })),
  );
}

function pathMapper(
  platform: BackupPlatform,
  replacements: DirectoryReplacement[],
) {
  const ordered = replacements
    .slice()
    .sort((a, b) => b.from.length - a.from.length);
  function map(file: string): string {
    for (const { from, to } of ordered) {
      const relative = relativeInside(file, from, platform);
      if (relative) return path.join(to, ...relative);
    }
    return file;
  }
  function link(value: string) {
    try {
      const original = fileURLToPath(value, { windows: platform === "win32" });
      const mapped = map(original);
      if (original !== mapped) {
        const updated = pathToFileURL(mapped);
        updated.hash = new URL(value).hash;
        return updated.href;
      }
    } catch {
      /* Non-file links and historical invalid links remain readable. */
    }
    return value;
  }
  function visit(value: unknown, key = ""): any {
    if (typeof value === "string") {
      if (pathFields.has(key) && value.startsWith("file:")) return link(value);
      if (pathFields.has(key)) return map(value);
      if (key === "text" || key === "content")
        return value.replace(/file:\/\/[^\s<>"')]+/g, link);
      return value;
    }
    if (Array.isArray(value)) return value.map((part) => visit(part, key));
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([field, part]) => [
          field,
          visit(part, field),
        ]),
      );
    return value;
  }
  return { map, visit };
}

export async function snapshotBackupDatabase(
  dataDirectory: string,
  destination: string,
) {
  const db = new DatabaseSync(path.join(dataDirectory, backupDatabase), {
    readOnly: true,
  });
  try {
    await backup(db, destination);
  } finally {
    db.close();
  }
}

function localDatabase(file: string, readOnly: boolean) {
  const db = new DatabaseSync(file, { readOnly, allowExtension: false });
  db.exec(
    "PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
  );
  return db;
}

function databaseShape(db: DatabaseSync) {
  return db
    .prepare(
      "SELECT name, type, sql FROM sqlite_schema WHERE type <> 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
}

export function validateBackupDatabase(file: string) {
  const db = localDatabase(file, true);
  const reference = new Store(":memory:");
  try {
    const version = Number(
      db.prepare("PRAGMA user_version").get()?.user_version,
    );
    if (
      version !==
      Number(reference.db.prepare("PRAGMA user_version").get()?.user_version)
    )
      throw new Error(unsupportedDatabase);
    const actual = databaseShape(db);
    const hasCreationDrafts = actual.some(
      (row) => row.name === "creation_drafts",
    );
    const expected = databaseShape(reference.db).filter(
      (row) => hasCreationDrafts || row.name !== "creation_drafts",
    );
    if (
      actual.length !== expected.length ||
      actual.some(
        (row, index) =>
          row.name !== expected[index].name ||
          row.type !== "table" ||
          /^CREATE\s+VIRTUAL\s+TABLE/i.test(String(row.sql)),
      )
    )
      throw new Error(unsupportedDatabase);
    const columns = (database: DatabaseSync, table: string) =>
      database
        .prepare(
          "SELECT name, type, hidden FROM pragma_table_xinfo(?) ORDER BY name",
        )
        .all(table);
    for (const table of expected) {
      if (
        JSON.stringify(columns(db, String(table.name))) !==
        JSON.stringify(columns(reference.db, String(table.name)))
      )
        throw new Error(unsupportedDatabase);
    }
    if (
      db.prepare("PRAGMA integrity_check(1)").get()?.integrity_check !== "ok" ||
      db.prepare("PRAGMA foreign_key_check").get()
    )
      throw new Error(invalidDatabase);
    for (const [table, fields] of Object.entries(jsonColumns)) {
      if (
        table === "items" ||
        (table === "creation_drafts" && !hasCreationDrafts)
      )
        continue;
      const bad = fields
        .map((field) => `(${field} IS NOT NULL AND json_valid(${field})=0)`)
        .join(" OR ");
      if (db.prepare(`SELECT 1 FROM ${table} WHERE ${bad} LIMIT 1`).get())
        throw new Error(invalidDatabase);
    }
  } finally {
    reference.close();
    db.close();
  }
}

function portablePreference(key: string, value: any) {
  if (toolSettingsKeys.has(key) && value && typeof value === "object")
    return { ...value, mode: "auto", path: "" };
  if (key === "capabilities" && value && typeof value === "object") {
    const state = value as CapabilityState;
    return {
      ...state,
      connectorCredentials: {},
      observations: {},
      disabled: [
        ...new Set([
          ...(state.disabled ?? []),
          ...(state.custom ?? [])
            .filter(
              (entry) =>
                entry.source?.kind === "http" ||
                entry.source?.kind === "command",
            )
            .map((entry) => entry.id),
        ]),
      ],
    };
  }
  if (key === "memory.personal.v1" && value && typeof value === "object")
    return { ...value, mode: "off" };
  if (key === "memory.dream.state.v1" && value && typeof value === "object")
    return { ...value, enabled: false, job: null };
  return value;
}

export function adaptBackupDatabase(
  file: string,
  platform: BackupPlatform,
  replacements: DirectoryReplacement[],
  owned: DirectoryReplacement[],
  portable: boolean,
) {
  const db = localDatabase(file, false);
  const mapper = pathMapper(platform, replacements);
  const isOwned = (file: string) =>
    owned.some(({ from }) => relativeInside(file, from, platform));
  try {
    db.exec("PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE;");
    if (portable)
      db.prepare(
        "DELETE FROM preferences WHERE key LIKE 'tool-installation.v1.%'",
      ).run();
    const hasCreationDrafts = databaseShape(db).some(
      (row) => row.name === "creation_drafts",
    );
    for (const [table, fields] of Object.entries(jsonColumns)) {
      if (table === "creation_drafts" && !hasCreationDrafts) continue;
      const write = db.prepare(
        `UPDATE ${table} SET ${fields.map((field) => `${field}=?`).join(",")} WHERE rowid=?`,
      );
      const preferenceKey = table === "preferences" ? ",key" : "";
      for (const row of db
        .prepare(
          `SELECT rowid,${fields.join(",")}${preferenceKey} FROM ${table}`,
        )
        .iterate()) {
        const values = fields.map((field) => {
          if (typeof row[field] !== "string" || !row[field]) return row[field];
          let value;
          try {
            value = JSON.parse(String(row[field]));
          } catch {
            return row[field];
          }
          if (portable && table === "preferences")
            value = portablePreference(String(row.key), value);
          if (portable && table === "conversations") {
            const conversation = value as Conversation;
            delete conversation.nativePermissions;
            delete conversation.permissions;
            delete conversation.approvalPolicy;
          }
          if (
            portable &&
            table === "projects" &&
            (value as Project).evolution
          ) {
            const evolution = (value as Project).evolution!;
            evolution.enabled = false;
            if (evolution.schedule) evolution.schedule.enabled = false;
            if (!["stopped", "paused"].includes(evolution.status))
              evolution.status = "paused";
            evolution.runId = null;
          }
          if (portable && table === "runs") {
            const run = value as Run;
            if (!["completed", "ended"].includes(run.status))
              delete run.permissionSnapshot;
            if (
              ["starting", "running", "pausing", "awaiting_input"].includes(
                run.status,
              )
            ) {
              run.status = "recoverable";
              run.prompts = [];
              run.question = null;
              run.handoff = null;
              run.waitingForRunId = null;
            }
            for (const artifact of run.artifacts ?? []) {
              if (artifact.previewService?.state === "running")
                artifact.previewService.state = "stopped";
            }
          }
          return JSON.stringify(mapper.visit(value));
        });
        if (values.some((value, index) => value !== row[fields[index]]))
          write.run(...values, row.rowid);
      }
    }
    const updateCwd = db.prepare("UPDATE items SET cwd=? WHERE rowid=?");
    for (const row of db
      .prepare("SELECT rowid,cwd FROM items WHERE cwd IS NOT NULL")
      .iterate()) {
      const current = String(row.cwd);
      const mapped = mapper.map(current);
      if (mapped !== current) updateCwd.run(mapped, row.rowid);
    }
    const updateOutlineSource = db.prepare(
      "UPDATE project_outline_sources SET path=?,root=? WHERE rowid=?",
    );
    for (const row of db
      .prepare("SELECT rowid,path,root FROM project_outline_sources")
      .iterate()) {
      const source = mapper.map(String(row.path));
      const root = mapper.map(String(row.root));
      if (source !== row.path || root !== row.root)
        updateOutlineSource.run(source, root, row.rowid);
    }
    const grants = db
      .prepare("SELECT path, target, kind FROM attachment_grants")
      .all();
    db.prepare("DELETE FROM attachment_grants").run();
    const grant = db.prepare(
      "INSERT OR IGNORE INTO attachment_grants(path,target,kind) VALUES (?,?,?)",
    );
    for (const row of grants) {
      const grantPath = String(row.path),
        target = String(row.target);
      if (!portable || (isOwned(grantPath) && isOwned(target)))
        grant.run(mapper.map(grantPath), mapper.map(target), row.kind);
    }
    if (portable) {
      db.prepare(
        "UPDATE pending_running_messages SET data=json_set(data,'$.state','queue-blocked') WHERE json_extract(data,'$.state')='queued'",
      ).run();
      db.prepare(
        "INSERT OR IGNORE INTO preferences(key,data) VALUES('memory.dream.state.v1',?)",
      ).run(
        JSON.stringify({
          revision: 0,
          enabled: false,
          job: null,
          history: [],
          processed: {},
          lastStarted: {},
        }),
      );
    }
    db.exec("COMMIT");
    if (portable) db.exec("VACUUM");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}

export function adaptBackupUI(
  data: BackupUIState,
  platform: BackupPlatform,
  replacements: DirectoryReplacement[],
  portable: boolean,
) {
  const result = backupUIStateSchema.parse(
    pathMapper(platform, replacements).visit(data),
  );
  if (portable)
    for (const draft of Object.values(result.drafts)) {
      const submission = draft.submission as
        { draftText?: unknown; attachments?: unknown } | undefined;
      if (!draft.text && typeof submission?.draftText === "string")
        draft.text = submission.draftText;
      if (
        Array.isArray(submission?.attachments) &&
        !(draft.attachments as string[] | undefined)?.length
      )
        draft.attachments = submission.attachments.filter(
          (value): value is string => typeof value === "string",
        );
      if (!draft.text && typeof draft.pendingText === "string")
        draft.text = draft.pendingText;
      delete draft.pendingText;
      delete draft.pendingId;
      delete draft.submission;
      delete draft.permissionConfirmed;
      delete draft.permissionScope;
      if (draft.permissionMode === "full-access") delete draft.permissionMode;
    }
  return result;
}

export function keepLocalToolInstallations(current: string, incoming: string) {
  const local = localDatabase(current, true);
  const target = localDatabase(incoming, false);
  try {
    target.exec("PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE;");
    const write = target.prepare(
      "INSERT INTO preferences(key,data) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data",
    );
    const read = target.prepare("SELECT data FROM preferences WHERE key=?");
    for (const row of local
      .prepare(
        "SELECT key,data FROM preferences WHERE key LIKE 'tool-installation.v1.%' OR key LIKE 'tool-settings.v1%'",
      )
      .all()) {
      const key = String(row.key);
      if (AGENT_TOOL_IDS.some((id) => key === `tool-installation.v1.${id}`))
        write.run(key, row.data);
      if (toolSettingsKeys.has(key)) {
        const saved = JSON.parse(String(row.data));
        const incoming = read.get(key);
        if (
          saved?.mode === "manual" &&
          typeof saved.path === "string" &&
          path.isAbsolute(saved.path)
        ) {
          // Preserve options from a legacy backup for the first-open migration.
          // The local installation contributes its path only.
          const defaults = incoming
            ? JSON.parse(String(incoming.data)).defaults
            : undefined;
          write.run(
            key,
            JSON.stringify({ mode: "manual", path: saved.path, defaults }),
          );
        }
      }
    }
    target.exec("COMMIT");
  } finally {
    target.close();
    local.close();
  }
}

function visibleProjects(db: DatabaseSync): Project[] {
  return db
    .prepare(
      "SELECT data FROM projects WHERE json_extract(data,'$.removedAt') IS NULL",
    )
    .all()
    .map((row) => JSON.parse(String(row.data)) as Project);
}

export function inspectBackupData(
  file: string,
  headers: Pick<BackupHeader, "sourceRoots" | "sourcePlatform">,
  target: string,
) {
  const db = localDatabase(file, true);
  try {
    const projects = visibleProjects(db);
    const owned = ownedBackupPaths(
      headers.sourceRoots,
      headers.sourcePlatform,
      target,
    );
    const directories = new Map<string, BackupDirectory>();
    for (const project of projects) {
      for (const directory of project.directories?.length
        ? project.directories
        : [project.path]) {
        if (
          !directory ||
          owned.some(({ from }) =>
            relativeInside(directory, from, headers.sourcePlatform),
          )
        )
          continue;
        const current = directories.get(directory) ?? {
          id: randomUUID(),
          path: directory,
          projects: [],
        };
        if (!project.internal && !current.projects.includes(project.name))
          current.projects.push(project.name);
        directories.set(directory, current);
      }
    }
    const conversations = Number(
      db
        .prepare(
          "SELECT count(*) AS total FROM conversations WHERE json_extract(data,'$.deletedAt') IS NULL",
        )
        .get()?.total ?? 0,
    );
    const hasWork = !!db
      .prepare(
        "SELECT 1 FROM preferences WHERE key IN ('agent.roles.v1','workbenches.v1','capabilities', 'tool-settings.v1','memory.personal.v1') LIMIT 1",
      )
      .get();
    return {
      projects: projects.filter((project) => !project.internal).length,
      conversations,
      directories: [...directories.values()],
      hasWork,
    };
  } finally {
    db.close();
  }
}

export async function existingBackupDirectory(
  directory: string,
  selected = false,
) {
  if (
    !path.isAbsolute(directory) ||
    (!selected && directory.startsWith("\\\\"))
  )
    return;
  try {
    const resolved = await realpath(directory);
    if ((await stat(resolved)).isDirectory()) return resolved;
  } catch {
    /* A referenced project can be located in the import review. */
  }
}

async function copyOwned(source: string, destination: string): Promise<number> {
  const info = await lstat(source).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return 0;
  if (info.isSymbolicLink()) return 1;
  if (info.isDirectory()) {
    await mkdir(destination, { mode: 0o700 });
    let skipped = 0;
    for (const child of await readdir(source))
      skipped += await copyOwned(
        path.join(source, child),
        path.join(destination, child),
      );
    return skipped;
  }
  if (!info.isFile()) return 1;
  const flags =
    constants.O_RDONLY |
    (process.platform === "win32" ? 0 : constants.O_NOFOLLOW);
  const file = await open(source, flags);
  try {
    await pipeline(
      file.createReadStream({ autoClose: false }),
      createWriteStream(destination, {
        flags: "wx",
        mode: info.mode & 0o100 ? 0o700 : 0o600,
      }),
    );
  } finally {
    await file.close();
  }
  return 0;
}

export async function stagePortableBackup(
  dataDirectory: string,
  stage: string,
  ui: BackupUIState,
) {
  const platform = localBackupPlatform();
  const sourceRoots = [
    ...new Set([path.resolve(dataDirectory), await realpath(dataDirectory)]),
  ];
  const owned = ownedBackupPaths(sourceRoots, platform, dataDirectory);
  const db = path.join(stage, backupDatabase);
  await snapshotBackupDatabase(dataDirectory, db);
  adaptBackupDatabase(db, platform, [], owned, true);
  await writeFile(
    path.join(stage, backupUIFile),
    JSON.stringify(adaptBackupUI(ui, platform, [], true)),
    { mode: 0o600 },
  );
  const results = await Promise.all(
    [backupPreferences, ...backupTrees].map((member) =>
      copyOwned(path.join(dataDirectory, member), path.join(stage, member)),
    ),
  );
  return {
    sourcePlatform: platform,
    sourceRoots,
    createdAt: new Date().toISOString(),
    skippedLinks: results.reduce((sum, count) => sum + count, 0),
  };
}

export async function readPortableBackupUI(directory: string) {
  const state = JSON.parse(
    await readFile(path.join(directory, backupUIFile), "utf8"),
  ) as { data?: unknown };
  return backupUIStateSchema.parse(state.data ?? state);
}
