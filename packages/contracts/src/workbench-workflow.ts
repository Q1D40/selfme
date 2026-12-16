import { z } from "zod";
import type { TripBaseline, TripDocument } from "./travel-workflow.ts";
import {
  comparisonInputSchema,
  type ComparisonDocument,
} from "./comparison-workflow.ts";
import {
  prototypeCasesSchema,
  type PrototypeReceipt,
} from "./prototype-workflow.ts";
import type { BrandReceipt } from "./brand-workflow.ts";
import type { PresentationReceipt } from "./presentation-workflow.ts";
import type { ManualReceipt } from "./manual-workflow.ts";
import type { CampaignReceipt } from "./campaign-workflow.ts";
import type { InterviewReceipt } from "./interview-workflow.ts";
import type { BusinessReceipt } from "./business-workflow.ts";
import type { AppCheckReceipt } from "./app-workflow.ts";
import {
  jobSourceReferenceSchema,
  type JobApplicationReceipt,
} from "./job-workflow.ts";
import type { StudyReceipt } from "./study-workflow.ts";

const key = z
  .string()
  .max(80)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
  .refine((id) => !Object.hasOwn(Object.prototype, id));
const text = (limit: number) =>
  z
    .object({
      "zh-CN": z.string().trim().min(1).max(limit),
      en: z.string().trim().min(1).max(limit),
    })
    .strict();
export const workflowChecks = [
  "review",
  "file",
  "quote",
  "word",
  "run",
  "tender",
  "covered-quote",
  "bid-document",
  "release-evidence",
  "behavior-match",
  "trip-plan",
  "trip-change",
  "comparison",
  "comparison-update",
  "prototype-test",
  "brand-delivery",
  "presentation-delivery",
  "manual-delivery",
  "manual-update",
  "campaign-delivery",
  "campaign-update",
  "interview-report",
  "business-report",
  "business-update",
  "app-walkthrough",
  "api-integration",
  "job-delivery",
  "study-plan",
  "study-retest",
] as const;
export type WorkflowCheck = (typeof workflowChecks)[number];
export const workflowCheckLabels: Record<WorkflowCheck, string> = {
  comparison: "差异与出处核对",
  "comparison-update": "对照变更核对",
  "prototype-test": "原型操作实测",
  "app-walkthrough": "应用启动与操作实测",
  "api-integration": "API 请求与页面实测",
  "job-delivery": "经历出处与求职文档核对",
  "study-plan": "复习时长与题目核对",
  "study-retest": "复测作答与补练核对",
  "brand-delivery": "标志源稿与用稿核验",
  "presentation-delivery": "演示文稿逐页核验",
  "manual-delivery": "手册操作与截图核对",
  "manual-update": "手册版本变更核对",
  "campaign-delivery": "活动稿件与排期核对",
  "campaign-update": "活动变更核对",
  "interview-report": "访谈引文与人数核对",
  "business-report": "毛利拆解与对账",
  "business-update": "毛利修正复算",
  "trip-plan": "行程可行性核对",
  "trip-change": "行程变更核对",
  "release-evidence": "用 REA 核对原件",
  "behavior-match": "新旧行为对照",
  tender: "招标范围核对",
  "covered-quote": "报价覆盖核对",
  "bid-document": "响应与交付核对",
  review: "依据复核",
  file: "文件读回",
  quote: "报价复算",
  word: "Word 正文核验",
  run: "运行结果核验",
};
// Both the card and the agent receive the same descriptions of the executable checks.
export const workflowCheckRules: Record<
  WorkflowCheck,
  { "zh-CN": string; en: string }
> = {
  comparison: {
    "zh-CN":
      "逐项检查覆盖范围、原文出处和操作记录，按注明的席位与计费规则复算金额。",
    en: "Check coverage, original passages and observations. Recalculate costs from the stated billing terms.",
  },
  "comparison-update": {
    "zh-CN":
      "保留上次核对结果，只替换受影响的项目。对新增候选补齐相同的比较项。",
    en: "Keep the last accepted comparison and replace affected findings. Cover the same criteria for new candidates.",
  },
  "prototype-test": {
    "zh-CN":
      "从已登记的本地网页原型逐条操作，独立检查可见结果和表单值。记录所测文件版本，文件变化后需要重新核对。",
    en: "Exercise each case in the local web prototype and check visible outcomes and form values. Record the tested files and flag changes for review.",
  },
  "app-walkthrough": {
    "zh-CN":
      "从交付源码副本启动本地服务，在隔离浏览器中实际操作。需要保留数据时重新启动服务并在新会话回查。记录运行环境和所测文件版本。",
    en: "Start the local service from a clean copy of the delivered source and exercise it in an isolated browser. When data must persist, restart the service and check it in a new session. Record the environment and source version.",
  },
  "api-integration": {
    "zh-CN":
      "从源码副本启动应用。在独立 HTTP 测试服务上逐项观察请求及响应，并从浏览器核对页面反馈。保留接口版本、环境和实测依据。",
    en: "Start the app from a clean copy. Observe requests and outcomes on an independent HTTP test service and verify the corresponding UI feedback in the browser. Record the API version, environment, and evidence.",
  },
  "job-delivery": {
    "zh-CN":
      "按段落、行号或用户消息读回岗位要求与本人经历。用确认的经历生成可编辑 Word 并核对正文。待确认的信息保留在核对记录。",
    en: "Read the vacancy and experience at the referenced paragraph, line, or message. Generate editable Word material from checked statements and read it back. Keep pending claims in the review.",
  },
  "study-plan": {
    "zh-CN":
      "按每天可用时间核对计划，读回错题原文并复算支持的计算题。引用的答案保留出处。",
    en: "Check the daily time budget, read the original questions, and recalculate supported numeric answers. Preserve references for supplied answers.",
  },
  "study-retest": {
    "zh-CN": "从本轮作答读回复测结果，答错时安排补练，核对续排后的每日用时。",
    en: "Read the actual retest answer, add review for missed topics, and check time limits after rescheduling.",
  },
  "brand-delivery": {
    "zh-CN":
      "读回对照所引用的源文件，实际渲染彩色、单色和小尺寸标志，用副本核对源图能否改色。记录文件版本。",
    en: "Read the sources referenced by the comparison, render the color, one-ink and compact marks, and try recoloring a copy of the source. Record the checked files.",
  },
  "presentation-delivery": {
    "zh-CN":
      "读回真实备注，逐页渲染。将正文和图表数据的改动写入临时副本，重新打开并核对画面。",
    en: "Read native notes and render every slide. Change text and chart data in temporary copies, then reopen them and check the rendered results.",
  },
  "manual-delivery": {
    "zh-CN":
      "从用户提供的公开网页或本地测试页按步骤操作，核对界面用词和实际反馈，再截取画面生成手册。",
    en: "Follow the steps on the user's public page or local test build. Verify labels and outcomes, then capture the screens and generate the guide.",
  },
  "manual-update": {
    "zh-CN":
      "走查新版本，对照已核对的旧版，定位改动的步骤、控件和配图。保留上一版手册。",
    en: "Run the new version against the previous verified guide. Locate affected steps, controls and pictures while preserving the previous guide.",
  },
  "campaign-delivery": {
    "zh-CN":
      "核对活动事实的原文，生成各渠道 Word 稿和排期，并读回这两份可编辑文件。",
    en: "Check event facts against their sources, then generate and read back the editable drafts and requested schedule.",
  },
  "campaign-update": {
    "zh-CN": "按新消息更新活动事实，查出受影响的稿件和排期，保留原版。",
    en: "Use the new source to update shared facts, identify the affected drafts and schedule, and retain the previous files.",
  },
  "interview-report": {
    "zh-CN":
      "读回原话及所在位置。同一个人在每个主题中的支持人数和不同经历人数分别去重，保留可回查的不同引文。",
    en: "Locate quotes in the source. Deduplicate participants separately for supporting and contrasting experiences, keeping distinct passages reviewable.",
  },
  "business-report": {
    "zh-CN":
      "读回销售、退货和结转成本，核对门店及商品。各项影响与明示的差额对回毛利变化，生成可查原表的报告和对账表。",
    en: "Read sales, returns and recognized unit costs. Reconcile store and product results and tie the explained factors and remainder to the change in gross profit.",
  },
  "business-update": {
    "zh-CN":
      "用新版原表或用户确认的单位成本复算，保留前一版并列出被影响的数字。",
    en: "Recalculate with the updated file or user-supplied unit cost. Preserve the previous version and show which figures changed.",
  },
  "trip-plan": {
    "zh-CN":
      "从出行要求和逐日方案分别读回预订、休息、开放时段和交通余量，复算各币种费用，列出待确认项。",
    en: "Read commitments separately from the proposed schedule. Check breaks, hours and connections, reconcile each currency and show unresolved facts.",
  },
  "trip-change": {
    "zh-CN":
      "重新核对新版，并对照上次通过的行程或用户带来的原稿。超出约定时段、擅改预订或仍安排已关闭地点时，指出冲突。",
    en: "Check the revision against the last accepted or supplied itinerary. Flag changes outside the agreed window, changed reservations and visits to closed venues.",
  },
  "release-evidence": {
    "zh-CN":
      "核对发布原件的文件指纹。解释编译后的函数时，保留函数名或地址和支持结论的伪代码。",
    en: "Match the original file fingerprint. For compiled behavior, retain the function name or address and the pseudocode supporting the finding.",
  },
  "behavior-match": {
    "zh-CN":
      "用相同输入分别操作原版和新版，保留各自输出。逐项核对结果，有意改变的行为另与约定的预期核对。",
    en: "Exercise both versions with identical inputs and retain separate outputs. Compare each pair. Check intentional changes against their agreed expectations.",
  },
  tender: {
    "zh-CN":
      "从招标文件及有效变更整理本标段要求。核对范围索引与原始文件，保留条款、原文和文件版本，扫描件保留页码供查验。",
    en: "Read the lot scope against the tender and amendments. Keep source passages, locations and file versions; retain page references for visual checks.",
  },
  "covered-quote": {
    "zh-CN":
      "按已记录的采购范围检查漏报、重复项、数量与单位，再复算明细、核对投标函。折扣等特殊计价另行注明依据和人工核对事项。",
    en: "Check coverage, quantity and units against the accepted lot before reconciling line amounts and the bid letter. Identify special pricing and its separate review.",
  },
  "bid-document": {
    "zh-CN":
      "按有效条款逐项读回最终响应及所在文件，核对已复算总价。单列缺件、偏差和需要人工确认的签署或版式。",
    en: "Read each response in the final files against the accepted requirements and verified price. List missing evidence, deviations and outstanding signature or layout reviews.",
  },
  run: {
    "zh-CN":
      "在隔离环境连续交谈，核对实际工具动作、回答和场景结果，保留所测文件版本。单条用例可以指定必需动作。",
    en: "Exercise conversations in an isolated environment and check actions, replies and resulting state. Single-turn cases can require a specific action sequence.",
  },
  review: {
    "zh-CN": "记录专业判断、具体结论和出处，供人回查。",
    en: "Record the professional judgment, finding and source for review.",
  },
  file: {
    "zh-CN": "SelfMe 读回工作目录内的非空成果文件并记录文件指纹。",
    en: "SelfMe reads a nonempty deliverable in the working folder and records its fingerprint.",
  },
  word: {
    "zh-CN":
      "SelfMe 打开 .docx 正文，核对所引原文和已复算的前置报价，并记录文件指纹。",
    en: "SelfMe opens the .docx body, checks the quoted passage and any verified prerequisite price, and records its fingerprint.",
  },
  quote: {
    "zh-CN":
      "SelfMe 读取报价明细 CSV（项目、数量、单价、金额），每行按数量乘单价四舍五入到分，再与投标函中的总报价核对。助手可从原表整理明细，特殊计价规则可在副本中改用依据复核。",
    en: "SelfMe reads a CSV price schedule (item, quantity, unit price, amount), rounds each line to cents and matches the sum to the bid total in the letter. The assistant can prepare the CSV from the source. For different pricing rules, choose source review in a copy.",
  },
};
export const workflowModes = ["adaptive", "whole"] as const;
export type WorkflowMode = (typeof workflowModes)[number];
export const workflowModeLabels: Record<WorkflowMode, string> = {
  adaptive: "按任务选择步骤",
  whole: "执行完整流程",
};
export const workflowPolicy = {
  adaptive: {
    "zh-CN": "可从头制作、接手已有成果，或只做所需的步骤。",
    en: "Start from scratch, take over existing work, or carry out only the stages requested.",
  },
  whole: {
    "zh-CN":
      "每项任务都走完整流程。已有成果可以直接核对，材料不足的步骤标为待补。",
    en: "Each task includes every stage. Existing work can supply evidence. Stages missing inputs remain open.",
  },
};
export const workflowSchema = z
  .array(
    z
      .object({
        id: key,
        title: text(100),
        inputs: text(1200),
        output: text(1200),
        acceptance: text(1600),
        requires: z.array(key).max(24),
        check: z.enum(workflowChecks),
        runPolicy: z.enum(["observed", "passed"]).optional(),
      })
      .strict(),
  )
  .max(24)
  .superRefine((steps, ctx) => {
    const earlier = new Set<string>();
    for (const [i, step] of steps.entries()) {
      if (
        earlier.has(step.id) ||
        new Set(step.requires).size !== step.requires.length ||
        step.requires.some((id) => !earlier.has(id))
      )
        ctx.addIssue({
          code: "custom",
          message: "步骤必须有独立标识，前置步骤必须位于当前步骤之前。",
          path: [i, "requires"],
        });
      earlier.add(step.id);
    }
  });
export type WorkbenchWorkflow = z.infer<typeof workflowSchema>;
export type WorkflowStep = WorkbenchWorkflow[number];
export function describeWorkflow(
  flow: WorkbenchWorkflow,
  locale: "zh-CN" | "en",
) {
  return flow.map((step) => ({
    id: step.id,
    title: step.title[locale],
    inputs: step.inputs[locale],
    output: step.output[locale],
    acceptance: step.acceptance[locale],
    requires: step.requires,
    check: step.check,
    rule: workflowCheckRules[step.check][locale],
    ...(step.check === "release-evidence" && {
      analysisTool: "REA",
      localFallback: "selfme_release_analysis",
    }),
    ...(step.check === "run" && { runPolicy: step.runPolicy ?? "passed" }),
  }));
}
export type WorkflowStatus =
  "working" | "blocked" | "done" | "stale" | "needs-fix";
export const workflowStatuses: Record<WorkflowStatus, string> = {
  working: "进行中",
  blocked: "待补材料",
  done: "已完成",
  stale: "待重新核对",
  "needs-fix": "待修正",
};
export interface WorkflowEvidence {
  path: string;
  digest: string;
  bytes: number;
}
export interface WorkflowEvaluation {
  id: string;
  report: string;
  passed: number;
  failed: number;
  unrun: number;
  cases: {
    id: string;
    fingerprint: string;
    observation?: {
      input: string;
      expected: string[];
      outcome?: string;
      reply?: string;
      turns?: {
        input: string;
        reply?: string;
        outcome?: string;
        tools: string[];
        state: string;
        expectedState?: string;
        reasons: string[];
      }[];
      state: "passed" | "failed" | "unrun";
      reasons: string[];
      tools: string[];
      exchanges?: { name: string; args: string; result: string }[];
    };
  }[];
}
export interface WorkflowRecord {
  comparison?: ComparisonDocument;
  comparisonAcceptedAt?: string;
  trip?: TripDocument;
  prototype?: PrototypeReceipt;
  app?: AppCheckReceipt;
  jobApplication?: JobApplicationReceipt;
  study?: StudyReceipt;
  appCheckPending?: boolean;
  brand?: BrandReceipt;
  presentation?: PresentationReceipt;
  manual?: ManualReceipt;
  campaign?: CampaignReceipt;
  interview?: InterviewReceipt;
  business?: BusinessReceipt;
  state: WorkflowStatus;
  note: string;
  source: string;
  files: WorkflowEvidence[];
  verificationError?: string;
  releaseDigests?: string[];
  functions?: {
    file: string;
    report: string;
    procedure: string;
    provider: string;
    excerpt: string;
    partial: boolean;
  }[];
  recheck?: { file: string } | { dependency: string };
  verified?: string;
  quoteTotal?: string;
  bidBasis?: string;
  outstanding?: string[];
  evaluation?: WorkflowEvaluation;
  runId: string;
  updatedAt: string;
}
export interface WorkbenchAssignment {
  tripBaseline?: TripBaseline;
  id: string;
  conversationId: string;
  projectId: string;
  epoch: number;
  workbenchId: string;
  releaseEvidence?: "function";
  title: string;
  workflow: WorkbenchWorkflow;
  workflowMode?: WorkflowMode;
  scope: string[];
  records: Record<string, WorkflowRecord>;
  revision: number;
  createdAt: string;
  updatedAt: string;
  createdRunId: string;
  createdTurnId?: string;
  scopeReason?: string;
}
const scope = z
  .array(key)
  .min(1)
  .max(24)
  .refine((ids) => new Set(ids).size === ids.length);
export const workflowCallSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("study_format") }).strict(),
  z
    .object({
      action: z.literal("study_read"),
      file: z.string().trim().min(1).max(2048).optional(),
      sheet: z.string().trim().min(1).max(128).optional(),
      message: z.number().int().min(1).max(100_000).optional(),
      from: z.number().int().min(1).max(100_000).optional(),
      limit: z.number().int().min(1).max(80).optional(),
    })
    .strict()
    .refine(
      (value) =>
        !!value.file !== !!value.message && (!value.sheet || !!value.file),
    ),
  z.object({ action: z.literal("job_format") }).strict(),
  z
    .object({
      action: z.literal("job_read"),
      reference: jobSourceReferenceSchema,
      from: z.number().int().min(1).max(100_000).optional(),
      limit: z.number().int().min(1).max(160).optional(),
    })
    .strict(),
  z.object({ action: z.literal("app_format") }).strict(),
  z.object({ action: z.literal("api_format") }).strict(),
  z
    .object({
      action: z.literal("prepare_app"),
      assignmentId: z.string().uuid(),
      revision: z.number().int().positive(),
      stepId: key,
      manifest: z.string().trim().min(1).max(2048),
      source: z.string().trim().min(1).max(1200),
      note: z.string().trim().min(1).max(1600),
    })
    .strict(),
  z.object({ action: z.literal("comparison_format") }).strict(),
  z.object({ action: z.literal("trip_format") }).strict(),
  z.object({ action: z.literal("brand_format") }).strict(),
  z.object({ action: z.literal("presentation_format") }).strict(),
  z.object({ action: z.literal("manual_format") }).strict(),
  z.object({ action: z.literal("campaign_format") }).strict(),
  z.object({ action: z.literal("interview_format") }).strict(),
  z
    .object({
      action: z.literal("interview_read"),
      file: z.string().trim().min(1).max(2048),
      from: z.number().int().min(1).max(100_000).optional(),
      limit: z.number().int().min(1).max(250).optional(),
    })
    .strict(),
  z.object({ action: z.literal("business_format") }).strict(),
  z
    .object({
      action: z.literal("business_read"),
      file: z.string().trim().min(1).max(2048),
      sheet: z.string().trim().min(1).max(31).optional(),
      from: z.number().int().min(1).max(1_048_576).optional(),
      limit: z.number().int().min(1).max(80).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("prepare_inspection"),
      assignmentId: z.string().uuid(),
      revision: z.number().int().positive(),
      stepId: key,
      artifact: z.string().trim().min(1).max(2048),
      report: z.string().trim().min(1).max(2048),
    })
    .strict(),
  z.object({ action: z.literal("list") }).strict(),
  z
    .object({
      action: z.literal("start"),
      title: z.string().trim().min(1).max(180),
      steps: scope,
      releaseEvidence: z.literal("function").optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("scope"),
      assignmentId: z.string().uuid(),
      revision: z.number().int().positive(),
      steps: scope,
      reason: z.string().trim().min(1).max(800),
    })
    .strict(),
  z
    .object({
      action: z.literal("prepare_run"),
      assignmentId: z.string().uuid(),
      revision: z.number().int().positive(),
      stepId: key,
      suite: z.string().trim().min(1).max(2048),
      targetFiles: z.array(z.string().trim().min(1).max(2048)).min(1).max(24),
    })
    .strict(),
  z
    .object({
      action: z.literal("test_prototype"),
      assignmentId: z.string().uuid(),
      revision: z.number().int().positive(),
      stepId: key,
      artifact: z.string().trim().min(1).max(2048),
      targetFiles: z
        .array(z.string().trim().min(1).max(2048))
        .max(24)
        .optional(),
      prototypeCases: prototypeCasesSchema,
      source: z.string().trim().min(1).max(1200),
      note: z.string().trim().min(1).max(1600),
    })
    .strict(),
  z
    .object({
      action: z.literal("record"),
      assignmentId: z.string().uuid(),
      revision: z.number().int().positive(),
      stepId: key,
      state: z.enum(["working", "blocked", "done", "stale"]),
      note: z.string().trim().min(1).max(1600),
      source: z.string().trim().max(1200).optional(),
      files: z.array(z.string().trim().min(1).max(2048)).max(8).optional(),
      quote: z.string().trim().min(2).max(500).optional(),
      procedure: z.string().trim().min(1).max(500).optional(),
      evaluationId: z.string().uuid().optional(),
      comparison: comparisonInputSchema.optional(),
    })
    .strict(),
]);
export type WorkflowCall = z.infer<typeof workflowCallSchema>;

/** Reopening an upstream result makes every previously accepted dependent result reviewable again. */
export function reviseWorkflowRecord(
  assignment: WorkbenchAssignment,
  stepId: string,
  record: WorkflowRecord,
) {
  const records = { ...assignment.records, [stepId]: record };
  const affected = new Set([stepId]);
  for (const step of assignment.workflow) {
    const dependency = step.requires.find((id) => affected.has(id));
    if (!dependency) continue;
    // A completed observation describes the version actually tested. A subsequent fix must not erase the baseline.
    if (
      step.check === "run" &&
      step.runPolicy === "observed" &&
      records[step.id]?.state === "done" &&
      records[step.id]?.evaluation
    )
      continue;
    // The new guide owns its own browser evidence. Later changes to the old build cannot invalidate it.
    if (
      step.check === "manual-update" &&
      records[step.id]?.state === "done" &&
      records[step.id]?.manual?.baseline
    )
      continue;
    if (
      step.check === "campaign-update" &&
      records[step.id]?.state === "done" &&
      records[step.id]?.campaign?.previous
    )
      continue;
    if (
      step.check === "business-update" &&
      records[step.id]?.state === "done" &&
      records[step.id]?.business?.previous
    )
      continue;
    affected.add(step.id);
    if (records[step.id]?.state === "done")
      records[step.id] = {
        ...records[step.id],
        state: "stale",
        recheck: { dependency },
      };
  }
  return records;
}
