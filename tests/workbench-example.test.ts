import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  mkdtemp,
  readFile,
  realpath,
  writeFile,
  rm,
  access,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { builtinWorkbenches } from "../packages/contracts/src/professional-workbench-catalog.ts";
import {
  changeWorkbenches,
  readCustomWorkbenches,
} from "../packages/contracts/src/workbenches.ts";
import {
  workbenchExampleIssue,
  workbenchExampleText,
} from "../packages/contracts/src/workbench-example.ts";
import { translateAppText } from "../packages/contracts/src/localization.ts";
import {
  prepareSamples,
  proposedSampleFiles,
  withSampleFiles,
} from "../packages/engine/src/workbench-example-files.ts";

const meeting =
  "把下面这段会议记录整理成一页：下周要交的三件事分别是什么、各自负责人和时间。";
const data = "周一林青交方案，周三陈放交样图，周五阿杰交预算。";
const file = { label: "tickets.csv" };

test("workbench examples flag missing sources without requiring an attachment for a self-contained request", () => {
  for (const exampleTask of [
    meeting,
    "请整理以下会议纪要。",
    "把下面这段话翻译成英语。",
    "请核对附件里的退款金额。",
    "从 tickets.csv 找出重复工单。",
    "把这个网页整理成三条要点。",
    "总结这份资料。\n[请粘贴原文]",
    "Check the attached spreadsheet.",
    "Summarize the following meeting notes.",
    "Extract the price from the URL below.",
  ]) {
    const issue = workbenchExampleIssue({ exampleTask });
    assert.ok(issue, exampleTask);
    assert.notEqual(translateAppText(issue, "en"), issue);
    assert.equal(workbenchExampleText({ exampleTask }, "zh-CN"), "");
  }
  for (const exampleTask of [
    meeting + "\n\n" + data,
    "整理下面这段会议记录：" + data,
    "把下列数字相加：2，5，9。",
    "翻译这段文字「这是真的吗？」。",
    "翻译这段话：今天怎么样？",
    "整理以下反馈。\n\n我打不开附件里的报告。",
    "Write a short story.",
    "Review this URL.\nhttps://www.w3.org/",
    "生成一个工单示例，导出 tickets.csv。",
    "Summarize the following text: Summer is here.",
  ]) {
    assert.equal(workbenchExampleText({ exampleTask }, "en"), exampleTask);
  }
  assert.ok(
    workbenchExampleIssue({
      exampleTask: "Read orders.csv",
      sampleMaterials: [file],
    }),
  );
  assert.ok(
    workbenchExampleIssue({
      exampleTask: "Read closed-tickets.csv",
      sampleMaterials: [file],
    }),
  );
  for (const exampleTask of [
    "Read tickets.csv",
    "Read the attached tickets.csv",
    "请根据附件中的 tickets.csv 整理。",
  ])
    assert.equal(
      workbenchExampleText({ exampleTask, sampleMaterials: [file] }, "en"),
      exampleTask,
    );
  assert.equal(
    workbenchExampleText({ exampleTask: "", sampleMaterials: [file] }, "en"),
    "Follow the workbench instructions using the sample files.",
  );
  assert.equal(workbenchExampleText({ exampleTask: "" }, "zh-CN"), "");
});

test("all built-in examples expose a trial task in both languages", () => {
  for (const item of builtinWorkbenches)
    for (const locale of ["zh-CN", "en"] as const) {
      const exampleTask = item.exampleTask[locale];
      assert.equal(
        workbenchExampleText({ ...item, exampleTask }, locale),
        exampleTask,
        item.id,
      );
    }
});

test("legacy incomplete examples remain readable and repairable, without a broken trial or implicit edits", () => {
  const workbench = {
    id: randomUUID(),
    title: "随手整理",
    description: "一页摘要",
    category: null,
    materials: "笔记",
    deliverables: "",
    exampleTask: meeting,
  };
  const old = readCustomWorkbenches({ revision: 1, items: [workbench] });
  assert.equal(old.items[0].exampleTask, meeting);
  assert.throws(
    () =>
      changeWorkbenches(old, {
        type: "workbench.update",
        expectedRevision: 1,
        workbench,
      }),
    /原文/,
  );
  const fixed = changeWorkbenches(old, {
    type: "workbench.update",
    expectedRevision: 1,
    workbench: { ...workbench, exampleTask: meeting + "\n" + data },
  });
  assert.equal(
    workbenchExampleText(fixed.items[0], "zh-CN"),
    meeting + "\n" + data,
  );
});

test("sample files are scoped, checked, stable on retry and not overwritten by revisions", async () => {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "selfme-example-")),
  );
  try {
    const prepare = (proposals: unknown[]) =>
      prepareSamples(
        proposedSampleFiles.parse(proposals),
        root,
        root,
        new Date(0).toISOString(),
      );
    const text = "id,status\nA1,closed";
    await writeFile(path.join(root, "tickets.csv"), text);
    const files = await prepare([
      { path: "tickets.csv", fromFile: "tickets.csv" },
    ]);
    const target = files[0].material.path;
    assert.throws(
      () =>
        withSampleFiles(files, () => {
          throw Error("roll back");
        }),
      /roll back/,
    );
    await assert.rejects(access(target));
    withSampleFiles(files, () => {});
    const again = await prepare([{ path: "tickets.csv", text }]);
    withSampleFiles(again, () => {});
    assert.equal(again[0].material.path, target);
    const replacement = await prepare([
      { path: "tickets.csv", text: text + "\nB2,open" },
    ]);
    assert.notEqual(replacement[0].material.path, target);
    assert.equal(await readFile(target, "utf8"), text);
    for (const name of ["湖畔旅宿住宿确认单.pdf", "返程车票截图.png"]) {
      const bytes = await readFile(
        path.join(
          "resources/capabilities/workbench-samples/travel-planning",
          name,
        ),
      );
      await writeFile(path.join(root, name), bytes);
      const checked = await prepare([{ path: name, fromFile: name }]);
      withSampleFiles(checked, () => {});
      assert.deepEqual(await readFile(checked[0].material.path), bytes);
    }
    for (const entry of [
      { path: "bad.csv", text: "" },
      { path: "bad.xlsx", text },
      { path: "bad.json", text },
      { path: "sample.csv", fromFile: "../tickets.csv" },
      { path: "script.exe", text },
      { path: "bad.csv", fromFile: "tickets.csv", text },
    ]) {
      await assert.rejects(prepare([entry]));
    }
    await assert.rejects(
      prepareSamples(
        [{ path: "tickets.csv", fromFile: "tickets.csv" }],
        root,
        root,
        new Date(Date.now() + 60000).toISOString(),
      ),
      /本次任务/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
