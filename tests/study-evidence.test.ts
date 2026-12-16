import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  studyExampleRetest,
  studySamples,
} from "../packages/contracts/src/professional-workbench-catalog.ts";
import type {
  StudyPassage,
  StudyPlan,
  StudyRetest,
} from "../packages/contracts/src/study-workflow.ts";
import {
  computeStudyAnswer,
  gradeStudyAnswer,
} from "../packages/engine/src/study-answer.ts";
import {
  studyFormat,
  verifyStudy,
} from "../packages/engine/src/study-evidence.ts";

const source = {
  file: path.resolve(studySamples[0].path),
  label: studySamples[0].label,
};
const sheet = "错题与复测";
const excerpt = (at: number, column: string, quote: string): StudyPassage => ({
  kind: "file",
  file: source.label,
  sheet,
  at,
  column,
  quote,
});
const message = (message: number, quote: string): StudyPassage => ({
  kind: "message",
  message,
  at: 1,
  quote,
});
const settings = "统计学还有四周。每天只有 40 分钟。";
const topics = [
  {
    id: "weights",
    name: "加权平均",
    focus: "先算每组的总分，最后除以总人数。",
    evidence: [excerpt(6, "F", "先算了两个组均分的平均值，没有考虑人数。")],
  },
  {
    id: "conditional",
    name: "条件概率",
    focus: "先圈出题目指定的样本空间。",
    evidence: [excerpt(7, "F", "分母用了全部参加者。")],
  },
  {
    id: "median",
    name: "中位数",
    focus: "先排序，再取中间值。",
    evidence: [excerpt(8, "F", "直接取了原顺序中间的数。")],
  },
];
const weights = {
  kind: "weighted-mean" as const,
  groups: [
    { weight: 1, value: 2 },
    { weight: 3, value: 4 },
  ],
};
const probability = { kind: "ratio" as const, numerator: 3, denominator: 2 };
const questions: StudyPlan["questions"] = [
  {
    id: "Q01",
    topic: "weights",
    problem: excerpt(
      6,
      "D",
      "甲组 6 人，平均分为 70。乙组 4 人，平均分为 90。两个组合在一起的平均分是多少？",
    ),
    attempt: excerpt(6, "E", "80"),
    check: weights,
  },
  {
    id: "Q02",
    topic: "conditional",
    problem: excerpt(
      7,
      "D",
      "10 人参加活动，其中 6 人搭公交，公交组有 3 人迟到。从搭公交的人中随机抽 1 人，迟到的概率是多少？",
    ),
    attempt: excerpt(7, "E", "3/10"),
    check: probability,
  },
  {
    id: "Q03",
    topic: "median",
    problem: excerpt(
      8,
      "D",
      "一天的五笔等候时间依次为 8、2、12、5、7 分钟。中位数是多少？",
    ),
    attempt: excerpt(8, "E", "12"),
    check: { kind: "median", values: [1, 2, 3, 4, 5] },
  },
  {
    id: "R01",
    topic: "weights",
    problem: excerpt(
      9,
      "D",
      "甲组 4 人平均 65 分，乙组 6 人平均 85 分。合并后平均分是多少？",
    ),
    check: weights,
  },
  {
    id: "R02",
    topic: "conditional",
    problem: excerpt(
      10,
      "D",
      "20 人参加测试，其中 8 人选择走路，走路组有 3 人迟到。从走路组中随机抽 1 人，迟到的概率是多少？",
    ),
    check: probability,
    explanation: "题目限定走路的 8 人作为分母。",
  },
  {
    id: "R03",
    topic: "median",
    problem: excerpt(
      11,
      "D",
      "六笔等候时间依次为 10、3、8、2、11、4 分钟。中位数是多少？",
    ),
    check: { kind: "median", values: [1, 2, 3, 4, 5, 6] },
  },
];
const plan: StudyPlan = {
  title: "统计学四周复习",
  folder: "复习初稿",
  availability: {
    days: 28,
    minutes: 40,
    exceptions: [{ day: 6, minutes: 0 }],
    source: message(1, "每天只有 40 分钟。"),
  },
  topics,
  questions,
  schedule: [
    ...topics.map((topic, index) => ({
      day: index + 1,
      blocks: [
        {
          topic: topic.id,
          minutes: 35,
          activity: "practice" as const,
          detail: topic.focus,
          questions: [questions[index].id],
        },
      ],
    })),
    {
      day: 7,
      blocks: [
        {
          topic: "conditional",
          minutes: 20,
          activity: "retest",
          detail: "自己先算一遍。",
          questions: ["R02"],
        },
      ],
    },
    {
      day: 8,
      blocks: [
        {
          topic: "weights",
          minutes: 30,
          activity: "practice",
          detail: "核对总人数。",
          questions: ["R01"],
        },
      ],
    },
    {
      day: 15,
      blocks: [
        {
          topic: "median",
          minutes: 20,
          activity: "practice",
          detail: "复测偶数项。",
          questions: ["R03"],
        },
      ],
    },
  ],
};
const wrong: StudyRetest = {
  folder: "复测后",
  day: 7,
  attempts: [
    {
      question: "R02",
      answer: "3/20",
      passage: message(2, studyExampleRetest["zh-CN"]),
    },
  ],
};

test("a study plan reads actual workbook cells, checks daily capacity and recalculates sourced answers", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "selfme-study-"));
  const input = {
    cwd,
    manifest: "study.json",
    selectedSources: [source],
    messages: [settings],
    english: false,
    active: () => true,
  };
  const save = (value: unknown) =>
    writeFile(path.join(cwd, input.manifest), JSON.stringify(value));
  try {
    const format = await studyFormat(input);
    assert.ok(
      format.materials.some(
        (material) =>
          "rows" in material &&
          material.rows?.some(
            (row) => row.at === 10 && row.values[1] === "R02",
          ),
      ),
    );
    const overflow = structuredClone(plan);
    overflow.schedule[0].blocks[0].minutes = 41;
    await save(overflow);
    await assert.rejects(verifyStudy(input, false), /超过可用时间/);
    overflow.schedule[0].day = 6;
    overflow.schedule[0].blocks[0].minutes = 5;
    await save(overflow);
    await assert.rejects(verifyStudy(input, false), /超过可用时间/);
    const invented = structuredClone(plan);
    invented.questions[0].problem.quote += "加 5 分";
    await save(invented);
    await assert.rejects(verifyStudy(input, false), /找不到引用/);
    await assert.rejects(access(path.join(cwd, plan.folder)));

    await save(plan);
    const { study } = await verifyStudy(input, false);
    assert.equal(study.authorizedInputs?.length, 1);
    assert.deepEqual(
      study.questions.map(
        (row) => row.answer.kind === "computed" && row.answer.value,
      ),
      ["78", "1/2", "7", "77", "3/8", "6"],
    );
    assert.deepEqual(
      study.questions.slice(0, 3).map((row) => row.initial?.grade),
      ["miss", "miss", "miss"],
    );
    const first = await readFile(path.join(cwd, study.report), "utf8");
    assert.match(
      first,
      /data-study-day="6" data-minutes="0" data-available="0"/u,
    );
    assert.match(
      first,
      /data-study-answer="R02">3 ÷ 8 = <strong>3\/8<\/strong>/u,
    );

    const revision = {
      ...input,
      messages: [settings, studyExampleRetest["zh-CN"]],
      prior: { proof: study, runId: "original" },
    };
    const falseAnswer = structuredClone(wrong);
    falseAnswer.attempts[0].answer = "3/2";
    await save(falseAnswer);
    await assert.rejects(verifyStudy(revision, true), /找不到该作答/);
    await save(wrong);
    const updated = (await verifyStudy(revision, true)).study;
    assert.equal(updated.attempts[0].grade, "miss");
    assert.deepEqual(
      updated.schedule.filter((item) => item.day <= 7),
      study.schedule.filter((item) => item.day <= 7),
    );
    assert.deepEqual(updated.adjustment?.additions, [
      { day: 8, topic: "conditional", minutes: 10 },
    ]);
    assert.equal(updated.adjustment?.previous.report, study.report);
    assert.match(
      await readFile(path.join(cwd, updated.report), "utf8"),
      /data-study-day="8" data-minutes="40" data-available="40"/u,
    );
    assert.equal(await readFile(path.join(cwd, study.report), "utf8"), first);

    const closed = {
      ...study,
      availability: { days: 7, minutes: 40 },
      schedule: study.schedule.filter((item) => item.day <= 7),
    };
    await save({ ...wrong, folder: "无剩余时间" });
    const deferred = (
      await verifyStudy(
        { ...revision, prior: { proof: closed, runId: "earlier" } },
        true,
      )
    ).study;
    assert.deepEqual(deferred.adjustment?.deferred, ["conditional"]);
    assert.deepEqual(deferred.schedule, closed.schedule);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("study answers accept equivalent fractions and preserve open responses for review", () => {
  const answer = computeStudyAnswer("3 out of 8", {
    kind: "ratio",
    numerator: 1,
    denominator: 2,
  });
  assert.equal(gradeStudyAnswer("３／８", answer), "match");
  assert.equal(gradeStudyAnswer("37.5%", answer), "match");
  assert.equal(gradeStudyAnswer("0.375", answer), "match");
  assert.equal(gradeStudyAnswer("0.37", answer), "miss");
  assert.equal(
    gradeStudyAnswer(
      "I would divide the late walkers by everyone who walked.",
      answer,
    ),
    "review",
  );
  assert.equal(gradeStudyAnswer("my essay", { kind: "review" }), "review");
});

test("a study plan can use pasted material and keep a descriptive answer for review", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "selfme-study-text-"));
  const lesson = "Why do businesses distinguish revenue from profit?";
  const manifest: StudyPlan = {
    folder: "Business revision",
    title: "Introduction to business",
    language: "en",
    availability: {
      days: 3,
      minutes: 20,
      start: "2027-02-10",
      exceptions: [{ day: 2, minutes: 0 }],
    },
    topics: [
      {
        id: "revenue",
        name: "Revenue and profit",
        focus: "Explain the role of costs.",
        evidence: [],
      },
    ],
    questions: [
      {
        id: "A",
        topic: "revenue",
        problem: message(1, lesson),
        check: { kind: "review" },
      },
    ],
    schedule: [
      {
        day: 1,
        blocks: [
          {
            topic: "revenue",
            minutes: 15,
            activity: "practice",
            detail: "Write an explanation with a concrete example.",
            questions: ["A"],
          },
        ],
      },
    ],
  };
  const input = {
    cwd,
    selectedSources: [],
    messages: [lesson],
    english: true,
    active: () => true,
    manifest: "plan.json",
  };
  try {
    await writeFile(path.join(cwd, input.manifest), JSON.stringify(manifest));
    const plan = (await verifyStudy(input, false)).study;
    const response =
      "Costs have to be taken into account before working out profit.";
    const retest = {
      ...input,
      manifest: "retest.json",
      messages: [lesson, response],
      prior: { proof: plan, runId: "initial" },
    };
    await writeFile(
      path.join(cwd, retest.manifest),
      JSON.stringify({
        folder: "Reviewed business revision",
        day: 1,
        attempts: [
          { question: "A", answer: response, passage: message(2, response) },
        ],
      }),
    );
    const update = (await verifyStudy(retest, true)).study;
    assert.equal(update.attempts[0].grade, "review");
    assert.deepEqual(update.schedule, plan.schedule);
    assert.match(
      await readFile(path.join(cwd, update.report), "utf8"),
      /Feb 10, 2027/u,
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
