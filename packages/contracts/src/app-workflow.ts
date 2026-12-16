import { z } from "zod";
import {
  prototypeCaseSchema,
  prototypeStepSchema,
  type PrototypeReceipt,
} from "./prototype-workflow.ts";
import type { WorkbenchWorkflow } from "./workbench-workflow.ts";
import type { ApiIntegrationEvidence } from "./api-workflow.ts";

const words = (zh: string, en: string) => ({ "zh-CN": zh, en });
const file = z.string().trim().min(1).max(512);
export const appSourceSchema = z
  .object({
    target: z.string().trim().min(1).max(120),
    root: file,
    entry: file,
    guide: file,
    files: z.array(file).min(1).max(48),
    path: z
      .string()
      .trim()
      .max(400)
      .regex(/^\/(?!\/)[^\\\s]*$/)
      .default("/"),
  })
  .strict();

export const appCheckSchema = appSourceSchema
  .extend({
    scenario: prototypeCaseSchema,
    afterRestart: z
      .object({
        title: z.string().trim().min(1).max(160),
        steps: z.array(prototypeStepSchema).min(1).max(12),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (
      !input.scenario.steps.some(
        (step) => !step.action.startsWith("expect_"),
      ) ||
      !input.scenario.steps.at(-1)?.action.startsWith("expect_")
    )
      ctx.addIssue({
        code: "custom",
        path: ["scenario", "steps"],
        message: "Exercise a control and finish with an assertion.",
      });
    if (
      input.afterRestart &&
      (input.afterRestart.title === input.scenario.title ||
        !input.afterRestart.steps.at(-1)?.action.startsWith("expect_"))
    )
      ctx.addIssue({
        code: "custom",
        path: ["afterRestart"],
        message: "Use a new title and end with a persistence assertion.",
      });
  });

export type AppCheckReceipt = Pick<PrototypeReceipt, "browser" | "cases"> & {
  target: string;
  root: string;
  entry: string;
  guide: string;
  node?: string;
  platform?: string;
  restart: "not-requested" | "unrun" | "observed";
  api?: ApiIntegrationEvidence;
};

export const appWorkflow: WorkbenchWorkflow = [
  {
    id: "brief",
    check: "review",
    requires: [],
    title: words(
      "明确应用和验收路径",
      "Define the app and its acceptance path",
    ),
    inputs: words(
      "用户想解决的事、目标设备、已有项目和数据规则。",
      "The user's goal, target device, existing code, and data rules.",
    ),
    output: words(
      "第一版范围、一条真实用户路径、要保留的数据和可观察的成功条件。",
      "First-release scope, a real user path, what must persist, and observable success criteria.",
    ),
    acceptance: words(
      "明确在哪运行、谁做什么、怎样知道完成。发现资料缺口时说明影响。",
      "Identify where it runs, what the user does, and how to tell it worked. Explain material gaps.",
    ),
  },
  {
    id: "build",
    check: "file",
    requires: ["brief"],
    title: words("实现可运行应用", "Build the runnable app"),
    inputs: words(
      "第一版范围、现有实现、使用场景与运行环境。",
      "The release scope, existing implementation, user path, and runtime.",
    ),
    output: words(
      "应用源码、数据位置和可以从头照做的启动说明。",
      "Application source, data location, and startup instructions for a fresh copy.",
    ),
    acceptance: words(
      "采用实际界面和业务状态，使用测试数据走查。给出安装依赖、配置、启动和停止的方法。",
      "Implement the UI and real state with test data. Document dependencies, configuration, startup, and shutdown.",
    ),
  },
  {
    id: "acceptance",
    check: "app-walkthrough",
    requires: ["build"],
    title: words(
      "从交付源码启动并实测",
      "Start from delivered source and test",
    ),
    inputs: words(
      "启动入口、交付文件、目标环境和实际操作步骤。",
      "The launch entry, delivered files, target environment, and actual steps.",
    ),
    output: words(
      "所测版本、运行环境、每步结果和重启后的数据核对。",
      "The exercised version, environment, observed outcomes, and restart check.",
    ),
    acceptance: words(
      "实际操作核心路径。数据需要保留时，重启后用新浏览器会话回查。说明真机、浏览器视口及未实测范围。",
      "Exercise the core path. When data should persist, check it in a fresh browser session after restart. State device and viewport coverage and anything untested.",
    ),
  },
  {
    id: "handoff",
    check: "file",
    requires: ["acceptance"],
    title: words(
      "交付源码和接续说明",
      "Deliver source and handover instructions",
    ),
    inputs: words(
      "源码和与之对应的实测结果。",
      "The source and its observed test outcomes.",
    ),
    output: words(
      "可打开的成果入口、源码、启动及复测方法、仍需验证的事项。",
      "An entry to the app, source, startup and retest instructions, and remaining checks.",
    ),
    acceptance: words(
      "换一个人可照说明启动同版应用并完成主要任务。已验证与待验证各有依据。",
      "A recipient can start the same version and complete its main task. Show the evidence and remaining checks.",
    ),
  },
];
