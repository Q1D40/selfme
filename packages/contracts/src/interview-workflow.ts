import { z } from "zod";
import type { WorkbenchWorkflow } from "./workbench-workflow.ts";

const words = (zh: string, en: string) => ({ "zh-CN": zh, en });

export const interviewWorkflow: WorkbenchWorkflow = [
  {
    id: "frame",
    title: words("明确要从访谈里回答什么", "Define the interview question"),
    requires: [],
    check: "review",
    inputs: words(
      "研究问题、受访范围、访谈逐字稿或笔记。",
      "The research question, participant scope, and transcripts or notes.",
    ),
    output: words(
      "明确要回答的问题，按匿名编号区分受访者和各次访谈。",
      "A focused question and separate anonymous participant and interview identifiers.",
    ),
    acceptance: words(
      "同一人的多场访谈沿用同一编号。区分已访谈、材料缺失和不在本次范围的情况。",
      "Keep one identifier across interviews with the same participant. Account for the included, missing, and out-of-scope records.",
    ),
  },
  {
    id: "themes",
    title: words("归纳主题并找反例", "Find themes and counterexamples"),
    requires: ["frame"],
    check: "file",
    inputs: words(
      "已纳入的访谈与要回答的问题。",
      "The included interview records and research question.",
    ),
    output: words(
      "主题、支持和不符合这个主题的经历、各自的原话位置。",
      "Themes, supporting and contrasting experiences, and the location of each quote.",
    ),
    acceptance: words(
      "区分受访者说了什么和我们作出的判断。单人的重复表述保留出处，按人只计一次。",
      "Separate what participants said from interpretation. Keep repeated passages but count a participant once per theme and stance.",
    ),
  },
  {
    id: "report",
    title: words(
      "核查原话并交付分析",
      "Verify quotes and deliver the analysis",
    ),
    requires: ["themes"],
    check: "interview-report",
    inputs: words(
      "归纳的主题、匿名引文、反例及待确认的问题。",
      "The themes, anonymous quotes, counterexamples and unanswered questions.",
    ),
    output: words(
      "可回查原话的主题报告、样本内的人数与引文段数、下一轮的问题。",
      "A report with traceable quotes, participant and passage counts, and follow-up questions.",
    ),
    acceptance: words(
      "每段引文核对实际原文位置。报告单列不同经历、适用范围和没有足够证据的判断。",
      "Check the actual location of each quote. Show contrasting experiences, the scope of each finding and what remains open.",
    ),
  },
];

const key = z
  .string()
  .min(1)
  .max(48)
  .regex(/^[a-z0-9][a-z0-9_-]*$/i);
const wordsUpTo = (size: number) => z.string().trim().min(1).max(size);
const line = z.number().int().min(1).max(100_000);
export const interviewManifestSchema = z
  .object({
    title: wordsUpTo(160),
    question: wordsUpTo(500),
    conclusion: wordsUpTo(1200),
    language: z.enum(["zh-CN", "en"]).optional(),
    report: wordsUpTo(2048),
    sources: z
      .array(
        z
          .object({
            id: key,
            file: wordsUpTo(2048),
            participant: z.string().regex(/^P\d{2,4}$/u),
            range: z
              .tuple([line, line])
              .refine(([first, last]) => first <= last)
              .optional(),
            redact: z.array(wordsUpTo(100)).max(30).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(80),
    themes: z
      .array(
        z
          .object({
            id: key,
            title: wordsUpTo(140),
            finding: wordsUpTo(900),
            scope: wordsUpTo(650),
            quotes: z
              .array(
                z
                  .object({
                    source: key,
                    quote: wordsUpTo(500),
                    line: line.optional(),
                    stance: z.enum(["support", "counter"]),
                  })
                  .strict(),
              )
              .min(1)
              .max(50),
          })
          .strict(),
      )
      .max(18),
    followups: z.array(wordsUpTo(420)).max(16),
    limitations: z.array(wordsUpTo(500)).min(1).max(16),
  })
  .strict();

export type InterviewManifest = z.infer<typeof interviewManifestSchema>;
export type InterviewQuote = {
  id: string;
  participant: string;
  record: number;
  line: number;
  position: "line" | "paragraph";
  stance: "support" | "counter";
  before: string;
  quote: string;
  after: string;
};
export interface InterviewTheme {
  id: string;
  title: string;
  finding: string;
  scope: string;
  supporting: number;
  contrasting: number;
  passages: InterviewQuote[];
}
export interface InterviewReceipt {
  report: string;
  checkedAt: string;
  participants: number;
  records: number;
  excerpts: number;
  themes: InterviewTheme[];
}
