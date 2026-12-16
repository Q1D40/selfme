import { createHash } from "node:crypto";
import path from "node:path";
import type {
  BusinessFactors,
  BusinessItem,
  BusinessManifest,
  BusinessTotals,
} from "../../contracts/src/business-workflow.ts";
import {
  businessColumn,
  type BusinessError,
  type TableRow,
} from "./business-tables.ts";
import { decimal } from "./workflow-evidence.ts";

export type BusinessPosition = {
  label: string;
  sheet?: string;
  row: number;
  columns: Record<string, string>;
};
type Key = { period: string; store: string; sku: string };
export type CostRow = Key & {
  unitCost: bigint;
  correction?: { unitCost: bigint; quote: string };
  position: BusinessPosition;
};
export type Transaction = Key & {
  name: string;
  id?: string;
  role: "sales" | "returns";
  quantity: bigint;
  revenue: bigint;
  cost: bigint;
  costKey: string;
  position: BusinessPosition;
};
export type BusinessGroup = BusinessItem & {
  units: [bigint, bigint];
  rows: [Transaction[], Transaction[]];
};
export interface BusinessData {
  transactions: Transaction[];
  costs: Map<string, CostRow>;
  groups: BusinessGroup[];
  totals: [BusinessTotals, BusinessTotals];
  factors: BusinessFactors;
  excludedRows: number;
}
export type BusinessSource = {
  identity: string;
  label: string;
  sheet?: string;
  date1904: boolean;
  rows: TableRow[];
  table: BusinessManifest["tables"][number];
};

const scale = 1_000_000n;
const moneyScale = (scale * scale) / 100n;
const safeLimit = 999_999_999_999_999n;
export const costKey = ({ period, store, sku }: Key) =>
  JSON.stringify([period, store, sku]);

export function roundRatio(top: bigint, bottom: bigint) {
  const sign = top < 0n ? -1n : 1n;
  return sign * ((top * sign + bottom / 2n) / bottom);
}

const monthOf = (raw: string, spreadsheet: boolean, date1904: boolean) => {
  const normalized = raw.normalize("NFKC").trim();
  const explicit =
    /^((?:19|20|21)\d{2})(?:[-/.年])(\d{1,2})(?:(?:[-/.月])(\d{1,2})(?:日)?(?:[T ].*)?|月)?$/u.exec(
      normalized,
    );
  if (explicit) {
    const [, year, month, day] = explicit;
    if (
      +month >= 1 &&
      +month <= 12 &&
      (!day ||
        (+day > 0 && +day <= new Date(Date.UTC(+year, +month, 0)).getUTCDate()))
    )
      return year + "-" + month.padStart(2, "0");
    return;
  }
  const packed = /^((?:19|20|21)\d{2})(0[1-9]|1[0-2])$/u.exec(normalized);
  if (packed) return packed[1] + "-" + packed[2];
  if (
    spreadsheet &&
    /^\d{1,6}(?:\.\d+)?$/u.test(normalized) &&
    +normalized >= 1
  ) {
    const base = date1904
      ? Date.UTC(1904, 0, 1)
      : Date.UTC(1899, 11, +normalized >= 60 ? 30 : 31);
    if (date1904 || Math.floor(+normalized) !== 60)
      return new Date(base + Math.floor(+normalized) * 86_400_000)
        .toISOString()
        .slice(0, 7);
  }
};

const headerKey = (value: string) =>
  value.normalize("NFKC").trim().toLocaleLowerCase("en");
const idText = (value: string) => value.trim();
const hasAny = (values: string[]) => values.some((value) => !!value?.trim());
const emptyFactors = (): BusinessFactors => ({
  volume: 0,
  price: 0,
  cost: 0,
  singlePeriod: 0,
  remainder: 0,
  change: 0,
});

function fixed(raw: string, places: number) {
  const exponent = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/u.exec(raw.trim());
  if (!exponent) return decimal(raw, places);
  const [, sign, whole, fraction = "", power] = exponent;
  const shift = whole.length + Number(power);
  if (!Number.isInteger(shift) || Math.abs(shift) > 24)
    throw Error("Unsupported numeric range");
  const digits = whole + fraction;
  const point =
    shift <= 0
      ? "0." + "0".repeat(-shift) + digits
      : shift >= digits.length
        ? digits.padEnd(shift, "0")
        : digits.slice(0, shift) + "." + digits.slice(shift);
  return decimal(sign + point, places);
}

export function readBusinessData(
  manifest: BusinessManifest,
  sources: BusinessSource[],
  messages: string[],
  fail: BusinessError,
): BusinessData {
  const periods = new Set([manifest.baseline, manifest.current]);
  const costs = new Map<string, CostRow>();
  const sales: Omit<Transaction, "cost" | "costKey">[] = [];
  const ids = new Set<string>();
  const consumed = new Map<string, Set<number>>();
  let excludedRows = 0;
  function integer(value: bigint) {
    if (value < -safeLimit || value > safeLimit)
      fail(
        "金额或数量超出可精确对账范围",
        "An amount or quantity exceeds the exact reconciliation range",
      );
    return Number(value);
  }

  for (const { identity, label, sheet, rows, date1904, table } of sources) {
    const reference = (line: number) =>
      [label, sheet, line].filter(Boolean).join(" / ");
    const header = rows.find((row) => row.line === table.headerRow)?.cells;
    if (
      !header ||
      (table.lastRow !== undefined && table.lastRow <= table.headerRow)
    )
      return fail(
        "没有找到有效的表头和明细范围",
        "No valid header and detail range was found",
        reference(table.headerRow),
      );
    if (!!table.columns.month === !!table.period)
      return fail(
        "每段明细请注明日期列或明确的归属月份",
        "Each range requires a month column or one fixed month",
        reference(table.headerRow),
      );
    if (table.period && !periods.has(table.period))
      return fail(
        "整段明细的月份不在比较范围内",
        "The range's fixed month is outside the comparison",
        reference(table.headerRow),
      );
    const positions: Record<string, number> = Object.create(null);
    for (const [field, name] of Object.entries(table.columns)) {
      if (!name) continue;
      const matches = header.flatMap((cell, index) =>
        headerKey(cell) === headerKey(name) ? [index] : [],
      );
      if (matches.length !== 1 || Object.values(positions).includes(matches[0]))
        return fail(
          "字段缺失、重名或重复使用",
          "A mapped header is missing, ambiguous or reused",
          reference(table.headerRow) + " / " + name,
        );
      positions[field] = matches[0];
    }
    const key = JSON.stringify([identity, sheet ?? ""]);
    const seen = consumed.get(key) ?? new Set<number>();
    consumed.set(key, seen);
    const columns = Object.fromEntries(
      Object.entries(positions).map(([field, index]) => [
        field,
        businessColumn(index),
      ]),
    );
    for (const row of rows) {
      if (row.line <= table.headerRow || row.line > (table.lastRow ?? Infinity))
        continue;
      if (
        !hasAny(Object.values(positions).map((i) => row.cells[i])) &&
        !Object.values(positions).some((i) => row.unresolved?.has(i))
      )
        continue;
      if (seen.has(row.line))
        fail(
          "同一源表明细被选入两次",
          "A source row is included more than once",
          reference(row.line),
        );
      seen.add(row.line);
      const where = (field: string) =>
        reference(row.line) + " / " + columns[field] + row.line;
      function cell(field: string) {
        const index = positions[field];
        if (index === undefined) return "";
        if (row.unresolved?.has(index))
          fail(
            "单元格没有可核对的值，请重算原表并保存",
            "A cell has no usable value. Recalculate and save its workbook",
            where(field),
          );
        return row.cells[index]?.trim() ?? "";
      }
      function number(field: string, places: number) {
        const raw = cell(field);
        let result: bigint;
        try {
          result = fixed(raw, places);
        } catch {
          return fail(
            "金额或数量缺失、格式无效或精度不符",
            "A number is missing, invalid or has unsupported precision",
            where(field),
          );
        }
        integer(result);
        return result;
      }
      const period = table.period ?? monthOf(cell("month"), !!sheet, date1904);
      if (!period)
        return fail(
          "无法识别明细月份，请使用明确的年月或日期",
          "Use an unambiguous month or date",
          where("month"),
        );
      if (!periods.has(period)) {
        if (table.role !== "costs") excludedRows++;
        continue;
      }
      const store = idText(cell("store")),
        sku = idText(cell("sku"));
      if (!store || !sku || store.length > 160 || sku.length > 160)
        return fail(
          "门店或商品编号缺失或过长",
          "A store or product ID is missing or too long",
          reference(row.line),
        );
      const position = { label, sheet, row: row.line, columns };
      if (table.role === "costs") {
        const key = costKey({ period, store, sku });
        const unitCost = number("unitCost", 6);
        if (unitCost < 0n)
          fail(
            "单位成本应为零或正数",
            "Unit cost must be zero or positive",
            where("unitCost"),
          );
        if (costs.has(key))
          fail(
            "同一月份、门店和商品有多条单位成本",
            "Multiple unit costs match this month, store and product",
            reference(row.line),
          );
        costs.set(key, { period, store, sku, unitCost, position });
        continue;
      }
      const id = cell("id");
      if (id) {
        const key = JSON.stringify([table.role, period, store, id]);
        if (ids.has(key))
          fail(
            "明细编号重复，请核对是否重复导入",
            "A transaction ID is repeated. Check for overlapping data",
            where("id"),
          );
        ids.add(key);
      }
      const quantity = number("quantity", 6),
        revenue = number("amount", 2);
      if (table.role === "sales" && (quantity < 0n || revenue < 0n))
        fail(
          "销售表存在负数，请明确退货的来源和口径",
          "Sales contain negative amounts. Identify returns separately",
          reference(row.line),
        );
      const refund = (amount: bigint) => (amount > 0n ? -amount : amount);
      sales.push({
        period,
        store,
        sku,
        name: cell("name").slice(0, 180) || sku,
        id: id || undefined,
        quantity: table.role === "returns" ? refund(quantity) : quantity,
        revenue: table.role === "returns" ? refund(revenue) : revenue,
        role: table.role,
        position,
      });
    }
  }
  if (sales.length > 20_000 || costs.size > 10_000)
    fail(
      "当前范围明细过多，请选择更具体的期间或门店",
      "Choose a narrower period or store scope for this many records",
    );
  if (
    !sales.some((row) => row.period === manifest.baseline) ||
    !sales.some((row) => row.period === manifest.current)
  )
    fail("两个比较月份都需要有实际明细", "Both periods need transaction rows");

  const used = new Map(sales.map((row) => [costKey(row), row]));
  for (const item of manifest.corrections) {
    const key = costKey(item);
    const cost = costs.get(key);
    if (!cost || !used.has(key) || cost.correction)
      return fail(
        "进价修正没有匹配到唯一的明细",
        "The unit-cost correction does not match a unique in-scope cost",
        [item.period, item.store, item.sku].join(" / "),
      );
    let unitCost: bigint;
    try {
      unitCost = fixed(item.unitCost, 6);
    } catch {
      return fail(
        "进价修正的数值无效",
        "Invalid corrected unit cost",
        item.unitCost,
      );
    }
    integer(unitCost);
    const normalized = (value: string) =>
      value.normalize("NFKC").replace(/\s+/gu, "");
    const excerpt = normalized(item.quote);
    const values = Array.from(
      item.quote.normalize("NFKC").matchAll(/-?\d+(?:,\d{3})*(?:\.\d+)?/gu),
      (match) => match[0],
    );
    if (
      unitCost < 0n ||
      !messages.some((message) => normalized(message).includes(excerpt)) ||
      !values.some((value) => {
        try {
          return fixed(value, 6) === unitCost;
        } catch {
          return false;
        }
      })
    )
      fail(
        "进价修正需要带金额的用户原话",
        "A cost correction needs a user message quoting the new amount",
        item.quote,
      );
    cost.correction = { unitCost, quote: item.quote };
  }
  const transactions = sales.map((row) => {
    const key = costKey(row);
    const cost = costs.get(key);
    if (!cost)
      return fail(
        "原表缺少这笔明细的单位成本",
        "No unit cost matches this transaction",
        [
          row.period,
          row.store,
          row.sku,
          row.position.label,
          row.position.sheet,
          row.position.row,
        ]
          .filter(Boolean)
          .join(" / "),
      );
    const amount = roundRatio(
      row.quantity * (cost.correction?.unitCost ?? cost.unitCost),
      moneyScale,
    );
    integer(amount);
    return { ...row, cost: amount, costKey: key };
  });

  const grouped = new Map<string, [Transaction[], Transaction[]]>();
  for (const item of transactions) {
    const key = JSON.stringify([item.store, item.sku]);
    const group = grouped.get(key) ?? [[], []];
    group[item.period === manifest.baseline ? 0 : 1].push(item);
    grouped.set(key, group);
  }
  if (grouped.size > 1500)
    fail(
      "门店和商品组合过多，请聚焦一个分析范围",
      "Choose a narrower scope for this many store and product combinations",
    );
  const sum = (rows: Transaction[], key: "quantity" | "revenue" | "cost") =>
    rows.reduce((total, row) => total + row[key], 0n);
  function total(rows: Transaction[]): BusinessTotals {
    const revenue = sum(rows, "revenue"),
      cost = sum(rows, "cost");
    return {
      revenue: integer(revenue),
      cost: integer(cost),
      profit: integer(revenue - cost),
    };
  }
  const groups = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, rows]): BusinessGroup => {
      const [oldRows, newRows] = rows;
      const [oldUnits, newUnits] = rows.map((row) => sum(row, "quantity")) as [
        bigint,
        bigint,
      ];
      integer(oldUnits);
      integer(newUnits);
      const baseline = total(oldRows),
        current = total(newRows);
      const factors = emptyFactors();
      factors.change = integer(
        BigInt(current.profit) - BigInt(baseline.profit),
      );
      const basis =
        !oldRows.length || !newRows.length
          ? "single-period"
          : oldUnits <= 0n || newUnits <= 0n
            ? "nonpositive-quantity"
            : "matched";
      if (basis === "single-period") factors.singlePeriod = factors.change;
      if (basis === "matched") {
        factors.volume = integer(
          roundRatio((newUnits - oldUnits) * BigInt(baseline.profit), oldUnits),
        );
        factors.price = integer(
          roundRatio(
            BigInt(current.revenue) * oldUnits -
              newUnits * BigInt(baseline.revenue),
            oldUnits,
          ),
        );
        factors.cost = integer(
          roundRatio(
            newUnits * BigInt(baseline.cost) - BigInt(current.cost) * oldUnits,
            oldUnits,
          ),
        );
      }
      factors.remainder = integer(
        BigInt(factors.change) -
          BigInt(factors.volume) -
          BigInt(factors.price) -
          BigInt(factors.cost) -
          BigInt(factors.singlePeriod),
      );
      const { store, sku, name } = newRows[0] ?? oldRows[0];
      return {
        id:
          "item-" + createHash("sha256").update(key).digest("hex").slice(0, 16),
        store,
        sku,
        name,
        baseline,
        current,
        factors,
        basis,
        units: [oldUnits, newUnits],
        rows,
      };
    });
  const totals: [BusinessTotals, BusinessTotals] = [
    total(transactions.filter((row) => row.period === manifest.baseline)),
    total(transactions.filter((row) => row.period === manifest.current)),
  ];
  const factors = emptyFactors();
  for (const key of Object.keys(factors) as (keyof BusinessFactors)[])
    factors[key] = integer(
      groups.reduce((sum, row) => sum + BigInt(row.factors[key]), 0n),
    );
  if (
    BigInt(factors.change) !==
      BigInt(totals[1].profit) - BigInt(totals[0].profit) ||
    BigInt(factors.change) !==
      BigInt(factors.volume) +
        BigInt(factors.price) +
        BigInt(factors.cost) +
        BigInt(factors.singlePeriod) +
        BigInt(factors.remainder)
  )
    fail(
      "毛利拆解与源表总额不一致",
      "The gross-profit bridge does not reconcile to the source totals",
    );
  const matchedCosts = new Map([...costs].filter(([key]) => used.has(key)));
  return {
    transactions,
    costs: matchedCosts,
    groups,
    totals,
    factors,
    excludedRows,
  };
}

export const sourceLabel = ({ label, sheet, row }: BusinessPosition) =>
  [path.basename(label), sheet, row].filter(Boolean).join(" / ");
