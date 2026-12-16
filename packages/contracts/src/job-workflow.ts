import { z } from "zod";
import type { WorkbenchWorkflow } from "./workbench-workflow.ts";

const words = (zh: string, en: string) => ({ "zh-CN": zh, en });
const key = z.string().regex(/^[a-z][a-z0-9_-]{0,59}$/);
const text = (limit: number) => z.string().trim().min(1).max(limit);
const line = z.number().int().min(1).max(100_000);
const reference = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("file"), file: text(2048) }).strict(),
  z.object({ kind: z.literal("message"), message: line }).strict(),
]);
const passage = z.object({ source: key, at: line, quote: text(600) }).strict();
const statements = z.array(key).min(1).max(4);

export const jobSourceReferenceSchema = reference;
export const jobManifestSchema = z
  .object({
    folder: text(96).refine(
      (value) =>
        !/[\\/:<>|?*"#\x00-\x1f]/u.test(value) &&
        !value.startsWith(".") &&
        !value.endsWith(".") &&
        !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(value),
    ),
    language: z.enum(["zh-CN", "en"]).optional(),
    sources: z
      .array(
        z
          .object({
            id: key,
            type: z.enum(["role", "experience"]),
            reference,
            range: z.tuple([line, line]).optional(),
          })
          .strict(),
      )
      .min(2)
      .max(16),
    role: passage,
    experience: z
      .array(z.object({ id: key, passage }).strict())
      .min(1)
      .max(32),
    requirements: z
      .array(
        z
          .object({
            id: key,
            passage,
            coverage: z.enum(["supported", "partial", "unconfirmed"]),
            experience: z.array(key).max(8),
          })
          .strict(),
      )
      .min(1)
      .max(16),
    resume: z
      .array(z.object({ requirement: key, experience: statements }).strict())
      .max(18)
      .optional(),
    interview: z
      .array(
        z
          .object({
            requirement: key,
            situation: z.array(key).max(3),
            actions: statements,
            outcome: z.array(key).max(3),
          })
          .strict(),
      )
      .max(8)
      .optional(),
    cover: z
      .object({ experience: z.array(key).min(1).max(8) })
      .strict()
      .optional(),
    pending: z
      .array(
        z.object({ detail: text(320), passage: passage.optional() }).strict(),
      )
      .max(16),
  })
  .strict()
  .refine(
    (value) =>
      !!(value.resume?.length || value.interview?.length || value.cover),
    {
      message:
        "Include the résumé, interview, or letter material the user requested.",
    },
  );

export type JobSourceReference = z.infer<typeof reference>;
export type JobManifest = z.infer<typeof jobManifestSchema>;
export type JobPassage = {
  source: string;
  at: number;
  unit: "line" | "paragraph";
  quote: string;
};
export type JobApplicationReceipt = {
  role: string;
  opening: JobPassage;
  requirements: {
    id: string;
    passage: JobPassage;
    coverage: JobManifest["requirements"][number]["coverage"];
    experience: string[];
  }[];
  experience: { id: string; passage: JobPassage }[];
  materials: {
    kind: "resume" | "interview" | "cover";
    file: string;
    sections: { title: string; experience: string[] }[];
  }[];
  pending: { detail: string; passage?: JobPassage }[];
  authorizedInputs?: { path: string; bytes: number; digest: string }[];
};

export const jobWorkflow: WorkbenchWorkflow = [
  {
    id: "role",
    check: "review",
    requires: [],
    title: words("核对目标岗位", "Read the target role"),
    inputs: words(
      "职位描述和希望准备的材料。",
      "The job description and the materials you want to prepare.",
    ),
    output: words(
      "岗位原文中的关键要求及本次交付范围。",
      "Key requirements from the vacancy and the scope of the requested materials.",
    ),
    acceptance: words(
      "岗位要求能回到原文。确定需要简历要点、求职信或面试案例中的哪几项。",
      "Trace requirements to the vacancy and identify the requested résumé, letter, or interview material.",
    ),
  },
  {
    id: "match",
    check: "file",
    requires: ["role"],
    title: words("匹配已有经历", "Match existing experience"),
    inputs: words(
      "岗位要求、现有简历、项目记录或用户提供的经历。",
      "The requirements, résumé, project notes, or experience supplied by the user.",
    ),
    output: words(
      "岗位与经历的对应关系、可引用的原话及待本人确认的信息。",
      "A role-to-experience mapping with source passages and questions for the applicant.",
    ),
    acceptance: words(
      "保留实际分工和结果。待确认的信息单独记录，可用的定性经历继续用于起稿。",
      "Preserve actual responsibility and outcomes. Keep pending facts with the review and use supported qualitative experience in the drafts.",
    ),
  },
  {
    id: "delivery",
    check: "job-delivery",
    requires: ["match"],
    title: words(
      "生成并核对求职材料",
      "Generate and check the application materials",
    ),
    inputs: words(
      "岗位与经历的对应关系、确认可写入的经历及所需稿件。",
      "The role mapping, sourced experience, and requested documents.",
    ),
    output: words(
      "可编辑 Word 稿件，以及原话出处和待本人确认的记录。",
      "Editable Word drafts, source passages, and applicant confirmation items.",
    ),
    acceptance: words(
      "逐条读回 Word 正文与经历原话。简历要点和案例可回查文件与段落或行号，待确认的数字与结果留在核对记录。",
      "Read back the Word drafts and trace each claim to its file and paragraph or line. Pending figures and outcomes stay in the review.",
    ),
  },
];
