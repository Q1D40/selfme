import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  realpath,
  rm,
  writeFile,
  symlink,
  mkdir,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { KimiFileChanges } from "../packages/engine/src/kimi/activity.ts";

test("Kimi file evidence cannot read outside project roots or through a symlink", async () => {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-kimi-files-")),
  );
  try {
    const cwd = path.join(root, "project");
    await mkdir(cwd);
    const outside = path.join(root, "private.txt");
    await writeFile(outside, "PRIVATE");
    const link = path.join(cwd, "link.txt");
    await symlink(outside, link);
    const swapped = path.join(cwd, "swap.txt");
    await writeFile(swapped, "project file");
    const reader = new KimiFileChanges();
    await reader.capture(cwd, []);
    const edit = {
      toolCallId: "swap",
      kind: "edit",
      status: "pending",
      rawInput: { path: swapped },
    };
    reader.project(edit, cwd, []);
    await rm(swapped);
    await symlink(outside, swapped);
    assert.equal(
      reader.project({ ...edit, status: "completed" }, cwd, []),
      undefined,
    );
    for (const filename of [outside, link]) {
      const call = {
        toolCallId: filename,
        kind: "edit",
        status: "pending",
        rawInput: { path: filename },
      };
      assert.equal(reader.project(call, cwd, []), undefined);
      await writeFile(outside, "CHANGED");
      assert.equal(
        reader.project({ ...call, status: "completed" }, cwd, []),
        undefined,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("a file omitted by the bounded baseline cannot be presented as a newly created file", async () => {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-kimi-limits-")),
  );
  try {
    for (let i = 0; i < 405; i++)
      await writeFile(
        path.join(root, String(i).padStart(4, "0") + ".txt"),
        "existing",
      );
    const filename = path.join(root, "zz-existing.txt");
    await writeFile(filename, "existing");
    const reader = new KimiFileChanges();
    await reader.capture(root, []);
    const call = {
      toolCallId: "omitted",
      kind: "edit",
      status: "pending",
      rawInput: { path: filename },
    };
    reader.project(call, root, []);
    await writeFile(filename, "changed");
    assert.equal(
      reader.project({ ...call, status: "completed" }, root, []),
      undefined,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
