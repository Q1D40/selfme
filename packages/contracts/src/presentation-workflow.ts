import { z } from "zod";
import type { WorkbenchWorkflow } from "./workbench-workflow.ts";

const filename = z.string().trim().min(1).max(2048);
const index = z.number().int().min(1).max(120);
const phrase = z.string().trim().min(2).max(160);
const source = z
  .object({
    slide: index,
    title: z.string().trim().min(1).max(160),
    location: z.string().trim().min(1).max(250),
    file: filename.optional(),
    excerpt: z.string().trim().min(2).max(240).optional(),
  })
  .strict();

export const presentationDeliverySchema = z
  .object({
    deck: filename,
    previewPdf: filename.optional(),
    requireNotes: z.boolean(),
    textEdit: z
      .object({ slide: index, before: phrase, after: phrase })
      .strict()
      .refine(
        (edit) => edit.before !== edit.after,
        "Use a different value for the edit.",
      ),
    chartEdit: z
      .object({
        slide: index,
        chart: index,
        series: index,
        values: z
          .array(
            z
              .object({
                point: index,
                before: z.number().finite(),
                after: z.number().finite(),
              })
              .strict()
              .refine(
                (edit) => edit.before !== edit.after,
                "Use a different value for the edit.",
              ),
          )
          .min(1)
          .max(4),
      })
      .strict()
      .refine(
        (edit) =>
          new Set(edit.values.map((value) => value.point)).size ===
          edit.values.length,
        "Select each chart point only once.",
      )
      .optional(),
    sources: z.array(source).max(80).optional(),
  })
  .strict();

export interface PresentationReceipt {
  deck: string;
  previewPdf?: string;
  rendered: number;
  textEditSlide: number;
  chartEdit?: { slide: number; points: number };
  slides: {
    number: number;
    title: string;
    notes: string;
    sources: Omit<z.infer<typeof source>, "slide" | "excerpt">[];
  }[];
}

export const presentationWorkflow = [
  {
    id: "brief",
    check: "review",
    requires: [],
    title: {
      "zh-CN": "明确听众与汇报目标",
      en: "Define the audience and purpose",
    },
    inputs: {
      "zh-CN": "主题、听众、演讲时长、现有材料或模板。",
      en: "Topic, audience, speaking time, existing materials or a template.",
    },
    output: {
      "zh-CN": "汇报希望促成的判断，以及需要保留的内容和约束。",
      en: "The decision or understanding the talk should support, and any constraints.",
    },
    acceptance: {
      "zh-CN": "明确听众要了解或决定什么，哪些事实仍待确认。",
      en: "Identify what the audience needs to understand or decide and what is still uncertain.",
    },
  },
  {
    id: "story",
    check: "review",
    requires: ["brief"],
    title: {
      "zh-CN": "组织论点与逐页内容",
      en: "Plan the story slide by slide",
    },
    inputs: {
      "zh-CN": "汇报目标、数据和原始资料。",
      en: "The purpose, figures and source material.",
    },
    output: {
      "zh-CN": "逐页要讲的内容、图表证据和时长安排。",
      en: "Slide messages, supporting exhibits and timing.",
    },
    acceptance: {
      "zh-CN": "关键结论能回到出处，预算、比例和趋势按原表复算。",
      en: "Trace key claims to their sources and reconcile budgets, ratios and trends with the original data.",
    },
  },
  {
    id: "deck",
    check: "file",
    requires: ["story"],
    title: {
      "zh-CN": "制作可编辑的演示文稿",
      en: "Build the editable presentation",
    },
    inputs: {
      "zh-CN": "逐页内容、数据、已有版式或母版。",
      en: "The slide plan, data, and any existing layout or master.",
    },
    output: {
      "zh-CN": "可编辑的 PPTX、图表数据和演讲者备注。",
      en: "An editable PPTX, chart data and speaker notes.",
    },
    acceptance: {
      "zh-CN": "正文和数据图表可分别编辑。备注提供讲述提示和数据出处。",
      en: "Text and data charts can be edited. Notes give the speaker cues and identify the sources.",
    },
  },
  {
    id: "handoff",
    check: "presentation-delivery",
    requires: ["deck"],
    title: { "zh-CN": "逐页核对并交付", en: "Check every slide and hand off" },
    inputs: {
      "zh-CN": "最终源稿、放映预览和需要试改的内容。",
      en: "The final source, the viewing copy and representative edits to try.",
    },
    output: {
      "zh-CN": "可打开的源稿、预览、备注和已核对的页数。",
      en: "The source, preview, notes and the observed slide count.",
    },
    acceptance: {
      "zh-CN":
        "逐页检查字形、换行、遮挡和图表。在副本中试改正文和代表性图表数据，再打开核对。",
      en: "Inspect glyphs, line breaks, overlap and charts on every slide. Edit representative text and chart data on a copy and reopen it.",
    },
  },
] satisfies WorkbenchWorkflow;
