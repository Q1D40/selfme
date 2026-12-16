import { z } from "zod";
import type { WorkbenchWorkflow } from "./workbench-workflow.ts";

const file = z.string().trim().min(1).max(512);
const color = z.string().regex(/^#[\da-f]{6}$/i);
const label = z.string().trim().min(1).max(100);
export const brandDeliverySchema = z
  .object({
    title: label,
    board: file,
    guide: file,
    material: label,
    smallPx: z.number().int().min(12).max(96),
    assets: z.array(file).max(12).optional(),
    directions: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
            name: label,
            source: file,
            mono: file,
            small: file,
            palette: z
              .array(z.object({ role: label, color }).strict())
              .min(2)
              .max(8),
            typography: z.string().trim().min(1).max(400),
          })
          .strict(),
      )
      .min(1)
      .max(4),
  })
  .strict()
  .refine(
    (value) =>
      new Set(value.directions.map((direction) => direction.id)).size ===
        value.directions.length &&
      new Set(value.directions.map((direction) => direction.name)).size ===
        value.directions.length,
    "Each direction needs a unique ID and name.",
  );

export interface BrandReceipt {
  artifactId: string;
  material: string;
  guide: string;
  smallPx: number;
  directions: {
    id: string;
    name: string;
    source: string;
    mono: string;
    small: string;
    ink: string;
  }[];
}

export const brandWorkflow = [
  {
    id: "brief",
    check: "review",
    requires: [],
    title: {
      "zh-CN": "明确品牌定位与使用条件",
      en: "Define the brand and its uses",
    },
    inputs: {
      "zh-CN": "品牌名称、目标人群、使用环境、已有识别元素。",
      en: "The name, intended audience, contexts of use, and existing identity.",
    },
    output: {
      "zh-CN": "设计要传达的特点、优先应用的物料、单色和缩小的条件。",
      en: "The qualities to convey, priority materials, and monochrome and small-size conditions.",
    },
    acceptance: {
      "zh-CN":
        "说清第一眼要认出什么、在哪儿使用。已有品牌需保留的特征和待确认的取舍各有记录。",
      en: "Identify what people should recognize and where. Record existing qualities to retain and decisions still open.",
    },
  },
  {
    id: "directions",
    check: "file",
    requires: ["brief"],
    title: {
      "zh-CN": "设计标志、配色与字体",
      en: "Design the marks, colors and type",
    },
    inputs: {
      "zh-CN": "已明确的定位、用途和希望探索的方向。",
      en: "The brand position, uses, and requested design directions.",
    },
    output: {
      "zh-CN": "可编辑的矢量标志、各方向的用色和字体安排。",
      en: "Editable vector marks and color and type choices for each direction.",
    },
    acceptance: {
      "zh-CN":
        "可直接打开和修改标志源文件。需要多种方向时，它们各有能辨认的图形与表达重点。",
      en: "Open and edit the source files. When multiple directions are requested, give each a distinct mark and design intent.",
    },
  },
  {
    id: "application",
    check: "file",
    requires: ["directions"],
    title: { "zh-CN": "在相同物料上比较", en: "Compare on the same material" },
    inputs: {
      "zh-CN": "标志源稿和目标应用的实际背景、尺寸或材质。",
      en: "The original marks and the intended background, dimensions, or material.",
    },
    output: {
      "zh-CN": "可打开的对照稿、单色稿及小尺寸用稿。",
      en: "An openable comparison, single-ink marks, and compact-use marks.",
    },
    acceptance: {
      "zh-CN":
        "在同一种物料、同等位置和显示尺寸下使用各自源图，能看出不同方向的适用场合。",
      en: "Use the original marks at equivalent positions and sizes on the same material. Explain where each direction is useful.",
    },
  },
  {
    id: "handoff",
    check: "brand-delivery",
    requires: ["application"],
    title: {
      "zh-CN": "核对源稿并交付",
      en: "Verify the source files and hand off",
    },
    inputs: {
      "zh-CN": "配色与字体指南、对照稿、各方向的彩色、单色和小尺寸源文件。",
      en: "The color and type guide, comparison, and color, monochrome, and compact source files.",
    },
    output: {
      "zh-CN": "原始文件入口、核验结果和选择说明。",
      en: "Links to the original files, verification results, and trade-offs.",
    },
    acceptance: {
      "zh-CN":
        "实际渲染各版并验证源图可改色、单色稿保持一个墨色、小尺寸能显示。说明目视判断和还需实际打样的项目。",
      en: "Render the sources, check recoloring, one-ink output and small-size rendering. Describe the visual review and what still needs a physical proof.",
    },
  },
] satisfies WorkbenchWorkflow;
