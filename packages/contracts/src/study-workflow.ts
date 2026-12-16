import { z } from "zod";
import type { WorkbenchWorkflow } from "./workbench-workflow.ts";

const words = (zh: string, en: string) => ({ "zh-CN": zh, en });
const text = (limit: number) => z.string().trim().min(1).max(limit);
const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,59}$/u);
const ordinal = z.number().int().min(1).max(100_000);
const day = z.number().int().min(1).max(180);
const minutes = z.number().int().min(1).max(720);
const folder = text(96).refine(
  (value) =>
    !/[\\/:<>|?*"#\x00-\x1f]/u.test(value) &&
    !value.startsWith(".") &&
    !value.endsWith(".") &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(value),
);
const passage = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("file"),
      file: text(2048),
      at: ordinal,
      sheet: text(128).optional(),
      column: z
        .string()
        .regex(/^[A-Z]{1,3}$/u)
        .optional(),
      quote: text(1600),
    })
    .strict(),
  z
    .object({
      kind: z.literal("message"),
      message: ordinal,
      at: ordinal,
      quote: text(1600),
    })
    .strict(),
]);
const answerCheck = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("ratio"),
      numerator: ordinal,
      denominator: ordinal,
    })
    .strict(),
  z
    .object({
      kind: z.literal("weighted-mean"),
      groups: z
        .array(z.object({ weight: ordinal, value: ordinal }).strict())
        .min(2)
        .max(20),
    })
    .strict(),
  z
    .object({
      kind: z.literal("mean"),
      values: z.array(ordinal).min(2).max(60),
    })
    .strict(),
  z
    .object({
      kind: z.literal("median"),
      values: z.array(ordinal).min(2).max(60),
    })
    .strict(),
  z.object({ kind: z.literal("reference"), answer: passage }).strict(),
  z.object({ kind: z.literal("review") }).strict(),
]);
const block = z
  .object({
    topic: id,
    minutes,
    activity: z.enum(["learn", "practice", "review", "retest"]),
    detail: text(240),
    questions: z.array(id).max(12).optional(),
  })
  .strict();

export const studyPlanSchema = z
  .object({
    folder,
    language: z.enum(["zh-CN", "en"]).optional(),
    title: text(140),
    availability: z
      .object({
        days: day,
        minutes,
        start: z.iso.date().optional(),
        exceptions: z
          .array(
            z
              .object({ day, minutes: z.number().int().min(0).max(720) })
              .strict(),
          )
          .max(180)
          .optional(),
        source: passage.optional(),
      })
      .strict(),
    topics: z
      .array(
        z
          .object({
            id,
            name: text(100),
            focus: text(320),
            evidence: z.array(passage).max(12),
          })
          .strict(),
      )
      .min(1)
      .max(40),
    questions: z
      .array(
        z
          .object({
            id,
            topic: id,
            problem: passage,
            attempt: passage.optional(),
            check: answerCheck,
            explanation: text(900).optional(),
          })
          .strict(),
      )
      .max(60),
    schedule: z
      .array(z.object({ day, blocks: z.array(block).min(1).max(12) }).strict())
      .min(1)
      .max(180),
  })
  .strict();
export const studyRetestSchema = z
  .object({
    folder,
    day,
    attempts: z
      .array(z.object({ question: id, passage, answer: text(160) }).strict())
      .min(1)
      .max(32),
  })
  .strict();

export type StudyPlan = z.infer<typeof studyPlanSchema>;
export type StudyRetest = z.infer<typeof studyRetestSchema>;
export type StudyPassage = z.infer<typeof passage>;
export type StudyExcerpt = {
  source: string;
  quote: string;
  at: number;
  unit: "row" | "line" | "paragraph";
  sheet?: string;
  column?: string;
};
export type StudyGrade = "match" | "miss" | "review";
export type StudyQuestion = {
  id: string;
  topic: string;
  problem: StudyExcerpt;
  explanation?: string;
  answer:
    | { kind: "computed"; value: string; calculation: string }
    | { kind: "reference"; value: string; source: StudyExcerpt }
    | { kind: "review" };
  initial?: { excerpt: StudyExcerpt; grade: StudyGrade };
};
export type StudyReceipt = {
  title: string;
  language: "zh-CN" | "en";
  report: string;
  availability: Omit<StudyPlan["availability"], "source"> & {
    source?: StudyExcerpt;
  };
  topics: (Omit<StudyPlan["topics"][number], "evidence"> & {
    evidence: StudyExcerpt[];
  })[];
  questions: StudyQuestion[];
  schedule: StudyPlan["schedule"];
  attempts: {
    question: string;
    day: number;
    answer: string;
    source: StudyExcerpt;
    grade: StudyGrade;
  }[];
  adjustment?: {
    day: number;
    additions: { topic: string; day: number; minutes: number; from?: string }[];
    deferred: string[];
    previous: { report: string; runId: string };
  };
  authorizedInputs?: { path: string; bytes: number; digest: string }[];
};

export const studyWorkflow: WorkbenchWorkflow = [
  {
    id: "goals",
    check: "review",
    requires: [],
    title: words("确定备考范围与时间", "Set the goal and time budget"),
    inputs: words(
      "目标日期、可用时间、错题或课程范围。",
      "Target date, study time, missed questions, or a syllabus.",
    ),
    output: words(
      "复习时长、安排限制和需要优先掌握的知识点。",
      "The study window, constraints, and priority topics.",
    ),
    acceptance: words(
      "明确每天可用多少时间，以及不能学习的日期或时段。",
      "Establish study time per day and any dates or periods when the learner is unavailable.",
    ),
  },
  {
    id: "plan",
    check: "study-plan",
    requires: ["goals"],
    title: words("安排复习与练习", "Schedule review and practice"),
    inputs: words(
      "已确认的时间、错因和优先知识点。",
      "Agreed time, learning gaps, and priority topics.",
    ),
    output: words(
      "按天可执行的复习计划、练习和可展开的题解。",
      "An actionable daily plan with practice and solutions you can reveal.",
    ),
    acceptance: words(
      "每天安排不超过可用时间。计算题复算，引用的答案可回查。",
      "Keep within the available time each day. Recalculate supported answers and cite supplied answers.",
    ),
  },
  {
    id: "retest",
    check: "study-retest",
    requires: ["plan"],
    title: words("按复测结果调整", "Adapt from retest results"),
    inputs: words(
      "已交付的计划和实际复测作答。",
      "The delivered plan and the learner’s actual retest answers.",
    ),
    output: words(
      "作答核对、后续补练和调整前后的计划。",
      "Retest feedback, follow-up practice, and both versions of the plan.",
    ),
    acceptance: words(
      "复测答错时为相应知识点安排补练。保留已过日期的安排并重新核对可用时间。",
      "Add targeted review after missed answers, preserve elapsed days, and recheck the time budget.",
    ),
  },
];
