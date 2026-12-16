import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Resources } from "../packages/engine/src/resources.ts";
import { FilePreviewHost } from "../apps/desktop/src/file-preview.ts";
import { saveResourceCopy } from "../apps/desktop/src/resource-file-actions.ts";
import { readDelimitedPreview } from "../apps/studio/src/preview-table.ts";

const sampleZip = Buffer.from(
  "UEsDBBQAAAAIABd/eV0AAAAAAgAAAAAAAAAFAAAAZGF0YS8DAFBLAwQUAAAACAAXf3ldI99yAAoAAAAIAAAADwAAAGRhdGEvc2NvcmVzLmNzdqvQqeQy1DHiAgBQSwECFAMUAAAACAAXf3ldAAAAAAIAAAAAAAAABQAAAAAAAAAAABAA/UEAAAAAZGF0YS9QSwECFAMUAAAACAAXf3ldI99yAAoAAAAIAAAADwAAAAAAAAAAAAAAgAElAAAAZGF0YS9zY29yZXMuY3N2UEsFBgAAAAACAAIAcAAAAFwAAAAAAA==",
  "base64",
);

test("project links classify preview files and preserve the literal source identity", async (t) => {
  const directory = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-resource-types-")),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = path.join(directory, "project");
  await mkdir(root);
  const resources = new Resources();
  const filename = "报表 50% #042.tsv";
  const literal = path.join(root, filename);
  await writeFile(literal, "名称\t记录\n条目\t4");
  const text = await resources.resolve(root, literal);
  assert.equal(text.kind, "text");
  if (text.kind === "text") assert.equal(text.content, "名称\t记录\n条目\t4");
  const fileUrl = pathToFileURL(literal);
  fileUrl.hash = "section";
  assert.equal((await resources.file(root, fileUrl.href)).path, literal);

  await writeFile(path.join(root, "handoff.zip"), sampleZip);
  const archive = await resources.resolve(root, "handoff.zip");
  assert.equal(archive.kind, "archive");
  if (archive.kind === "archive") {
    assert.equal(archive.entryCount, 2);
    assert.deepEqual(
      archive.entries.map(({ name, folder }) => [name, folder]),
      [
        ["data/", true],
        ["data/scores.csv", false],
      ],
    );
  }
  await writeFile(path.join(root, "damaged.zip"), "not a zip");
  const damaged = await resources.resolve(root, "damaged.zip");
  assert.ok(damaged.kind === "archive" && damaged.previewError);
  await writeFile(path.join(root, "handoff.xlsx"), sampleZip);
  assert.equal((await resources.resolve(root, "handoff.xlsx")).kind, "file");
  assert.equal((await resources.file(root, "handoff.xlsx")).canOpen, true);
  await writeFile(path.join(root, "setup.exe"), Buffer.from([0, 1, 2]));
  assert.equal((await resources.resolve(root, "setup.exe")).kind, "file");
  assert.equal((await resources.file(root, "setup.exe")).canOpen, false);
  await writeFile(path.join(directory, "outside.txt"), "outside");
  await assert.rejects(resources.file(root, "../outside.txt"), /超出/);
});

test("asset streams carry exact bytes, range responses, and a fixed file version", async (t) => {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-resource-stream-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "clip.webm");
  const bytes = Buffer.from([0, 30, 61, 91, 124, 170, 225]);
  await writeFile(file, bytes);
  const asset = await new Resources().resolve(root, file);
  assert.equal(asset.kind, "asset");
  if (asset.kind !== "asset") return;
  const host = new FilePreviewHost();
  const url = host.url(asset);
  const full = await host.serve(new Request(url));
  assert.equal(full.headers.get("content-type"), "video/webm");
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);
  const suffix = await host.serve(
    new Request(url, { headers: { Range: "bytes=-2" } }),
  );
  assert.equal(suffix.status, 206);
  assert.deepEqual([...new Uint8Array(await suffix.arrayBuffer())], [170, 225]);
  const invalidRequest = new Request(url, {
    headers: { Range: "bytes=40-50" },
  });
  assert.equal((await host.serve(invalidRequest)).status, 416);
  assert.equal(
    (await host.serve(new Request("selfme-asset://preview/unknown"))).status,
    404,
  );
  await writeFile(file, Buffer.from([0, 1, 2]));
  assert.equal((await host.serve(new Request(url))).status, 409);
});

test("save as preserves the original bytes and rejects a changed source", async (t) => {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-resource-save-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const filename = "output.zip";
  const source = path.join(root, filename);
  const destination = path.join(root, "copy.zip");
  await writeFile(source, sampleZip);
  const file = await new Resources().file(root, filename);
  await saveResourceCopy(file, destination);
  assert.deepEqual(await readFile(destination), sampleZip);
  await assert.rejects(saveResourceCopy(file, source), /不同/);
  await writeFile(source, "changed");
  await assert.rejects(saveResourceCopy(file, destination), /已变化/);
  assert.deepEqual(await readFile(destination), sampleZip);
});

test("CSV and TSV correctly preserve quoted multiline cells and reject malformed rows", () => {
  assert.deepEqual(
    readDelimitedPreview(
      'name,value\r\n"Lo,li","line\n""day"""\r\nextra,\r\n',
      ",",
    )?.rows,
    [
      ["name", "value"],
      ["Lo,li", 'line\n"day"'],
      ["extra", ""],
    ],
  );
  assert.deepEqual(
    readDelimitedPreview("label\tcode\norange\t001", "\t")?.rows,
    [
      ["label", "code"],
      ["orange", "001"],
    ],
  );
  assert.equal(readDelimitedPreview('"unclosed,example', ","), null);
});
