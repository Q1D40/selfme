import { z } from "zod";
import { stableBrowserTargetSchema } from "./browser.ts";
import type { WorkbenchWorkflow } from "./workbench-workflow.ts";

const text = z.string().trim().min(1).max(400);
const target = stableBrowserTargetSchema;
export const prototypeStepSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("click"), target }).strict(),
  z
    .object({ action: z.literal("fill"), target, value: z.string().max(2000) })
    .strict(),
  z.object({ action: z.literal("select"), target, value: text }).strict(),
  z
    .object({
      action: z.literal("press"),
      target,
      key: z.string().min(1).max(50),
    })
    .strict(),
  z
    .object({
      action: z.literal("expect_text"),
      text,
      target: target.optional(),
      contains: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("expect_value"),
      target,
      value: z.string().max(2000),
    })
    .strict(),
]);

export const prototypeCaseSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    viewport: z.enum(["desktop", "phone"]).optional(),
    steps: z.array(prototypeStepSchema).min(2).max(24),
  })
  .strict();
export const prototypeCasesSchema = z
  .array(prototypeCaseSchema)
  .min(1)
  .max(8)
  .superRefine((cases, ctx) => {
    const names = new Set<string>();
    for (const [i, scenario] of cases.entries()) {
      if (names.has(scenario.title))
        ctx.addIssue({
          code: "custom",
          path: [i, "title"],
          message: "场景名称必须唯一。 Use a unique case title.",
        });
      names.add(scenario.title);
      if (
        !scenario.steps.some((step) => !step.action.startsWith("expect_")) ||
        !scenario.steps.at(-1)!.action.startsWith("expect_")
      )
        ctx.addIssue({
          code: "custom",
          path: [i, "steps"],
          message:
            "每个场景需要实际操作，并以核对结果结束。 Include an interaction and finish with an assertion.",
        });
    }
  });

export type PrototypeCase = z.infer<typeof prototypeCasesSchema>[number];
export type PrototypeStep = PrototypeCase["steps"][number];
export interface PrototypeReceipt {
  artifactId: string;
  browser?: string;
  cases: {
    title: string;
    viewport: { width: number; height: number };
    result: "passed" | "failed" | "unrun";
    reason?: string;
    steps: {
      action: PrototypeStep["action"];
      target?: string;
      expected?: string;
      observed?: string;
      result: "passed" | "failed";
    }[];
  }[];
}

export const prototypeWorkflow = [
  {
    id: "frame",
    check: "review",
    requires: [],
    title: { "zh-CN": "明确任务与交互路径", en: "Define the task and paths" },
    inputs: {
      "zh-CN": "用户想完成的事、使用环境、现有页面或相关限制。",
      en: "The goal, context of use, and any existing screens or constraints.",
    },
    output: {
      "zh-CN": "主要操作、完成条件和优先检查的中断或错误恢复。",
      en: "The main path, success criteria, and recovery scenarios worth checking.",
    },
    acceptance: {
      "zh-CN":
        "说明谁从哪里开始、怎样算完成，以及恢复时应保留什么。对结果有影响的未知条件单列。",
      en: "Identify who starts where, what counts as success, and what must survive recovery. Surface unknowns that could change the design.",
    },
  },
  {
    id: "prototype",
    check: "file",
    requires: ["frame"],
    title: { "zh-CN": "制作可操作原型", en: "Build an interactive prototype" },
    inputs: {
      "zh-CN": "已明确的交互路径、实际状态与已有设计材料。",
      en: "The agreed paths, realistic states, and any existing design materials.",
    },
    output: {
      "zh-CN": "可以在对话里打开的原型，以及便于继续修改的源文件。",
      en: "A prototype that opens from the conversation and source files for further editing.",
    },
    acceptance: {
      "zh-CN":
        "从同一个入口实际触发主要操作和恢复分支。示例中用模拟数据表现依赖外部系统的情况，并明确标注。",
      en: "The main actions and recovery paths work from one entry. Label simulated data and behavior that depend on external systems.",
    },
  },
  {
    id: "walkthrough",
    check: "prototype-test",
    requires: ["prototype"],
    title: { "zh-CN": "实测操作和恢复", en: "Test the paths and recovery" },
    inputs: {
      "zh-CN": "已登记的网页原型、浏览器要走的路径和可核对的结果。",
      en: "The published local preview, interaction cases, and observable results.",
    },
    output: {
      "zh-CN": "每条路径的实际结果、未完成原因和所测文件版本。",
      en: "Observed outcomes, any reason a case could not run, and the files tested.",
    },
    acceptance: {
      "zh-CN":
        "对约定的路径实际操作并检查页面反馈。涉及恢复时，检查恢复之后能完成任务，且该保留的信息仍在。",
      en: "Exercise the agreed paths and check the visible outcomes. For recovery, verify the task can still be finished and the right information is retained.",
    },
  },
  {
    id: "handoff",
    check: "review",
    requires: ["walkthrough"],
    title: {
      "zh-CN": "交接设计与待确认事项",
      en: "Hand off the design and open decisions",
    },
    inputs: {
      "zh-CN": "可以体验的原型与逐条实测结果。",
      en: "The interactive prototype and the results for each tested path.",
    },
    output: {
      "zh-CN": "原型入口、已确认的设计和需要进一步验证的事项。",
      en: "The prototype entry, confirmed behaviors, and remaining validation.",
    },
    acceptance: {
      "zh-CN":
        "从对话可直接打开原型，说明实测范围、设计取舍，以及哪些假设仍需产品决定或真实用户验证。",
      en: "Open the prototype from chat. Explain what was tested, the design decision, and what still requires product input or a study with users.",
    },
  },
] satisfies WorkbenchWorkflow;
