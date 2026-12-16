import { z } from "zod";
import type { WorkbenchWorkflow } from "./workbench-workflow.ts";

const words = (zh: string, en: string) => ({ "zh-CN": zh, en });

export const campaignWorkflow: WorkbenchWorkflow = [
  {
    id: "brief",
    title: words("确认活动信息", "Establish the campaign facts"),
    check: "review",
    requires: [],
    inputs: words(
      "活动简报、面向的人群、希望读者完成的动作。",
      "The event brief, intended readers, and action they should take.",
    ),
    output: words(
      "从原始材料整理已确认的信息和待定项，保留出处。",
      "A sourced set of confirmed facts and a short list of open points.",
    ),
    acceptance: words(
      "时间、费用、资格、可用名额和报名方式以材料为准。只有影响写稿的疑点才需要追问。",
      "Use the brief for dates, price, eligibility, capacity and signup. Ask only about gaps that affect the requested copy.",
    ),
  },
  {
    id: "copy",
    title: words("按渠道撰稿", "Write for each channel"),
    check: "file",
    requires: ["brief"],
    inputs: words(
      "共用的活动信息、预期语气、渠道和受众。",
      "Shared event facts, tone, channels and audiences.",
    ),
    output: words(
      "按委托编写报名页、邮件、社交帖等稿件，明确读者下一步。",
      "Draft the requested landing page, email, social posts, or other copy, with a clear reader action.",
    ),
    acceptance: words(
      "各渠道按场景写作，活动事实来自同一份信息。宣传承诺与未知事项分开处理。",
      "Write for each channel while drawing facts from the same brief. Keep unconfirmed points separate from claims.",
    ),
  },
  {
    id: "handoff",
    title: words("核对待发布稿和排期", "Check the drafts and schedule"),
    check: "campaign-delivery",
    requires: ["copy"],
    inputs: words(
      "各渠道的稿件、对应的排期和活动信息出处。",
      "Channel drafts, planned publication times, and sources for event facts.",
    ),
    output: words(
      "可编辑的 Word 稿和委托需要的排期表，附仍待确认的事项。",
      "Editable Word copy and a publishing schedule when requested, with open points for review.",
    ),
    acceptance: words(
      "读回实际稿件和排期，核对所引用的活动信息、稿件与排期的对应关系。",
      "Read the actual documents and check their shared facts and the draft referenced by each schedule entry.",
    ),
  },
  {
    id: "change",
    title: words("活动变更后更新稿件", "Update after a campaign change"),
    check: "campaign-update",
    requires: ["handoff"],
    inputs: words(
      "上次交付、最新消息或简报、需要调整的渠道。",
      "The previous handoff, the latest brief or message, and requested channel changes.",
    ),
    output: words(
      "新一版待发布稿和排期，可查看改了什么和上次稿件。",
      "A new set of drafts and schedule, with the changes and access to the previous copy.",
    ),
    acceptance: words(
      "从新依据更新共用事实，复核受影响的渠道和排期，保留原稿和无关内容。",
      "Apply sourced changes to the shared facts, check the affected channels and timing, and preserve the previous files and unrelated copy.",
    ),
  },
];

const id = z
  .string()
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/);
const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n\t\u0000-\u001f]+$/u);
const body = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f]+$/u);

export const campaignManifestSchema = z
  .object({
    title: line(160),
    folder: line(80)
      .regex(/^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u)
      .refine((name) => !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)),
    language: z.enum(["zh-CN", "en"]).optional(),
    facts: z
      .array(
        z
          .object({
            id,
            label: line(80),
            value: line(400),
            source: z
              .object({ file: line(2048).optional(), quote: body(800) })
              .strict(),
          })
          .strict(),
      )
      .min(1)
      .max(40),
    drafts: z
      .array(
        z
          .object({
            id,
            channel: line(100),
            headline: line(500),
            body: body(8000),
            action: line(1000).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(16),
    schedule: z
      .array(
        z
          .object({ id, draft: id, when: line(500), action: line(1000) })
          .strict(),
      )
      .max(48)
      .optional(),
    outstanding: z.array(line(300)).max(20).optional(),
  })
  .strict();

export type CampaignManifest = z.infer<typeof campaignManifestSchema>;
export type CampaignFact = CampaignManifest["facts"][number];
export interface CampaignReceipt {
  checkedAt: string;
  document: string;
  schedule?: string;
  facts: CampaignFact[];
  drafts: { id: string; channel: string; headline: string; digest: string }[];
  scheduled: { id: string; digest: string }[];
  outstanding: string[];
  changes: {
    facts: { id: string; label: string; before?: string; after?: string }[];
    channels: string[];
    schedule: boolean;
  };
  previous?: { document: string; schedule?: string; runId: string };
}
