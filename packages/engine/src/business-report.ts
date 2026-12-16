import type {
  BusinessFactors,
  BusinessManifest,
  BusinessReceipt,
} from "../../contracts/src/business-workflow.ts";
import {
  type BusinessData,
  type BusinessPosition,
  sourceLabel,
} from "./business-data.ts";

const escape = (value: string | number) =>
  String(value).replace(
    /[&<>"']/gu,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );

export function businessReport(
  input: BusinessManifest,
  data: BusinessData,
  receipt: BusinessReceipt,
  en: boolean,
) {
  const word = (zh: string, english: string) => (en ? english : zh);
  const locale = en ? "en" : "zh-CN";
  const number = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const signed = new Intl.NumberFormat(locale, {
    signDisplay: "exceptZero",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const volume = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 });
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
    minimumFractionDigits: 1,
  });
  const money = (cents: number | bigint) => number.format(Number(cents) / 100);
  const delta = (cents: number) => signed.format(cents / 100);
  const [old, latest] = data.totals;
  const change = latest.profit - old.profit;
  const revenueChange = latest.revenue - old.revenue;
  const basis = (value: BusinessData["groups"][number]["basis"]) =>
    ({
      matched: word("两期可比", "Comparable across periods"),
      "single-period": word("仅一期有明细", "Records in one period"),
      "nonpositive-quantity": word(
        "净销量非正，差额单列",
        "Nonpositive net units; difference shown separately",
      ),
    })[value];
  const measures = [
    [
      "revenue",
      word("净销售额", "Net sales"),
      money(old.revenue),
      money(latest.revenue),
      delta(revenueChange),
    ],
    [
      "costs",
      word("销售成本", "Cost of sales"),
      money(old.cost),
      money(latest.cost),
      delta(latest.cost - old.cost),
    ],
    [
      "profit",
      word("毛利", "Gross profit"),
      money(old.profit),
      money(latest.profit),
      delta(change),
    ],
    [
      "margin",
      word("毛利率", "Gross margin"),
      old.revenue ? percent.format(old.profit / old.revenue) : "n.a.",
      latest.revenue ? percent.format(latest.profit / latest.revenue) : "n.a.",
      old.revenue && latest.revenue
        ? new Intl.NumberFormat(locale, {
            signDisplay: "exceptZero",
            maximumFractionDigits: 1,
            minimumFractionDigits: 1,
          }).format(
            (latest.profit / latest.revenue - old.profit / old.revenue) * 100,
          ) + word(" 个百分点", " pp")
        : "n.a.",
    ],
  ];
  const factors: [keyof BusinessFactors, string, string][] = [
    [
      "volume",
      word("销量", "Volume"),
      word(
        "净销量变化 × 上期单位毛利。",
        "Net units changed × prior gross profit per unit.",
      ),
    ],
    [
      "price",
      word("实际售价", "Realized price"),
      word(
        "本期净销量 × 两期平均净售价之差，包含折扣和退款。",
        "Current net units × change in average net selling price, including discounts and refunds.",
      ),
    ],
    [
      "cost",
      word("单位成本", "Unit cost"),
      word(
        "本期净销量 × 单位销售成本降幅。",
        "Current net units × the decrease in realized cost per unit.",
      ),
    ],
    [
      "singlePeriod",
      word("单期商品", "One-period products"),
      word(
        "仅一期有明细的门店商品，单列其全部毛利变化。",
        "Store-product pairs with records in just one period contribute their full profit change here.",
      ),
    ],
    [
      "remainder",
      word("剩余差额", "Remainder"),
      word(
        "列出净销量非正时未拆分的毛利，以及逐项舍入差额。",
        "Undivided profit for nonpositive net units plus any rounding difference.",
      ),
    ],
  ];
  const main = factors
    .filter(([key]) => data.factors[key])
    .sort(
      ([left], [right]) =>
        Math.abs(data.factors[right]) - Math.abs(data.factors[left]),
    )
    .slice(0, 2);
  const scale = Math.max(
    1,
    ...factors.map(([key]) => Math.abs(data.factors[key])),
  );
  const grade = (value: number) =>
    value < 0 ? "negative" : value > 0 ? "positive" : "neutral";
  const from = (record: BusinessPosition, criterion: string) =>
    escape(
      sourceLabel(record) +
        (record.columns[criterion]
          ? ` · ${record.columns[criterion]}${record.row}`
          : ""),
    );
  const prior = receipt.previous;
  const back = `<a class="return" href="#items">${word("返回门店与商品", "Back to store and product")}</a>`;

  return `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';base-uri 'none';form-action 'none'">
<title>${escape(input.title)}</title><style>
:root{color-scheme:light dark;--bg:#f5f7f7;--surface:#fff;--text:#172d2e;--muted:#4f6669;--line:#d9e3e3;--link:#196354;--pos:#18654f;--neg:#a1303e;--accent:#e7f4f0}
@media(prefers-color-scheme:dark){:root{--bg:#141c1d;--surface:#1b2728;--text:#e6efee;--muted:#b0c5c2;--line:#354c4c;--link:#91d6c0;--pos:#95dac0;--neg:#ffa7a6;--accent:#234137}}
*{box-sizing:border-box}html{scroll-padding:24px}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{width:min(100%,1060px);margin:auto;padding:clamp(19px,4.5vw,52px)}h1,h2,h3,p{margin:0}h1{font-size:clamp(25px,4.6vw,42px);line-height:1.17;letter-spacing:-.028em;margin:8px 0 13px}h2{font-size:19px;line-height:1.35;margin-bottom:12px}h3{font-size:15px}header .period,small,.hint{color:var(--muted)}a{color:var(--link);text-underline-offset:3px}a:focus-visible{outline:2px solid var(--link);outline-offset:3px}nav{display:flex;flex-wrap:wrap;gap:7px 19px;margin:16px 0 0}
.cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:23px 0 15px}.card{display:block;min-width:0;background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:13px 15px;color:var(--text);text-decoration:none}.card:hover{border-color:var(--link)}.card strong{display:block;font-size:clamp(18px,3.2vw,28px);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.card span{font-size:12px}.card span:first-child{color:var(--muted)}
.panel{margin:15px 0;padding:clamp(14px,2.7vw,25px);background:var(--surface);border:1px solid var(--line);border-radius:14px;min-width:0}.intro{margin-bottom:12px}.table{overflow:auto}table{width:100%;border-collapse:collapse;text-align:left;font-variant-numeric:tabular-nums}th,td{padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:12px;color:var(--muted);white-space:nowrap}tbody tr:last-child td{border-bottom:0}.amount{text-align:right;white-space:nowrap}.positive{color:var(--pos)}.negative{color:var(--neg)}.neutral{color:var(--muted)}.bridge{list-style:none;margin:0;padding:0}.bridge li{display:grid;grid-template-columns:minmax(90px,1fr) minmax(56px,1.15fr) minmax(60px,auto);align-items:center;gap:7px 12px;border-bottom:1px solid var(--line);padding:8px 0}.bridge li:last-child{border:0}.bridge .hint{grid-column:1/-1;font-size:12px}.bar{height:7px;background:var(--line);border-radius:4px}.bar i{display:block;width:var(--bar);height:100%;border-radius:inherit;background:currentColor}.bridge strong{font-variant-numeric:tabular-nums;text-align:right}.movement{margin-top:10px;padding-top:10px;border-top:1px solid var(--line)}
.evidence{margin-top:13px}.evidence summary{cursor:pointer;font-weight:650}.evidence .table{margin-top:7px}.return{font-size:12px;display:inline-block;margin-top:9px}.origin{min-width:160px;overflow-wrap:anywhere}.sources{margin:0;padding-inline-start:20px}.missing{margin-top:11px}.revision td:first-child{min-width:155px}.target-link{text-decoration-thickness:1px}tr:target td,article:target,.panel:target{background:var(--accent);scroll-margin-top:20px}article:target{border-color:var(--link)}article:target details{scroll-margin-top:20px}
@media(max-width:530px){main{padding:17px}.cards{grid-template-columns:1fr;gap:7px}.card{display:grid;grid-template-columns:1fr auto;column-gap:10px;align-items:center;padding:9px 11px}.card strong{grid-column:2;grid-row:1/3}.card span{grid-column:1}.panel{margin:12px 0}.bridge li{gap:4px 7px}td,th{padding:6px}.bridge .hint{line-height:1.4}}
@media print{nav,.return{display:none}main{max-width:none;padding:0}.panel,.card{break-inside:avoid}}
</style></head><body><main>
<header><p class="period">${input.baseline} → ${input.current} · ${escape(input.currency)}</p><h1>${escape(input.title)}</h1><p>${main.length ? word("按门店和商品对账，影响最大的因素为", "The largest reconciled factors were ") + main.map(([key, title]) => `<a href="#factor-${key}">${title}</a> ${delta(data.factors[key])}`).join(word("，", ", ")) + word("。", ".") : word("两期没有可拆分的毛利变化。", "There was no variance to attribute across periods.")}</p>
<nav aria-label="${word("报告目录", "Report sections")}"><a href="#bridge">${word("原因拆解", "Variance bridge")}</a><a href="#items">${word("门店与商品", "Store and product")}</a><a href="#sources">${word("数据口径", "Source and basis")}</a>${prior ? `<a href="#revision">${word("本次修正", "Revision")}</a>` : ""}</nav></header>
<div class="cards">${[measures[0], measures[2], measures[3]].map(([id, label, , current, difference]) => `<a class="card" href="#metric-${id}"><span>${label}</span><strong>${current}</strong><span>${difference === "n.a." ? difference : word("较上期 ", "Change ") + difference}</span></a>`).join("")}</div>
<section class="panel" id="bridge"><h2>${word("毛利变化拆解", "Gross profit variance")}</h2><ul class="bridge">${factors.map(([key, label, explanation]) => `<li id="factor-${key}" data-factor="${key}"><a href="#items">${label}</a><span aria-hidden="true" class="bar"><i class="${grade(data.factors[key])}" style="--bar:${((Math.abs(data.factors[key]) * 100) / scale).toFixed(2)}%"></i></span><strong class="${grade(data.factors[key])}">${delta(data.factors[key])}</strong><small class="hint">${explanation}</small></li>`).join("")}</ul><p class="movement"><strong>${word("因素合计", "Total impact")} ${delta(change)}</strong> <span class="hint">${word("拆解合计与毛利变化的差额", "Difference against the profit variance")} ${money(data.factors.change - change)}</span></p></section>
${
  prior
    ? `<section class="panel" id="revision"><h2>${word("本次修正", "This revision")}</h2><p class="intro">${word("与上一版相比，本期毛利变化", "Current-period profit moved by")} <strong>${delta(prior.profitChange)}</strong>${word("。", " since the previous revision.")}</p>
  <div class="table"><table class="revision"><thead><tr><th>${word("门店与商品", "Store and product")}</th><th class="amount">${word("上一版毛利差", "Previous variance")}</th><th class="amount">${word("新版毛利差", "Current variance")}</th></tr></thead><tbody>${prior.changed
    .map((item) => {
      const group = data.groups.find(
        (group) => group.store === item.store && group.sku === item.sku,
      );
      const label = escape(`${item.store} / ${item.name} (${item.sku})`);
      return `<tr><td>${group ? `<a href="#${group.id}">${label}</a>` : label}</td><td class="amount">${delta(item.before)}</td><td class="amount">${delta(item.after)}</td></tr>`;
    })
    .join(
      "",
    )}</tbody></table></div>${prior.changedCount > prior.changed.length ? `<p class="hint">${word("受影响的门店商品数", "Affected store-product pairs")} ${prior.changedCount}</p>` : ""}</section>`
    : ""
}
<section class="panel" id="totals"><h2>${word("两期对账", "Period reconciliation")}</h2><div class="table"><table><thead><tr><th>${word("指标", "Metric")}</th><th class="amount">${input.baseline}</th><th class="amount">${input.current}</th><th class="amount">${word("变化", "Change")}</th></tr></thead><tbody>${measures.map(([id, label, previous, current, difference]) => `<tr id="metric-${id}"><td><a href="#items">${label}</a></td><td class="amount">${previous}</td><td class="amount">${current}</td><td class="amount">${difference}</td></tr>`).join("")}</tbody></table></div></section>
<section class="panel" id="items"><h2>${word("门店与商品", "Store and product")}</h2><div class="table"><table><thead><tr><th>${word("门店与商品", "Store and product")}</th><th class="amount">${word("毛利变化", "Profit change")}</th><th class="amount">${word("销量", "Volume")}</th><th class="amount">${word("售价", "Price")}</th><th class="amount">${word("成本", "Cost")}</th><th class="amount">${word("单期商品", "One period")}</th><th class="amount">${word("剩余差额", "Remainder")}</th></tr></thead><tbody>${[
    ...data.groups,
  ]
    .sort((a, b) => Math.abs(b.factors.change) - Math.abs(a.factors.change))
    .map(
      (group) =>
        `<tr><td><a href="#${group.id}">${escape(group.store)} / ${escape(group.name)}</a><br><small>${escape(group.sku)} · ${basis(group.basis)}</small></td><td class="amount ${grade(group.factors.change)}">${delta(group.factors.change)}</td>${factors.map(([key]) => `<td class="amount">${delta(group.factors[key])}</td>`).join("")}</tr>`,
    )
    .join("")}</tbody></table></div></section>
<section class="panel" id="sources"><h2>${word("数据口径与来源", "Reporting basis and sources")}</h2><p class="intro">${escape(input.basis)}</p><p class="hint intro">${word(`核对 ${data.transactions.length} 条销售和退货明细。退货数量和金额按负数汇总。`, `Reconciled ${data.transactions.length} sales and return records. Returns reduce both net units and net sales.`)}${data.excludedRows ? word(` 另有 ${data.excludedRows} 条明细在对照月份之外。`, ` ${data.excludedRows} records fell outside the comparison periods.`) : ""}</p><ul class="sources">${receipt.sources.map((source) => `<li>${escape([source.label, source.sheet].filter(Boolean).join(" / "))} <small>${word(`第 ${source.from}–${source.to} 行`, `rows ${source.from}–${source.to}`)}</small></li>`).join("")}</ul></section>
${data.groups
  .map(
    (
      group,
    ) => `<article class="panel" id="${group.id}"><h2>${escape(group.store)} / ${escape(group.name)}</h2><p><span class="hint">${escape(group.sku)} · ${basis(group.basis)} · ${word("毛利变化", "Profit change")}</span> <strong class="${grade(group.factors.change)}">${delta(group.factors.change)}</strong></p>
<div class="table"><table><thead><tr><th>${word("期间", "Period")}</th><th class="amount">${word("净销量", "Net units")}</th><th class="amount">${word("净销售额", "Net sales")}</th><th class="amount">${word("销售成本", "Cost of sales")}</th><th class="amount">${word("毛利", "Gross profit")}</th></tr></thead><tbody>${[group.baseline, group.current].map((summary, i) => `<tr><td>${receipt.periods[i]}</td><td class="amount">${volume.format(Number(group.units[i]) / 1_000_000)}</td><td class="amount">${money(summary.revenue)}</td><td class="amount">${money(summary.cost)}</td><td class="amount">${money(summary.profit)}</td></tr>`).join("")}</tbody></table></div>
<details class="evidence" open><summary>${word("原表位置与计算明细", "Source locations and calculation")}</summary><div class="table"><table><thead><tr><th>${word("明细来源", "Record source")}</th><th class="amount">${word("数量", "Units")}</th><th class="amount">${word("净销售额", "Net sales")}</th><th class="amount">${word("销售成本", "Cost of sales")}</th><th>${word("单位成本依据", "Unit-cost source")}</th></tr></thead><tbody>${group.rows
      .flat()
      .map((item) => {
        const cost = data.costs.get(item.costKey)!;
        return `<tr><td class="origin"><strong>${item.period} ${item.role === "sales" ? word("销售", "Sale") : word("退货", "Return")}</strong><br>${from(item.position, "amount")}${item.id ? `<br><small>${escape(item.id)}</small>` : ""}</td><td class="amount">${volume.format(Number(item.quantity) / 1_000_000)}</td><td class="amount">${money(item.revenue)}</td><td class="amount">${money(item.cost)}</td><td class="origin">${from(cost.position, "unitCost")}<br>${volume.format(Number(cost.unitCost) / 1_000_000)}${cost.correction ? ` → <strong>${volume.format(Number(cost.correction.unitCost) / 1_000_000)}</strong><br><small>${escape(cost.correction.quote)}</small>` : ""}</td></tr>`;
      })
      .join("")}</tbody></table></div></details>${back}</article>`,
  )
  .join("")}
</main></body></html>`;
}
