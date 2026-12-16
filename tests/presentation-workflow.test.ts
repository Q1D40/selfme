import test from "node:test";
import assert from "node:assert/strict";
import {
  copyFile,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { verifyPresentationDelivery } from "../packages/engine/src/presentation-evidence.ts";

test("a library presentation exports a matched PDF and preserves the original while testing native text, notes and data", async (t) => {
  const cwd = await realpath(
    await mkdtemp(path.join(tmpdir(), "selfme-deck-test-")),
  );
  const original = path.join(cwd, "library.pptx"),
    pdf = path.join(cwd, "library.pdf");
  const manifest = path.join(cwd, "presentation.json");
  const delivery = {
    deck: "library.pptx",
    previewPdf: "library.pdf",
    requireNotes: true,
    textEdit: { slide: 1, before: "$2,450", after: "$2,650" },
    chartEdit: {
      slide: 1,
      chart: 1,
      series: 1,
      values: [
        { point: 1, before: 34, after: 26 },
        { point: 3, before: 46, after: 50 },
      ],
    },
    sources: [
      {
        slide: 1,
        title: "Collection ledger",
        location: "Second quarter",
        file: "ledger.csv",
        excerpt: "June,46",
      },
    ],
  };
  const verify = (exportAllowed = true) =>
    verifyPresentationDelivery({
      cwd,
      manifest,
      capabilityRoot: path.resolve("resources/capabilities"),
      active: () => true,
      english: true,
      exportAllowed,
    });
  const save = (value: typeof delivery) =>
    writeFile(manifest, JSON.stringify(value));
  try {
    await Promise.all([
      copyFile(
        new URL("./fixtures/library-presentation.pptx", import.meta.url),
        original,
      ),
      writeFile(
        path.join(cwd, "ledger.csv"),
        "Month,Loans\nApril,34\nMay,42\nJune,46\n",
      ),
      save(delivery),
    ]);
    const pristine = await readFile(original);
    await assert.rejects(verify(false), /read-only/);
    await assert.rejects(readFile(pdf), { code: "ENOENT" });
    const checked = await verify();
    if (checked.state === "blocked") {
      t.diagnostic("Native renderer is unavailable on this host");
      assert.match(
        checked.verificationError!,
        /Python 3, LibreOffice and Poppler/,
      );
      return;
    }
    assert.equal(checked.state, "done");
    assert.match((await readFile(pdf)).subarray(0, 5).toString(), /^%PDF-/);
    assert.equal(checked.presentation?.rendered, 1);
    assert.equal(checked.presentation?.previewPdf, "library.pdf");
    assert.match(
      checked.presentation?.slides[0].notes ?? "",
      /side room collection/,
    );
    assert.deepEqual(checked.presentation?.chartEdit, { slide: 1, points: 2 });
    assert.deepEqual(checked.presentation?.slides[0].sources, [
      {
        file: "ledger.csv",
        location: "Second quarter",
        title: "Collection ledger",
      },
    ]);
    assert.deepEqual(await readFile(original), pristine);
    const stored = await readFile(pdf);
    assert.equal((await verify(false)).state, "done");
    assert.deepEqual(await readFile(pdf), stored);

    await save({
      ...delivery,
      textEdit: { ...delivery.textEdit, before: "$1,000" },
    });
    await assert.rejects(verify(), /unique occurrence/);
    await save({
      ...delivery,
      chartEdit: {
        ...delivery.chartEdit,
        values: [{ point: 1, before: 99, after: 26 }],
      },
    });
    await assert.rejects(verify(), /worksheet and manifest values differ/);
    await save({
      ...delivery,
      sources: [{ ...delivery.sources[0], excerpt: "June,999" }],
    });
    await assert.rejects(verify(), /quoted excerpt/);
    await save(delivery);
    await writeFile(pdf, "Invalid viewing copy");
    await assert.rejects(verify(), /viewing copy/i);
    assert.equal(await readFile(pdf, "utf8"), "Invalid viewing copy");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
