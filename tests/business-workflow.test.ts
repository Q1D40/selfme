import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import JSZip from "jszip";
import { businessExampleCorrection } from "../packages/contracts/src/professional-workbench-catalog.ts";
import {
  readBusinessPage,
  verifyBusiness,
} from "../packages/engine/src/business-evidence.ts";
import { spreadsheetPreview } from "../packages/engine/src/business-tables.ts";
import {
  businessCorrection,
  businessSample,
  sourceFiles,
} from "./fixtures/business-sample.ts";

test("gross profit reads real workbook rows, reconciles factors and retains a prior version after a cost correction", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "selfme-business-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const sources = { cwd, selectedSources: sourceFiles, english: false };
  const input = {
    ...sources,
    manifest: "analysis.json",
    messages: [],
    active: () => true,
    revision: false,
  };
  const [source, cost] = sourceFiles;
  assert.deepEqual(
    (await readBusinessPage(sources, source.label, undefined, 1, 8)).sheets,
    ["销售", "退货"],
  );
  const firstReturn = await readBusinessPage(
    sources,
    source.label,
    "退货",
    8,
    1,
  );
  assert.ok("rows" in firstReturn);
  assert.equal(firstReturn.rows?.[0]?.row, 8);
  assert.deepEqual(firstReturn.rows?.[0]?.values.slice(-2), ["2", "84"]);
  assert.equal(firstReturn.nextRow, 9);
  const originalCost = await readFile(cost.file);
  await writeFile(
    path.join(cwd, input.manifest),
    JSON.stringify(businessSample),
  );
  const result = await verifyBusiness(input);
  const report = result.business;
  assert.deepEqual(report.totals, [
    { revenue: 624300, cost: 185880, profit: 438420 },
    { revenue: 669000, cost: 294240, profit: 374760 },
  ]);
  assert.equal(report.rowCount, 23);
  assert.equal(report.itemCount, 7);
  assert.equal(report.factors.change, -63660);
  assert.equal(report.factors.singlePeriod, 1600);
  assert.equal(
    report.factors.change,
    report.factors.volume +
      report.factors.price +
      report.factors.cost +
      report.factors.singlePeriod +
      report.factors.remainder,
  );
  const cap = report.drivers.find((x) => x.sku === "CAP-05");
  assert.equal(cap?.basis, "nonpositive-quantity");
  assert.equal(cap.factors.remainder, -2700);
  assert.equal(cap.factors.volume, 0);
  assert.equal(report.sources[1].sheet, "退货");
  assert.equal(report.authorizedInputs.length, 2);
  const originalReport = await readFile(path.join(cwd, report.report), "utf8");
  assert.match(originalReport, /栖野门店销售与退货.xlsx \/ 销售 \/ 15 · H15/);
  assert.match(originalReport, /栖野门店单位成本.csv \/ 8 · D8/);
  assert.match(originalReport, new RegExp(`href="#${cap.id}"`));
  assert.doesNotMatch(originalReport, /https?:\/\/|\/var\/folders|<script/u);
  const workbook = await readFile(path.join(cwd, report.workbook));
  const sheet = await spreadsheetPreview(report.workbook, workbook);
  assert.ok(sheet.content.includes('"毛利","4384.2","3747.6","-636.6"'));
  const zip = await JSZip.loadAsync(workbook);
  const costSheet = await zip.file("xl/worksheets/sheet4.xml")?.async("string");
  assert.match(costSheet ?? "", /r="E14"[^>]*><v>13\.2</u);
  assert.match(costSheet ?? "", /r="G14"[^>]*><f>IF\(F14/u);
  await assert.rejects(verifyBusiness(input), /交付目录已存在/);

  const revised = {
    ...businessSample,
    folder: "栖野门店成本复算",
    corrections: [businessCorrection],
  };
  const change = {
    ...input,
    manifest: "revision.json",
    revision: true,
    prior: { proof: report, runId: "original" },
  };
  await writeFile(path.join(cwd, change.manifest), JSON.stringify(revised));
  await assert.rejects(verifyBusiness(change), /需要带金额的用户原话/);
  const updated = await verifyBusiness({
    ...change,
    messages: [businessExampleCorrection["zh-CN"]],
  });
  assert.equal(updated.business.totals[0].profit, 438420);
  assert.equal(updated.business.totals[1].revenue, 669000);
  assert.equal(updated.business.totals[1].profit, 386380);
  assert.equal(updated.business.factors.change, -52040);
  assert.deepEqual(updated.business.previous, {
    runId: "original",
    report: report.report,
    workbook: report.workbook,
    changedCount: 1,
    profitChange: 11620,
    changed: [
      {
        store: "松桥店",
        sku: "MUG-01",
        name: "随行杯",
        before: -19100,
        after: -7480,
      },
    ],
  });
  assert.equal(
    await readFile(path.join(cwd, report.report), "utf8"),
    originalReport,
  );
  assert.deepEqual(await readFile(cost.file), originalCost);
  assert.match(
    await readFile(path.join(cwd, updated.business.report), "utf8"),
    /本次修正/,
  );
});

test("source coverage rejects missing and repeated costs, and retains physical CSV lines", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "selfme-business-input-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const costFile = path.join(cwd, "costs.csv");
  const request = {
    ...businessSample,
    tables: businessSample.tables.map((table) =>
      table.role === "costs" ? { ...table, file: "costs.csv" } : table,
    ),
  };
  await writeFile(path.join(cwd, "analysis.json"), JSON.stringify(request));
  const contents = await readFile(sourceFiles[1].file, "utf8");
  const input = {
    cwd,
    selectedSources: sourceFiles.slice(0, 1),
    english: false,
    manifest: "analysis.json",
    messages: [],
    active: () => true,
    revision: false,
  };
  await assert.rejects(
    readBusinessPage(
      { ...input, selectedSources: [] },
      sourceFiles[0].file,
      "销售",
      7,
      1,
    ),
    /从本次对话选择材料/,
  );
  await writeFile(
    costFile,
    contents.replace(/2026-09,松桥店,MUG-01,13\.20\n/u, ""),
  );
  await assert.rejects(
    verifyBusiness(input),
    /缺少这笔明细的单位成本.*销售 \/ 15/,
  );
  await writeFile(costFile, contents + "\n2026-09,松桥店,MUG-01,0\n");
  await assert.rejects(verifyBusiness(input), /有多条单位成本.*15/);
  assert.deepEqual((await readdir(cwd)).sort(), ["analysis.json", "costs.csv"]);

  await writeFile(
    costFile,
    '月份,门店,商品编号,单位成本\r\n\r\n2026-08,"上层\r\n门店",001,0\r\n2026-09,下层门店,001,2',
  );
  const first = await readBusinessPage(input, "costs.csv", undefined, 2, 1);
  assert.ok("rows" in first);
  assert.deepEqual(first.rows, [
    { row: 3, values: ["2026-08", "上层\n门店", "001", "0"] },
  ]);
  assert.equal(first.nextRow, 5);
});
