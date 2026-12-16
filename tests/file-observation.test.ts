import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  writeFile,
  rm,
  symlink,
  realpath,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { applyPatch } from "diff";
import {
  captureFiles,
  compareFiles,
  OBSERVATION_LIMITS,
  fileObservationCheckpoint,
  restoreFileObservation,
} from "../packages/engine/src/file-observation.ts";

async function sample() {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-observe-")),
  );
  return { root, close: () => rm(root, { recursive: true, force: true }) };
}
test("turn-boundary file evidence preserves original new content and exact multi-hunk modifications without claiming an author", async () => {
  const e = await sample();
  try {
    const old =
        Array.from({ length: 30 }, (_, i) => "line " + i).join("\r\n") + "\r\n",
      next = old
        .replace("line 2\r\n", "changed 2\r\n")
        .replace("line 24\r\n", "changed 24\r\n");
    await writeFile(path.join(e.root, "source.ts"), old);
    await writeFile(path.join(e.root, "removed.md"), "old\n");
    const before = await captureFiles([e.root]);
    await writeFile(path.join(e.root, "source.ts"), next);
    await rm(path.join(e.root, "removed.md"));
    await mkdir(path.join(e.root, "new"));
    const created = "export const html = '<script>example</script>';\r\n";
    await writeFile(path.join(e.root, "new", "export.ts"), created);
    const result = await compareFiles(before),
      changes = result.changes;
    assert.equal(changes.length, 3);
    const changed = changes.find((c) => c.operation === "update")!,
      added = changes.find((c) => c.operation === "create")!,
      deleted = changes.find((c) => c.operation === "delete")!;
    assert.equal(applyPatch(old, changed.diff), next);
    assert.equal(added.content, created);
    assert.equal(applyPatch("", added.diff), created);
    assert.equal(applyPatch("old\n", deleted.diff), "");
    assert.equal(result.observation.source, "filesystem-comparison");
    assert.ok(result.observation.before);
    assert.ok(result.observation.after);
    assert.equal(Object.hasOwn(result.observation, "author"), false);
  } finally {
    await e.close();
  }
});
test("native file-change paths are not duplicated and skipped existing files are never relabelled as new", async () => {
  const e = await sample();
  try {
    const native = path.join(e.root, "native.ts"),
      large = path.join(e.root, "large.ts");
    await writeFile(native, "before\n");
    await writeFile(large, "x".repeat(OBSERVATION_LIMITS.fileBytes + 1));
    const before = await captureFiles([e.root]);
    await writeFile(native, "after\n");
    await writeFile(large, "now small\n");
    const result = await compareFiles(before, new Set([native]));
    assert.deepEqual(result.changes, []);
    assert.equal(result.observation.partial, true);
  } finally {
    await e.close();
  }
});
test("observing never follows symlinks or captures hidden files and dependency outputs", async () => {
  const e = await sample(),
    outside = await sample();
  try {
    await writeFile(path.join(outside.root, "secret.ts"), "outside\n");
    await symlink(outside.root, path.join(e.root, "linked"));
    await writeFile(path.join(e.root, ".env"), "SECRET=one");
    await mkdir(path.join(e.root, "node_modules"));
    await writeFile(
      path.join(e.root, "node_modules", "module.js"),
      "generated",
    );
    const before = await captureFiles([e.root]);
    await writeFile(path.join(outside.root, "secret.ts"), "changed outside\n");
    await writeFile(path.join(e.root, ".env"), "SECRET=two");
    const result = await compareFiles(before);
    assert.deepEqual(result.changes, []);
    assert.equal(before.files.size, 0);
    assert.ok(result.observation.omitted >= 3);
  } finally {
    await e.close();
    await outside.close();
  }
});
test("a full change list distinguishes exactly-at-limit from omitted changes and excludes native evidence", async () => {
  const e = await sample();
  try {
    const before = await captureFiles([e.root]);
    const files = Array.from(
      { length: OBSERVATION_LIMITS.changes + 3 },
      (_, i) => path.join(e.root, "notes-" + i + ".md"),
    );
    await Promise.all(files.map((file) => writeFile(file, "new\n")));
    const exact = await compareFiles(before, new Set(files.slice(-3)));
    assert.equal(exact.changes.length, OBSERVATION_LIMITS.changes);
    assert.equal(exact.observation.partial, false);
    assert.equal(exact.observation.omitted, 0);
    const extra = await compareFiles(before, new Set(files.slice(-1)));
    assert.equal(extra.changes.length, OBSERVATION_LIMITS.changes);
    assert.equal(extra.observation.partial, true);
    assert.equal(extra.observation.omitted, 2);
  } finally {
    await e.close();
  }
});
test("a disappeared scope is unavailable evidence rather than a mass file deletion", async () => {
  const e = await sample();
  try {
    await writeFile(path.join(e.root, "source.ts"), "before\n");
    const before = await captureFiles([e.root]);
    await rm(e.root, { recursive: true });
    const result = await compareFiles(before);
    assert.deepEqual(result.changes, []);
    assert.equal(result.observation.partial, true);
  } finally {
    await e.close();
  }
});

test("checkpoint round-trips bounded evidence and rejects changed scope or malformed file paths", async () => {
  const e = await sample();
  try {
    await writeFile(path.join(e.root, "source.ts"), "private baseline\n");
    const baseline = await captureFiles([e.root]),
      scope = {
        projectId: "project-one",
        cwd: e.root,
        executionEpoch: 2,
        roots: [e.root],
      };
    const saved = JSON.parse(
      JSON.stringify(
        fileObservationCheckpoint("checkpoint-one", scope, baseline),
      ),
    );
    const restored = restoreFileObservation(saved, scope);
    assert.ok(restored);
    assert.deepEqual([...restored.baseline.files], [...baseline.files]);
    assert.deepEqual(
      [...restored.baseline.directories].map(([key, names]) => [
        key,
        [...names],
      ]),
      [...baseline.directories].map(([key, names]) => [key, [...names]]),
    );
    for (const changed of [
      { ...scope, projectId: "other" },
      { ...scope, executionEpoch: 3 },
      { ...scope, cwd: "/other" },
      { ...scope, roots: ["/other"] },
    ])
      assert.equal(restoreFileObservation(saved, changed), null);
    const outside = structuredClone(saved);
    outside.baseline.files[0][0] = path.join(e.root, "..", "outside.ts");
    assert.equal(restoreFileObservation(outside, scope), null);
    const large = structuredClone(saved);
    large.baseline.files[0][1].content = "x".repeat(
      OBSERVATION_LIMITS.fileBytes + 1,
    );
    assert.equal(restoreFileObservation(large, scope), null);
    const malformed = structuredClone(saved);
    malformed.baseline.directories[0][1].push("../escape");
    assert.equal(restoreFileObservation(malformed, scope), null);
  } finally {
    await e.close();
  }
});
