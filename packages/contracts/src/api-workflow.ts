import { z } from "zod";
import { appSourceSchema } from "./app-workflow.ts";
import { prototypeCaseSchema } from "./prototype-workflow.ts";
import type { WorkbenchWorkflow } from "./workbench-workflow.ts";

const words = (zh: string, en: string) => ({ "zh-CN": zh, en });
const name = z.string().trim().min(1).max(160);
const file = z.string().trim().min(1).max(512);
const caseId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,59}$/);
const request = z
  .object({
    method: z.enum(["GET", "HEAD"]),
    path: z
      .string()
      .trim()
      .max(300)
      .regex(/^\/(?!\/)[^\\#\s]*$/),
    result: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("response"),
          status: z.number().int().min(200).max(599),
          json: z.json(),
        })
        .strict(),
      z.object({ kind: z.literal("timeout") }).strict(),
    ]),
  })
  .strict();

export const apiFixtureSchema = z
  .object({
    service: name,
    version: z.string().trim().min(1).max(80),
    cases: z
      .array(
        z
          .object({
            id: caseId,
            requests: z.array(request).min(1).max(8),
          })
          .strict(),
      )
      .min(1)
      .max(6),
  })
  .strict()
  .refine(
    (input) =>
      new Set(input.cases.map((item) => item.id)).size === input.cases.length,
    { path: ["cases"], message: "Use a unique id for each fixture case." },
  );
export type ApiFixture = z.infer<typeof apiFixtureSchema>;

export const apiCheckSchema = appSourceSchema
  .extend({
    contract: file,
    fixture: file,
    cases: z
      .array(
        z
          .object({ fixtureCase: caseId, scenario: prototypeCaseSchema })
          .strict(),
      )
      .min(1)
      .max(6),
  })
  .superRefine((input, ctx) => {
    if (
      new Set(input.cases.map((item) => item.fixtureCase)).size !==
        input.cases.length ||
      new Set(input.cases.map((item) => item.scenario.title)).size !==
        input.cases.length
    )
      ctx.addIssue({
        code: "custom",
        path: ["cases"],
        message: "Use distinct fixture cases and browser scenario titles.",
      });
    for (const [index, { scenario }] of input.cases.entries())
      if (
        !scenario.steps.some((step) => !step.action.startsWith("expect_")) ||
        !scenario.steps.at(-1)?.action.startsWith("expect_")
      )
        ctx.addIssue({
          code: "custom",
          path: ["cases", index, "scenario"],
          message: "Exercise a control and finish with a visible assertion.",
        });
  });

export type ApiRequestEvidence = {
  method: string;
  path?: string;
  result: "response" | "cancelled" | "unexpected" | "pending";
  status?: number;
};

export type ApiIntegrationEvidence = {
  service: string;
  version: string;
  contract: string;
  fixture: string;
  cases: { title: string; requests: ApiRequestEvidence[] }[];
};

export const apiWorkflow: WorkbenchWorkflow = [
  {
    id: "contract",
    check: "review",
    requires: [],
    title: words("核对接口约定", "Confirm the API contract"),
    inputs: words(
      "已有应用、接口文档、版本及允许使用的测试环境。",
      "Existing app, provider documentation, API version, and approved test environment.",
    ),
    output: words(
      "要接入的操作、请求与返回、失败时的处理及可用的测试依据。",
      "The operation, request and response, failure handling, and the evidence available for testing.",
    ),
    acceptance: words(
      "确认要覆盖的业务路径、版本和授权范围。接口约定和实际测得的行为可分别回查。",
      "Identify the user path, version, and allowed access. Keep the contract and observed behavior traceable.",
    ),
  },
  {
    id: "connect",
    check: "file",
    requires: ["contract"],
    title: words(
      "实现接入与失败恢复",
      "Implement the integration and recovery",
    ),
    inputs: words(
      "现有业务入口、接口约定和失败反馈。",
      "The existing entry point, API contract, and desired failure feedback.",
    ),
    output: words(
      "接入源码、运行配置及超时、空结果和重试的处理。",
      "Integration source, launch configuration, and handling for timeouts, empty results, and retries.",
    ),
    acceptance: words(
      "从原有入口可使用接入能力。可重试的操作保留输入和结果线索，重试范围明确。",
      "Use the integration from the original entry. Preserve input and outcome context on safe retries.",
    ),
  },
  {
    id: "verify",
    check: "api-integration",
    requires: ["connect"],
    title: words(
      "实测接口和页面反馈",
      "Test the API and the user-facing results",
    ),
    inputs: words(
      "接入源码、接口测试数据、协商好的请求顺序和页面结果。",
      "Integration source, fixture responses, expected request sequence, and visible outcomes.",
    ),
    output: words(
      "逐项记录实际请求、状态码或取消，以及页面显示和重试结果。",
      "Observed requests, response codes or cancellation, visible outcomes, and retry results for each case.",
    ),
    acceptance: words(
      "运行独立 HTTP 测试服务并实际操作接入入口。按用例核对是否真的请求过接口、如何返回、页面如何反馈。另说明第三方联调覆盖。",
      "Exercise the integrated app against an independent HTTP test service. Observe its calls, responses, and UI behavior in each case. Report provider-side verification separately.",
    ),
  },
  {
    id: "handoff",
    check: "file",
    requires: ["verify"],
    title: words(
      "交付配置与联调记录",
      "Deliver setup and verification evidence",
    ),
    inputs: words(
      "接入源码、配置方式、观察到的请求及待确认范围。",
      "Integration source, configuration, observed requests and remaining checks.",
    ),
    output: words(
      "可继续维护的接入代码、配置复测说明，以及已测和待联调的范围。",
      "Maintainable integration code, setup and retest instructions, and the verified and outstanding scope.",
    ),
    acceptance: words(
      "从说明能启动所测版本并复验。第三方环境、凭据设置与已完成的本地 HTTP 核验有明确来源。",
      "Start the tested version and repeat the checks from the guide. State the evidence for local HTTP verification and provider environment and credential requirements.",
    ),
  },
];
