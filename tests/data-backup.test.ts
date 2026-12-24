import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BackupRecovery,
  saveBackupJSON,
} from "../apps/desktop/src/backup-recovery.ts";
import {
  adaptBackupDatabase,
  adaptBackupUI,
  inspectBackupData,
  localBackupPlatform,
  ownedBackupPaths,
  readPortableBackupUI,
  stagePortableBackup,
  validateBackupDatabase,
} from "../packages/engine/src/backup-data.ts";
import {
  backupDatabase,
  backupUIFile,
  extractBackupArchive,
  writeBackupArchive,
} from "../packages/engine/src/backup-archive.ts";
import { Store } from "../packages/engine/src/store.ts";

const now = "2026-12-09T02:00:00.000Z";
const db = (root: string) => path.join(root, backupDatabase);
const draftState = (text: string) => ({
  theme: "dark" as const,
  drafts: { "draft:ordinary": { text } },
});
async function scratch(t: test.TestContext) {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "selfme-backup-test-"),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("backups from before creation drafts remain restorable", async (t) => {
  const directory = await scratch(t);
  const filename = db(directory);
  const oldStore = new Store(filename);
  oldStore.db.exec("DROP TABLE creation_drafts");
  oldStore.close();
  validateBackupDatabase(filename);
  adaptBackupDatabase(filename, localBackupPlatform(), [], [], false);
  const reopened = new Store(filename);
  try {
    assert.equal(
      reopened.db.prepare("SELECT COUNT(*) AS count FROM creation_drafts").get()
        ?.count,
      0,
    );
  } finally {
    reopened.close();
  }
});

test("a portable backup saves WAL records and managed files but leaves native credentials and external material on the device", async (t) => {
  const directory = await scratch(t);
  const source = path.join(directory, "Source SelfMe");
  const sourceWorkspace = path.join(
    source,
    "conversation-workspaces",
    "独立对话",
  );
  const sourceAttachment = path.join(source, "attachments", "草图.txt");
  const projectFolder = path.join(directory, "Project source outside SelfMe");
  const sourceProject = randomUUID(),
    ownProject = randomUUID(),
    conversation = randomUUID();
  for (const root of [
    sourceWorkspace,
    path.dirname(sourceAttachment),
    projectFolder,
    path.join(source, "cli-tools"),
    path.join(source, "browser-profiles"),
    path.join(source, "connector-authorization"),
    path.join(source, "capability-packages"),
  ]) {
    await mkdir(root, { recursive: true });
  }
  await writeFile(
    path.join(sourceWorkspace, "实现.txt"),
    "generated in the conversation",
  );
  await writeFile(sourceAttachment, "attachment contents");
  await writeFile(path.join(projectFolder, "private.txt"), "external/source");
  await writeFile(
    path.join(source, "github-authorization.bin"),
    "isolated test authorization",
  );
  await writeFile(path.join(source, "cli-tools", "codex"), "installed binary");
  const localOnly = [
    "awaken-authorization.bin",
    "tencent-docs-authorization.bin",
    "connector-authorization/" + randomUUID() + ".bin",
    "browser-profiles/Cookies",
  ];
  for (const file of localOnly)
    await writeFile(path.join(source, file), "local-only fixture");
  await writeFile(
    path.join(source, "capability-packages", "SKILL.md"),
    "saved capability package",
  );
  if (process.platform !== "win32")
    await symlink(
      projectFolder,
      path.join(sourceWorkspace, "external-reference"),
    );
  const store = new Store(db(source));
  try {
    store.putProject({
      id: sourceProject,
      path: projectFolder,
      name: "External project",
      directories: [projectFolder],
      createdAt: now,
    });
    store.putProject({
      id: ownProject,
      path: sourceWorkspace,
      name: "独立对话工作区",
      internal: true,
      createdAt: now,
    });
    store.putConversation({
      id: conversation,
      projectId: null,
      scopeId: ownProject,
      cwd: sourceWorkspace,
      title: "Old conversation",
      threadId: null,
      createdAt: now,
      updatedAt: now,
    });
    store.putPreference("tool-installation.v1.codex", "install-123456/codex");
    store.putPreference("tool-settings.v1", {
      mode: "manual",
      path: "/old/bin/codex",
      defaults: { model: "inherit", effort: "inherit", speed: "inherit" },
    });
    store.putPreference("workbenches.v1", { ownExample: "preserved" });
    const vaultLink = randomUUID();
    const localCapabilities = {
      connectorCredentials: { remote: vaultLink },
      observations: { remote: { detail: "local-only fixture" } },
      disabled: [],
      custom: [
        {
          id: "remote",
          source: { kind: "http", location: "https://example.org/mcp" },
        },
      ],
    };
    store.putPreference("capabilities", localCapabilities);
    const personal = {
      mode: "auto",
      revision: 2,
      floor: 0,
      since: 0,
      entries: [
        {
          id: randomUUID(),
          text: "比较方案时先说明取舍",
          source: "explicit",
          area: "comparison",
        },
      ],
    };
    store.putPreference("memory.personal.v1", personal);
    store.db
      .prepare("INSERT INTO attachment_grants(path,target,kind) VALUES(?,?,?)")
      .run(sourceAttachment, sourceAttachment, "file");
    store.db
      .prepare("INSERT INTO attachment_grants(path,target,kind) VALUES(?,?,?)")
      .run(projectFolder, projectFolder, "folder");
    const stage = await mkdtemp(path.join(directory, "stage-"));
    const incoming = await mkdtemp(path.join(directory, "unpack-"));
    const archive = path.join(directory, "SelfMe.selfme-backup");
    const draft = {
      ...draftState("内容"),
      drafts: {
        "draft:ordinary": { text: "内容", attachments: [sourceAttachment] },
      },
    };
    const header = await stagePortableBackup(source, stage, draft);
    await writeBackupArchive(stage, archive, header);
    // Check the file before restoring. Import-time cleanup alone would
    // leave private data in a backup that a user might share.
    const snapshot = await readFile(db(stage));
    assert.ok(!snapshot.includes(vaultLink));
    assert.ok(!snapshot.includes("local-only fixture"));
    assert.deepEqual(store.preference("capabilities"), localCapabilities);
    assert.deepEqual(store.preference("memory.personal.v1"), personal);
    const loaded = await extractBackupArchive(archive, incoming);
    validateBackupDatabase(db(incoming));
    const destination = path.join(directory, "Target SelfMe");
    const newProjectFolder = path.join(directory, "Relocated project");
    const summary = inspectBackupData(db(incoming), loaded, destination);
    assert.deepEqual(
      [summary.projects, summary.conversations, summary.directories.length],
      [1, 1, 1],
    );
    assert.equal(summary.directories[0]?.path, projectFolder);
    const owned = ownedBackupPaths(
      loaded.sourceRoots,
      loaded.sourcePlatform,
      destination,
    );
    const replacements = [
      ...owned,
      { from: projectFolder, to: newProjectFolder },
    ];
    adaptBackupDatabase(
      db(incoming),
      loaded.sourcePlatform,
      replacements,
      owned,
      true,
    );
    const newUI = adaptBackupUI(
      await readPortableBackupUI(incoming),
      loaded.sourcePlatform,
      replacements,
      true,
    );
    assert.deepEqual(newUI.drafts["draft:ordinary"].attachments, [
      path.join(destination, "attachments", "草图.txt"),
    ]);
    const restored = new Store(db(incoming));
    try {
      assert.equal(
        restored.conversation(conversation).cwd,
        path.join(destination, "conversation-workspaces", "独立对话"),
      );
      assert.equal(restored.project(sourceProject).path, newProjectFolder);
      assert.deepEqual(restored.preference("workbenches.v1"), {
        ownExample: "preserved",
      });
      assert.equal(restored.preference("tool-installation.v1.codex"), null);
      assert.deepEqual(restored.preference("memory.personal.v1"), {
        ...personal,
        mode: "off",
      });
      assert.deepEqual(restored.preference("capabilities"), {
        connectorCredentials: {},
        observations: {},
        disabled: ["remote"],
        custom: localCapabilities.custom,
      });
      assert.equal(
        (restored.preference("tool-settings.v1") as { path: string }).path,
        "",
      );
      const grants = restored.db
        .prepare("SELECT path FROM attachment_grants")
        .all();
      assert.equal(grants.length, 1);
      assert.equal(
        grants[0].path,
        path.join(destination, "attachments", "草图.txt"),
      );
    } finally {
      restored.close();
    }
    assert.equal(
      await readFile(
        path.join(incoming, "conversation-workspaces", "独立对话", "实现.txt"),
        "utf8",
      ),
      "generated in the conversation",
    );
    assert.equal(
      await readFile(
        path.join(incoming, "capability-packages", "SKILL.md"),
        "utf8",
      ),
      "saved capability package",
    );
    assert.equal(loaded.skippedLinks, process.platform === "win32" ? 0 : 1);
    for (const excluded of [
      "github-authorization.bin",
      "awaken-authorization.bin",
      "tencent-docs-authorization.bin",
      "connector-authorization",
      "browser-profiles",
      "cli-tools",
      "private.txt",
    ])
      await assert.rejects(access(path.join(incoming, excluded)));
    assert.equal(
      await readFile(path.join(projectFolder, "private.txt"), "utf8"),
      "external/source",
    );

    const bad = path.join(directory, "incomplete.selfme-backup");
    const content = await readFile(archive);
    await writeFile(bad, content.subarray(0, -19));
    await assert.rejects(
      extractBackupArchive(bad, await mkdtemp(path.join(directory, "bad-"))),
      /文件可能已损坏/,
    );
  } finally {
    store.close();
  }
});

test("Windows paths in records and draft attachments can be located and mapped on another system", async (t) => {
  const directory = await scratch(t);
  const fromData = "C:\\Users\\Sam\\AppData\\Roaming\\SelfMe";
  const fromProject = "D:\\旧位置\\资料库";
  const toProject = path.join(directory, "New project folder");
  const cwd = fromProject + "\\resources";
  const attachment = fromData + "\\attachments\\截图.png";
  const store = new Store(db(directory));
  const project = randomUUID(),
    conversation = randomUUID();
  store.putProject({
    id: project,
    name: "Archive",
    path: fromProject,
    createdAt: now,
  });
  store.putConversation({
    id: conversation,
    projectId: project,
    cwd,
    title: "迁移前",
    threadId: null,
    createdAt: now,
    updatedAt: now,
  });
  store.close();
  const owned = ownedBackupPaths([fromData], "win32", directory);
  const map = [...owned, { from: fromProject, to: toProject }];
  adaptBackupDatabase(db(directory), "win32", map, owned, true);
  const read = new Store(db(directory));
  try {
    assert.equal(read.project(project).path, toProject);
    assert.equal(
      read.conversation(conversation).cwd,
      path.join(toProject, "resources"),
    );
  } finally {
    read.close();
  }
  const moved = adaptBackupUI(
    {
      ...draftState(fromProject),
      drafts: { move: { text: fromProject, attachments: [attachment] } },
    },
    "win32",
    map,
    true,
  );
  assert.equal(moved.drafts.move.text, fromProject);
  assert.deepEqual(moved.drafts.move.attachments, [
    path.join(directory, "attachments", "截图.png"),
  ]);
});

test("an interrupted switch restores both database and files, and a completed switch leaves one usable local recovery point", async (t) => {
  const directory = await scratch(t);
  const root = path.join(directory, "live");
  await mkdir(path.join(root, "attachments"), { recursive: true });
  await writeFile(db(root), "old database fixture");
  await writeFile(path.join(root, "attachments", "old.txt"), "old attachment");
  await saveBackupJSON(path.join(root, backupUIFile), {
    revision: "local",
    data: draftState("local draft"),
  });
  await writeFile(
    path.join(root, "github-authorization.bin"),
    "device sign-in stays in place",
  );
  await writeFile(
    path.join(root, "awaken-authorization.bin"),
    "this device's live credential",
  );
  const makeTarget = async () => {
    const folder = await mkdtemp(path.join(directory, "candidate-"));
    await mkdir(path.join(folder, "conversation-workspaces"));
    await writeFile(
      path.join(folder, "conversation-workspaces", "new.txt"),
      "recovered file",
    );
    await writeFile(db(folder), "new database fixture");
    await saveBackupJSON(path.join(folder, backupUIFile), {
      revision: "restored",
      data: draftState("restored draft"),
    });
    return folder;
  };
  const first = new BackupRecovery(root);
  await first.begin(await makeTarget());
  assert.equal(await readFile(db(root), "utf8"), "new database fixture");
  const afterRestart = new BackupRecovery(root);
  await afterRestart.recoverInterrupted();
  assert.equal(await readFile(db(root), "utf8"), "old database fixture");
  assert.equal(
    await readFile(path.join(root, "attachments", "old.txt"), "utf8"),
    "old attachment",
  );
  assert.equal(
    (await readPortableBackupUI(root)).drafts["draft:ordinary"].text,
    "local draft",
  );
  assert.equal((await afterRestart.state()).pending, undefined);
  await assert.rejects(access(path.join(root, "conversation-workspaces")));

  const successful = await afterRestart.begin(await makeTarget());
  await successful.commit([]);
  const previous = await mkdtemp(path.join(directory, "undo-"));
  await afterRestart.stageRecoveryPoint(previous);
  const undo = await afterRestart.begin(previous);
  await undo.commit([]);
  assert.equal(await readFile(db(root), "utf8"), "old database fixture");
  assert.equal(
    await readFile(path.join(root, "awaken-authorization.bin"), "utf8"),
    "this device's live credential",
  );
  assert.equal(
    await readFile(path.join(root, "github-authorization.bin"), "utf8"),
    "device sign-in stays in place",
  );
  assert.equal(
    (await readPortableBackupUI(root)).drafts["draft:ordinary"].text,
    "local draft",
  );
  assert.equal(typeof localBackupPlatform(), "string");
});
