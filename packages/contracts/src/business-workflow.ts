import { z } from "zod";
import type {
  WorkbenchWorkflow,
  WorkflowEvidence,
} from "./workbench-workflow.ts";

const text = (zh: string, en: string) => ({ "zh-CN": zh, en });

export const businessWorkflow: WorkbenchWorkflow = [
  {
    id: "basis",
    title: text("确认期间和数据口径", "Confirm periods and data"),
    requires: [],
    check: "review",
    inputs: text(
      "要比较的期间、销售与退货明细、实际结转的单位成本。",
      "Comparison periods, sales and returns, and recognized unit costs.",
    ),
    output: text(
      "确定比较范围、币种、含税口径和源表字段。",
      "A comparison scope, currency, tax basis and source columns.",
    ),
    acceptance: text(
      "两期使用相同口径。退货和销售额的方向明确，成本可以匹配到门店、商品及期间。",
      "Both periods use a consistent basis, with a clear sign for returns and costs that match the store, product and period.",
    ),
  },
  {
    id: "report",
    title: text("对账并解释毛利变化", "Reconcile and explain gross profit"),
    requires: ["basis"],
    check: "business-report",
    inputs: text(
      "有出处的销售、退货、成本数据和比较口径。",
      "Sales, returns, cost records and the comparison basis.",
    ),
    output: text(
      "两期指标、影响拆解、可回查出处的报告和可编辑对账表。",
      "Period totals, a variance bridge, a report with source links and an editable reconciliation workbook.",
    ),
    acceptance: text(
      "按门店和商品从原表复算。明细对回两期总额，各因素与单列的差额对回毛利变化。",
      "Recalculate from the source by store and product. Detail ties to both period totals, and the factors plus the disclosed difference tie to the profit variance.",
    ),
  },
  {
    id: "change",
    title: text("收到修正后复算", "Recalculate after a correction"),
    requires: ["report"],
    check: "business-update",
    inputs: text(
      "上次分析、更新后的原表或用户给出的进价修正。",
      "The prior analysis and an updated source file or a unit-cost correction from the user.",
    ),
    output: text(
      "同一次分析的新报告、对账表和受影响数字，保留上一版。",
      "A revised report and workbook for the same analysis, with affected figures and a link to the earlier version.",
    ),
    acceptance: text(
      "区分原始记录和用户提出的修正，核对变动的门店和商品，不改写源表。",
      "Keep original records separate from the correction. Verify which stores and products changed, leaving source files intact.",
    ),
  },
];

const label = (size = 160) => z.string().trim().min(1).max(size);
const month = z.string().regex(/^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])$/u);
const row = z.number().int().min(1).max(100_000);
const location = {
  file: label(2048),
  sheet: label(31).optional(),
  headerRow: row,
  lastRow: row.optional(),
  period: month.optional(),
};
const dimensions = { month: label().optional(), store: label(), sku: label() };
const transactions = z
  .object({
    ...location,
    role: z.enum(["sales", "returns"]),
    columns: z
      .object({
        ...dimensions,
        name: label().optional(),
        id: label().optional(),
        quantity: label(),
        amount: label(),
      })
      .strict(),
  })
  .strict();
const costs = z
  .object({
    ...location,
    role: z.literal("costs"),
    columns: z.object({ ...dimensions, unitCost: label() }).strict(),
  })
  .strict();

export const businessManifestSchema = z
  .object({
    title: label(),
    basis: label(720),
    folder: z
      .string()
      .trim()
      .regex(/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,79}$/u),
    language: z.enum(["zh-CN", "en"]).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/u),
    baseline: month,
    current: month,
    tables: z
      .array(z.union([transactions, costs]))
      .min(2)
      .max(16),
    corrections: z
      .array(
        z
          .object({
            period: month,
            store: label(),
            sku: label(),
            unitCost: label(30),
            quote: label(500),
          })
          .strict(),
      )
      .max(40)
      .default([]),
  })
  .strict()
  .refine((value) => value.baseline < value.current, {
    path: ["current"],
    message: "Choose two chronological comparison months",
  });

export type BusinessManifest = z.infer<typeof businessManifestSchema>;
export type BusinessTotals = { revenue: number; cost: number; profit: number };
export type BusinessFactors = {
  volume: number;
  price: number;
  cost: number;
  singlePeriod: number;
  remainder: number;
  change: number;
};
export type BusinessBasis =
  "matched" | "single-period" | "nonpositive-quantity";
export interface BusinessItem {
  id: string;
  store: string;
  sku: string;
  name: string;
  basis: BusinessBasis;
  baseline: BusinessTotals;
  current: BusinessTotals;
  factors: BusinessFactors;
}
export interface BusinessReceipt {
  report: string;
  workbook: string;
  manifest: string;
  checkedAt: string;
  currency: string;
  periods: [string, string];
  totals: [BusinessTotals, BusinessTotals];
  factors: BusinessFactors;
  rowCount: number;
  excludedRows: number;
  itemCount: number;
  drivers: BusinessItem[];
  items: {
    id: string;
    store: string;
    sku: string;
    name: string;
    change: number;
    fingerprint: string;
  }[];
  sources: {
    label: string;
    sheet?: string;
    from: number;
    to: number;
    role: "sales" | "returns" | "costs";
  }[];
  authorizedInputs: WorkflowEvidence[];
  previous?: {
    runId: string;
    report: string;
    workbook: string;
    profitChange: number;
    changedCount: number;
    changed: {
      store: string;
      sku: string;
      name: string;
      before: number;
      after: number;
    }[];
  };
}
