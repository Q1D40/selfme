import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  businessExampleCorrection,
  businessSamples,
} from "../../packages/contracts/src/professional-workbench-catalog.ts";
import type { BusinessManifest } from "../../packages/contracts/src/business-workflow.ts";

export const sourceFiles = businessSamples.map((item) => ({
  label: item.label,
  file: path.resolve(
    fileURLToPath(new URL("../..", import.meta.url)),
    item.path,
  ),
}));
export const businessSample: BusinessManifest = {
  title: "栖野门店毛利分析",
  currency: "CNY",
  baseline: "2026-08",
  current: "2026-09",
  language: "zh-CN",
  folder: "栖野门店毛利分析",
  basis:
    "销售额已扣除优惠，销售额和退款均不含税。退货按同月、门店和商品的单位成本冲回销售成本。",
  tables: [
    {
      file: businessSamples[0].label,
      sheet: "销售",
      role: "sales",
      headerRow: 7,
      columns: {
        month: "月份",
        store: "门店",
        sku: "商品编号",
        name: "商品",
        id: "明细编号",
        quantity: "数量",
        amount: "不含税销售额",
      },
    },
    {
      file: businessSamples[0].label,
      sheet: "退货",
      role: "returns",
      headerRow: 7,
      columns: {
        month: "月份",
        store: "门店",
        sku: "商品编号",
        name: "商品",
        id: "明细编号",
        quantity: "数量",
        amount: "不含税退款",
      },
    },
    {
      file: businessSamples[1].label,
      role: "costs",
      headerRow: 1,
      columns: {
        month: "月份",
        store: "门店",
        sku: "商品编号",
        unitCost: "单位成本",
      },
    },
  ],
  corrections: [],
};
export const businessCorrection = {
  period: "2026-09",
  store: "松桥店",
  sku: "MUG-01",
  unitCost: "11.80",
  quote: businessExampleCorrection["zh-CN"].split("。")[0],
};
