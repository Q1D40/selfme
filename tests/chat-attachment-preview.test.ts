import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { rendererCommandSchema } from "../packages/contracts/src/contracts.ts";
import {
  attachmentNeedsSelection,
  attachmentUnavailable,
} from "../packages/contracts/src/composer-attachments.ts";
import { Store } from "../packages/engine/src/store.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";

test("chat file previews and file actions use the exact persisted picker grant, independent of projects", async () => {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-selected-attachment-")),
  );
  const database = path.join(root, "state.sqlite");
  const folder = path.join(root, "材料");
  const file = path.join(folder, "提交 #100%.html");
  const sibling = path.join(folder, "工作记录.txt");
  const binary = path.join(folder, "installer.exe");
  let runtime = new Runtime(new Store(database));
  const preview = async (path: string) =>
    (await runtime.command({ type: "attachment.preview", path })).resource;
  const locate = async (path: string) =>
    (
      await runtime.command({
        type: "resource.file",
        source: { kind: "attachment", path },
      })
    ).localFile;
  try {
    await mkdir(folder);
    await writeFile(file, "<b>仅作为文字显示</b>");
    await writeFile(sibling, "private");
    await writeFile(binary, Buffer.from([0, 1, 2]));
    const grant = {
      type: "attachment.grant" as const,
      paths: [folder, file, binary],
    };
    assert.equal(rendererCommandSchema.safeParse(grant).success, false);
    assert.equal(
      rendererCommandSchema.safeParse({
        type: "attachment.preview",
        path: file,
      }).success,
      true,
    );
    await assert.rejects(preview(file), { message: attachmentNeedsSelection });
    await assert.rejects(locate(sibling), {
      message: attachmentNeedsSelection,
    });
    await runtime.command(grant);
    assert.equal((await preview(folder + path.sep))?.kind, "folder");
    assert.equal((await locate(folder))?.canOpen, true);
    assert.equal((await preview(binary))?.kind, "file");
    assert.equal((await locate(binary))?.canOpen, false);
    const content = await preview(file);
    assert.equal(content?.kind, "text");
    assert.equal(content.content, "<b>仅作为文字显示</b>");
    await assert.rejects(preview(sibling), {
      message: attachmentNeedsSelection,
    });
    await assert.rejects(
      runtime.command({
        type: "attachment.grant",
        paths: [sibling, "relative.txt"],
      }),
    );
    await assert.rejects(locate(sibling), {
      message: attachmentNeedsSelection,
    });
    await runtime.close();
    runtime = new Runtime(new Store(database));
    assert.equal((await preview(file))?.kind, "text");
    assert.equal((await locate(file))?.path, file);
    await rename(file, file + ".moved");
    await assert.rejects(preview(file), { message: attachmentUnavailable });
    if (process.platform !== "win32") {
      await symlink(sibling, file);
      await assert.rejects(preview(file), { message: attachmentUnavailable });
      await assert.rejects(locate(file), { message: attachmentUnavailable });
    }
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
