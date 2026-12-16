import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { InterviewManifest } from "../packages/contracts/src/interview-workflow.ts";
import { interviewSamples } from "../packages/contracts/src/professional-workbench-catalog.ts";
import {
  readInterviewPage,
  selectedInterviewPages,
  verifyInterviews,
} from "../packages/engine/src/interview-evidence.ts";
import { interviewExampleManifest } from "./fixtures/interview-sample.ts";

test("interview themes cite the actual original lines, count people separately and keep contrasting experiences", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "selfme-interview-test-"));
  const selectedSources = interviewSamples.map((item) => ({
    label: item.label,
    file: path.resolve(item.path),
  }));
  const sample = interviewExampleManifest();
  const input = {
    cwd,
    selectedSources,
    english: false,
    active: () => true,
    manifest: "analysis.json",
  };
  const submit = async (value: InterviewManifest) => {
    await writeFile(path.join(cwd, input.manifest), JSON.stringify(value));
    return verifyInterviews(input);
  };
  try {
    const pages = await selectedInterviewPages(input);
    assert.equal(pages.length, 8);
    assert.match(
      (await readInterviewPage(input, selectedSources[0].label, 5, 1)).lines[0]
        .text,
      /取消/,
    );
    const wrongQuote = structuredClone(sample);
    wrongQuote.themes[0].quotes[0] = {
      source: "p01",
      stance: "support",
      line: 2,
      quote: "回到你准备付款的那一刻",
    };
    await assert.rejects(submit(wrongQuote), /没有这段受访者原话/);
    await assert.rejects(stat(path.join(cwd, sample.report)), {
      code: "ENOENT",
    });
    const wrongPerson = structuredClone(sample);
    wrongPerson.sources[1].participant = "P01";
    await assert.rejects(submit(wrongPerson), /受访者编号与原文不符/);
    const duplicated = structuredClone(sample);
    duplicated.sources.push({ ...duplicated.sources[0], id: "repeat-p01" });
    await assert.rejects(submit(duplicated), /范围被重复纳入/);

    const result = await submit(sample);
    const receipt = result.interview;
    assert.equal(receipt.participants, 8);
    assert.equal(receipt.records, 8);
    const cancellation = receipt.themes[0];
    assert.equal(cancellation.supporting, 3);
    assert.equal(cancellation.contrasting, 1);
    assert.equal(
      cancellation.passages.filter((quote) => quote.participant === "P01")
        .length,
      3,
    );
    assert.deepEqual(
      cancellation.passages.slice(0, 3).map((quote) => quote.line),
      [3, 5, 7],
    );
    assert.equal(
      cancellation.passages.find((quote) => quote.stance === "counter")
        ?.participant,
      "P07",
    );
    const report = await readFile(path.join(cwd, sample.report), "utf8");
    assert.match(report, /href="#quote-cancellation-2"/);
    assert.match(
      report,
      /id="quote-cancellation-2"[\s\S]*?<mark>还是找不到最晚什么时候能取消。<\/mark>/,
    );
    assert.match(report, /第 5 行/);
    assert.match(report, /下一轮要问什么/);
    assert.doesNotMatch(report, /P01 访谈记录\.txt/);
    const replay = await submit(sample);
    assert.deepEqual(replay.files, result.files);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("one guest across two sessions stays one person, and shared quote snapshots mask names and contact details", async () => {
  const cwd = await mkdtemp(
    path.join(os.tmpdir(), "selfme-interview-private-"),
  );
  const report = "Private interview.html";
  const title = "Notes on 陈舟";
  const file = "sessions.txt";
  const email = "example@example.test";
  try {
    await writeFile(
      path.join(cwd, file),
      `P01: 我是陈舟，邮件 ${email}，我没找到报名总价。\nP02: 我看到总价以后就付了。\nP01: 第二次用还是没找到收费明细。\n`,
    );
    const manifest: InterviewManifest = {
      report,
      title,
      question: "What was hard to find?",
      conclusion: "Two different experiences were observed.",
      sources: [
        {
          id: "first",
          file,
          participant: "P01",
          range: [1, 1],
          redact: ["陈舟"],
        },
        { id: "second", file, participant: "P02", range: [2, 2] },
        { id: "later", file, participant: "P01", range: [3, 3] },
      ],
      themes: [
        {
          id: "total",
          title: "Total price",
          finding: "Some people had trouble finding the price.",
          scope: "First-time and return visits.",
          quotes: [
            {
              source: "first",
              quote: `邮件 ${email}，我没找到报名总价。`,
              stance: "support",
            },
            { source: "first", quote: "我没找到报名总价。", stance: "support" },
            {
              source: "later",
              quote: "还是没找到收费明细。",
              stance: "support",
            },
            {
              source: "second",
              quote: "我看到总价以后就付了。",
              stance: "counter",
            },
          ],
        },
      ],
      followups: [],
      limitations: ["Two participants in this sample."],
      language: "en",
    };
    await writeFile(path.join(cwd, "analysis.json"), JSON.stringify(manifest));
    const input = {
      cwd,
      selectedSources: [],
      english: true,
      active: () => true,
      manifest: "analysis.json",
    };
    const verified = await verifyInterviews(input);
    assert.equal(verified.interview.records, 3);
    assert.equal(verified.interview.participants, 2);
    assert.equal(verified.interview.themes[0].supporting, 1);
    assert.equal(verified.interview.themes[0].passages.length, 3);
    const html = await readFile(path.join(cwd, report), "utf8");
    assert.doesNotMatch(html, /陈舟|example@example\.test|sessions\.txt/);
    assert.match(html, /••/);
    assert.ok(verified.files.some((item) => item.path === file));
    const changed = structuredClone(manifest);
    changed.question = "Where did the two people pause?";
    await writeFile(path.join(cwd, "analysis.json"), JSON.stringify(changed));
    await assert.rejects(verifyInterviews(input), /report already exists/);
    assert.equal(await readFile(path.join(cwd, report), "utf8"), html);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
