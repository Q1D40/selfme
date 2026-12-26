import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { separateOutputs } from "../packages/engine/src/collaboration-workspace.ts";
import {
  assertOutputFiles,
  prepareWorkspaceCopy,
  verifyWorkspaceCopy,
} from "../packages/engine/src/workspace-copy.ts";

const sha = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");
async function setup(t: TestContext) {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-copy-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = path.join(root, "project"),
    directory = path.join(root, "task");
  await mkdir(project);
  const prepare = (files: string[], dest = directory) =>
    prepareWorkspaceCopy(project, dest, files);
  return { root, project, directory, prepare };
}

test("independent copies preserve dirty files and binary documents without sharing the index, outputs or baseline", async (t) => {
  const { root, project, prepare } = await setup(t);
  const index = path.join(project, ".git", "index");
  await mkdir(path.dirname(index));
  await writeFile(index, "untouched index");
  const script = "build.sh",
    original = "#!/bin/sh\n# local edits\n";
  await writeFile(path.join(project, script), original);
  await chmod(path.join(project, script), 0o751);
  await writeFile(path.join(project, "untracked.md"), "local draft");
  const image = Buffer.from([0, 255, 2, 0, 3, 1]);
  await writeFile(path.join(project, "asset.png"), image);
  const added = "交付材料/report.docx";
  const [one, two] = await Promise.all([
    prepare([script, added]),
    prepare(["untracked.md"], path.join(root, "peer")),
  ]);
  assert.deepEqual(await readdir(one.base), [script]);
  assert.deepEqual(await readdir(two.base), ["untracked.md"]);
  for (const tree of [one.working, two.working]) {
    assert.deepEqual(await readFile(path.join(tree, "asset.png")), image);
    assert.equal(
      await readFile(path.join(tree, "untracked.md"), "utf8"),
      "local draft",
    );
    await assert.rejects(lstat(path.join(tree, ".git")), { code: "ENOENT" });
  }
  if (process.platform !== "win32")
    for (const dir of [one.base, one.working, two.working])
      assert.equal((await lstat(path.join(dir, script))).mode & 0o777, 0o751);
  await writeFile(path.join(one.working, script), "updated");
  await assert.rejects(verifyWorkspaceCopy(one), /缺少预期成果/);
  await mkdir(path.dirname(path.join(one.working, added)));
  await writeFile(path.join(one.working, added), image);
  await writeFile(path.join(two.working, "untracked.md"), "peer");
  assert.deepEqual(await verifyWorkspaceCopy(JSON.parse(JSON.stringify(one))), {
    [script]: { before: sha(original), after: sha("updated") },
    [added]: { before: null, after: sha(image) },
  });
  assert.deepEqual(await verifyWorkspaceCopy(two), {
    "untracked.md": { before: sha("local draft"), after: sha("peer") },
  });
  for (const dir of [one.base, two.working, project])
    assert.equal(await readFile(path.join(dir, script), "utf8"), original);
  assert.equal(await readFile(index, "utf8"), "untouched index");
  await assert.rejects(lstat(path.join(project, added)), { code: "ENOENT" });
});

test("project drift blocks delivery except for exact published sibling outputs, even when they share a new directory", async (t) => {
  const { project, prepare } = await setup(t);
  const input = path.join(project, "input.csv");
  await writeFile(input, "old");
  await mkdir(path.join(project, "empty"));
  const copy = await prepare(["mine.txt"]);
  await writeFile(path.join(copy.working, "mine.txt"), "local");
  const check = (concurrentOutputs: Record<string, string> = {}) =>
    verifyWorkspaceCopy(copy, { project, concurrentOutputs });
  await check();
  await writeFile(input, "new");
  await assert.rejects(check(), /依赖/);
  await writeFile(input, "old");
  const sibling = "docs/peer.md",
    accepted = { [sibling]: sha("published") };
  await mkdir(path.join(project, "docs"));
  await writeFile(path.join(project, sibling), "published");
  await assert.rejects(check(), /依赖/);
  await check(accepted);
  await writeFile(path.join(project, sibling), "changed");
  await assert.rejects(check(accepted), /并行/);
  await writeFile(path.join(project, sibling), "published");
  await writeFile(path.join(project, "docs", "extra"), "unrelated");
  await assert.rejects(check(accepted), /依赖/);
  await rm(path.join(project, "docs", "extra"));
  await writeFile(path.join(project, "empty", "new"), "unrelated");
  await assert.rejects(check(accepted), /依赖/);
  await rm(path.join(project, "empty", "new"));
  await rm(input);
  await assert.rejects(check(accepted), /依赖/);
  await writeFile(input, "old");
  await writeFile(path.join(project, "mine.txt"), "racing edit");
  // The sync merger owns conflicts on the target itself and must still
  // receive the original absence, even if the file appeared meanwhile.
  assert.equal((await check(accepted))["mine.txt"].before, null);
});

test("non-Git projects skip hidden, credential, dependency, hard-linked and oversized inputs without relabelling existing targets as new", async (t) => {
  const { root, project, directory, prepare } = await setup(t);
  for (const file of [".git", ".env", "auth.pem", "credentials.json"])
    await writeFile(path.join(project, file), "private");
  await mkdir(path.join(project, "node_modules"));
  await writeFile(
    path.join(project, "node_modules", "dependency.js"),
    "generated",
  );
  const external = path.join(root, "outside");
  await writeFile(external, "external");
  await link(external, path.join(project, "linked.md"));
  const large = path.join(project, "large.bin");
  await writeFile(large, "");
  await truncate(large, 16 * 1024 ** 2 + 1);
  for (const file of ["large.bin", "linked.md"]) {
    await assert.rejects(prepare([file]), /链接|超限/);
    await assert.rejects(lstat(directory), { code: "ENOENT" });
  }
  const copy = await prepare(["summary.md"]);
  assert.equal(copy.omitted, 7);
  assert.deepEqual(await readdir(copy.working), []);
  await writeFile(path.join(copy.working, "summary.md"), "done");
  assert.equal((await verifyWorkspaceCopy(copy))["summary.md"].before, null);
  assert.equal(await readFile(external, "utf8"), "external");
});

test("only declared files may change, including after restart and when changes have equal byte length", async (t) => {
  const { project, prepare } = await setup(t);
  await mkdir(path.join(project, "empty"));
  await writeFile(path.join(project, "target.txt"), "before");
  await writeFile(path.join(project, "source.txt"), "alpha");
  const copy = await prepare(["target.txt"]);
  const verify = () => verifyWorkspaceCopy(copy);
  const working = path.join(copy.working, "target.txt");
  const source = path.join(copy.working, "source.txt");
  await writeFile(working, "after");
  await writeFile(source, "omega");
  await assert.rejects(verify(), /以外/);
  await writeFile(source, "alpha");
  if (process.platform !== "win32") {
    const mode = (await lstat(source)).mode & 0o777;
    await chmod(source, mode ^ 0o100);
    await assert.rejects(verify(), /以外/);
    await chmod(source, mode);
  }
  for (const name of ["extra.txt", ".secret", "new.key"]) {
    await writeFile(path.join(copy.working, name), "");
    await assert.rejects(verify());
    await rm(path.join(copy.working, name));
  }
  await rm(path.join(copy.working, "empty"), { recursive: true });
  await assert.rejects(verify(), /以外/);
  await mkdir(path.join(copy.working, "empty"), { mode: 0o700 });
  await assert.rejects(
    verifyWorkspaceCopy({ ...copy, outputFiles: ["target.txt", "source.txt"] }),
    /基线/,
  );
  await writeFile(path.join(copy.base, "target.txt"), "forged");
  await assert.rejects(verify(), /基线/);
  await writeFile(path.join(copy.base, "target.txt"), "before");
  assert.equal((await verify())["target.txt"].after, sha("after"));
  await rm(working);
  await assert.rejects(verify(), /缺少/);
  await link(path.join(project, "source.txt"), working);
  await assert.rejects(verify(), /链接/);
});

test("output scopes reject path aliases, unsafe Windows names, protected folders and parent collisions", () => {
  for (const files of [
    [],
    [""],
    [".."],
    ["a//b"],
    ["a/../b"],
    ["/abs"],
    ["C:/absolute"],
    ["a\\b"],
    ["a:meta"],
    ["con.txt"],
    ["dir/LPT1"],
    ["nul"],
    ["a."],
    ["a "],
    [".git/index"],
    ["nested/.env"],
    ["node_modules/dependency"],
    ["private.key"],
    ["x", "x"],
    ["file", "FILE"],
    ["café", "cafe\u0301"],
    ["a", "a/b"],
    ["folder/one", "Folder/two"],
    ["a/".repeat(32) + "file"],
    ["a".repeat(501)],
  ])
    assert.throws(() => assertOutputFiles(files), JSON.stringify(files));
  assert.doesNotThrow(() =>
    assertOutputFiles(["手册/欢迎 01.md", "手册/说明.docx", "config.ts"]),
  );
});

test("a single plan and independent writers reject the same case aliases, including parents", () => {
  for (const [a, b] of [
    ["Σ.txt", "ς.txt"],
    ["AΣ/report.md", "Aσ/index.md"],
    ["ẞ/notes", "ß"],
    ["café.md", "cafe\u0301.md"],
    ["docs/K.txt", "docs/k.txt"],
  ]) {
    assert.throws(() => assertOutputFiles([a, b]), /冲突/);
    assert.equal(separateOutputs([a], [b]), false);
    assert.equal(separateOutputs([b], [a]), false);
  }
  assert.equal(separateOutputs(["Σ/a.txt"], ["Σ/b.txt"]), true);
});

test("aliases cannot replace an existing target and the original spelling survives verification", async (t) => {
  const { project, prepare } = await setup(t);
  const output = "Σ.txt";
  await writeFile(path.join(project, output), "draft");
  await assert.rejects(prepare(["ς.txt"]), /冲突/);
  const copy = await prepare([output]);
  await writeFile(path.join(copy.working, output), "done");
  assert.deepEqual(copy.outputFiles, [output]);
  assert.deepEqual(await verifyWorkspaceCopy(copy), {
    [output]: { before: sha("draft"), after: sha("done") },
  });
  assert.deepEqual(await readdir(project), [output]);
});

test("compatibility characters in real folder names cannot change workspace containment", async (t) => {
  const { project, prepare } = await setup(t);
  const folder = path.join(project, "．．");
  await mkdir(folder);
  await assert.rejects(
    prepare(["report.txt"], path.join(folder, "task")),
    /项目内/,
  );
  assert.deepEqual(await readdir(folder), []);
});

test("no copy inside the project and no cleanup of a pre-existing task directory", async (t) => {
  const { project, directory, prepare } = await setup(t);
  await assert.rejects(prepare(["x"], path.join(project, "copy")), /项目内/);
  assert.deepEqual(await readdir(project), []);
  await mkdir(directory);
  const marker = path.join(directory, "owner");
  await writeFile(marker, "keep");
  await assert.rejects(prepare(["x"]), { code: "EEXIST" });
  assert.equal(await readFile(marker, "utf8"), "keep");
  await writeFile(path.join(project, "conflict"), "ordinary");
  await assert.rejects(prepare(["conflict/out"], directory + "2"), /结构/);
  await assert.rejects(prepare(["CONFLICT"], directory + "3"), /大小写/);
});

test(
  "a linked source, output parent, working root or copied result cannot escape the private directory",
  { skip: process.platform === "win32" },
  async (t) => {
    const { root, project, directory, prepare } = await setup(t);
    const outside = path.join(root, "outside");
    await mkdir(outside);
    const original = path.join(outside, "file");
    await writeFile(original, "private");
    await symlink(outside, path.join(project, "link"));
    const alias = path.join(root, "alias");
    await symlink(project, alias);
    await assert.rejects(prepare(["file"], path.join(alias, "copy")), /项目内/);
    await assert.rejects(prepare(["link/file"]), /链接/);
    const copy = await prepare(["out/file"]);
    assert.deepEqual(await readdir(copy.working), []);
    const parent = path.join(copy.working, "out");
    await symlink(outside, parent);
    await assert.rejects(verifyWorkspaceCopy(copy), /链接/);
    await rm(parent);
    await mkdir(parent);
    await symlink(original, path.join(parent, "file"));
    await assert.rejects(verifyWorkspaceCopy(copy), /链接/);
    await rename(copy.working, path.join(directory, "old"));
    await symlink(project, copy.working);
    await assert.rejects(verifyWorkspaceCopy(copy), /目录/);
    assert.equal(await readFile(original, "utf8"), "private");
  },
);
