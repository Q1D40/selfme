import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  mergeWorkspace,
  recoverWorkspaceMerge,
  workspaceOutputsMatch,
  type WorkspaceMergeOptions,
} from "../packages/engine/src/workspace-merge.ts";
import {
  prepareWorkspaceCopy,
  verifyWorkspaceCopy,
} from "../packages/engine/src/workspace-copy.ts";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const text = (file: string) => fs.readFileSync(file, "utf8");
function put(file: string, value: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
}

function setup(t: TestContext, files = ["a.txt", "b.txt"]) {
  const temp = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "selfme-merge-")),
  );
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, "project"),
    base = path.join(temp, "base"),
    working = path.join(temp, "working");
  const options: WorkspaceMergeOptions = {
    root,
    base,
    working,
    files,
    journal: path.join(temp, "merge.json"),
  };
  for (const dir of [root, base, working]) fs.mkdirSync(dir);
  for (const file of files) {
    if (!file.startsWith("new/")) {
      put(path.join(root, file), "old:" + file);
      put(path.join(base, file), "old:" + file);
    }
    put(path.join(working, file), "new:" + file);
  }
  return {
    ...options,
    temp,
    target: (file: string) => path.join(root, file),
    pending: () =>
      fs.readdirSync(root).filter((name) => name.startsWith(".selfme-merge-")),
  };
}

test("verified binary and nested new outputs publish once, preserving existing permissions and unchanged inodes", async (t) => {
  const f = setup(t, ["tool.sh", "same"]);
  const files = ["tool.sh", "new/sub/archive.bin", "same"];
  fs.chmodSync(f.target("tool.sh"), 0o755);
  const copy = await prepareWorkspaceCopy(
    f.root,
    path.join(f.temp, "copy"),
    files,
  );
  const payload = Buffer.alloc(151000, 0xff);
  payload.writeUInt32LE(0);
  put(path.join(copy.working, files[1]), payload);
  put(path.join(copy.working, files[0]), "updated");
  const options = {
    root: f.root,
    base: copy.base,
    working: copy.working,
    journal: path.join(copy.directory, "receipt"),
    files,
    hashes: await verifyWorkspaceCopy(copy),
  };
  const same = fs.statSync(f.target("same")).ino;
  const mode = fs.statSync(f.target(files[0])).mode;
  assert.equal(recoverWorkspaceMerge(options), null);
  const result = mergeWorkspace(options);
  assert.deepEqual(result, {
    status: "merged",
    files: ["new/sub/archive.bin", "tool.sh"],
  });
  assert.deepEqual(fs.readFileSync(f.target(files[1])), payload);
  assert.equal(fs.statSync(f.target(files[0])).mode, mode);
  assert.equal(fs.statSync(f.target("same")).ino, same);
  assert.equal(text(f.target(files[0])), "updated");
  const written = fs.statSync(f.target(files[0]), { bigint: true });
  const receipt = text(options.journal);
  assert.ok(receipt.includes(hash("updated")));
  assert.equal(receipt.includes("old:tool.sh"), false);
  assert.deepEqual(f.pending(), []);
  assert.deepEqual(
    mergeWorkspace({ ...options, files: [...files].reverse() }),
    { ...result, replayed: true },
  );
  assert.deepEqual(recoverWorkspaceMerge(options), {
    ...result,
    replayed: true,
  });
  assert.equal(
    fs.statSync(f.target(files[0]), { bigint: true }).ctimeNs,
    written.ctimeNs,
  );
  put(f.target(files[0]), "later edit");
  assert.equal(mergeWorkspace(options).status, "conflict");
  assert.equal(text(f.target(files[0])), "later edit");
  assert.equal(text(options.journal), receipt);
});

test("every declared target is checked before publication, including deletions and creations", (t) => {
  for (const problem of ["late edit", "missing", "removed", "created"]) {
    const last = problem === "created" ? "new/item" : "z.txt";
    const f = setup(t, ["a.txt", last]);
    if (problem === "late edit" || problem === "created")
      put(f.target(last), "external");
    else
      fs.unlinkSync(
        path.join(problem === "missing" ? f.working : f.root, last),
      );
    const result = mergeWorkspace(f);
    assert.equal(result.status, "conflict");
    assert.ok(result.reason?.includes(last));
    assert.equal(text(f.target("a.txt")), "old:a.txt");
    assert.equal(text(path.join(f.working, "a.txt")), "new:a.txt");
    assert.deepEqual(f.pending(), []);
    assert.equal(recoverWorkspaceMerge(f)?.status, "conflict");
    assert.ok(text(f.journal).includes(last));
  }
});

test("a sealed plan rejects swapped data, a changed baseline, missing digests or unauthorized paths", (t) => {
  for (const change of ["base", "working", "missing"]) {
    const f = setup(t, ["one"]);
    f.hashes = { one: { before: hash("old:one"), after: hash("new:one") } };
    if (change === "base") {
      put(path.join(f.base, "one"), "altered");
      put(f.target("one"), "altered");
    } else if (change === "working")
      put(path.join(f.working, "one"), "altered");
    else f.hashes = {};
    assert.equal(mergeWorkspace(f).status, "conflict");
    assert.equal(
      text(f.target("one")),
      change === "base" ? "altered" : "old:one",
    );
  }
  const f = setup(t);
  for (const files of [
    ["../a"],
    ["/absolute"],
    ["a\\b"],
    ["a", "A"],
    ["x", "x/y"],
    [".git/config"],
    ["a/../b"],
  ]) {
    assert.equal(mergeWorkspace({ ...f, files }).status, "conflict");
  }
  assert.equal(mergeWorkspace({ ...f, working: f.root }).status, "conflict");
  assert.equal(
    mergeWorkspace({ ...f, journal: f.target("log") }).status,
    "conflict",
  );
  assert.equal(fs.existsSync(f.journal), false);
});

test(
  "symlinks, hard links, directory substitutions and preexisting journal links are never followed",
  { skip: process.platform === "win32" },
  (t) => {
    for (const problem of [
      "base",
      "working",
      "root",
      "parent",
      "hardlink",
      "directory",
      "journal",
    ] as const) {
      const f = setup(t, ["a", "sub/z"]);
      const external = path.join(f.temp, "other");
      put(path.join(external, "z"), "personal");
      if (problem === "parent") {
        fs.renameSync(f.target("sub"), f.target("moved"));
        fs.symlinkSync(external, f.target("sub"));
      } else if (problem === "journal") {
        fs.symlinkSync(path.join(external, "z"), f.journal);
      } else {
        const file = path.join(
          problem === "base" || problem === "working" ? f[problem] : f.root,
          "sub/z",
        );
        fs.unlinkSync(file);
        if (problem === "directory") fs.mkdirSync(file);
        else if (problem === "hardlink")
          fs.linkSync(path.join(external, "z"), file);
        else fs.symlinkSync(path.join(external, "z"), file);
      }
      assert.notEqual(mergeWorkspace(f).status, "merged");
      assert.equal(text(path.join(external, "z")), "personal");
      assert.equal(text(f.target("a")), "old:a");
    }
  },
);

test("dependency validation checks only declared bytes and rejects missing, redirected or malformed outputs", (t) => {
  const f = setup(t, ["one", "sub/two"]);
  const hashes = {
    one: { before: null, after: hash("old:one") },
    "sub/two": { before: null, after: hash("old:sub/two") },
  };
  assert.equal(workspaceOutputsMatch(f.root, hashes), true);
  put(f.target("unrelated"), "personal edit");
  assert.equal(workspaceOutputsMatch(f.root, hashes), true);
  put(f.target("sub/two"), "new:sub/two");
  assert.equal(workspaceOutputsMatch(f.root, hashes), false);
  fs.unlinkSync(f.target("sub/two"));
  assert.equal(workspaceOutputsMatch(f.root, hashes), false);
  fs.linkSync(path.join(f.base, "sub/two"), f.target("sub/two"));
  assert.equal(workspaceOutputsMatch(f.root, hashes), false);
  assert.equal(
    workspaceOutputsMatch(f.root, { "../base/one": hashes.one }),
    false,
  );
  assert.equal(workspaceOutputsMatch(f.root, {}), false);
  assert.equal(fs.existsSync(f.journal), false);
});

test("unchanged outputs leave the project untouched and a newly oversized target is refused", (t) => {
  const f = setup(t, ["item"]);
  put(path.join(f.working, "item"), "old:item");
  const before = fs.statSync(f.root, { bigint: true });
  assert.deepEqual(mergeWorkspace(f), { status: "merged", files: [] });
  assert.equal(fs.statSync(f.root, { bigint: true }).mtimeNs, before.mtimeNs);
  const g = setup(t, ["item"]);
  fs.truncateSync(g.target("item"), 16 * 1024 * 1024 + 1);
  assert.equal(mergeWorkspace(g).status, "conflict");
  assert.equal(fs.statSync(g.target("item")).size, 16 * 1024 * 1024 + 1);
});

test(
  "a special permission bit set after verification blocks publication",
  { skip: process.platform === "win32" },
  async (t) => {
    for (const tree of ["root", "base", "working"] as const) {
      const f = setup(t, ["item"]);
      const copy = await prepareWorkspaceCopy(
        f.root,
        path.join(f.temp, "copy"),
        f.files,
      );
      put(path.join(copy.working, "item"), "updated");
      const hashes = await verifyWorkspaceCopy(copy);
      const plan = { ...f, base: copy.base, working: copy.working, hashes };
      const changed = path.join(plan[tree], "item");
      fs.chmodSync(changed, (fs.statSync(changed).mode & 0o777) | 0o4000);
      assert.equal(mergeWorkspace(plan).status, "conflict");
      assert.equal(text(f.target("item")), "old:item");
      assert.ok(fs.statSync(changed).mode & 0o4000);
      assert.deepEqual(f.pending(), []);
    }
  },
);

test("a writer retaining the original handle does not lose their edit across publication", (t) => {
  const f = setup(t);
  const link = fs.linkSync;
  const fd = fs.openSync(f.target("a.txt"), "r+");
  t.after(() => fs.closeSync(fd));
  t.mock.method(fs, "linkSync", (from: string, to: string) => {
    link(from, to);
    if (to === f.target("b.txt") && path.basename(from) === "new-1")
      fs.writeFileSync(fd, "kept human change");
  });
  assert.equal(mergeWorkspace(f).status, "rolledBack");
  assert.equal(text(f.target("a.txt")), "kept human change");
  assert.equal(text(f.target("b.txt")), "old:b.txt");
  assert.deepEqual(f.pending(), []);
});

test("a changed working copy after publication of the first file rolls back all targets", (t) => {
  const f = setup(t);
  const link = fs.linkSync;
  t.mock.method(fs, "linkSync", (from: string, to: string) => {
    link(from, to);
    if (to === f.target("a.txt") && path.basename(from) === "new-0")
      put(path.join(f.working, "b.txt"), "replaced");
  });
  assert.equal(mergeWorkspace(f).status, "rolledBack");
  assert.equal(text(f.target("a.txt")), "old:a.txt");
  assert.equal(text(f.target("b.txt")), "old:b.txt");
  assert.equal(text(path.join(f.working, "b.txt")), "replaced");
  assert.deepEqual(f.pending(), []);
});

test("a late I/O failure rolls back replacements and nested additions without deleting unrelated work", (t) => {
  const f = setup(t, ["a", "new/folder/file", "z"]);
  const link = fs.linkSync;
  t.mock.method(fs, "linkSync", (from: string, to: string) => {
    if (to === f.target("z") && path.basename(from).startsWith("new-")) {
      put(f.target("new/other"), "external");
      throw Error("disk full");
    }
    link(from, to);
  });
  const result = mergeWorkspace(f);
  assert.equal(result.status, "rolledBack");
  assert.match(result.reason!, /disk full/);
  assert.equal(text(f.target("a")), "old:a");
  assert.equal(text(f.target("z")), "old:z");
  assert.equal(text(f.target("new/other")), "external");
  assert.equal(fs.existsSync(f.target("new/folder")), false);
  assert.deepEqual(f.pending(), []);
  fs.mkdirSync(f.target("new/folder"));
  assert.equal(mergeWorkspace(f).status, "rolledBack");
  assert.ok(fs.statSync(f.target("new/folder")).isDirectory());
});

test("a competing creator in the publication window wins, with durable recovery after manual resolution", (t) => {
  const f = setup(t);
  const link = fs.linkSync;
  t.mock.method(fs, "linkSync", (from: string, to: string) => {
    if (to === f.target("b.txt") && path.basename(from).startsWith("new-"))
      put(to, "human edit");
    link(from, to);
  });
  const result = mergeWorkspace(f);
  assert.equal(result.status, "recoveryRequired");
  assert.equal(text(f.target("a.txt")), "old:a.txt");
  assert.equal(text(f.target("b.txt")), "human edit");
  assert.equal(text(path.join(f.root, f.pending()[0], "old-1")), "old:b.txt");
  assert.equal(recoverWorkspaceMerge(f)?.status, "recoveryRequired");
  fs.renameSync(f.target("b.txt"), f.target("human"));
  assert.equal(recoverWorkspaceMerge(f)?.status, "rolledBack");
  assert.equal(text(f.target("b.txt")), "old:b.txt");
  assert.equal(text(f.target("human")), "human edit");
  assert.deepEqual(f.pending(), []);
});

function crash(
  f: WorkspaceMergeOptions,
  when:
    | "claimed"
    | "staging"
    | "captured"
    | "published"
    | "rollback"
    | "cleanup"
    | "committed",
) {
  const module = new URL(
    "../packages/engine/src/workspace-merge.ts",
    import.meta.url,
  ).href;
  const script = `
    import fs from "node:fs";
    import path from "node:path";
    import { mergeWorkspace } from ${JSON.stringify(module)};
    const input = ${JSON.stringify(f)}, point=${JSON.stringify(when)};
    const rename=fs.renameSync, link=fs.linkSync, write=fs.writeFileSync, unlink=fs.unlinkSync;
    fs.unlinkSync=(file)=>{
      unlink(file);
      if(point==="cleanup" && path.basename(file)==="removed-0") process.exit(71);
    };
    fs.writeFileSync=(file,data,...rest)=>{
      write(file,data,...rest);
      if(point==="staging" && typeof file==="number" && Buffer.isBuffer(data)) process.exit(71);
    };
    fs.renameSync=(from,to)=>{
      rename(from,to);
      if (point==="captured" && path.basename(to)==="old-1") process.exit(71);
      if (point==="rollback" && path.basename(to)==="removed-0") process.exit(71);
      if (point==="committed" && to===input.journal &&
        JSON.parse(fs.readFileSync(to,"utf8")).data.status==="merged") process.exit(71);
    };
    fs.linkSync=(from,to)=>{
      if(["rollback","cleanup"].includes(point) && path.basename(from)==="new-1") throw Error("disk full");
      link(from,to);
      if(point==="claimed" && to===input.journal) process.exit(71);
      if(point==="published" && path.basename(from)==="new-0") process.exit(71);
    };
    console.error(mergeWorkspace(input));
  `;
  const child = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", script],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.equal(child.status, 71, child.stderr);
}

test("process death before commit rolls back even after interrupted rollback, while a committed journal only finishes cleanup", (t) => {
  for (const when of [
    "claimed",
    "staging",
    "captured",
    "published",
    "rollback",
    "cleanup",
    "committed",
  ] as const) {
    const f = setup(t);
    crash(f, when);
    const result = recoverWorkspaceMerge(f);
    assert.equal(
      result?.status,
      when === "committed" ? "merged" : "rolledBack",
    );
    assert.equal(result?.replayed, true);
    for (const file of f.files)
      assert.equal(
        text(f.target(file)),
        (when === "committed" ? "new:" : "old:") + file,
      );
    assert.deepEqual(f.pending(), []);
    assert.deepEqual(mergeWorkspace(f), result);
  }
});

test("a pre-commit edit to a captured original is restored with its inode and never republished", (t) => {
  const f = setup(t);
  const original = fs.statSync(f.target("b.txt")).ino;
  crash(f, "captured");
  const held = path.join(f.root, f.pending()[0], "old-1");
  assert.equal(fs.statSync(held).ino, original);
  put(held, "manual edit after capture");
  for (const resume of [
    recoverWorkspaceMerge,
    recoverWorkspaceMerge,
    mergeWorkspace,
  ]) {
    assert.equal(resume(f)?.status, "rolledBack");
    assert.equal(text(f.target("a.txt")), "old:a.txt");
    assert.equal(fs.statSync(f.target("b.txt")).ino, original);
    assert.equal(text(f.target("b.txt")), "manual edit after capture");
    assert.deepEqual(f.pending(), []);
  }
});

test("recovery preserves edits to a withdrawn publication or captured original across restarts", (t) => {
  for (const [point, name] of [
    ["rollback", "removed-0"],
    ["cleanup", "new-0"],
    ["committed", "old-0"],
  ] as const) {
    const f = setup(t);
    crash(f, point);
    const held = path.join(f.root, f.pending()[0], name);
    assert.equal(text(held), point === "committed" ? "old:a.txt" : "new:a.txt");
    put(held, "manual edit after interruption");
    for (const resume of [
      recoverWorkspaceMerge,
      recoverWorkspaceMerge,
      mergeWorkspace,
    ]) {
      const result = resume(f);
      assert.equal(result?.status, "recoveryRequired", point);
      assert.equal(result?.replayed, true);
      assert.equal(text(held), "manual edit after interruption");
      for (const file of f.files)
        assert.equal(
          text(f.target(file)),
          (point === "committed" ? "new:" : "old:") + file,
        );
    }
  }
});

test("on restart an edited publication, a damaged journal, or changed inputs never authorize a second write", (t) => {
  const f = setup(t);
  crash(f, "published");
  put(f.target("a.txt"), "manual revision");
  assert.equal(mergeWorkspace(f).status, "recoveryRequired");
  assert.equal(
    mergeWorkspace({ ...f, files: ["b.txt"] }).status,
    "recoveryRequired",
  );
  assert.equal(text(f.target("a.txt")), "manual revision");
  assert.equal(text(path.join(f.root, f.pending()[0], "old-0")), "old:a.txt");
  put(f.journal, "incomplete");
  assert.equal(recoverWorkspaceMerge(f)?.status, "recoveryRequired");
  assert.equal(text(f.target("a.txt")), "manual revision");
});
