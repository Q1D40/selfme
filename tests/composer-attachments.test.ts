import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  localAttachmentPath,
  saveClipboardAttachment,
} from "../apps/desktop/src/clipboard-attachment.ts";
import {
  attachmentName,
  mergeAttachmentPaths,
  splitComposerAttachments,
} from "../apps/studio/src/attachment-paths.ts";
import {
  asFolderPath,
  clipboardFileTooLarge,
  maxClipboardFileBytes,
} from "../packages/contracts/src/composer-attachments.ts";
import { LOCAL_ATTACHMENTS_HEADER } from "../packages/contracts/src/contracts.ts";

test("files, directory roots, Windows aliases and workbench-only items keep readable identities", () => {
  assert.equal(asFolderPath("/"), "/");
  assert.equal(asFolderPath("D:\\work"), "D:\\work\\");
  assert.equal(asFolderPath("D:\\"), "D:\\");
  assert.equal(attachmentName("D:\\work\\"), "work");
  assert.equal(
    attachmentName("workbench-attachment:id/%E7%A6%BB%E7%BA%BF%20v2.png"),
    "离线 v2.png",
  );
  assert.deepEqual(
    mergeAttachmentPaths(
      ["D:\\Folder\\x.txt"],
      ["D:/Folder/x.txt", "/A.txt", "/a.txt"],
    ),
    ["D:\\Folder\\x.txt", "/A.txt", "/a.txt"],
  );
});

test("sent attachment cards preserve literal text, including a user's own attachment heading", () => {
  const files = [
    "/sample/a\nb.png",
    "C:\\资料\\",
    "workbench-attachment:id/example.pdf",
  ];
  const body = "请查看" + LOCAL_ATTACHMENTS_HEADER + "这句仍是正文";
  const suffix =
    LOCAL_ATTACHMENTS_HEADER +
    files.map((file) => "- " + JSON.stringify(file)).join("\n");
  assert.deepEqual(splitComposerAttachments(body + suffix), {
    text: body,
    paths: files,
  });
  assert.deepEqual(splitComposerAttachments(suffix.trimStart()), {
    text: "",
    paths: files,
  });
  assert.deepEqual(splitComposerAttachments(body), { text: body, paths: [] });
  const malformed = "原文" + LOCAL_ATTACHMENTS_HEADER + '- "non-path"';
  assert.deepEqual(splitComposerAttachments(malformed), {
    text: malformed,
    paths: [],
  });
});

test("clipboard copies preserve bytes, publish on concurrent paste and keep incoming names inside private storage", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "selfme-attachment-"));
  try {
    const bytes = new Uint8Array([123, 0, 95]);
    const names = await Promise.all(
      Array.from({ length: 5 }, () =>
        saveClipboardAttachment(root, "../other/review.png", bytes),
      ),
    );
    assert.equal(new Set(names).size, 1);
    assert.equal(path.basename(names[0]), "review.png");
    assert.equal(await localAttachmentPath(root), asFolderPath(root));
    assert.equal(await localAttachmentPath(names[0]), names[0]);
    await assert.rejects(localAttachmentPath(path.join(root, "removed")));
    await assert.rejects(localAttachmentPath("relative/path"));
    assert.equal(
      path.dirname(path.dirname(names[0])),
      path.join(root, "attachments"),
    );
    assert.deepEqual([...(await readFile(names[0]))], [...bytes]);
    assert.deepEqual(await readdir(path.dirname(names[0])), ["review.png"]);
    assert.notEqual(
      await saveClipboardAttachment(root, "review.png", new Uint8Array([2])),
      names[0],
    );
    assert.equal(
      path.basename(
        await saveClipboardAttachment(root, "C:\\files\\CON.txt", bytes),
      ),
      "_CON.txt",
    );
    const longName = await saveClipboardAttachment(
      root,
      "投标文件".repeat(25) + ".docx",
      bytes,
    );
    assert.ok(path.basename(longName).endsWith(".docx"));
    assert.equal(Array.from(path.basename(longName)).length, 60);
    await assert.rejects(
      saveClipboardAttachment(
        root,
        "too-big",
        new Uint8Array(maxClipboardFileBytes + 1),
      ),
      { message: clipboardFileTooLarge },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
