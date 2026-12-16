import { z } from "zod";
import { stableBrowserTargetSchema } from "./browser.ts";
import { prototypeStepSchema } from "./prototype-workflow.ts";
import type { WorkbenchWorkflow } from "./workbench-workflow.ts";

const text = (max: number) => z.string().trim().min(1).max(max);
const file = text(2048);

export const manualManifestSchema = z
  .object({
    title: text(160),
    audience: text(380),
    introduction: text(800).optional(),
    language: z.enum(["zh-CN", "en"]).optional(),
    version: text(80).optional(),
    versionMarker: text(160).optional(),
    uiLocale: z
      .string()
      .max(63)
      .regex(/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i)
      .optional(),
    entry: file,
    assets: z.array(file).max(24).default([]),
    guide: file,
    steps: z
      .array(
        z
          .object({
            id: text(64).regex(/^[a-z0-9][a-z0-9_-]*$/),
            title: text(140),
            instruction: text(1000),
            actions: z.array(prototypeStepSchema).min(2).max(10),
            picture: z
              .object({
                moment: z.enum(["before", "after"]),
                target: stableBrowserTargetSchema,
                alt: text(280),
              })
              .strict(),
          })
          .strict(),
      )
      .min(1)
      .max(10),
    unverified: z
      .array(z.object({ title: text(140), reason: text(420) }).strict())
      .max(16)
      .default([]),
  })
  .strict()
  .superRefine((manual, ctx) => {
    const ids = new Set<string>();
    let actions = manual.versionMarker ? 1 : 0;
    const online = /^https?:\/\//i.test(manual.entry);
    if (!online && !manual.version)
      ctx.addIssue({
        code: "custom",
        path: ["version"],
        message: "请标明本地测试页的版本。 State the local test build version.",
      });
    if (online && manual.assets.length)
      ctx.addIssue({
        code: "custom",
        path: ["assets"],
        message:
          "公开网页通过网址取得资源。 A public site supplies its own assets.",
      });
    if (
      manual.versionMarker &&
      (!manual.version || !manual.versionMarker.includes(manual.version))
    )
      ctx.addIssue({
        code: "custom",
        path: ["versionMarker"],
        message:
          "可见版本文字应包含所声明的版本。 The visible marker must contain the stated version.",
      });
    for (const [index, step] of manual.steps.entries()) {
      const addIssue = (field: string, message: string) =>
        ctx.addIssue({
          code: "custom",
          path: ["steps", index, field],
          message,
        });
      if (ids.has(step.id))
        addIssue(
          "id",
          "每一步使用不同的稳定标识。 Use a unique, stable ID for every step.",
        );
      ids.add(step.id);
      actions += step.actions.length;
      if (
        !step.actions.some((action) => !action.action.startsWith("expect_")) ||
        !step.actions.at(-1)!.action.startsWith("expect_")
      )
        addIssue(
          "actions",
          "每一步都要实际操作，并以核对结果结束。 Include an interaction and finish with an assertion.",
        );
      for (const action of step.actions) {
        if (
          action.action !== "click" &&
          action.action !== "fill" &&
          action.action !== "select" &&
          action.action !== "press"
        )
          continue;
        const control =
          action.target.name ?? action.target.label ?? action.target.text;
        if (!control || !step.instruction.includes(control))
          addIssue(
            "instruction",
            "步骤说明须写出实际操作的控件名称。 Include the exact labels of the controls used in the instructions.",
          );
      }
    }
    if (actions > 24)
      ctx.addIssue({
        code: "custom",
        path: ["steps"],
        message:
          "一条路径最多 24 个操作与核对。 Use up to 24 actions and assertions per path.",
      });
  });

export type ManualManifest = z.infer<typeof manualManifestSchema>;
export interface ManualStepEvidence {
  id: string;
  title: string;
  instruction: string;
  controls: string[];
  actionsDigest: string;
  outcomes: string[];
  picture: string;
  pictureDigest: string;
}
export type ManualChangeKind =
  "added" | "removed" | "text" | "operations" | "results" | "picture" | "order";
export interface ManualChange {
  id: string;
  title: string;
  kinds: ManualChangeKind[];
  controls?: { before: string[]; after: string[] };
}
export interface ManualEdition {
  version?: string;
  web?: { checkedAt: string };
  guide: string;
  steps: ManualStepEvidence[];
}
export interface ManualReceipt extends ManualEdition {
  entry: string;
  browser: string;
  versionObserved: boolean;
  unverified: ManualManifest["unverified"];
  baseline?: ManualEdition;
  changes: ManualChange[];
}

export const manualWorkflow = [
  {
    id: "readers",
    check: "review",
    requires: [],
    title: { "zh-CN": "明确读者与办理目标", en: "Define the reader and goal" },
    inputs: {
      "zh-CN": "目标读者、产品网址或测试页、录屏和适用版本。",
      en: "Readers, a product URL or test page, a recording, and any applicable version.",
    },
    output: {
      "zh-CN": "读者的起点、完成标准和需要说明的恢复路径。",
      en: "The starting point, success criteria and any recovery paths to explain.",
    },
    acceptance: {
      "zh-CN":
        "明确从哪里开始、要准备什么、何时算办完。单列权限、角色或版本未覆盖的路径。",
      en: "State where to start, what to prepare and how to tell it's done. List paths that depend on unverified permissions, roles or versions.",
    },
  },
  {
    id: "write",
    check: "review",
    requires: ["readers"],
    title: {
      "zh-CN": "编写图文操作步骤",
      en: "Draft illustrated instructions",
    },
    inputs: {
      "zh-CN": "产品中的真实用词、读者任务和可核对的页面状态。",
      en: "Actual UI labels, reader tasks and observable product states.",
    },
    output: {
      "zh-CN": "分步文案、要截取的页面位置与每一步预期反馈。",
      en: "Step-by-step instructions, screenshot locations and expected feedback.",
    },
    acceptance: {
      "zh-CN":
        "步骤里的控件用词与页面一致。截图聚焦当前动作，预期反馈足以让读者自己核对。",
      en: "Use labels as they appear on the page. Focus each picture on the action and give readers feedback they can check themselves.",
    },
  },
  {
    id: "walkthrough",
    check: "manual-delivery",
    requires: ["write"],
    title: { "zh-CN": "按手册实走并交付", en: "Follow and deliver the guide" },
    inputs: {
      "zh-CN": "分步文案，以及用户提供的公开网址或本地测试页。",
      en: "Draft steps and the user's public product URL or a local test page.",
    },
    output: {
      "zh-CN": "可直接打开的图文手册、实际结果和待核对路径。",
      en: "An openable illustrated guide, observed outcomes and unverified paths.",
    },
    acceptance: {
      "zh-CN":
        "按读者顺序实际操作，核对反馈并截取当时画面。记下适用版本或实测网页及日期。",
      en: "Follow the reader's steps, check each outcome and capture the page. Record the version or the observed page and date.",
    },
  },
  {
    id: "update",
    check: "manual-update",
    requires: ["walkthrough"],
    title: {
      "zh-CN": "复走新版并定位变更",
      en: "Retest and locate version changes",
    },
    inputs: {
      "zh-CN": "上次核对的手册、本次产品版本和可能发生变化的路径。",
      en: "The last verified guide, the new product version and potentially affected paths.",
    },
    output: {
      "zh-CN": "新版手册、需要替换的步骤和配图，保留以前的手册。",
      en: "A revised guide and the affected steps and pictures, with the previous guide preserved.",
    },
    acceptance: {
      "zh-CN":
        "逐步复走新版，同时核对控件、页面反馈和画面变化。没有新版操作证据的步骤保留待核对状态。",
      en: "Run every documented step on the new version, checking control labels, outcomes and pictures. Leave steps without new evidence unverified.",
    },
  },
] satisfies WorkbenchWorkflow;
